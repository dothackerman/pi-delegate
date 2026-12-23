import assert from "node:assert/strict"
import { test, type TestContext } from "node:test"
import { host } from "./host.js"

// Hold the first response until the parent has sent its steering instructions.
async function askAfterSteering(t: TestContext) {
	const started = Promise.withResolvers<void>()
	const release = Promise.withResolvers<void>()
	const turns: string[] = []
	const h = await host(t, async (_body, messages) => {
		turns.push(messages)
		if (turns.length > 1) return "Reviewed"
		started.resolve()
		await release.promise
		return ["ask_parent", { question: "Which branch?" }]
	})
	t.after(() => release.resolve())
	await h.call("delegate", { tasks: [{ name: "review", task: "Review the docs" }] })
	await started.promise
	for (const message of ["Include screenshots", "Check mobile too"]) {
		const receipt = await h.call("supervise", { to: "review", message })
		assert.deepEqual(receipt, { to: "review", accepted: true })
	}
	release.resolve()
	await h.waitFor(() => h.notices().length === 1)
	assert.match(h.notices()[0].content, /Clarification requested\. Which branch\?/)
	assert.equal(turns.length, 1)
	assert.deepEqual(await h.call("supervise", { status: "review" }), {
		name: "review", state: "waiting", question: "Which branch?",
	})
	return { h, turns }
}

test("earlier steering survives a blocking question and reaches the child once with the later reply", async t => {
	const { h, turns } = await askAfterSteering(t)
	await h.call("supervise", { to: "review", message: "Use develop" })
	await h.waitFor(() => h.notices().length === 2)
	assert.match(h.notices()[1].content, /Reviewed/)
	assert.equal(turns.length, 2)
	assert.deepEqual(turns[1].match(/Include screenshots|Check mobile too|Use develop/g),
		["Include screenshots", "Check mobile too", "Use develop"])
})

test("cancelling a clarification with earlier steering never restarts the child", async t => {
	const { h, turns } = await askAfterSteering(t)
	await h.call("supervise", { cancel: "review" })
	await h.waitFor(() => h.notices().length === 2)
	assert.match(h.notices()[1].content, /cancelled/)
	assert.match(await h.call("supervise", { to: "review", message: "Use develop" }, true), /cancelled/)
	assert.equal(turns.length, 1)
})
