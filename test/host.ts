// A real Pi parent and real children, with only the provider scripted.
// Tests control ordering by releasing provider responses, never with sleep.
import assert from "node:assert/strict"
import fs from "node:fs"
import http from "node:http"
import os from "node:os"
import path from "node:path"
import type { TestContext } from "node:test"
import { fileURLToPath } from "node:url"
import {
	createAgentSession, createCodemodeExtension, DefaultResourceLoader, ProjectTrustStore,
	SessionManager, SettingsManager,
	type AgentSession, type CustomMessageEntry, type ExtensionAPI, type ExtensionFactory, type SessionEntry,
} from "@earendil-works/pi-coding-agent"
import type { Cancellation, Child, Control, Launch, MessageReceipt, Overview, Receipt } from "../design/interface.js"

// The fixture runs from dist/test. Pi still loads the package's source entry point.
export const projectRoot = fileURLToPath(new URL("../../", import.meta.url))

type ProviderRequest = {
	messages: { role: string }[]
	tools: { function: { name: string; description: string } }[]
}
type ToolCall = readonly [name: string, input: unknown]
type Answer = string | ToolCall
type ChildProvider = (body: ProviderRequest, messages: string) => Answer | Promise<Answer>
type Bindings = Partial<Parameters<AgentSession["bindExtensions"]>[0]>
type HostOptions = {
	adapter?: boolean
	manifest?: boolean
	factories?: ExtensionFactory[]
	bindings?: Bindings | ((session: AgentSession) => Bindings)
	configure?: (dirs: { cwd: string; home: string; root: string; trust: ProjectTrustStore }) => void
}
type Notice = CustomMessageEntry & { content: string }
type Status = Extract<Control, { status: string }>
type FollowUp = Extract<Control, { to: string }>
type Cancel = Extract<Control, { cancel: unknown }>

function isNotice(entry: SessionEntry): entry is Notice {
	if (entry.type !== "custom_message" || entry.customType !== "pi-delegate:notice") return false
	assert.equal(typeof entry.content, "string")
	return true
}

function stream(response: http.ServerResponse, id: number | string, answer: Answer) {
	if (response.destroyed) return
	response.writeHead(200, { "content-type": "text/event-stream" })
	function chunk(
		delta: object,
		finish_reason: "stop" | "tool_calls" | null = null,
		usage?: { prompt_tokens: number; completion_tokens: number; total_tokens: number },
	) {
		const data = {
			id: "chatcmpl-" + id, object: "chat.completion.chunk", created: 123, model: "fixture",
			choices: [{ index: 0, delta, finish_reason }], usage,
		}
		response.write("data: " + JSON.stringify(data) + "\n\n")
	}
	chunk({ role: "assistant", content: "" })
	const text = typeof answer === "string"
	if (text) chunk({ content: answer })
	else {
		const [name, args] = answer
		chunk({ tool_calls: [{ index: 0, id: "call_" + id, type: "function",
			function: { name, arguments: JSON.stringify(args) } }] })
	}
	chunk({}, text ? "stop" : "tool_calls", { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 })
	response.end("data: [DONE]\n\n")
}

export async function host(t: TestContext, child: ChildProvider, options: HostOptions = {}) {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "pi-delegate-"))
	const cwd = path.join(root, "project")
	const home = path.join(root, "home")
	const saved = { ...process.env }
	process.env.HOME = root
	process.env.PI_CODING_AGENT_DIR = home
	fs.mkdirSync(path.join(cwd, ".pi/agents"), { recursive: true })
	fs.mkdirSync(home)
	const requests: ProviderRequest[] = []
	const errors: unknown[] = []
	const commands: ToolCall[] = []
	let session: AgentSession
	const server = http.createServer(async (req, res) => {
		let raw = ""
		for await (const part of req) raw += part
		try {
			const body: ProviderRequest = JSON.parse(raw)
			const id = requests.push(body)
			if (id > 100) throw Error("Unexpected request loop")
			const messages = JSON.stringify(body.messages)
			const parent = messages.includes("PARENT_SESSION")
			const answer = parent ? commands.shift() ?? "Parent acknowledged" : await child(body, messages)
			stream(res, id, answer)
		} catch (error) {
			errors.push(error)
			stream(res, "error", "Fixture failed")
		}
	})
	t.after(() => {
		session?.dispose()
		server.closeAllConnections()
		server.close()
		for (const key of ["HOME", "PI_CODING_AGENT_DIR"]) {
			if (saved[key] === undefined) delete process.env[key]
			else process.env[key] = saved[key]
		}
		fs.rmSync(root, { recursive: true, force: true })
		assert.deepEqual(errors, [])
	})
	await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve))
	const address = server.address()
	assert(address && typeof address !== "string")
	fs.writeFileSync(path.join(home, "models.json"), JSON.stringify({ providers: { lab: {
		baseUrl: "http://127.0.0.1:" + address.port + "/v1",
		api: "openai-completions", apiKey: "dummy", models: [{ id: "fixture" }],
	} } }))
	fs.writeFileSync(path.join(home, "settings.json"), JSON.stringify({
		defaultProvider: "lab", defaultModel: "fixture", retry: { enabled: false },
		defaultTools: ["+codemode"],
	}))
	const trust = new ProjectTrustStore(home)
	trust.set(cwd, true)
	if (options.configure) options.configure({ cwd, home, root, trust })

	async function start(file?: string) {
		const settingsManager = SettingsManager.create(cwd, home, { projectTrusted: true })
		const resourceLoader = new DefaultResourceLoader({
			cwd, agentDir: home, settingsManager, noExtensions: !options.manifest,
			// Load the same TypeScript entry point as a Pi package installation.
			additionalExtensionPaths: options.adapter === false || options.manifest ? [] : [path.join(projectRoot, "src/index.ts")],
			extensionFactories: [createCodemodeExtension({ mode: "on" }), ...(options.factories ?? [])],
		})
		await resourceLoader.reload()
		assert.deepEqual(resourceLoader.getExtensions().errors, [])
		const result = await createAgentSession({
			cwd, settingsManager, resourceLoader,
			sessionManager: file ? SessionManager.open(file) : SessionManager.create(cwd),
		})
		session = result.session
		const bindings = typeof options.bindings === "function" ? options.bindings(session) : options.bindings
		await session.bindExtensions({ ...bindings, onError: e => errors.push(e.error) })
		if (options.adapter !== false) assert.ok(session.getActiveToolNames().includes("delegate"))
	}
	await start()
	const entries = () => session.sessionManager.getBranch()
	const notices = () => entries().filter(isNotice)
	function call(name: string, input: unknown, expectError: true): Promise<string>
	function call(name: "codemode", input: { code: string }): Promise<string>
	function call(name: "delegate", input: Launch): Promise<Receipt>
	function call(name: "supervise", input: Status & { status: "all" }): Promise<Overview>
	function call<const N extends string>(name: "supervise", input: Status & { status: N }): Promise<"all" extends N ? Child | Overview : Child>
	function call(name: "supervise", input: FollowUp): Promise<MessageReceipt>
	function call(name: "supervise", input: Cancel): Promise<Cancellation>
	function call<N extends string>(name: Exclude<N, "codemode" | "delegate" | "supervise">, input: unknown): Promise<unknown>
	async function call(name: string, input: unknown, expectError = false): Promise<unknown> {
		const before = entries().length
		commands.push([name, input])
		await session.prompt("PARENT_SESSION call " + name)
		const entry = entries().slice(before).find(e => e.type === "message" && e.message.role === "toolResult" && e.message.toolName === name)
		assert.ok(entry?.type === "message" && entry.message.role === "toolResult", "missing result for " + name)
		const { isError, content } = entry.message
		const text = content.map(b => b.type === "text" ? b.text : "").join("")
		assert.equal(!!isError, expectError, text)
		return expectError || name === "codemode" ? text : JSON.parse(text)
	}
	async function waitFor(predicate: () => boolean) {
		const controller = new AbortController()
		const timeout = setTimeout(() => controller.abort(), 10000)
		try {
			await new Promise<void>((resolve, reject) => {
				const unsubscribe = session.subscribe(check)
				function check() {
					if (controller.signal.aborted) {
						unsubscribe()
						reject(Error("Missing event. " + JSON.stringify({ errors, notices: notices().map(e => e.content.slice(0, 240)) })))
					} else if (predicate()) {
						unsubscribe()
						resolve()
					}
				}
				controller.signal.addEventListener("abort", check, { once: true })
				check()
			})
			await session.waitForIdle()
		} finally {
			clearTimeout(timeout)
		}
	}
	return {
		get session() { return session },
		cwd, root, home, requests, commands, notices, entries, call, waitFor,
		async resume() {
			const file = session.sessionManager.getSessionFile()
			session.dispose()
			await start(file)
		},
	}
}

// Release the scripted responses while the parent prepares input. Every outcome
// must be recorded before the parent can propose notices for that turn.
export async function finishTogether(
	h: Awaited<ReturnType<typeof host>>,
	parent: ExtensionAPI,
	release: PromiseWithResolvers<void>,
	expected: number,
) {
	const finished = Promise.withResolvers<void>()
	let outcomes = 0
	const unsubscribe = h.session.subscribe(event => {
		if (event.type !== "entry_appended") return
		const { entry } = event
		if (entry.type !== "custom" || entry.customType !== "pi-delegate/v1") return
		const { data } = entry
		if (!data || typeof data !== "object" || !("kind" in data) || data.kind !== "end") return
		if (++outcomes === expected) finished.resolve()
	})
	const off = parent.on("before_agent_start", async () => {
		off()
		release.resolve()
		await finished.promise
	})
	try {
		await h.session.prompt("PARENT_SESSION carry on")
		assert.equal(outcomes, expected)
	} finally {
		unsubscribe()
	}
}
