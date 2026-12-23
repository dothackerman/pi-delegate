import assert from "node:assert/strict"
import fs from "node:fs"
import http from "node:http"
import {
	createAgentSession,
	DefaultResourceLoader,
	SessionManager,
	type AgentSession,
	type CustomMessageEntryDraft,
	type ExtensionAPI,
} from "@earendil-works/pi-coding-agent"
import { Type } from "typebox"
import type { WorkerId } from "./transcript.js"

const scenario = process.argv[2]
assert(["idle", "combined", "split", "naive"].includes(scenario))
const home = process.env.HOME + "/delivery-" + scenario
assert.equal(process.env.PI_CODING_AGENT_DIR, home)
const cwd = home + "/repo"
fs.mkdirSync(cwd)

// The driver releases each response explicitly. No sleep determines which result wins.
function gate() {
	const entered = Promise.withResolvers<void>()
	const release = Promise.withResolvers<void>()
	return {
		ready: entered.promise,
		release: release.resolve,
		wait() {
			entered.resolve()
			return release.promise
		},
	}
}
const children = { A: gate(), B: gate() }
const tool = gate()
const requests: unknown[] = []
const server = http.createServer(async (req, res) => {
	let data = ""
	for await (const chunk of req) data += chunk
	const { messages }: { messages: unknown } = JSON.parse(data)
	const id = JSON.stringify(messages).match(/JOB_([ABP])/)?.[1]
	assert(id === "A" || id === "B" || id === "P")
	const block = id === "P" && !requests.length && scenario !== "idle"
	if (id === "P") {
		requests.push(messages)
		assert(requests.length <= 3, "Unexpected extra parent request")
	}

	res.writeHead(200, { "Content-Type": "text/event-stream" })
	function send(delta: Record<string, unknown>, finish_reason: "tool_calls" | "stop" | null = null) {
		const body = {
			id: "chatcmpl-" + id,
			object: "chat.completion.chunk",
			created: 123,
			model: "fixture",
			choices: [{ index: 0, delta, finish_reason }],
		}
		res.write("data: " + JSON.stringify(body) + "\n\n")
	}
	send({ role: "assistant", content: "" })
	if (id !== "P") await children[id].wait()
	if (block) {
		send({
			tool_calls: [
				{
					index: 0,
					id: "call_block",
					type: "function",
					function: { name: "blocking_tool", arguments: "{}" },
				},
			],
		})
	} else {
		send({ content: id === "P" ? "ack" : "RESULT_" + id })
	}
	send({}, block ? "tool_calls" : "stop")
	res.end("data: [DONE]\n\n")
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

let notify: (child: WorkerId, content: string) => void
function fixture(pi: ExtensionAPI) {
	const pending: CustomMessageEntryDraft[] = []
	notify = (child, content) => {
		const notice = {
			customType: "task_result",
			content,
			display: true,
			details: { child },
		}
		if (parent.isIdle || scenario === "naive") {
			pi.sendMessage(notice, { triggerTurn: true, deliverAs: "steer" })
		} else {
			pending.push({ type: "custom_message", ...notice })
		}
	}
	pi.on("turn_end", (event) => {
		if (!pending.length) return
		return { entries: [...event.entries, ...pending.splice(0)], continue: true }
	})
	pi.registerTool({
		name: "blocking_tool",
		label: "Wait",
		description: "Wait for the fixture to release the parent tool",
		parameters: Type.Object({}),
		async execute(_id, _args, signal) {
			await tool.wait()
			assert(!signal?.aborted, "Delivery interrupted the parent tool")
			return { content: [{ type: "text", text: "TOOL_DONE" }], details: {} }
		},
	})
}

async function create(parentSession?: string) {
	const sessionManager = parentSession
		? SessionManager.create(cwd, home + "/children", { parentSession })
		: SessionManager.create(cwd)
	const resourceLoader = new DefaultResourceLoader({
		cwd,
		agentDir: home,
		noExtensions: true,
		extensionFactories: parentSession ? [] : [fixture],
	})
	await resourceLoader.reload()
	const { session } = await createAgentSession({
		cwd,
		sessionManager,
		resourceLoader,
		tools: parentSession ? [] : ["blocking_tool"],
	})
	await session.bindExtensions({})
	return session
}

async function runChild(session: AgentSession, id: WorkerId) {
	await session.prompt("JOB_" + id)
	const result = session.getLastAssistantText()
	assert(result === "RESULT_" + id)
	notify(id, result)
}

// Check what the provider received, including earlier results still in context.
function results(messages: unknown) {
	return JSON.stringify(messages).match(/RESULT_[AB]/g) ?? []
}

const parent = await create()
assert.equal(parent.steeringMode, "one-at-a-time")
const work = parent.prompt("JOB_P")
if (scenario === "idle") await work
else await tool.ready

const file = parent.sessionManager.getSessionFile()
assert(file)
const a = await create(file)
const b = await create(file)
const runA = runChild(a, "A")
const runB = runChild(b, "B")
await Promise.all([children.A.ready, children.B.ready])
children.B.release()
await runB

if (scenario === "idle" || scenario === "split") {
	if (scenario === "split") tool.release()
	await work
	await parent.waitForIdle()
	assert.equal(requests.length, 2)
	assert.deepEqual(results(requests[1]), ["RESULT_B"])
	assert(!a.isIdle, "The first result must reach the parent while A is still running")
}

children.A.release()
await runA
if (scenario === "combined" || scenario === "naive") {
	assert.equal(requests.length, 1, "The parent must finish its tool before responding")
	tool.release()
}
await work
await parent.waitForIdle()

const first = ["RESULT_B"]
const both = ["RESULT_B", "RESULT_A"]
assert.deepEqual(
	requests.map(results),
	scenario === "combined" ? [[], both] : [[], first, both],
)
if (scenario !== "idle") {
	const turn = JSON.stringify(requests[1])
	assert.match(turn, /TOOL_DONE.*RESULT_B/)
}
const saved = SessionManager.open(file)
	.getEntries()
	.filter((entry) => entry.type === "custom_message")
	.filter((entry) => entry.customType === "task_result")
assert.deepEqual(
	saved.map((entry) => {
		const { details } = entry
		assert(details && typeof details === "object" && "child" in details)
		return [details.child, entry.content]
	}),
	[
		["B", "RESULT_B"],
		["A", "RESULT_A"],
	],
)
assert.notEqual(saved[0].id, saved[1].id)
console.log(
	"delivery",
	scenario,
	requests.length,
	"parent requests, separate entries for B and A",
)
for (const session of [parent, a, b]) session.dispose()
server.closeAllConnections()
server.close()
