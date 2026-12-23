import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { test, type TestContext } from "node:test"
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent"
import { finishTogether, host, projectRoot } from "./host.js"

async function completed(h: Awaited<ReturnType<typeof host>>, input: { status: string; cursor?: string }) {
	const result = await h.call("supervise", input)
	assert.ok("state" in result && result.state === "done")
	return result
}

test("a fresh Pi parent can keep working, receive B before A, then reopen A", async t => {
	const hold = Promise.withResolvers<void>()
	const started = Promise.withResolvers<void>()
	const h = await host(t, async (body, messages) => {
		assert.ok(!body.tools.some(tool => ["delegate", "supervise"].includes(tool.function.name)))
		if (messages.includes("FOLLOW_UP")) {
			assert.match(messages, /ANSWER_A/)
			return "Updated assessment"
		}
		if (messages.includes("JOB_A")) {
			started.resolve()
			await hold.promise
			return "ANSWER_A"
		}
		return "ANSWER_B"
	})
	const receipt = await h.call("delegate", { tasks: [
		{ task: "JOB_A" }, { task: "JOB_B", name: "agent-1" },
	] })
	assert.deepEqual(receipt, { children: ["agent-2", "agent-1"] })
	await h.waitFor(() => h.notices().length === 1)
	assert.match(h.notices()[0].content, /ANSWER_B/)
	assert.match(h.notices()[0].content, /agent-2/)
	await started.promise
	const overview = await h.call("supervise", { status: "all" })
	assert.deepEqual(overview.children.map(c => c.state), ["running", "done"])
	hold.resolve()
	await h.waitFor(() => h.notices().length === 2)
	assert.match(h.notices()[1].content, /ANSWER_A/)
	const parentUsage = () => h.entries().filter(e => e.type === "usage" && e.kind === "subagent")
	assert.equal(parentUsage().length, 2)
	const before = h.requests.length
	await h.resume()
	assert.equal(h.requests.length, before)
	assert.equal(parentUsage().length, 2)
	const reply = await h.call("supervise", { to: "agent-2", message: "FOLLOW_UP" })
	assert.equal(reply.accepted, true)
	await h.waitFor(() => h.notices().length === 3)
	const latest = await completed(h, { status: "agent-2" })
	assert.equal(latest.answer, "Updated assessment")
	assert.ok(latest.previous)
	const earlier = await completed(h, { status: "agent-2", cursor: latest.previous })
	assert.equal(earlier.answer, "ANSWER_A")
	assert.equal(parentUsage().length, 3)
})

test("preflight is atomic and Codemode returns the same receipt and errors", async t => {
	const h = await host(t, () => "REVIEW")
	const batch = { tasks: [{ task: "FIRST", name: "one" }, { task: "SECOND", agent: "absent" }] }
	assert.match(await h.call("delegate", batch, true), /absent/)
	const missing = { tasks: [batch.tasks[0], { task: "SECOND", cwd: "../no-such-directory" }] }
	assert.match(await h.call("delegate", missing, true), /No children started.*Task 2 of 2.*cwd.*no-such-directory.*existing/)
	assert.match(await h.call("delegate", { tasks: [{ task: "invalid", name: "all" }] }, true), /all/)
	assert.deepEqual(await h.call("supervise", { status: "all" }), { children: [] })
	assert.equal(h.requests.filter(r => !JSON.stringify(r.messages).includes("PARENT_SESSION")).length, 0)
	const result = await h.call("codemode", { code: `
		try { await tools.supervise({status: "all", cancel: "one"}) }
		catch (e) { text("rejected: " + e.message) }
		text(await tools.delegate({tasks:[{name:"one",task:"FIRST"}]}))
	` })
	assert.match(result, /rejected:/)
	assert.match(result, /children[\s\S]*one/)
	await h.waitFor(() => h.notices().length === 1)
	assert.equal((await completed(h, { status: "one" })).answer, "REVIEW")
})

test("a question releases capacity, a reply resumes its task, cancellation closes the child", async t => {
	const hold = Promise.withResolvers<void>()
	const busy = Promise.withResolvers<void>()
	let running = 0
	const h = await host(t, async (_body, messages) => {
		if (messages.includes("ANSWER_TO_QUESTION")) return "Confirmed"
		if (messages.includes("ASK_ME")) {
			await busy.promise
			return ["ask_parent", { question: "Which branch?" }]
		}
		if (messages.includes("FIFTH")) return "Fifth got a slot"
		if (++running === 3) busy.resolve()
		await hold.promise
		return "finished"
	})
	await h.call("delegate", { tasks: [
		{ task: "ASK_ME", name: "ASK_ME" },
		...["hold1", "hold2", "hold3", "FIFTH"].map(task => ({ task, name: task })),
	] })
	await h.waitFor(() => h.notices().length === 2)
	const waiting = await h.call("supervise", { status: "ASK_ME" })
	assert.ok(waiting.state === "waiting")
	assert.equal(waiting.question, "Which branch?")
	assert.equal((await completed(h, { status: "FIFTH" })).answer, "Fifth got a slot")
	await h.call("supervise", { to: "ASK_ME", message: "ANSWER_TO_QUESTION" })
	await h.waitFor(() => h.notices().length === 3)
	const answer = await completed(h, { status: "ASK_ME" })
	assert.equal(answer.answer, "Confirmed")
	assert.equal(answer.previous, undefined)
	await h.call("supervise", { cancel: ["hold1", "missing"] }, true)
	assert.equal((await h.call("supervise", { status: "hold1" })).state, "running")
	const cancellation = await h.call("supervise", { cancel: ["hold1", "hold2"] })
	assert.deepEqual(cancellation.children.map(c => c.name), ["hold1", "hold2"])
	await h.waitFor(() => h.notices().length === 5)
	assert.match(await h.call("supervise", { to: "hold1", message: "Restart" }, true), /cancelled/)
	hold.resolve()
	await h.waitFor(() => h.notices().length === 6)
	assert.equal((await h.call("supervise", { status: "hold3" })).state, "done")
})

test("a trusted target gets fresh project instructions and its guarded tools work in Codemode", async t => {
	let turn = 0
	const h = await host(t, (body, messages) => {
		const tools = body.tools.map(t => t.function.name)
		assert.ok(tools.includes("codemode"))
		assert.ok(!tools.includes("write"))
		assert.match(messages, /TARGET_INSTRUCTIONS/)
		assert.match(messages, /PROFILE_INSTRUCTIONS/)
		if (++turn === 1) return ["codemode", { code: `
			text(await tools.read({path:"marker"}))
			try { await tools.write({path:"denied",content:"forbidden"}) }
			catch { text("write blocked") }
			try { await tools.delegate({tasks:[{task:"nested"}]}) }
			catch { text("nesting blocked") }
		` }]
		assert.match(messages, /TARGET_FILE/)
		assert.match(messages, /write blocked/)
		assert.match(messages, /nesting blocked/)
		return "Target verified"
	}, {
		configure({ cwd, root, trust }) {
			const target = path.join(root, "target")
			fs.mkdirSync(target)
			fs.writeFileSync(path.join(target, "AGENTS.md"), "TARGET_INSTRUCTIONS")
			fs.writeFileSync(path.join(target, "marker"), "TARGET_FILE")
			fs.writeFileSync(path.join(cwd, ".pi/agents/scout.md"),
				"---\ndescription: inspect a target\ntools: read, codemode\n---\nPROFILE_INSTRUCTIONS")
			trust.set(target, true)
		},
	})
	await h.call("delegate", { tasks: [{ task: "CHECK_TARGET", agent: "scout", name: "inspect", cwd: "../target" }] })
	await h.waitFor(() => h.notices().length === 1)
	assert.match(h.notices()[0].content, /Target verified/)
	assert.equal(fs.existsSync(path.join(h.root, "target", "denied")), false)
})

test("a queued cancellation never prompts and concurrent launches cannot reuse a name", async t => {
	const busy = Promise.withResolvers<void>()
	const release = Promise.withResolvers<void>()
	const started: string[] = []
	const h = await host(t, async (_body, messages) => {
		started.push(messages)
		if (started.length === 4) busy.resolve()
		await release.promise
		return "Completed"
	})
	await h.call("delegate", {
		tasks: [
			{ task: "JOB_A", name: "A" },
			...["B", "C", "D", "E"].map(name => ({ task: "JOB_" + name, name })),
		],
	})
	await busy.promise
	assert.equal((await h.call("supervise", { status: "E" })).state, "queued")
	await h.call("supervise", { to: "E", message: "never submit this" })
	assert.equal((await h.call("supervise", { cancel: "E" })).children[0].state, "cancelled")
	const concurrent = await h.call("codemode", { code: `
		const one = () => tools.delegate({tasks: [{task:"NEW",name:"F"}]})
		const results = await Promise.allSettled([one(), one()])
		text(results.map(r => r.status).sort().join(","))
	` })
	assert.match(concurrent, /fulfilled,rejected/)
	release.resolve()
	await h.waitFor(() => h.notices().length === 6)
	assert.equal(started.length, 5)
	assert.ok(started.every(s => !s.includes("JOB_E")))
})

test("rewinding before a continuation preserves the first review and forbids reopening advanced history", async t => {
	const h = await host(t, (_body, messages) => messages.includes("VERIFY_FIX") ? "Later review" : "Original review")
	await h.call("delegate", { tasks: [{ name: "audit", task: "FIRST_REVIEW" }] })
	await h.waitFor(() => h.notices().length === 1)
	const branch = h.session.sessionManager.appendCustomEntry("branch-point", {})
	await h.call("supervise", { to: "audit", message: "VERIFY_FIX" })
	await h.waitFor(() => h.notices().length === 2)
	assert.equal((await completed(h, { status: "audit" })).answer, "Later review")
	await h.session.navigateTree(branch)
	assert.equal((await completed(h, { status: "audit" })).answer, "Original review")
	assert.match(await h.call("supervise", { to: "audit", message: "again" }, true), /branch/)
	assert.equal(h.notices().length, 1)
	await h.resume()
	assert.equal((await completed(h, { status: "audit" })).answer, "Original review")
	assert.equal(h.notices().length, 1)
})

test("a source-only Pi package loads from project settings without a local build", async t => {
	const h = await host(t, () => "Package works", {
		manifest: true,
		configure({ root, cwd }) {
			const pkg = path.join(root, "pi-delegate")
			fs.cpSync(path.join(projectRoot, "src"), path.join(pkg, "src"), { recursive: true })
			fs.copyFileSync(path.join(projectRoot, "package.json"), path.join(pkg, "package.json"))
			fs.writeFileSync(path.join(cwd, ".pi/settings.json"), JSON.stringify({
				packages: [pkg],
				defaultTools: ["+codemode"],
				codemode: { mode: "on" },
			}))
		},
	})
	await h.call("delegate", { tasks: [{ task: "Smoke test" }] })
	await h.waitFor(() => h.notices().length === 1)
	assert.match(h.notices()[0].content, /Package works/)
})

test("a child failure leaves successful siblings and prior answers intact", async t => {
	const h = await host(t, (_body, messages) => messages.includes("EMPTY_RESPONSE") ? "  " : "Sibling finished")
	const { children } = await h.call("delegate", { tasks: [
		{ task: "EMPTY_RESPONSE" }, { task: "VERIFY_TESTS" },
	] })
	await h.waitFor(() => h.notices().length === 2)
	const bad = await h.call("supervise", { status: children[0] })
	assert.ok("state" in bad && bad.state === "failed")
	assert.ok(bad.reason)
	assert.match(await h.call("supervise", { to: children[0], message: "Again" }, true), /failed/)
	assert.equal((await completed(h, { status: children[1] })).answer, "Sibling finished")
})

test("a long answer continues after the inline text even after a later review and resume", async t => {
	const first = "界🪴".repeat(6000)
	const h = await host(t, (_body, messages) => messages.includes("SECOND_REVIEW") ? "Second" : first)
	await h.call("delegate", { tasks: [{ name: "long", task: "FIRST_REVIEW" }] })
	await h.waitFor(() => h.notices().length === 1)
	const notice = h.notices()[0].content
	const [shown, instruction] = notice.split("\nContinue via supervise ")
	const prefix = shown.slice(shown.indexOf("\n") + 1)
	assert.ok(prefix.length > 0 && first.startsWith(prefix))
	const request: { status: string; cursor: string } = JSON.parse(instruction)
	assert.equal(request.status, "long")
	assert.ok(request.cursor)
	await h.call("supervise", { to: "long", message: "SECOND_REVIEW" })
	await h.waitFor(() => h.notices().length === 2)
	await h.resume()
	const page = await completed(h, request)
	assert.ok(page.next)
	const rest = await completed(h, { status: "long", cursor: page.next })
	assert.equal(prefix + page.answer + rest.answer, first)
})

async function together(t: TestContext, answers: readonly [string, string]) {
	let parent: ExtensionAPI | undefined
	const release = Promise.withResolvers<void>()
	const h = await host(t, async (_, messages) => {
		await release.promise
		return messages.includes("REVIEW_A") ? answers[0] : answers[1]
	}, { factories: [pi => { parent = pi }] })
	await h.call("delegate", { tasks: [{ name: "a", task: "REVIEW_A" }, { name: "b", task: "REVIEW_B" }] })
	assert.ok(parent)
	await finishTogether(h, parent, release, 2)
	assert.equal(h.notices().length, 2)
	return h
}

test("two critiques that fit together arrive in full even when one exceeds half the budget", async t => {
	const answers = ["A".repeat(12638), "B".repeat(1221)] as const
	const h = await together(t, answers)
	for (const answer of answers) assert.ok(h.notices().some(n => n.content.endsWith(answer)))
})

test("a shared preview borrows unused bytes and continues at the first unseen character", async t => {
	const answers = ["🪴".repeat(4400), "B".repeat(1221)] as const
	const h = await together(t, answers)
	const notice = h.notices().find(n => n.content.startsWith('Child "a"'))
	assert.ok(notice)
	const [, shown, instruction] = notice.content.split("\n")
	assert.equal(Buffer.byteLength(shown), 15160) // 16384 - 1221, rounded down to a whole glyph
	const request: { status: string; cursor: string } = JSON.parse(instruction.slice("Continue via supervise ".length))
	const rest = await completed(h, request)
	assert.equal(shown + rest.answer, answers[0])
	assert.ok(h.notices().some(n => n.content.endsWith(answers[1])))
})
