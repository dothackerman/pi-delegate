import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { test } from "node:test"
import { host } from "./host.mjs"

function display(mode = "tui") {
	const theme = { fg: (_tone, text) => text, bold: text => text }
	let widget
	const frames = []
	const lines = (width = 120) => widget?.render(width) ?? []
	const terminal = { rows: 36 }
	const requestRender = () => frames.push(lines())
	const uiContext = {
		theme,
		setWidget(key, factory, opts) {
			assert.equal(key, "pi-delegate:children")
			if (factory) assert.equal(opts.placement, "aboveEditor")
			widget?.dispose()
			widget = factory?.({ terminal, requestRender }, theme)
			requestRender()
		},
	}
	return { bindings: { mode, uiContext }, lines, frames, terminal, detach() { widget.dispose() } }
}

test("only visible children occupy the live widget, repainting is read-only", async t => {
	const screen = display()
	const release = Promise.withResolvers()
	const started = Promise.withResolvers()
	const h = await host(t, async (_, messages) => {
		if (messages.includes("TASK_A")) {
			started.resolve()
			await release.promise
			return "Reviewed"
		}
		if (messages.includes("REPLY")) return "Updated"
		return ["ask_parent", { question: "Which version?" }]
	}, {
		bindings: screen.bindings,
		configure({ root, cwd, trust }) {
			const target = path.join(root, "docs-fix")
			fs.mkdirSync(target)
			trust.set(target, true)
			fs.writeFileSync(path.join(cwd, ".pi/agents/reviewer.md"), "Review the requested file.")
		},
	})
	t.after(() => release.resolve())
	const receipt = await h.call("delegate", { tasks: [
		{ name: "hierarchy", agent: "reviewer", task: "TASK_A" },
		{ name: "motion", task: "TASK_B", cwd: "../docs-fix" },
	] })
	assert.deepEqual(receipt, { children: ["hierarchy", "motion"] })
	await started.promise
	await h.waitFor(() => h.notices().length === 1)
	assert.ok(screen.frames.some(([title]) => title?.includes("2 queued")))
	const [header, a, b] = screen.lines()
	assert.equal(header, "Agents · 1 running · 1 waiting")
	assert.match(a, /hierarchy\s+reviewer\s+running\s+lab\/fixture\s+off/)
	assert.doesNotMatch(a, /project|docs-fix/)
	assert.match(b, /motion.*waiting on parent.*% used\s+\$0.00\s+\.\.\/docs-fix$/)
	const before = [h.entries().length, h.requests.length]
	for (const width of [144, 52, 12, 119]) assert.equal(screen.lines(width).length, 3)
	assert.deepEqual([h.entries().length, h.requests.length], before)
	await h.call("supervise", { to: "motion", message: "REPLY" })
	await h.waitFor(() => h.notices().length === 2)
	assert.equal(screen.lines()[0], "Agents · 1 running")
	assert.doesNotMatch(screen.lines().join(" "), /motion|reviewer\.md|docs-fix/)
	release.resolve()
	await h.waitFor(() => h.notices().length === 3)
	assert.deepEqual(screen.lines(), [])
	assert.equal(screen.frames.at(-1).length, 0)
	assert.doesNotMatch(JSON.stringify([h.entries(), h.requests]), /% used|pi-delegate:children|ctx \?/)
})

test("moving before the launch hides the widget and returning restores the active child", async t => {
	const screen = display()
	const h = await host(t, () => ["ask_parent", { question: "Which project?" }], screen)
	const point = h.session.sessionManager.appendCustomEntry("prior", {})
	await h.call("delegate", { tasks: [{ task: "TASK" }] })
	await h.waitFor(() => h.notices().length === 1)
	const leaf = h.session.sessionManager.getLeafId()
	assert.match(screen.lines()[1], /agent-1.*waiting on parent/)
	await h.session.navigateTree(point)
	assert.deepEqual(screen.lines(), [])
	await h.session.navigateTree(leaf)
	assert.match(screen.lines()[1], /agent-1.*waiting on parent/)
	screen.detach()
	assert.deepEqual(screen.lines(), [])
	await h.call("supervise", { cancel: "agent-1" })
	await h.waitFor(() => h.notices().length === 2)
	assert.match(h.notices()[1].content, /cancelled/)
	assert.deepEqual(screen.lines(), [])
})

test("RPC with a UI never receives terminal widgets", async t => {
	const screen = display("rpc")
	const h = await host(t, () => "OK", screen)
	await h.call("delegate", { tasks: [{ task: "TASK" }] })
	await h.waitFor(() => h.notices().length === 1)
	assert.deepEqual(screen.frames, [])
})

test("small terminals keep the full count and give space back as each child finishes", async t => {
	const screen = display()
	screen.terminal.rows = 9
	const h = await host(t, () => ["ask_parent", { question: "What target?" }], screen)
	await h.call("delegate", { tasks: ["one", "two", "three"].map(name => ({ name, task: "ASK" })) })
	await h.waitFor(() => h.notices().length === 3)
	assert.equal(screen.lines().length, 3)
	assert.equal(screen.lines()[0], "Agents · 3 waiting")
	assert.equal(screen.lines().at(-1), "… 2 more")
	screen.terminal.rows = 36
	assert.equal(screen.lines().length, 4)
	await h.call("supervise", { cancel: ["one", "two", "three"] })
	await h.waitFor(() => h.notices().length === 6)
	assert.deepEqual(screen.lines(), [])
})
