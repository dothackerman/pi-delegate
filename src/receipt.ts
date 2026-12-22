import type { ToolRenderers } from "@earendil-works/pi-coding-agent"
import { replaceControlCharacters, stripTerminalSequences, Text, TruncatedText, truncateToWidth } from "@earendil-works/pi-tui"
import type { Task } from "../design/interface.js"

function plain(value: unknown) {
	return typeof value === "string" ? stripTerminalSequences(value).replace(/\p{Bidi_Control}/gu, "") : ""
}

function label(value: unknown) {
	return replaceControlCharacters(plain(value))
}

function body(value: unknown) {
	return plain(value).split(/\r?\n/).map(replaceControlCharacters).join("\n")
}

class Details extends Text {
	override render(width: number) {
		// A two-cell glyph can outgrow the last cell when a pane shrinks.
		return super.render(width).map(line => truncateToWidth(line, width, ""))
	}
}

// Pi's renderer receives content and details only, including when replaying a session.
function assignedNames(text: string): string[] | undefined {
	try {
		const names = JSON.parse(text)?.children
		if (Array.isArray(names) && names.length && names.every(name => typeof name === "string"))
			return names.map(label)
	} catch {
		// Older or externally replaced results may have a different format.
	}
}

export const receipt = {
	renderShell: "self",
	renderCall(_args, theme, ctx) {
		if (!ctx.isPartial) return new Text()
		const status = ctx.executionStarted ? "starting…" : "preparing…"
		return new TruncatedText(" ".repeat(ctx.outputPad) + theme.bold("Delegate") + theme.fg("muted", " " + status))
	},
	renderResult(result, { expanded, isPartial }, theme, ctx) {
		if (isPartial) return new Text()
		const text = result.content.map(part => part.type === "text" ? part.text : "").join("\n")
		const names = ctx.isError ? undefined : assignedNames(text)
		const title = theme.fg("toolTitle", theme.bold("Delegate"))
		const dim = (s: string) => theme.fg("muted", s)
		const line = (s: string) => new TruncatedText(" ".repeat(ctx.outputPad) + s)
		if (!names) {
			const heading = ctx.isError ? theme.fg("error", "✗") + " " + title : title
			const message = text || (ctx.isError ? "Launch failed" : "Result unavailable")
			return expanded ? new Details(heading + "\n" + body(message), ctx.outputPad, 0) : line(heading + " " + label(message))
		}

		const heading = theme.fg("success", "✓") + " " + title + dim(` ${names.length} started`)
		if (!expanded) {
			const key = ctx.keyText("app.tools.expand")
			const hint = key ? key + " to show more" : "expand for tasks"
			return line(heading + dim(" · ") + names.join(", ") + dim(" · " + hint))
		}

		const { args } = ctx
		const tasks: Task[] = args && typeof args === "object" && "tasks" in args && Array.isArray(args.tasks) ? args.tasks : []
		const lines = names.map((name, index) => {
			const task = tasks[index]
			const agent = task?.agent ? dim(" · agent " + label(task.agent)) : ""
			const cwd = task?.cwd ? dim(" · cwd " + label(task.cwd)) : ""
			return theme.bold(name) + agent + cwd + "\n" + body(task?.task)
		})
		return new Details([heading, ...lines].join("\n"), ctx.outputPad, 0)
	},
} satisfies ToolRenderers
