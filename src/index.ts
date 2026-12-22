import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent"
import { Delegation } from "./delegation.js"
import { connectDelivery } from "./delivery.js"
import { describeProfiles } from "./runtime.js"
import { registerTools } from "./tools.js"
import { createWidget } from "./widget.js"

function catalog(ctx: ExtensionContext) {
	if (!ctx.isProjectTrusted()) return ""
	try {
		const list = describeProfiles(ctx.cwd)
		return list ? "Available profiles: " + list : ""
	} catch {
		// A bad catalog must not prevent recovery or preflight without a profile.
		return "The profile directory is unavailable. Omit agent or check .pi/agents."
	}
}

function bind(pi: ExtensionAPI, ctx: ExtensionContext) {
	const owner = ctx.sessionManager.getSessionId()
	const widget = createWidget(ctx)
	const work = new Delegation(pi, ctx, () => delivery.schedule(), widget?.update)
	const delivery = connectDelivery(pi, ctx, work)
	return { owner, work, delivery, widget }
}

export default function extension(pi: ExtensionAPI) {
	let live: ReturnType<typeof bind> | undefined

	async function shutdown() {
		const old = live
		live = undefined
		old?.delivery.dispose()
		old?.widget?.dispose()
		await old?.work.shutdown()
	}

	function current(ctx: ExtensionContext) {
		if (!live || live.owner !== ctx.sessionManager.getSessionId())
			throw new Error("Delegation requires a persistent parent. Start Pi with session saving enabled.")
		return live.work
	}

	// Pi restores disabled tools before session_start. Declare both names now,
	// then refresh their descriptions once the trusted project is known.
	registerTools(pi, current, "")
	pi.on("session_start", async (_event, ctx) => {
		if (live) await shutdown()
		if (ctx.sessionManager.getSessionFile()) live = bind(pi, ctx)
		registerTools(pi, current, live ? catalog(ctx) : "")
	})
	pi.on("session_shutdown", shutdown)
	pi.on("session_tree", (_event, ctx) => {
		if (live && live.owner === ctx.sessionManager.getSessionId()) {
			live.work.refresh(ctx)
			live.delivery.schedule()
		}
	})
}
