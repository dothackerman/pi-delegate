import { SessionManager } from "@earendil-works/pi-coding-agent"
import assert from "node:assert/strict"
import fs from "node:fs"
import { readLaunches } from "./transcript.js"

const root = process.env.ROOT
assert(root, "Set ROOT to the fixture directory")
const cwd = root + "/P"
for (const pass of [1, 2]) {
	const p = SessionManager.continueRecent(cwd)
	const file = p.getSessionFile()
	assert(file)
	const entries = p.getEntries()
	const launches = readLaunches(entries)
	assert.equal(launches.length, 2)
	assert(!entries.some((e) => (e.type === "custom" && e.customType === "end")
		|| (e.type === "custom_message" && e.customType === "results")))
	const before = entries.filter((e) => e.type === "usage")
	assert.equal(before.length, pass - 1)
	for (const data of launches) {
		assert(fs.existsSync(data.file))
		const c = SessionManager.open(data.file)
		assert.equal(c.getSessionId(), data.child)
		assert.equal(c.getHeader()?.parentSession, file)
		assert(c.getEntries().some((e) => e.type === "message" && e.message.role === "user"))
		repair(p, c)
	}
	const usage = SessionManager.open(file)
		.getEntries()
		.filter((e) => e.type === "usage")
	assert.equal(usage.length, 1)
	assert.equal(usage[0].usage.totalTokens, 12)
	console.log("recovery pass", pass, "preserved 12 child tokens")
}

// The scripted endpoint emits only assistant usage. There is a single parent writer.
function repair(parent: SessionManager, child: SessionManager) {
	const seen = new Set(
		parent
			.getEntries()
			.filter((e) => e.type === "usage")
			.map((e) => e.note),
	)
	for (const entry of child.getEntries()) {
		if (entry.type !== "message" || entry.message.role !== "assistant") continue
		const m = entry.message
		const key = "pi-delegate/" + child.getSessionId() + "/" + entry.id
		if (seen.has(key)) continue
		parent.appendUsage("subagent", m.provider, m.model, m.usage, key)
		seen.add(key)
	}
}
