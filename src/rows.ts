import type { Theme } from "@earendil-works/pi-coding-agent"
import { replaceControlCharacters, sliceByColumn, stripTerminalSequences, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui"
import type { Activity } from "./delegation.js"

export type Row = Omit<Activity, "cwd"> & { cwd?: string }

type Palette = Pick<Theme, "fg" | "bold">
const states = {
	running: ["●", "success"],
	waiting: ["?", "accent"],
	starting: ["○", "muted"],
	cancelling: ["×", "warning"],
} as const

function label(value: string) {
	return replaceControlCharacters(stripTerminalSequences(value)).replace(/[\p{Bidi_Control}\p{Zl}\p{Zp}]/gu, " ").trim()
}

function cells(row: Row, theme: Palette) {
	const [symbol, color] = states[row.state]
	const model = label(row.model)
	const used = row.used !== undefined && Number.isFinite(row.used) && row.used >= 0
		? Math.floor(row.used) + "% used" : "ctx ?"
	const cost = row.cost !== undefined && Number.isFinite(row.cost) && row.cost >= 0
		? "$" + row.cost.toFixed(2) : "$?"
	return {
		mark: theme.fg(color, symbol),
		name: theme.bold(theme.fg("text", label(row.name) || "?")),
		profile: row.agent ? theme.fg("muted", label(row.agent)) : "",
		state: theme.fg(row.state === "waiting" ? "accent" : "muted", row.state === "waiting" ? "waiting on parent" : row.state),
		model: theme.fg("mdCode", label(row.provider) + "/" + model),
		shortModel: theme.fg("mdCode", model),
		thinking: theme.fg("muted", label(row.thinking)),
		used: theme.fg("text", used),
		cost: theme.fg("text", cost) + (row.subscription ? theme.fg("accent", " sub") : ""),
		cwd: row.cwd ? label(row.cwd) : "",
	}
}

type Cells = ReturnType<typeof cells>
const columns = ["name", "profile", "state", "model", "thinking", "used", "cost", "cwd"] as const

// Choose widths once for the whole widget so absent profiles and costs never shift their neighbors.
function layout(lines: Cells[], available: number) {
	const widest = (column: keyof Cells) => lines.reduce((n, line) => Math.max(n, visibleWidth(line[column])), 0)
	const widths = new Map(columns.map(column => [column, widest(column)]))
	let gap = 2
	const overflow = () => [...widths.values()].reduce((sum, n) => sum + (n ? n + gap : 0), 2 - gap) - available
	if (overflow() > 0) gap = 1
	function shrink(column: typeof columns[number], min: number) {
		const current = widths.get(column) ?? 0
		if (current > min && overflow() > 0) widths.set(column, Math.max(min, current - overflow()))
	}
	shrink("cwd", 12)
	shrink("profile", 12)
	shrink("name", 16)
	if (overflow() > 0) {
		for (const line of lines) line.model = line.shortModel
		widths.set("model", widest("model"))
	}
	shrink("model", 12)
	for (const column of ["thinking", "profile", "cwd", "model", "cost", "used"] as const) {
		if (overflow() <= 0) break
		widths.set(column, 0)
	}
	if (overflow() > 0 && available < 26) {
		for (const line of lines) line.state = line.state.replace("waiting on parent", "waiting")
		widths.set("state", widest("state"))
	}
	shrink("name", 4)
	if (overflow() > 0) widths.set("state", 0)
	// Reuse space reclaimed from hidden columns before truncating a model or name.
	for (const column of ["name", "model", "profile", "cwd"] as const) {
		const current = widths.get(column)
		if (current && overflow() < 0) widths.set(column, Math.min(widest(column), current - overflow()))
	}
	return { widths, gap: " ".repeat(gap) }
}

export function renderRows(rows: readonly Row[], width: number, theme: Palette): string[] {
	if (!rows.length || width < 1) return []
	const summary = Object.keys(states).flatMap(state => {
		const n = rows.filter(row => row.state === state).length
		return n ? [n + " " + state] : []
	})
	const counts = summary.join(" · ")
	const header = theme.fg("accent", "Agents") + theme.fg("muted", " · " + (9 + visibleWidth(counts) <= width ? counts : rows.length))
	const lines = rows.map(row => cells(row, theme))
	const { widths, gap } = layout(lines, width)
	return [truncateToWidth(header, width, "…"), ...lines.map(line => {
		const fields = []
		for (const [column, n] of widths) {
			if (!n) continue
			let text = line[column]
			if (column === "cwd") {
				const length = visibleWidth(text)
				if (length > n) text = "…" + sliceByColumn(text, length - n + 1, n - 1, true)
				if (text) text = theme.fg("mdCode", text)
			}
			fields.push(truncateToWidth(text, n, "…", true))
		}
		return truncateToWidth(line.mark + " " + fields.join(gap).trimEnd(), width, "…")
	})]
}
