import {
	createAgentSession,
	DefaultResourceLoader,
	SessionManager as S,
	createCodemodeExtension,
	SettingsManager,
	type AgentSession,
	type AgentToolResult,
	type ExtensionAPI,
} from "@earendil-works/pi-coding-agent"
import http from "node:http"
import fs from "node:fs"
import assert from "node:assert/strict"
import { Type } from "typebox"
import type { Launch, Outcome, WorkerId } from "./transcript.js"

interface Worker {
	s: AgentSession
	sm: S
	outcome?: Outcome
}

const root = process.env.ROOT
assert(root, "Set ROOT to the fixture directory")
const home = root + "/home"
const workers = new Map<WorkerId, Worker>()
const gates: Partial<Record<WorkerId, () => void>> = {}
const counts = { P: 0, A: 0, B: 0 }
const ready = Promise.withResolvers<void>()
const finished = Promise.withResolvers<void>()
const server = http.createServer(async (req, res) => {
	let data = ""
	for await (const c of req) data += c
	const body: { messages: unknown } = JSON.parse(data)
	const msgs = JSON.stringify(body.messages),
		id = msgs.includes("PARENT_ONLY")
			? "P"
			: msgs.includes("JOB_A")
				? "A"
				: "B",
		n = ++counts[id]

	fs.writeFileSync(root + "/" + id + n + ".json", data)
	res.writeHead(200, { "Content-Type": "text/event-stream" })
	function chunk(
		delta: Record<string, unknown>,
		finish_reason: "tool_calls" | "stop" | null = null,
		usage?: { prompt_tokens: number; completion_tokens: number; total_tokens: number },
	) {
		res.write(
			"data: " +
				JSON.stringify({
					id: "chatcmpl-" + id + n,
					object: "chat.completion.chunk",
					created: 123,
					model: "fixture",
					choices: [{ index: 0, delta, finish_reason }],
					usage,
				}) +
				"\n\n",
		)
	}
	chunk({ role: "assistant", content: "" })
	function done(name?: string, args: Record<string, unknown> = {}) {
		if (name)
			chunk({
				tool_calls: [
					{
						index: 0,
						id: "call_" + id + n,
						type: "function",
						function: { name, arguments: JSON.stringify(args) },
					},
				],
			})
		else chunk({ content: id === "A" ? "A revised" : "ack" })
		chunk({}, name ? "tool_calls" : "stop", {
			prompt_tokens: 10,
			completion_tokens: 2,
			total_tokens: 12,
		})
		res.end("data: [DONE]\n\n")
	}
	if (n > 5) throw Error("Unexpected request loop")
	if (id === "P") return done(["", "delegate", "control"][n])
	if ((id === "A" && n === 1) || (id === "B" && n === 2)) {
		gates[id] = () => done("read", { path: "marker" })
		if (gates.A && gates.B) ready.resolve()
		return
	}
	return n === 1
		? done("codemode", {
				code: 'try { await tools.delegate({}) } catch(e){console.log(e.message)} console.log(await tools.read({path:"marker"}))',
			})
		: done()
})
await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
const address = server.address()
assert(address && typeof address === "object")
fs.writeFileSync(
	home + "/models.json",
	JSON.stringify({
		providers: {
			lab: {
				baseUrl: "http://127.0.0.1:" + address.port + "/v1",
				api: "openai-completions",
				apiKey: "dummy",
				models: [{ id: "fixture" }],
			},
		},
	}),
)
fs.writeFileSync(
	home + "/settings.json",
	JSON.stringify({
		defaultProvider: "lab",
		defaultModel: "fixture",
		retry: { enabled: false },
	}),
)
async function make(id: WorkerId | "P", parent?: Pick<S, "getSessionFile" | "getSessionId">) {
	const cwd = root + "/" + id
	const parentSession = parent?.getSessionFile()
	if (parent) assert(parentSession)
	const sm = S.create(
		cwd,
		parent ? home + "/delegations/" + parent.getSessionId() : undefined,
		parentSession ? { parentSession } : undefined,
	)
	if (parent)
		sm.appendCustomEntry("child", { id, parentId: parent.getSessionId() })
	const resourceLoader = new DefaultResourceLoader({
		cwd,
		agentDir: home,
		noExtensions: true,
		extensionFactories: parent
			? [createCodemodeExtension({ mode: "on" })]
			: [ext],
	})
	await resourceLoader.reload()
	const settingsManager = SettingsManager.create(cwd)
	if (parent) settingsManager.applyOverrides({ defaultTools: ["+codemode"] })
	const { session: s } = await createAgentSession({
		cwd,
		settingsManager,
		sessionManager: sm,
		resourceLoader,
	})
	await s.bindExtensions({})
	s.subscribe((e) => {
		if (e.type === "agent_end") console.log(id, e.type, "")
		if (e.type === "agent_settled") console.log(id, e.type, e.aborted)
		if (e.type === "tool_execution_start") console.log(id, e.type, e.toolName)
		if (e.type === "message_end" && e.message.role === "toolResult" && e.message.isError)
			console.log(e.message.content)
		if (e.type === "message_end" && e.message.role === "assistant" && e.message.errorMessage)
			console.log(id, e.message.errorMessage)
	})
	return { s, sm }
}
const reply = (text: string): AgentToolResult<Record<string, never>> => ({
	content: [{ type: "text", text }],
	details: {},
})
function ext(pi: ExtensionAPI) {
	for (const name of ["delegate", "control"])
		pi.registerTool({
			name,
			label: name,
			description: name,
			parameters: Type.Object({}),
			async execute(call, _args, _signal, _update, ctx) {
				if (name === "delegate") {
					const launched = await Promise.all(
						(["A", "B"] as const).map(async (id) => {
							const { s, sm } = await make(id, ctx.sessionManager)
							const file = sm.getSessionFile()
							assert(file)
							pi.appendEntry("launch", {
								id,
								call,
								file,
								child: sm.getSessionId(),
							} satisfies Launch)
							const worker: Worker = { s, sm }
							workers.set(id, worker)
							s.subscribe((e) => {
								if (e.type === "agent_settled") worker.outcome = e.aborted ? "cancelled" : "settled"
							})
							return { run: s.prompt("JOB_" + id) }
						}),
					)
					Promise.all(launched.map(({ run }) => run))
						.then(notify)
						.catch(finished.reject)
					return reply("launched A and B")
				}
				await ready.promise
				const a = workers.get("A")
				const b = workers.get("B")
				assert(a?.s.isStreaming && b?.s.isStreaming)
				if (process.argv[2] === "crash") process.exit(73)
				const ack = await a.s.steer("REVISED_SCOPE")
				assert.equal(ack, "queued")
				await b.s.abort()
				assert(gates.A)
				gates.A()
				return reply("steered A cancelled B")
			},
		})

	function notify() {
		for (const [id, w] of workers) {
			for (const entry of w.sm.getEntries()) {
				if (entry.type !== "message" || entry.message.role !== "assistant") continue
				const m = entry.message
				pi.appendUsage({
					kind: "subagent",
					provider: m.provider,
					model: m.model,
					usage: m.usage,
					note: id,
				})
			}
			pi.appendEntry("end", { id, outcome: w.outcome })
		}
		const a = workers.get("A")
		const b = workers.get("B")
		assert(a && b)
		pi.sendMessage(
			{
				customType: "results",
				content: a.s.getLastAssistantText() + ", B " + b.outcome,
				display: true,
			},
			{ deliverAs: "followUp", triggerTurn: true },
		)
	}
}
const p = await make("P")
p.s.subscribe((e) => {
	if (e.type === "agent_settled" && counts.P === 4) finished.resolve()
})
await p.s.prompt("PARENT_ONLY")
await finished.promise
console.log("stats", p.s.getSessionStats().tokens)
for (const w of [p, ...workers.values()]) w.s.dispose()
server.closeAllConnections()
server.close()
