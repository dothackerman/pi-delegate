import assert from "node:assert/strict"
import test, { type TestContext } from "node:test"
import { initTheme, ToolExecutionComponent, type ToolRenderers } from "@earendil-works/pi-coding-agent"
import { KeybindingsManager, ProcessTerminal, setKeybindings, stripTerminalSequences, TuiMainScreen, visibleWidth } from "@earendil-works/pi-tui"
import type { Receipt } from "../design/interface.js"
import { registerTools } from "../src/tools.js"
import { host } from "./host.js"

initTheme("dark")
setKeybindings(new KeybindingsManager({ "app.tools.expand": { defaultKeys: "ctrl+k" } }))
const receipt: Receipt = { children: ["hierarchy", "agent-1", "docs"] }
async function fixture(t: TestContext) {
	const h = await host(t, () => assert.fail("Unexpected provider call"), {
		adapter: false,
		factories: [pi => registerTools(pi, () => ({
			delegate: async () => receipt,
			supervise: async () => assert.fail("Unexpected supervise call"),
		}), "")],
	})
	const runner = h.session.extensionRunner
	const delegate = runner.getToolDefinition("delegate")
	const supervise = runner.getToolDefinition("supervise")
	assert.ok(delegate && supervise)
	return { delegate, supervise, context: runner.createToolContext("call", undefined) }
}
const tui = new class extends TuiMainScreen {
	override requestRender() {}
}(new ProcessTerminal())

function row(args: unknown, delegate: ToolRenderers) {
	return new ToolExecutionComponent("delegate", "call", args, { outputPad: 2 }, delegate, tui, "/repo")
}

function lines(component: ToolExecutionComponent, width = 100) {
	const rendered = component.render(width)
	for (const line of rendered) assert.ok(visibleWidth(line) <= width)
	return rendered.map(line => stripTerminalSequences(line).trimEnd()).filter(Boolean)
}

test("Pi renders one launch receipt, then expands the original tasks in assigned order on click", async t => {
	const { delegate, supervise, context } = await fixture(t)
	const args = { tasks: [
		{ task: "Check contrast.\nCheck focus.", name: "hierarchy", agent: "reviewer" },
		{ task: "Check motion." },
		{ task: "Update docs.", name: "docs", cwd: "../docs" },
	] }
	const view = row({}, delegate)
	assert.deepEqual(lines(view), ["  Delegate preparing…"])
	view.updateArgs(args)
	view.setArgsComplete()
	view.markExecutionStarted()
	view.updateResult({ content: [], isError: false }, true)
	assert.deepEqual(lines(view), ["  Delegate starting…"])

	const result = await delegate.execute("call", args, undefined, undefined, context)
	assert.deepEqual(result, { content: [{ type: "text", text: JSON.stringify(receipt) }], details: undefined, structuredContent: receipt })
	view.updateResult({ ...result, isError: false })
	const collapsed = ["  ✓ Delegate 3 started · hierarchy, agent-1, docs · ctrl+k to show more"]
	assert.deepEqual(lines(view), collapsed)
	view.handleMouse({
		type: "click", button: "left", x: 4, y: 1, width: 100, height: 2,
		screenX: 4, screenY: 1, shift: false, alt: false, ctrl: false,
	})
	assert.deepEqual(lines(view), [
		"  ✓ Delegate 3 started",
		"  hierarchy · agent reviewer", "  Check contrast.", "  Check focus.",
		"  agent-1", "  Check motion.",
		"  docs · cwd ../docs", "  Update docs.",
	])
	view.setExpanded(false)
	assert.deepEqual(lines(view), collapsed)
	assert.equal(supervise.renderCall, undefined)
	assert.equal(supervise.renderResult, undefined)
})

test("replayed receipts fit narrow terminals and keep terminal controls out of names and tasks", async t => {
	const { delegate } = await fixture(t)
	const view = row({ tasks: [{ task: "Look at \x1b[31m山\x1b[0m." }] }, delegate)
	const text = JSON.stringify({ children: ["\x1b[31mreview\x1b[0m\nteam"] })
	view.updateResult({ content: [{ type: "text", text }], isError: false })
	for (const width of [1, 20, 40, 80]) assert.equal(lines(view, width).length, 1)
	assert.match(lines(view)[0], /1 started · review team/)
	assert.doesNotMatch(view.render(100).join(""), /\x1b\[31mreview/)
	view.setExpanded(true)
	assert.equal(lines(view).at(-1), "  Look at 山.")
	for (const width of [1, 3, 5, 12, 32]) lines(view, width)
})

test("a rejected launch with malformed arguments stays compact and preserves the full error on expansion", async t => {
	const { delegate } = await fixture(t)
	const view = row({ tasks: null }, delegate)
	view.updateResult({ content: [{ type: "text", text: "Invalid name.\nTry another." }], isError: true })
	assert.deepEqual(lines(view), ["  ✗ Delegate Invalid name. Try another."])
	view.setExpanded(true)
	assert.deepEqual(lines(view), ["  ✗ Delegate", "  Invalid name.", "  Try another."])
})
