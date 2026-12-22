import type {
	BoundaryResult, BoundaryState, CustomMessageEntryDraft, ExtensionAPI, ExtensionContext,
} from "@earendil-works/pi-coding-agent"
import type { Delegation, Notice } from "./delegation.js"

const customType = "pi-delegate:notice"
const uncertain = "The parent notice could not be verified. Inspect this task with supervise."

function draft({ key, content }: Notice): CustomMessageEntryDraft {
	return { type: "custom_message", customType, content, display: false, details: { key } }
}

function noticeKey(details: unknown) {
	if (details && typeof details === "object" && "key" in details && typeof details.key === "string")
		return details.key
}

// Pi can replace a proposed list of entries in a later handler. A call to sendMessage
// also returns before recording. Reconcile once the host has committed the turn.
export function connectDelivery(
	pi: ExtensionAPI,
	ctx: ExtensionContext,
	work: Pick<Delegation, "pending" | "retire">,
) {
	const owner = ctx.sessionManager.getSessionId()
	// A wake can outlive the preceding agent_settled handlers. It is not a proposal
	// until Pi actually starts the turn and we have checked visibility again.
	let waking: string | undefined
	const proposed = new Map<string, string>()
	let queued: NodeJS.Immediate | undefined
	let stopped = false
	let preparingInput = false
	let paused = false

	function active() {
		try {
			return !stopped && ctx.sessionManager.getSessionId() === owner
		} catch {
			// An SDK host can dispose a session directly without session_shutdown.
			return false
		}
	}

	function reconcile() {
		if (!proposed.size || !active()) return
		for (const entry of ctx.sessionManager.getEntries()) {
			if (entry.type !== "custom_message" || entry.customType !== customType) continue
			const key = noticeKey(entry.details)
			if (key && proposed.get(key) === entry.content) {
				work.retire(key)
				proposed.delete(key)
			}
		}
		for (const key of proposed.keys()) work.retire(key, uncertain)
		proposed.clear()
	}

	function boundary(event: BoundaryState): BoundaryResult | undefined {
		if (!active()) return
		reconcile()
		paused = event.outcome !== "completed" || !!ctx.signal?.aborted
		if (paused) return
		const ready = work.pending().filter(notice => notice.key !== waking)
		if (!ready.length) return
		for (const { key, content } of ready) proposed.set(key, content)
		return { entries: [...event.entries, ...ready.map(draft)], continue: true }
	}

	// Run outside the settled callback. A send *inside* it is deferred by Pi and can
	// otherwise follow the parent to a different branch. Re-read visibility at dispatch.
	function schedule() {
		if (stopped || queued) return
		queued = setImmediate(() => {
			queued = undefined
			if (!active() || paused || preparingInput || waking || proposed.size || !ctx.isIdle() || ctx.hasPendingMessages())
				return
			const ready = work.pending()
			for (const [index, notice] of ready.entries()) {
				const triggerTurn = index === ready.length - 1
				if (triggerTurn) waking = notice.key
				else proposed.set(notice.key, notice.content)
				try {
					// Pi records non-triggering messages immediately. The final trigger can
					// be deferred, so keep all child text out of it until before_agent_start.
					const message = triggerTurn ? draft({ key: notice.key, content: "" }) : draft(notice)
					pi.sendMessage(message, { triggerTurn })
				} catch {
					if (triggerTurn) waking = undefined
					proposed.delete(notice.key)
					work.retire(notice.key, uncertain)
				}
			}
		})
	}

	const off = [
		pi.on("input", () => {
			// Input and authentication can run while isIdle() is true. Pi exposes no
			// completion hook for consumed input. Wait for the next real user run.
			if (ctx.isIdle()) preparingInput = true
		}),
		pi.on("before_agent_start", event => {
			if (event.messageType === "user") preparingInput = false
			if (event.messageType !== "custom" || event.message.customType !== customType) {
				paused = false
				return
			}
			// Never trust a notice that Pi queued during settlement. A handler
			// registered either before or after us can navigate before it runs.
			const key = noticeKey(event.message.details)
			if (key && key === waking) {
				waking = undefined
				const notice = active() && !paused && !preparingInput && work.pending().find(n => n.key === key)
				if (notice) {
					event.message.content = notice.content
					proposed.set(key, notice.content)
					return
				}
			}
			// Pi persists the aborted trigger. Keep only an empty withdrawal marker.
			event.message.customType = "pi-delegate:withdrawn"
			event.message.content = ""
			event.message.details = undefined
			ctx.abort()
		}),
		pi.on("turn_end", boundary),
		pi.on("agent_before_settle", boundary),
		pi.on("agent_settled", event => {
			reconcile()
			paused ||= event.aborted
			if (!paused) schedule()
		}),
		pi.on("session_compact", schedule),
		pi.on("session_compact_failed", schedule),
	]

	return {
		schedule,
		dispose() {
			stopped = true
			clearImmediate(queued)
			for (const remove of off) remove()
		},
	}
}
