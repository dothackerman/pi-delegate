import assert from "node:assert/strict"
import { test } from "node:test"
import { stripTerminalSequences, visibleWidth } from "@earendil-works/pi-tui"
import { renderRows, type Row } from "../src/rows.js"

const theme: Parameters<typeof renderRows>[2] = {
	fg: (color, value) => "\x1b[" + (color === "accent" ? 33 : 37) + "m" + value + "\x1b[39m",
	bold: value => "\x1b[1m" + value + "\x1b[22m",
}
const base = {
	state: "running", provider: "github-copilot", model: "gemini-helium",
	thinking: "medium", subscription: true,
} satisfies Omit<Row, "name">
const rows: Row[] = [
	{ ...base, name: "hierarchy", agent: "reviewer", used: 9.99, cost: 0.08 },
	{ ...base, name: "motion", state: "waiting", model: "gpt-6.1-terra", thinking: "high", used: 16, cost: 0.21 },
	{ ...base, name: "docs", agent: "implementer", model: "mai-code-2-flash", thinking: "high", used: 3, cost: 0.04, cwd: "../docs-fix" },
]
const plain = (items: readonly Row[], width = 128) => renderRows(items, width, theme).map(stripTerminalSequences)

test("live rows show the chosen name, profile, status and Pi CC figures in aligned columns", () => {
	const [header, first, second, third] = plain(rows)
	assert.equal(header, "Agents · 2 running · 1 waiting")
	assert.equal(first, "● hierarchy  reviewer     running            github-copilot/gemini-helium     medium  9% used   $0.08 sub")
	assert.match(second, /^\? motion\s+waiting on parent\s+github-copilot\/gpt-6.1-terra/)
	assert.match(third, /3% used\s+\$0.04 sub\s+\.\.\/docs-fix$/)
	for (const landmark of ["github-copilot", "$"]) {
		assert.equal(first.indexOf(landmark), second.indexOf(landmark))
		assert.equal(first.indexOf(landmark), third.indexOf(landmark))
	}
	assert.match(renderRows(rows, 120, theme)[1], /\x1b\[1m.*hierarchy.*\x1b\[22m/)
})

test("unknown metrics stay distinct from zero, over-limit context stays visible, profiles are optional", () => {
	const unprofiled = { ...base, subscription: false }
	const [header, starting, cancelling, working] = plain([
		{ ...unprofiled, name: "one", state: "starting" },
		{ ...unprofiled, name: "two", state: "cancelling", used: 0, cost: 0 },
		{ ...unprofiled, name: "three", used: 102.4, cost: 1.278 },
	])
	assert.equal(header, "Agents · 1 running · 1 starting · 1 cancelling")
	assert.match(starting, /one\s+starting.*ctx \?\s+\$\?$/)
	assert.match(cancelling, /cancelling.*0% used\s+\$0.00$/)
	assert.match(working, /102% used\s+\$1.28$/)
})

test("width changes preserve one line per child and keep waiting distinguishable", () => {
	const items = [...rows, { ...base, name: "実装 🪴", cwd: "/a/long/directory/with/a/short/leaf" }]
	for (const width of [1, 2, 5, 14, 18, 24, 28, 40, 58, 75, 80, 97, 100, 111, 124, 150]) {
		const lines = renderRows(items, width, theme)
		assert.equal(lines.length, 1 + items.length)
		for (const line of lines) assert.ok(visibleWidth(line) <= width, line)
		if (width >= 20) assert.match(stripTerminalSequences(lines[2]), /motion\s+waiting/)
		if (width >= 30) assert.match(stripTerminalSequences(lines[2]), /waiting on parent/)
	}
	const last = plain(items, 120).at(-1)
	assert.ok(last)
	assert.match(last, /….*leaf$/)
	assert.deepEqual(renderRows([], 100, theme), [])
	assert.deepEqual(renderRows(items, 0, theme), [])
})

test("untrusted labels cannot add lines, cursor movement, hyperlinks or bidirectional overrides", () => {
	const [_, line] = renderRows([{
		...base, name: "name\nnext\r\x1b[2J", agent: "\x1b]8;;https://bad.invalid\x07reader\x1b]8;;\x07",
		model: "m\u202eodel", provider: "p\u2028rovider", cwd: "../a\x1b[12b\x9b4D\tfile",
	}], 150, theme)
	assert.doesNotMatch(line, /[\r\n\t\u2028\u202e\x07\x9b]|\x1b\[2J|\x1b\[12b|bad.invalid/)
	assert.match(stripTerminalSequences(line), /name next\s+reader/)
})
