import { hash, randomUUID } from "node:crypto"
import { readFileSync, realpathSync, statSync } from "node:fs"
import { dirname, isAbsolute, resolve } from "node:path"
import { isDeepStrictEqual } from "node:util"
import { clampThinkingLevel } from "@earendil-works/pi-ai"
import {
	createAgentSession, createCodemodeExtension, createWriteToolDefinition, DefaultResourceLoader, getAgentDir, ModelRuntime,
	ProjectTrustStore, SettingsManager, type ExtensionAPI, type ExtensionToolContext,
	type BoundaryState, type ExtensionFactory, type SessionManager, type ToolDefinition,
} from "@earendil-works/pi-coding-agent"
import { Type } from "typebox"
import type { Task } from "../design/interface.js"
import { observeMetrics, type Metrics } from "./metrics.js"
import { resolveProfile } from "./profiles.js"
export { describeProfiles } from "./profiles.js"

// Serializable evidence only. Instructions, credentials and runtime objects stay out of the parent record.
export type Plan = {
	cwd: string
	agent?: string
	profileHash?: string
	writeOwner?: string
	provider: string
	model: string
	thinking: ReturnType<ExtensionAPI["getThinkingLevel"]>
	tools: string[]
}

export interface Worker {
	run(input: string): Promise<{ state: "done"; entryId: string } | { state: "waiting"; question: string }>
	steer(message: string): Promise<void>
	dispose(): Promise<void>
}

function target(ctx: ExtensionToolContext, path: string) {
	if (!ctx.isProjectTrusted()) throw Error("Trust the parent project in Pi before delegating.")
	let cwd: string
	try {
		cwd = realpathSync(resolve(ctx.cwd, path))
	} catch {
		throw Error(`Cannot open cwd ${JSON.stringify(path)}. Choose an existing, accessible directory.`)
	}
	if (!statSync(cwd).isDirectory()) throw Error(`cwd ${JSON.stringify(path)} must name an existing directory.`)
	const trust = new ProjectTrustStore(getAgentDir()).get(cwd)
	if (trust === false || (cwd !== realpathSync(ctx.cwd) && !trust))
		throw Error(`Trust the target directory in Pi before delegating to ${cwd}.`)
	const settings = SettingsManager.create(cwd, getAgentDir(), { projectTrusted: true })
	if (settings.drainErrors().length) throw Error(`Cannot read Pi settings for ${cwd}. Check settings.json.`)
	return { cwd, settings }
}

const supported = new Set(["read", "write", "edit", "bash", "grep", "find", "ls", "powershell", "codemode"])

// A renderer may record write metadata by replacing Pi's write implementation.
// Preserve that implementation and its permission hooks. Never substitute a fresh builtin.
const temporaryWriters = new WeakMap<object, string>()
type ToolInfo = ReturnType<ExtensionAPI["getAllTools"]>[number]

function writeOwner(info: ToolInfo, registered: object, cwd: string) {
	const native = createWriteToolDefinition(cwd)
	if (info.name !== "write" || info.reachesTools || !isDeepStrictEqual(info.parameters, native.parameters)
		|| !isDeepStrictEqual(info.outputSchema, native.outputSchema))
		throw Error(`Cannot delegate overridden or restricted tool "${info.name}". Narrow the profile tools.`)

	const { source, scope, origin, path } = info.sourceInfo
	if (isAbsolute(path)) {
		const file = realpathSync(path)
		if (!statSync(file).isFile()) throw Error("Cannot verify the parent write extension.")
		return hash("sha256", JSON.stringify([source, scope, origin, file, hash("sha256", readFileSync(file))]))
	}
	// An inline SDK tool has no persistent source to verify after a reload.
	const key = temporaryWriters.get(registered) ?? randomUUID()
	temporaryWriters.set(registered, key)
	return key
}

function permittedTools(pi: ExtensionAPI, ctx: ExtensionToolContext, requested?: string[], defaults?: string[]) {
	for (const name of requested ?? [])
		if (!supported.has(name)) throw Error(`Unsupported profile tool "${name}". Choose a built-in task tool.`)
	const active = new Set(pi.getActiveTools())
	const callable = new Map(ctx.tools.map(t => [t.name, t]))
	const selected = []
	let writer: string | undefined
	for (const info of pi.getAllTools()) {
		const { name, sourceInfo, exposure } = info
		if (!supported.has(name) || !active.has(name) || (requested && !requested.includes(name))) continue
		if (defaults && !defaults.includes(name)) continue
		if (name === "codemode") {
			if (exposure !== "model-only" || !["builtin", "inline"].includes(sourceInfo.source))
				throw Error("Cannot safely reproduce this Codemode override in the child.")
		} else {
			const registered = callable.get(name)
			if (exposure !== "direct" || !registered)
				throw Error(`Cannot delegate restricted tool "${name}". Narrow the profile tools.`)
			if (sourceInfo.path !== "builtin:" + name) writer = writeOwner(info, registered, ctx.cwd)
		}
		selected.push(name)
	}
	return { tools: selected.sort(), ...(writer && { writeOwner: writer }) }
}

export async function prepare(pi: ExtensionAPI, ctx: ExtensionToolContext, task: Task, previous?: Plan): Promise<Plan> {
	const { cwd, settings } = target(ctx, task.cwd ?? ".")
	const agent = previous?.agent ?? task.agent
	const profile = resolveProfile(ctx.cwd, agent)
	const modelName = profile?.model
	const provider = modelName?.split("/", 1)[0] ?? previous?.provider ?? ctx.model?.provider
	const model = modelName?.slice(modelName.indexOf("/") + 1) ?? previous?.model ?? ctx.model?.id
	if (!provider || !model) throw Error("Select a parent model or set the profile model to provider/model.")
	const selected = ctx.modelRegistry.find(provider, model)
	if (!selected || !ctx.modelRegistry.getAvailable().some(m => m.provider === provider && m.id === model))
		throw Error(`Unavailable model ${provider}/${model}. Check the model and credentials in Pi.`)
	if (ctx.modelRegistry.getRegisteredProviderIds().includes(provider)
		|| ctx.modelRegistry.getProviderAuthStatus(provider).source === "runtime")
		throw Error(`Cannot restore session-only provider ${provider}. Choose a persistently configured provider.`)
	const thinking = profile?.thinking ?? previous?.thinking ?? pi.getThinkingLevel()
	if (clampThinkingLevel(selected, thinking) !== thinking)
		throw Error(`Model ${provider}/${model} does not support thinking level ${thinking}.`)
	const plan = {
		cwd, provider, model, thinking,
		...permittedTools(pi, ctx, profile?.tools, settings.getDefaultTools()),
		...(profile && agent ? { agent, profileHash: profile.digest } : {}),
	}
	if (previous && !isDeepStrictEqual(plan, previous))
		throw Error("The profile, model, directory or permitted tools changed. Restore the original settings or delegate fresh work.")
	return plan
}

// Pi exposes permission hooks only through the parent's nested-call pipeline. Route the narrowly
// supported builtins through that pipeline with explicit working paths and an independent signal.
function rebase(name: string, args: unknown, cwd: string) {
	if (!args || typeof args !== "object") throw Error("Expected a tool arguments object.")
	if (name === "bash" || name === "powershell") {
		if (!("command" in args) || typeof args.command !== "string") throw Error("Expected a shell command.")
		const change = name === "bash"
			? "cd -- '" + cwd.replaceAll("'", "'\\''") + "' || exit 1"
			: "Set-Location -LiteralPath '" + cwd.replaceAll("'", "''") + "' -ErrorAction Stop"
		return { ...args, command: change + "\n" + args.command }
	}
	const path = "path" in args ? args.path : "."
	if (typeof path !== "string") throw Error("Expected a file path.")
	return { ...args, path: path === "~" || path.startsWith("~/") ? path : resolve(cwd, path) }
}

function guardedTools(pi: ExtensionAPI, ctx: ExtensionToolContext, plan: Plan, signal: AbortSignal): ToolDefinition[] {
	const here = realpathSync(ctx.cwd)
	const owner = ctx.sessionManager.getSessionId()
	return pi.getAllTools().filter(t => plan.tools.includes(t.name) && t.name !== "codemode").map(tool => ({
		name: tool.name,
		label: tool.name,
		parameters: tool.parameters,
		description: tool.description,
		...(tool.outputSchema && { outputSchema: tool.outputSchema }),
		...(tool.promptGuidelines && { promptGuidelines: tool.promptGuidelines }),
		async execute(_id, args, local, onUpdate) {
			const abort = local ? AbortSignal.any([local, signal]) : signal
			abort.throwIfAborted()
			const current = permittedTools(pi, ctx, [tool.name])
			if (ctx.sessionManager.getSessionId() !== owner || !current.tools.includes(tool.name)
				|| (tool.name === "write" && current.writeOwner !== plan.writeOwner))
				throw Error(`The parent no longer permits ${tool.name}.`)
			const input = here === plan.cwd ? args : rebase(tool.name, args, plan.cwd)
			const result = await ctx.executeTool(tool.name, input, { signal: abort, ...(onUpdate && { onUpdate }) })
			if (result.isError)
				throw Error(result.result.content.map(c => c.type === "text" ? c.text : "").join("\n") || `${tool.name} failed`)
			return result.result
		},
	}))
}

async function createSession(pi: ExtensionAPI, ctx: ExtensionToolContext, plan: Plan, manager: SessionManager,
	signal: AbortSignal, coordination: ExtensionFactory) {
	signal.throwIfAborted()
	const { cwd, settings } = target(ctx, plan.cwd)
	if (cwd !== manager.getCwd() || cwd !== plan.cwd) throw Error("The child working directory changed.")
	const profile = resolveProfile(ctx.cwd, plan.agent)
	if (profile?.digest !== plan.profileHash) throw Error("The selected profile changed. Restore it or delegate fresh work.")

	// DefaultResourceLoader resolves configured packages even with noExtensions. An in-memory
	// settings copy avoids package installation, extension discovery and writes to global defaults.
	const settingsManager = SettingsManager.inMemory({
		...settings.getSettings(), packages: [], extensions: [], prompts: [], themes: [],
	})
	const factories = [coordination]
	if (plan.tools.includes("codemode")) factories.push(createCodemodeExtension({ models: false }))
	const agentDir = getAgentDir()
	const loader = new DefaultResourceLoader({
		cwd, agentDir, settingsManager, noExtensions: true, noThemes: true, noPromptTemplates: true,
		noSkills: !profile?.skills, extensionFactories: factories,
		noContextFiles: profile?.project === false && !profile.global,
		agentsFilesOverride: ({ agentsFiles }) => ({
			agentsFiles: agentsFiles.filter(file => dirname(file.path) === agentDir ? profile?.global : profile?.project !== false),
		}),
		systemPrompt: "", appendSystemPrompt: [],
		appendSystemPromptOverride: () => profile?.instructions ? [profile.instructions] : [],
	})
	await loader.reload()
	signal.throwIfAborted()
	const names = [...plan.tools, "ask_parent"].sort()
	const modelRuntime = await ModelRuntime.create({ signal })
	let result
	try {
		const model = modelRuntime.getAvailableSnapshot().find(m => m.provider === plan.provider && m.id === plan.model)
		if (!model) throw Error(`Cannot restore ${plan.provider}/${plan.model}. Check your Pi provider configuration.`)
		result = await createAgentSession({
			cwd, agentDir, settingsManager, modelRuntime, model, thinkingLevel: plan.thinking,
			tools: names, excludeTools: ["mcp__*"], customTools: guardedTools(pi, ctx, plan, signal),
			sessionManager: manager, resourceLoader: loader,
		})
		const { session, modelFallbackMessage } = result
		await session.bindExtensions({})
		signal.throwIfAborted()
		if (modelFallbackMessage || session.model?.provider !== plan.provider || session.model.id !== plan.model
			|| session.thinkingLevel !== plan.thinking) throw Error("The exact child model or thinking level is unavailable.")
		const callable = plan.tools.filter(name => name !== "codemode")
		const current = permittedTools(pi, ctx, plan.tools)
		if (current.writeOwner !== plan.writeOwner || !isDeepStrictEqual(current.tools, plan.tools)
			|| !isDeepStrictEqual(session.getActiveToolNames().sort(), names)
			|| !isDeepStrictEqual(session.getCallableToolNames().sort(), callable)
			|| session.getAllTools().some(tool => callable.includes(tool.name) && tool.sourceInfo.source !== "sdk"))
			throw Error("Could not reproduce the permitted child tool set. Check the profile and Pi tools.")
	} catch (error) {
		result?.session.dispose()
		await modelRuntime.dispose()
		throw error
	}
	return { session: result.session, modelRuntime }
}

export async function openChild(pi: ExtensionAPI, ctx: ExtensionToolContext, plan: Plan, manager: SessionManager,
	signal: AbortSignal, onMetrics?: (metrics: Metrics) => void): Promise<Worker> {
	let question: string | undefined
	let accepting = false
	const pending: string[] = []
	const steering = "pi-delegate/steering"
	const coordination: ExtensionFactory = child => {
		child.registerTool({
			name: "ask_parent",
			label: "Ask parent",
			exposure: "model-only",
			description: "Ask your parent a blocking question. Call this tool alone. Work pauses until the parent replies.",
			parameters: Type.Object({ question: Type.String({ pattern: "\\S", maxLength: 4096 }) }, { additionalProperties: false }),
			async execute(_id, args) {
				signal.throwIfAborted()
				const last = manager.getBranch().findLast(entry => entry.type === "message" && entry.message.role === "assistant")
				if (last?.type !== "message" || last.message.role !== "assistant" ||
					last.message.content.filter(c => c.type === "toolCall").length !== 1)
					throw Error("Call ask_parent alone in a separate turn.")
				question = args.question
				return { content: [{ type: "text", text: "Waiting for parent." }], details: { question }, terminate: true }
			},
		})

		// Native turn drafts avoid the async input hook race in steer(). They run after all tool
		// results. A message that misses both hooks is submitted once after the session settles.
		const flush = (event: BoundaryState) => {
			if (question || !pending.length || event.outcome !== "completed" || signal.aborted) return
			const messages = pending.splice(0).map(content => ({
				type: "custom_message" as const, customType: steering, content, display: true,
			}))
			return { entries: [...event.entries, ...messages], continue: true }
		}
		child.on("turn_end", flush)
		child.on("agent_before_settle", flush)
	}

	const { session, modelRuntime } = await createSession(pi, ctx, plan, manager, signal, coordination)
	const unsubscribe = onMetrics && observeMetrics(session, onMetrics)
	const abort = () => { void session.abort() }
	signal.addEventListener("abort", abort, { once: true })
	let started = false
	return {
		async run(input) {
			if (started) throw Error("Child run already started.")
			started = accepting = true
			try {
				// prompt() awaits auth before becoming active. Recheck abort at actual run start,
				// and always await full settlement before the owner confirms cancellation.
				do {
					signal.throwIfAborted()
					const before = manager.getBranch().length
					await session.prompt(input, {
						source: "extension", expandPromptTemplates: false,
						preflightResult(status) {
							if (status === "started" && signal.aborted) abort()
						},
					})
					signal.throwIfAborted()
					if (question) {
						// The parent hasn't seen this question yet. Keep earlier steering in
						// the child's transcript for the next prompt, without starting one.
						for (const content of pending) manager.appendCustomMessageEntry(steering, content, true)
						return { state: "waiting", question }
					}
					const last = manager.getBranch().slice(before).findLast(
						entry => entry.type === "message" && entry.message.role === "assistant",
					)
					if (last?.type !== "message" || last.message.role !== "assistant") throw Error("Missing child answer.")
					if (last.message.stopReason !== "stop" || !session.getLastAssistantText()?.trim())
						throw Error(last.message.errorMessage ?? `No complete child answer (${last.message.stopReason}).`)
					if (!pending.length) return { state: "done", entryId: last.id }
					input = pending.splice(0).join("\n\n")
				} while (true)
			} finally {
				accepting = false
			}
		},
		async steer(message) {
			signal.throwIfAborted()
			if (!accepting) throw Error("The child already settled. The message was not sent.")
			pending.push(message)
		},
		async dispose() {
			signal.removeEventListener("abort", abort)
			unsubscribe?.()
			session.dispose()
			await modelRuntime.dispose()
		},
	}
}
