import {
	SessionManager as S,
	createAgentSession,
} from "@earendil-works/pi-coding-agent"
import assert from "node:assert/strict"
import fs from "node:fs"
import { readLaunches } from "./transcript.js"

interface ProviderRequest {
	messages: { content: unknown }[]
	tools: { function: { name: string } }[]
}

const root = process.env.ROOT
assert(root, "Set ROOT to the fixture directory")
const cwd = root + "/P",
	p = S.continueRecent(cwd),
	entries = p.getBranch()
const req = (id: string): ProviderRequest => JSON.parse(fs.readFileSync(root + "/" + id + ".json", "utf8"))
const launch = readLaunches(entries)
assert.equal(launch.length, 2)
assert.equal(entries.filter((e) => e.type === "custom_message" && e.customType === "results").length, 1)
const parentFile = p.getSessionFile()
assert(parentFile)
assert.match(
	JSON.stringify(req("P4").messages.at(-1)),
	/A revised, B cancelled/,
)
for (const d of launch) {
	const c = S.open(d.file)
	const header = c.getHeader()
	assert(header)
	assert.equal(header.parentSession, parentFile)
	assert.equal(c.getSessionId(), d.child)
	assert.equal(header.cwd, root + "/" + d.id)
	const child = c.getEntries().filter((e) => e.type === "custom").find((e) => e.customType === "child")
	assert.deepEqual(child?.data, { id: d.id, parentId: p.getSessionId() })
	assert(
		entries.some((e) => e.type === "message" && e.message.role === "assistant"
			&& e.message.content.some((block) => block.type === "toolCall" && block.id === d.call)),
	)
	const body = req(d.id + "2")
	assert(!body.tools.some((t) => t.function.name === "delegate"))
	assert(!JSON.stringify(body.messages).includes("PARENT_ONLY"))
	const messages = c.buildSessionContext().messages
	const end = entries.find((e) => e.type === "custom" && e.customType === "end"
		&& e.data && typeof e.data === "object" && "id" in e.data && e.data.id === d.id)
	assert(end?.type === "custom" && end.data && typeof end.data === "object" && "outcome" in end.data)
	const outcome = end.data.outcome
	const sum = messages.reduce((a, m) => a + ("usage" in m ? m.usage?.totalTokens ?? 0 : 0), 0)
	assert.equal(
		sum,
		entries
			.filter((e) => e.type === "usage")
			.filter((e) => e.note === d.id)
			.reduce((a, e) => a + e.usage.totalTokens, 0),
	)
	const lastMessage = messages.at(-1)
	assert(lastMessage?.role === "assistant")
	const content = body.messages.at(-1)?.content
	if (d.id === "A") {
		assert.equal(body.messages.at(-2)?.content, "A\n")
		assert(Array.isArray(content))
		const firstBlock: unknown = content[0]
		assert(firstBlock && typeof firstBlock === "object" && "text" in firstBlock)
		assert.equal(firstBlock.text, "REVISED_SCOPE")
		assert.equal(outcome, "settled")
		assert.equal(lastMessage.stopReason, "stop")
		assert.equal(sum, 24)
	} else {
		assert(typeof content === "string")
		assert.match(content, /tools.delegate does not exist[\s\S]*\nB\n/)
		assert.equal(outcome, "cancelled")
		assert.equal(lastMessage.stopReason, "aborted")
		assert.equal(sum, 12)
	}
	console.log("verified", d.id, outcome, sum)
}
const { session } = await createAgentSession({ cwd, sessionManager: p })
assert.equal(session.getSessionStats().tokens.total, 84)
console.log("verified resumed parent", session.getSessionStats().tokens)
session.dispose()
