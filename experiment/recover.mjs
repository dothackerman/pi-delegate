import { SessionManager } from "@earendil-works/pi-coding-agent"
import assert from "node:assert/strict"
import fs from "node:fs"

const cwd = process.env.ROOT + "/P"
for (const pass of [1, 2]) {
	const p = SessionManager.continueRecent(cwd)
	const entries = p.getEntries()
	const launches = entries.filter((e) => e.customType === "launch")
	assert.equal(launches.length, 2)
	assert(!entries.some((e) => ["end", "results"].includes(e.customType)))
	const before = entries.filter((e) => e.type === "usage")
	assert.equal(before.length, pass - 1)
	for (const { data } of launches) {
		assert(fs.existsSync(data.file))
		const c = SessionManager.open(data.file)
		assert.equal(c.getSessionId(), data.child)
		assert.equal(c.getHeader().parentSession, p.getSessionFile())
		assert(c.getEntries().some((e) => e.message?.role === "user"))
		repair(p, c)
	}
	const usage = SessionManager.open(p.getSessionFile())
		.getEntries()
		.filter((e) => e.type === "usage")
	assert.equal(usage.length, 1)
	assert.equal(usage[0].usage.totalTokens, 12)
	console.log("recovery pass", pass, "preserved 12 child tokens")
}

// The scripted endpoint emits only assistant usage. There is a single parent writer.
function repair(parent, child) {
	const seen = new Set(
		parent
			.getEntries()
			.filter((e) => e.type === "usage")
			.map((e) => e.note),
	)
	for (const entry of child.getEntries()) {
		const m = entry.message
		if (m?.role !== "assistant") continue
		const key = "pi-delegate/" + child.getSessionId() + "/" + entry.id
		if (seen.has(key)) continue
		parent.appendUsage("subagent", m.provider, m.model, m.usage, key)
		seen.add(key)
	}
}
