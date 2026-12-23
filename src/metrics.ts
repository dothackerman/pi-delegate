import type { AgentSession, AgentSessionEvent, ContextUsage } from "@earendil-works/pi-coding-agent"

export type Metrics = { used?: number; cost?: number; subscription?: boolean }

type MetricsSession = {
	model: Pick<NonNullable<AgentSession["model"]>, "provider" | "id"> | undefined
	modelRuntime: Pick<AgentSession["modelRuntime"], "isUsingSubscription">
	settingsManager: Pick<AgentSession["settingsManager"], "getCompactionSettings">
	getSessionStats(): { cost: number; contextUsage?: Pick<ContextUsage, "tokens" | "contextWindow"> }
	subscribe(listener: (event: Pick<AgentSessionEvent, "type">) => void): () => void
}

function snapshot(session: MetricsSession): Metrics {
	// Pi accounts for usage across the child's own transcript, including previous runs and compactions.
	const { cost, contextUsage } = session.getSessionStats()
	const metrics: Metrics = {}
	if (Number.isFinite(cost) && cost >= 0) metrics.cost = cost
	if (contextUsage) {
		const { tokens, contextWindow } = contextUsage
		const { enabled, reserveTokens } = session.settingsManager.getCompactionSettings(session.model)
		const limit = enabled && reserveTokens < contextWindow ? contextWindow - reserveTokens : contextWindow
		// Pi reports null after compaction until the next assistant response.
		if (tokens !== null && tokens >= 0 && Number.isFinite(limit) && limit > 0) {
			const used = tokens * 100 / limit
			if (Number.isFinite(used)) metrics.used = used
		}
	}
	const provider = session.model?.provider
	// Pi CC also treats Kimi Coding as a subscription regardless of auth method.
	if (provider) metrics.subscription = provider === "kimi-coding" || session.modelRuntime.isUsingSubscription(provider)
	return metrics
}

export function observeMetrics(session: MetricsSession, publish: (metrics: Metrics) => void) {
	let last: Metrics | undefined
	function refresh() {
		try {
			const next = snapshot(session)
			if (last && last.used === next.used && last.cost === next.cost && last.subscription === next.subscription) return
			last = next
			publish(next)
		} catch {
			// Display failures must never interfere with child execution or persistence.
		}
	}
	refresh()
	return session.subscribe(event => {
		// Pi emits message_end before persisting it. Sample at subsequent boundaries, never on streaming deltas.
		if (event.type === "tool_execution_start" || event.type === "turn_end" || event.type === "entry_appended" ||
			event.type === "compaction_end" || event.type === "agent_settled") refresh()
	})
}
