import {
	SessionManager as S,
	createAgentSession,
} from "@earendil-works/pi-coding-agent"
import assert from "node:assert/strict"
import fs from "node:fs"
const root = process.env.ROOT,
	cwd = root + "/P",
	p = S.continueRecent(cwd),
	entries = p.getBranch()
const req = (id) => JSON.parse(fs.readFileSync(root + "/" + id + ".json"))
const launch = entries.filter((e) => e.customType === "launch")
assert.equal(launch.length, 2)
assert.equal(entries.filter((e) => e.customType === "results").length, 1)
assert.match(
	JSON.stringify(req("P4").messages.at(-1)),
	/A revised, B cancelled/,
)
for (const { data: d } of launch) {
	const c = S.open(d.file)
	assert.equal(c.getHeader().parentSession, p.getSessionFile())
	assert.equal(c.getSessionId(), d.child)
	assert.equal(c.getHeader().cwd, root + "/" + d.id)
	assert.equal(
		c.getEntries().find((e) => e.customType === "child").data.parentId,
		p.getSessionId(),
	)
	assert(
		entries.some((e) => e.message?.content?.some?.((k) => k.id === d.call)),
	)
	const body = req(d.id + "2")
	assert(!body.tools.some((t) => t.function.name === "delegate"))
	assert(!JSON.stringify(body.messages).includes("PARENT_ONLY"))
	const messages = c.buildSessionContext().messages
	const outcome = entries.find(
		(e) => e.customType === "end" && e.data.id === d.id,
	).data.outcome
	const sum = messages.reduce((a, m) => a + (m.usage?.totalTokens || 0), 0)
	assert.equal(
		sum,
		entries
			.filter((e) => e.type === "usage" && e.note === d.id)
			.reduce((a, e) => a + e.usage.totalTokens, 0),
	)
	if (d.id === "A") {
		assert.equal(body.messages.at(-2).content, "A\n")
		assert.equal(body.messages.at(-1).content[0].text, "REVISED_SCOPE")
		assert.equal(outcome, "settled")
		assert.equal(messages.at(-1).stopReason, "stop")
		assert.equal(sum, 24)
	} else {
		assert.match(
			body.messages.at(-1).content,
			/tools.delegate does not exist[\s\S]*\nB\n/,
		)
		assert.equal(outcome, "cancelled")
		assert.equal(messages.at(-1).stopReason, "aborted")
		assert.equal(sum, 12)
	}
	console.log("verified", d.id, outcome, sum)
}
const { session } = await createAgentSession({ cwd, sessionManager: p })
assert.equal(session.getSessionStats().tokens.total, 84)
console.log("verified resumed parent", session.getSessionStats().tokens)
session.dispose()
