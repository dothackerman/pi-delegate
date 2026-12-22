import assert from "node:assert/strict"
import test from "node:test"
import { initTheme, ToolExecutionComponent } from "@earendil-works/pi-coding-agent"
import { KeybindingsManager, setKeybindings, stripTerminalSequences, visibleWidth } from "@earendil-works/pi-tui"
import { registerTools } from "../dist/src/tools.js"

initTheme("dark")
setKeybindings(new KeybindingsManager({ "app.tools.expand": { defaultKeys: "ctrl+k" } }))
const tools = {}
const receipt = { children: ["hierarchy", "agent-1", "docs"] }
registerTools({ registerTool(tool) { tools[tool.name] = tool } }, () => ({
	delegate: async () => receipt,
}), () => "")

function row(args) {
	return new ToolExecutionComponent("delegate", "call", args, { outputPad: 2 }, tools.delegate, { requestRender() {} }, "/repo")
}

function lines(component, width = 100) {
	const rendered = component.render(width)
	for (const line of rendered) assert.ok(visibleWidth(line) <= width)
	return rendered.map(line => stripTerminalSequences(line).trimEnd()).filter(Boolean)
}

test("Pi renders one launch receipt, then expands the original tasks in assigned order on click", async () => {
	const args = { tasks: [
		{ task: "Check contrast.\nCheck focus.", name: "hierarchy", agent: "reviewer" },
		{ task: "Check motion." },
		{ task: "Update docs.", name: "docs", cwd: "../docs" },
	] }
	const view = row({})
	assert.deepEqual(lines(view), ["  Delegate preparing…"])
	view.updateArgs(args)
	view.setArgsComplete()
	view.markExecutionStarted()
	view.updateResult({ content: [], isError: false }, true)
	assert.deepEqual(lines(view), ["  Delegate starting…"])

	const result = await tools.delegate.execute("call", args)
	assert.deepEqual(result, { content: [{ type: "text", text: JSON.stringify(receipt) }], details: undefined, structuredContent: receipt })
	view.updateResult({ ...result, isError: false })
	const collapsed = ["  ✓ Delegate 3 started · hierarchy, agent-1, docs · ctrl+k to show more"]
	assert.deepEqual(lines(view), collapsed)
	view.handleMouse({ type: "click", button: "left", x: 4, y: 1, width: 100, height: 2 })
	assert.deepEqual(lines(view), [
		"  ✓ Delegate 3 started",
		"  hierarchy · agent reviewer", "  Check contrast.", "  Check focus.",
		"  agent-1", "  Check motion.",
		"  docs · cwd ../docs", "  Update docs.",
	])
	view.setExpanded(false)
	assert.deepEqual(lines(view), collapsed)
	assert.equal(tools.supervise.renderCall, undefined)
	assert.equal(tools.supervise.renderResult, undefined)
})

test("replayed receipts fit narrow terminals and keep terminal controls out of names and tasks", () => {
	const view = row({ tasks: [{ task: "Look at \x1b[31m山\x1b[0m." }] })
	const text = JSON.stringify({ children: ["\x1b[31mreview\x1b[0m\nteam"] })
	view.updateResult({ content: [{ type: "text", text }], isError: false })
	for (const width of [1, 20, 40, 80]) assert.equal(lines(view, width).length, 1)
	assert.match(lines(view)[0], /1 started · review team/)
	assert.doesNotMatch(view.render(100).join(""), /\x1b\[31mreview/)
	view.setExpanded(true)
	assert.equal(lines(view).at(-1), "  Look at 山.")
	for (const width of [1, 3, 5, 12, 32]) lines(view, width)
})

test("a rejected launch with malformed arguments stays compact and preserves the full error on expansion", () => {
	const view = row({ tasks: null })
	view.updateResult({ content: [{ type: "text", text: "Invalid name.\nTry another." }], isError: true })
	assert.deepEqual(lines(view), ["  ✗ Delegate Invalid name. Try another."])
	view.setExpanded(true)
	assert.deepEqual(lines(view), ["  ✗ Delegate", "  Invalid name.", "  Try another."])
})
