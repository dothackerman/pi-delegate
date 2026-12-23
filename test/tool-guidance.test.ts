import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { test } from "node:test"
import { host } from "./host.js"

test("the advertised catalog and Pi's Codemode hint survive reactivation and resume", async t => {
	const h = await host(t, () => assert.fail("Unexpected launch"), {
		configure({ cwd }) {
			const profiles = path.join(cwd, ".pi/agents")
			fs.writeFileSync(path.join(profiles, "reader.md"), "---\ndescription: inspect release notes\n---\nPRIVATE_BODY")
			fs.writeFileSync(path.join(profiles, "internal.md"), "---\nadvertise: false\n---\nHidden")
		},
	})
	async function check() {
		const first = h.requests.length
		const details = await h.call("codemode", { code: 'text(await describeTool("delegate"))' })
		const request = h.requests[first]
		const tools = request.tools.filter(t => t.function.name === "delegate")
		assert.equal(tools.length, 1)
		const { description } = tools[0].function
		assert.match(description, /tools\.delegate\(args\).*\{ children \}/)
		for (const view of [description, details]) {
			assert.match(view, /reader \(inspect release notes\)/)
			assert.doesNotMatch(view, /internal|PRIVATE_BODY/)
		}
		const prompt = request.messages.filter(m => m.role === "system")
		assert.doesNotMatch(JSON.stringify(prompt), /inspect release notes|PRIVATE_BODY/)
	}
	await check()
	for (const name of ["codemode", "delegate"]) {
		const before = h.session.getActiveToolNames()
		h.session.setActiveToolsByName(before.filter(t => t !== name))
		h.session.setActiveToolsByName(before)
		assert.equal(h.session.getActiveToolNames().at(-1), name)
		await check()
	}
	await h.resume()
	await check()
})

test("direct calls and Codemode explain invalid cancellation inputs without acting", async t => {
	const h = await host(t, () => ["ask_parent", { question: "Which branch?" }])
	await h.call("delegate", { tasks: [{ task: "Review the changes", name: "check" }] })
	await h.waitFor(() => h.notices().length === 1)
	const invalid: [cancel: unknown, correction: RegExp][] = [
		[[], /\/cancel.*at least one child name/],
		[["check", "check"], /\/cancel.*duplicate/],
		[["check", " "], /\/cancel\/1.*nonblank/],
		[[123], /\/cancel\/0.*string/],
		[true, /\/cancel.*name or a list/],
	]
	for (const [cancel, correction] of invalid) {
		const direct = await h.call("supervise", { cancel }, true)
		assert.match(direct, correction)
		const code = "await tools.supervise(" + JSON.stringify({ cancel }) + ")"
		assert.match(await h.call("codemode", { code }, true), correction)
	}
	assert.equal((await h.call("supervise", { status: "check" })).state, "waiting")
	assert.equal(h.notices().length, 1)
})

test("registration with a project profile respects Pi's saved tool removals", async t => {
	const h = await host(t, () => assert.fail("Unexpected launch"), {
		configure({ cwd }) {
			fs.writeFileSync(path.join(cwd, ".pi/agents/reader.md"), "Read carefully.")
		},
	})
	await h.session.prompt("PARENT_SESSION initialize")
	const active = h.session.getActiveToolNames()
	assert.ok(active.includes("supervise"))
	h.session.setActiveToolsByName(active.filter(name => name !== "supervise"))
	await h.session.prompt("PARENT_SESSION remember tools")
	await h.resume()
	assert.ok(!h.session.getActiveToolNames().includes("supervise"))
})
