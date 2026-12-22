// Compile-time consumers. Each function illustrates a separate call sequence.
import type { Tools, Control, Launch, Outcome, Overview, Receipt } from "./interface.js"

export function review(tools: Tools): Promise<Receipt> {
	return tools.delegate({
		tasks: [
			{ task: "Check cancellation during a write" },
			{ agent: "reviewer", name: "retries", task: "Check retry safety" },
			{ agent: "implementer", task: "Add regression tests", cwd: "../tests" },
		],
	})
}

export function followUp(tools: Tools) {
	return tools.supervise({ to: "retries", message: "Check duplicate writes too." })
}

export function recoverNames(tools: Tools): Promise<Overview> {
	return tools.supervise({ status: "all" })
}

export async function inspect(tools: Tools, name: string) {
	const result = await tools.supervise({ status: name })
	if ("children" in result) return result.children
	if (result.state === "waiting") return result.question
	if (result.state === "done" && result.next)
		return tools.supervise({ status: name, cursor: result.next })
	return result
}

export async function earlierReview(tools: Tools) {
	const latest = await tools.supervise({ status: "retries" })
	if (latest.previous)
		return tools.supervise({ status: "retries", cursor: latest.previous })
}

export function stop(tools: Tools) {
	return tools.supervise({ cancel: ["retries", "agent-1"] })
}

// @ts-expect-error A launch requires at least one task.
const empty: Launch = { tasks: [] }
// @ts-expect-error The caller prepares the working directory.
const automatic: Launch = { tasks: [{ task: "Review", worktree: true }] }
// @ts-expect-error Every launch runs in the background.
const blocking: Launch = { tasks: [{ task: "Review" }], background: false }
// @ts-expect-error Acceptance cannot be mistaken for completion.
const finished: Outcome = { children: ["retries"] }
// @ts-expect-error A follow-up addresses one child.
const broadcast: Control = { to: ["retries", "tests"], message: "Stop" }
// @ts-expect-error A message requires a recipient.
const missing: Control = { message: "Try again" }
// @ts-expect-error Cancellation needs at least one name.
const nobody: Control = { cancel: [] }
// @ts-expect-error A request has one operation.
const ambiguous: Control = { status: "retries", cancel: "retries" }
// @ts-expect-error Only a status request accepts a cursor.
const stale: Control = { cancel: "retries", cursor: "page" }
// @ts-expect-error Page only with a cursor from an earlier response.
const offset: Control = { status: "retries", offset: 42 }
