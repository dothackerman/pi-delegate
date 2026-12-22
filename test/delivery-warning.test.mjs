import assert from "node:assert/strict"
import { test } from "node:test"
import { finishTogether, host } from "./host.mjs"

test("a dropped notice stays attached to its task across resume and continuation", async t => {
	let parent
	const release = Promise.withResolvers()
	const h = await host(t, async (_, messages) => {
		await release.promise
		return messages.includes("FOLLOW_UP") ? "Rechecked" : "Original review"
	}, { factories: [pi => { parent = pi }] })
	await h.call("delegate", { tasks: [
		{ name: "motion", task: "Review motion" },
		{ name: "layout", task: "Review layout" },
	] })

	// Both children finish during one parent turn. A later extension drops only the motion notice.
	parent.on("turn_end", event => ({
		entries: event.entries.filter(entry => !entry.content?.startsWith('Child "motion"')),
	}))
	await finishTogether(h, parent, release, 2)
	assert.equal(h.notices().length, 1)
	assert.match(h.notices()[0].content, /layout/)
	const missed = await h.call("supervise", { status: "motion" })
	assert.match(missed.warning, /could not be verified/)
	assert.equal(missed.answer, "Original review")

	const count = h.requests.length
	await h.resume()
	assert.equal(h.requests.length, count)
	assert.deepEqual(await h.call("supervise", { status: "motion" }), missed)
	assert.equal((await h.call("supervise", { status: "layout" })).warning, undefined)
	assert.equal(h.notices().length, 1)
	assert.equal(h.entries().filter(e => e.customType === "pi-delegate/v1" && e.data.kind === "end").length, 2)
	await h.call("supervise", { to: "motion", message: "FOLLOW_UP" })
	await h.waitFor(() => h.notices().length === 2)
	await h.resume()
	const latest = await h.call("supervise", { status: "motion" })
	assert.equal(latest.answer, "Rechecked")
	assert.equal(latest.warning, undefined)
	assert.deepEqual(await h.call("supervise", { status: "motion", cursor: latest.previous }), missed)
})
