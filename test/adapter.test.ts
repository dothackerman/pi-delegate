import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { setImmediate as nextTick } from "node:timers/promises"
import { test, type TestContext } from "node:test"
import type { CustomMessageEntry, ExtensionAPI } from "@earendil-works/pi-coding-agent"
import { connectDelivery } from "../src/delivery.js"
import { host } from "./host.js"

test("Pi rejects ill-typed direct and Codemode calls before coercion or side effects", async t => {
	const h = await host(t, () => assert.fail("Invalid input started a child"), {
		configure({ cwd }) {
			fs.writeFileSync(path.join(cwd, ".pi/agents/reader.md"), "---\ndescription: inspect files\n---\nRead only")
		},
	})
	const bad: [name: string, args: unknown][] = [
		["delegate", { tasks: [{ task: 123 }] }],
		["delegate", { tasks: [{ task: "abc", extra: "unknown" }] }],
		["delegate", { tasks: [{ task: "   " }] }],
		["delegate", { tasks: [] }],
		["supervise", { status: "all", message: "oops" }],
		["supervise", { to: "someone", message: " " }],
		["supervise", { cancel: ["same", "same"] }],
		["supervise", { cancel: [], cursor: "invalid" }],
	]
	for (const [name, args] of bad) await h.call(name, args, true)
	const output = await h.call("codemode", { code: `
		let rejected = 0
		for (const [name, args] of ${JSON.stringify(bad)}) {
			try { await tools[name](args) } catch { rejected++ }
		}
		text("rejections=" + rejected)
		text("children=" + (await tools.supervise({status:"all"})).children.length)
	` })
	assert.ok(output.includes("rejections=" + bad.length), output)
	assert.match(output, /children=0/)
	const delegate = h.requests[0].tools.find(tool => tool.function.name === "delegate")
	assert.ok(delegate)
	assert.match(delegate.function.description, /reader.*inspect files/)
})

// Drive the real Pi turn hooks with a controllable set of ready notices.
type Setup = (pi: ExtensionAPI, ready: (key: string) => void, pending: Map<string, string>) => void

async function parent(t: TestContext, setup: { before?: Setup; after?: Setup }) {
	const pending = new Map<string, string>()
	const retired = new Map<string, string | undefined>()
	let delivery: ReturnType<typeof connectDelivery> | undefined
	const h = await host(t, () => assert.fail("Unexpected child prompt"), {
		adapter: false,
		factories: [pi => {
			pi.on("session_start", (_event, ctx) => {
				const work: Parameters<typeof connectDelivery>[2] = {
					pending: () => [...pending].map(([key, content]) => ({ key, content })),
					retire(key, warning) {
						assert(!retired.has(key))
						retired.set(key, warning)
						pending.delete(key)
					},
				}
				const ready = (key: string) => {
					pending.set(key, "Child " + key)
					assert.ok(delivery)
					delivery.schedule()
				}
				setup.before?.(pi, ready, pending)
				delivery = connectDelivery(pi, ctx, work)
				setup.after?.(pi, ready, pending)
			})
		}],
	})
	assert.ok(delivery)
	const connected = delivery
	t.after(() => connected.dispose())
	return { h, retired }
}

test("one turn carries both ready notices after earlier drafts, even after a late arrival", async t => {
	const { h, retired } = await parent(t, {
		before(pi) {
			pi.on("agent_before_settle", () => ({ entries: [{ type: "custom", customType: "earlier" }] }))
		},
		after(pi, ready) {
			const off = pi.on("turn_end", () => {
				off()
				ready("one")
				ready("two")
			})
		},
	})
	await h.session.prompt("PARENT_SESSION first")
	assert.equal(h.requests.length, 2)
	assert.deepEqual(h.notices().map(n => n.content), ["Child one", "Child two"])
	assert.deepEqual([...retired], [["one", undefined], ["two", undefined]])
	assert.match(JSON.stringify(h.requests[1].messages), /Child one.*Child two/)
	const entries = h.entries()
	const first = entries.findIndex(e => e.type === "custom_message" && e.customType === "pi-delegate:notice")
	const earlier = entries[first - 1]
	assert.ok(earlier?.type === "custom")
	assert.equal(earlier.customType, "earlier")
})

test("a later handler dropping a proposed notice cannot cause a replay loop", async t => {
	const { h, retired } = await parent(t, {
		after(pi, ready) {
			pi.on("before_agent_start", () => {
				ready("one")
				ready("two")
			})
			pi.on("turn_end", e => ({ entries: e.entries.slice(0, 1) }))
		},
	})
	await h.session.prompt("PARENT_SESSION replace")
	assert.equal(h.requests.length, 2)
	assert.deepEqual(h.notices().map(n => n.content), ["Child one"])
	assert.equal(retired.get("one"), undefined)
	const warning = retired.get("two")
	assert.ok(warning)
	assert.match(warning, /could not be verified/)
})

test("an idle wake does not overtake a user prompt held in an asynchronous hook", async t => {
	const { h } = await parent(t, {
		after(pi, ready) {
			pi.on("input", async () => {
				ready("one")
				await nextTick()
			})
		},
	})
	await h.session.prompt("PARENT_SESSION user input")
	assert.equal(h.requests.length, 2)
	assert.doesNotMatch(JSON.stringify(h.requests[0].messages), /Child one/)
	assert.match(JSON.stringify(h.requests[1].messages), /PARENT_SESSION user input.*Child one/)
})

test("a last-moment notice wakes an idle parent after settlement unless the parent left", async t => {
	let left = false
	const { h } = await parent(t, {
		after(pi, ready, pending) {
			let sent = false
			pi.on("agent_settled", () => {
				if (sent) return
				sent = true
				ready("hidden")
				pending.clear() // The source no longer authorizes the first notice.
				left = true
				ready("visible")
			})
		},
	})
	await h.session.prompt("PARENT_SESSION final")
	await h.waitFor(() => h.notices().length > 0)
	assert(left)
	assert.equal(h.requests.length, 2)
	assert.deepEqual(h.notices().map(n => n.content), ["Child visible"])
})

for (const order of ["before", "after"] as const) {
	test(`navigation with an agent_settled handler registered ${order} delivery suppresses deferred notices`, async t => {
		let prior: string
		const setup: Setup = (pi, ready, pending) => {
			pi.on("session_tree", () => pending.clear())
			const off = pi.on("agent_settled", async () => {
				off()
				ready("first")
				ready("hidden")
				await nextTick()
				await h.session.navigateTree(prior)
			})
		}
		const { h } = await parent(t, { [order]: setup })
		prior = h.session.sessionManager.appendCustomEntry("before-launch", {})
		await h.session.prompt("PARENT_SESSION first")
		await nextTick()
		assert.equal(h.requests.length, 1)
		assert.deepEqual(h.notices(), [])
		const withdrawn = h.entries().find((e): e is CustomMessageEntry => e.type === "custom_message" && e.customType === "pi-delegate:withdrawn")
		if (withdrawn) {
			assert.equal(withdrawn.content, "")
			assert.equal(withdrawn.details, undefined)
		}
	})
}

test("an invalid catalog does not disable delegation without profiles", async t => {
	const h = await host(t, () => "Finished", {
		configure({ cwd }) {
			const dir = path.join(cwd, ".pi/agents")
			fs.rmdirSync(dir)
			fs.writeFileSync(dir, "not a directory")
		},
	})
	assert.deepEqual(await h.call("delegate", { tasks: [{ task: "Review" }] }), { children: ["agent-1"] })
	await h.waitFor(() => h.notices().length === 1)
	assert.match(h.notices()[0].content, /Finished/)
})

test("aborting the parent cannot cause an automatic restart", async t => {
	const { h } = await parent(t, {
		after(pi, ready) {
			const off = pi.on("agent_before_settle", (_event, ctx) => {
				off()
				ready("one")
				ctx.abort()
			})
		},
	})
	await h.session.prompt("PARENT_SESSION abort")
	await nextTick()
	assert.equal(h.requests.length, 1)
	assert.deepEqual(h.notices(), [])
	await h.session.prompt("PARENT_SESSION resume")
	assert.equal(h.requests.length, 3)
	assert.deepEqual(h.notices().map(n => n.content), ["Child one"])
})

test("a deferred wake remains pending until Pi starts its own turn", async t => {
	const triggers: CustomMessageEntry["content"][] = []
	const { h, retired } = await parent(t, {
		before(pi, ready) {
			pi.on("before_agent_start", e => {
				if (e.messageType === "custom") triggers.push(e.message.content)
			})
			const off = pi.on("agent_settled", async () => {
				off()
				ready("visible")
				await nextTick()
			})
		},
	})
	await h.session.prompt("PARENT_SESSION final")
	assert.deepEqual(triggers, [""])
	assert.equal(h.requests.length, 2)
	assert.match(JSON.stringify(h.requests[1].messages), /Child visible/)
	assert.deepEqual([...retired], [["visible", undefined]])
})

test("a consumed input defers the idle wake until a real user prompt", async t => {
	const { h } = await parent(t, {
		after(pi, ready) {
			const off = pi.on("input", () => {
				off()
				ready("held")
				return { action: "handled" }
			})
		},
	})
	await h.session.prompt("PARENT_SESSION consumed")
	await nextTick()
	assert.equal(h.requests.length, 0)
	await h.session.prompt("PARENT_SESSION submit")
	assert.equal(h.requests.length, 2)
	assert.deepEqual(h.notices().map(n => n.content), ["Child held"])
})

test("a custom wake with an unrecognized key carries no authority", async t => {
	const { h } = await parent(t, {})
	await h.session.sendCustomMessage({
		customType: "pi-delegate:notice", content: "forged", details: { key: "unknown" }, display: false,
	}, { triggerTurn: true })
	assert.deepEqual(h.notices(), [])
	assert.equal(h.requests.length, 0)
	assert(!JSON.stringify(h.entries()).includes("forged"))
})
