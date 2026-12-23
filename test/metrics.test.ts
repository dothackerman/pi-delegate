import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { test } from "node:test"
import { SessionManager, SettingsManager, type AgentSessionEvent, type ExtensionAPI, type ExtensionToolContext } from "@earendil-works/pi-coding-agent"
import { Type } from "typebox"
import { observeMetrics, type Metrics } from "../src/metrics.js"
import { openChild, prepare } from "../src/runtime.js"
import { host } from "./host.js"

test("reports used context to the model's compaction threshold and clears unknown usage", () => {
	const updates: Metrics[] = []
	let notify: ((event: Pick<AgentSessionEvent, "type">) => void) | undefined
	let reads = 0
	const stats: { cost: number; contextUsage: { tokens: number | null; contextWindow: number } } = {
		cost: 0.25, contextUsage: { tokens: 900, contextWindow: 12000 },
	}
	const session = {
		model: { provider: "lab", id: "fixture" },
		modelRuntime: { isUsingSubscription: provider => provider === "lab" },
		settingsManager: SettingsManager.inMemory({ compaction: {
			reserveTokens: 5000, modelOverrides: { "lab/fixture": { reserveTokens: 2000 } },
		} }),
		getSessionStats() { reads++; return stats },
		subscribe(listener) { notify = listener; return () => { notify = undefined } },
	} satisfies Parameters<typeof observeMetrics>[0]
	function emit(type: AgentSessionEvent["type"]) {
		assert.ok(notify)
		notify({ type })
	}
	const stop = observeMetrics(session, data => updates.push(data))
	assert.deepEqual(updates, [{ used: 9, cost: 0.25, subscription: true }])
	emit("message_update")
	assert.equal(reads, 1)
	emit("turn_end")
	assert.equal(updates.length, 1)

	stats.contextUsage.tokens = null
	emit("compaction_end")
	assert.deepEqual(updates.at(-1), { cost: 0.25, subscription: true })
	session.settingsManager = SettingsManager.inMemory({ compaction: { enabled: false } })
	stats.contextUsage.tokens = 900
	session.model.provider = "api"
	emit("turn_end")
	assert.deepEqual(updates.at(-1), { used: 7.5, cost: 0.25, subscription: false })
	stats.contextUsage.tokens = Infinity
	stats.cost = NaN
	session.model.provider = "kimi-coding"
	emit("agent_settled")
	assert.deepEqual(updates.at(-1), { subscription: true })
	stop()
	assert.equal(notify, undefined)
})

test("a real Pi child reports its own cost across turns even if the widget throws", async t => {
	let parent: ExtensionAPI | undefined
	let ctx: ExtensionToolContext | undefined
	let turn = 0
	const h = await host(t, () => ++turn === 1 ? ["read", { path: "sample.txt" }] : "Finished", {
		adapter: false,
		configure({ home, cwd }) {
			fs.writeFileSync(path.join(cwd, "sample.txt"), "A sample")
			const file = path.join(home, "models.json")
			const models: { providers: { lab: { models: Record<string, unknown>[] } } } = JSON.parse(fs.readFileSync(file, "utf8"))
			Object.assign(models.providers.lab.models[0], {
				contextWindow: 100000, cost: { input: 1000000, output: 1000000, cacheRead: 0, cacheWrite: 0 },
			})
			fs.writeFileSync(file, JSON.stringify(models))
			fs.writeFileSync(path.join(cwd, ".pi/settings.json"), JSON.stringify({ compaction: { reserveTokens: 20000 } }))
		},
		factories: [pi => {
			parent = pi
			pi.registerTool({
				name: "capture", label: "Capture", description: "Capture tool context", parameters: Type.Object({}),
				async execute(_id, _args, _signal, _update, context) {
					ctx = context
					return { content: [{ type: "text", text: "{}" }], details: {} }
				},
			})
		}],
	})
	await h.call("capture", {})
	assert.ok(parent)
	assert.ok(ctx)
	const plan = await prepare(parent, ctx, { task: "Read the sample" })
	const updates: Metrics[] = []
	const child = await openChild(parent, ctx, plan, SessionManager.inMemory(h.cwd), new AbortController().signal, data => {
		updates.push(data)
		if (data.cost === 12) throw Error("Widget unavailable")
	})
	try {
		assert.equal((await child.run("Read the sample")).state, "done")
		assert.equal(updates[0].cost, 0)
		assert.ok(updates.some(data => data.cost === 12))
		assert.deepEqual(updates.at(-1), { used: 12 * 100 / 80000, cost: 24, subscription: false })
	} finally {
		await child.dispose()
	}
})
