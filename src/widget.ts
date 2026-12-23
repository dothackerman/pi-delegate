import { realpathSync } from "node:fs"
import { relative, resolve } from "node:path"
import type { ExtensionContext } from "@earendil-works/pi-coding-agent"
import { truncateToWidth } from "@earendil-works/pi-tui"
import type { Activity } from "./delegation.js"
import { renderRows, type Row } from "./rows.js"

const key = "pi-delegate:children"

function directory(cwd: string) {
	try {
		return realpathSync(cwd)
	} catch {
		return resolve(cwd)
	}
}

export function createWidget(ctx: ExtensionContext) {
	if (ctx.mode !== "tui" || !ctx.hasUI) return
	const parent = directory(ctx.cwd)
	let current: Row[] = []
	let repaint: (() => void) | undefined

	function clear() {
		current = []
		if (!repaint) return
		repaint = undefined
		ctx.ui.setWidget(key, undefined)
	}

	function update(active: readonly Activity[]) {
		if (!active.length) return clear()
		current = active.map(({ cwd, ...row }) => {
			const path = relative(parent, cwd)
			return path ? { ...row, cwd: path.length < cwd.length ? path : cwd } : row
		})
		if (repaint) return repaint()
		ctx.ui.setWidget(key, (tui, theme) => {
			const draw = () => tui.requestRender()
			repaint = draw
			return {
				render(width) {
					if (repaint !== draw) return []
					const lines = renderRows(current, width, theme)
					// Leave room for scrollback and the editor when many subagents are active.
					const limit = Math.max(3, Math.floor(tui.terminal.rows / 3))
					if (lines.length <= limit) return lines
					const overflow = lines.length - limit + 1
					const more = theme.fg("muted", "… " + overflow + " more")
					return [...lines.slice(0, limit - 1), truncateToWidth(more, width, "…")]
				},
				invalidate() {},
				dispose() {
					if (repaint === draw) repaint = undefined
				},
			}
		}, { placement: "aboveEditor" })
	}

	return {
		update,
		dispose() {
			try { clear() } catch { /* The host may have already closed the TUI. */ }
		},
	}
}
