// Compile-time consumer examples. No model calls or runtime extension.
import type { Tools, Control, Launch } from "./interface.js"

export async function review(tools: Tools) {
	const result = await tools.delegate({
		tasks: [{ agent: "reviewer", task: "Check retry safety" }],
	})
	return result.children.map(row =>
		row.state === "done" ? row.answer : row.reason
	)
}

export async function parallel(tools: Tools) {
	const receipt = await tools.delegate({
		tasks: [
			{ agent: "implementer", task: "Add retry tests", cwd: "../tests" },
			{ agent: "reviewer", task: "Inspect retry ordering" },
		],
		background: true,
	})
	return receipt.children[0].id
}

export async function intervene(tools: Tools) {
	const status = await tools.delegate_control({ status: "g7" })
	const review = status.children.find(row => row.agent === "reviewer")
	if (review?.state === "running") {
		const reply = await tools.delegate_control({
			steer: review.id,
			message: "Include retries after cancellation",
		})
		return reply.receipt
	}
}

export async function readMore(tools: Tools) {
	const child = await tools.delegate_control({ status: "g7.2" })
	if (child.state === "done" && child.next !== undefined)
		return tools.delegate_control({ status: child.id, offset: child.next })
}

export function stop(tools: Tools) {
	return tools.delegate_control({ cancel: "g7.1" })
}

export function recoverHandle(tools: Tools) {
	return tools.delegate_control({ status: "recent" })
}

// @ts-expect-error An empty batch has no useful result.
const empty: Launch = { tasks: [] }
// @ts-expect-error The parent chooses the profile.
const unspecified: Launch = { tasks: [{task: "Review"}] }
// @ts-expect-error Git worktree management belongs to the caller.
const automatic: Launch = { tasks: [{agent: "reviewer", task: "Review", worktree: true}] }
// @ts-expect-error Steering addresses one child.
const broadcast: Control = { steer: "g7", message: "Stop" }
// @ts-expect-error A response must have one interpretation.
const ambiguous: Control = { status: "g7", cancel: "g7" }
// @ts-expect-error Only child answers can have another page.
const groupPage: Control = { status: "g7", offset: 4 }
