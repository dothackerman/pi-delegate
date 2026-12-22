import {
	createAgentSession,
	DefaultResourceLoader,
	SessionManager as S,
	createCodemodeExtension,
	SettingsManager,
} from "@earendil-works/pi-coding-agent"
import http from "node:http"
import fs from "node:fs"
import assert from "node:assert/strict"
const root = process.env.ROOT,
	home = root + "/home",
	workers = {},
	gates = {},
	counts = { P: 0, A: 0, B: 0 }
const ready = Promise.withResolvers(),
	finished = Promise.withResolvers()
const server = http.createServer(async (req, res) => {
	let data = ""
	for await (const c of req) data += c
	const body = JSON.parse(data),
		msgs = JSON.stringify(body.messages),
		id = msgs.includes("PARENT_ONLY")
			? "P"
			: msgs.includes("JOB_A")
				? "A"
				: "B",
		n = ++counts[id]

	fs.writeFileSync(root + "/" + id + n + ".json", data)
	res.writeHead(200, { "Content-Type": "text/event-stream" })
	function chunk(delta, finish_reason = null, usage) {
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
	function done(name, args = {}) {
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
await new Promise((r) => server.listen(0, "127.0.0.1", r))
fs.writeFileSync(
	home + "/models.json",
	JSON.stringify({
		providers: {
			lab: {
				baseUrl: "http://127.0.0.1:" + server.address().port + "/v1",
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
async function make(id, parent) {
	const cwd = root + "/" + id,
		sm = S.create(
			cwd,
			parent ? home + "/delegations/" + parent.getSessionId() : undefined,
			parent ? { parentSession: parent.getSessionFile() } : undefined,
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
		if (["agent_end", "agent_settled", "tool_execution_start"].includes(e.type))
			console.log(id, e.type, e.aborted ?? e.toolName ?? "")
		if (e.type === "message_end" && e.message.isError)
			console.log(e.message.content)
		if (e.type === "message_end" && e.message.errorMessage)
			console.log(id, e.message.errorMessage)
		if (e.type === "agent_settled" && parent)
			workers[id].outcome = e.aborted ? "cancelled" : "settled"
	})
	return { s, sm }
}
const reply = (text) => ({ content: [{ type: "text", text }], details: {} })
function ext(pi) {
	for (const name of ["delegate", "control"])
		pi.registerTool({
			name,
			label: name,
			description: name,
			parameters: { type: "object", properties: {} },
			async execute(call, args, signal, update, ctx) {
				if (name === "delegate") {
					await Promise.all(
						["A", "B"].map(async (id) => {
							const w = (workers[id] = await make(id, ctx.sessionManager))
							pi.appendEntry("launch", {
								id,
								call,
								file: w.sm.getSessionFile(),
								child: w.sm.getSessionId(),
							})
							w.run = w.s.prompt("JOB_" + id)
						}),
					)
					Promise.all(Object.values(workers).map((w) => w.run))
						.then(notify)
						.catch(finished.reject)
					return reply("launched A and B")
				}
				await ready.promise
				assert(workers.A.s.isStreaming && workers.B.s.isStreaming)
				if (process.argv[2] === "crash") process.exit(73)
				const ack = await workers.A.s.steer("REVISED_SCOPE")
				assert.equal(ack, "queued")
				await workers.B.s.abort()
				gates.A()
				return reply("steered A cancelled B")
			},
		})

	function notify() {
		for (const [id, w] of Object.entries(workers)) {
			const msgs = w.sm
				.getEntries()
				.filter((e) => e.message?.role === "assistant")
				.map((e) => e.message)
			for (const m of msgs)
				pi.appendUsage({
					kind: "subagent",
					provider: m.provider,
					model: m.model,
					usage: m.usage,
					note: id,
				})
			pi.appendEntry("end", { id, outcome: w.outcome })
		}
		pi.sendMessage(
			{
				customType: "results",
				content:
					workers.A.s.getLastAssistantText() + ", B " + workers.B.outcome,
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
for (const w of [p, ...Object.values(workers)]) w.s.dispose()
server.closeAllConnections()
server.close()
