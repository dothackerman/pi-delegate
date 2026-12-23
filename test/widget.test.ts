import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { test } from "node:test"
import { initTheme, type AgentSession, type ExtensionUIContext } from "@earendil-works/pi-coding-agent"
import { ProcessTerminal, stripTerminalSequences, TuiMainScreen } from "@earendil-works/pi-tui"
import { host } from "./host.js"

type WidgetFactory = NonNullable<Parameters<ExtensionUIContext["setWidget"]>[1]>
initTheme("dark")

function display(mode: "tui" | "rpc" = "tui") {
	let widget: ReturnType<WidgetFactory> | undefined
	const frames: (readonly string[])[] = []
	const lines = (width = 120) => widget?.render(width).map(stripTerminalSequences) ?? []
	const terminal = { rows: 36 }
	const tui = new class extends TuiMainScreen {
		override requestRender() { frames.push(lines()) }
	}(new class extends ProcessTerminal {
		override get rows() { return terminal.rows }
	}())
	return {
		bindings(session: AgentSession) {
			const defaults = session.extensionRunner.getUIContext()
			const uiContext: ExtensionUIContext = {
				...defaults,
				setWidget(key: string, factory: WidgetFactory | string[] | undefined, opts?: Parameters<ExtensionUIContext["setWidget"]>[2]) {
					assert.equal(key, "pi-delegate:children")
					assert.ok(factory === undefined || typeof factory === "function")
					if (factory) assert.equal(opts?.placement, "aboveEditor")
					widget?.dispose?.()
					widget = factory?.(tui, defaults.theme)
					tui.requestRender()
				},
			}
			return { mode, uiContext }
		},
		lines, frames, terminal,
		detach() {
			assert.ok(widget?.dispose)
			widget.dispose()
		},
	}
}

test("only visible children occupy the live widget, repainting is read-only", async t => {
	const screen = display()
	const release = Promise.withResolvers<void>()
	const started = Promise.withResolvers<void>()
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
	assert.ok(screen.frames.some(([title]) => title?.includes("2 starting")))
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
	assert.deepEqual(screen.frames.at(-1), [])
	assert.doesNotMatch(JSON.stringify([h.entries(), h.requests]), /% used|pi-delegate:children|ctx \?/)
})

test("returning to a launch leaves the interrupted subagent off the widget", async t => {
	const screen = display()
	const h = await host(t, () => ["ask_parent", { question: "Which project?" }], screen)
	const point = h.session.sessionManager.appendCustomEntry("prior", {})
	await h.call("delegate", { tasks: [{ task: "TASK" }] })
	await h.waitFor(() => h.notices().length === 1)
	const leaf = h.session.sessionManager.getLeafId()
	assert.ok(leaf)
	assert.match(screen.lines()[1], /agent-1.*waiting on parent/)
	await h.session.navigateTree(point)
	assert.deepEqual(screen.lines(), [])
	await h.session.navigateTree(leaf)
	assert.deepEqual(screen.lines(), [])
	await h.waitFor(() => h.notices().length === 2)
	assert.match(h.notices()[1].content, /interrupted/)
	assert.deepEqual(screen.lines(), [])
})

test("detaching the widget leaves a waiting task available for cancellation", async t => {
	const screen = display()
	const h = await host(t, () => ["ask_parent", { question: "Which project?" }], screen)
	await h.call("delegate", { tasks: [{ task: "TASK" }] })
	await h.waitFor(() => h.notices().length === 1)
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
	const [first, ...rest] = ["one", "two", "three"].map(name => ({ name, task: "ASK" }))
	await h.call("delegate", { tasks: [first, ...rest] })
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
