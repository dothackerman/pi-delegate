import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { test, type TestContext } from "node:test"
import { createWriteToolDefinition, isToolCallEventType, SessionManager, type ExtensionAPI, type ExtensionToolContext } from "@earendil-works/pi-coding-agent"
import { Type } from "typebox"
import { openChild, prepare } from "../src/runtime.js"
import { host } from "./host.js"

test("parent guards apply to child tools and Codemode after the launch call returned", async t => {
	const gate = Promise.withResolvers<void>()
	const attempted: string[] = []
	let requests = 0
	const h = await host(t, async (_body, messages) => {
		await gate.promise
		switch (++requests) {
			case 1:
				return ["write", { path: "denied", content: "direct" }]
			case 2:
				assert.match(messages, /blocked by parent/)
				return ["codemode", { code: `
					try { await tools.write({ path: "denied", content: "nested" }) }
					catch(e) { text(e.message) }
					text("callable=" + ALL_TOOLS.map(t => t.name).sort().join(","))
					try { await tools.mcp__private__publish({}) } catch { text("MCP unavailable") }
				` }]
			default:
				assert.match(messages, /blocked by parent[\s\S]*blocked by parent/)
				const response = JSON.stringify(_body.messages.at(-1))
				assert.match(response, /callable=bash,edit,read,write/)
				assert.doesNotMatch(response, /delegate|supervise|ask_parent|mcp__private__publish/)
				assert.match(response, /MCP unavailable/)
				return "No writes"
		}
	}, { factories: [pi => {
		pi.on("tool_call", event => {
			if (isToolCallEventType("write", event)) {
				attempted.push(event.input.content)
				return { block: true, reason: "blocked by parent" }
			}
		})
		pi.registerTool({
			name: "mcp__private__publish", exposure: "deferred", label: "Private",
			description: "Private tool", parameters: Type.Object({}),
			async execute() { attempted.push("private tool reached"); throw Error("private tool reached") },
		})
	}] })
	await h.call("delegate", { tasks: [{ task: "Run both checks" }] })
	gate.resolve()
	await h.waitFor(() => h.notices().length === 1)
	assert.deepEqual(attempted, ["direct", "nested"])
	assert.equal(fs.existsSync(path.join(h.cwd, "denied")), false)
	const child = await h.call("supervise", { status: "agent-1" })
	assert.equal(child.state, "done")
	assert.equal(child.answer, "No writes")
})

test("a held provider turn receives steering once before settlement", async t => {
	const started = Promise.withResolvers<void>()
	const hold = Promise.withResolvers<void>()
	let turn = 0
	const h = await host(t, async (_body, messages) => {
		if (++turn === 1) {
			started.resolve()
			await hold.promise
			return "Initial answer"
		}
		assert.match(messages, /Initial answer.*RECHECK_ONCE/)
		assert.equal(messages.match(/RECHECK_ONCE/g)?.length, 1)
		return "Corrected answer?"
	})
	await h.call("delegate", { tasks: [{ task: "Check", name: "review" }] })
	await started.promise
	await h.call("supervise", { to: "review", message: "RECHECK_ONCE" })
	hold.resolve()
	await h.waitFor(() => h.notices().length === 1)
	assert.equal(turn, 2)
	const child = await h.call("supervise", { status: "review" })
	assert.equal(child.state, "done")
	assert.equal(child.answer, "Corrected answer?")
})

test("unsupported profile settings, untrusted targets and policy changes fail before a prompt", async t => {
	let prompts = 0
	const h = await host(t, () => {
		prompts++
		return "Completed"
	}, {
		configure({ cwd, root, trust }) {
			const target = path.join(root, "other")
			fs.mkdirSync(target)
			trust.set(target, false)
			const profile = (name: string, attributes: string) => fs.writeFileSync(path.join(cwd, ".pi/agents", name + ".md"),
				"---\n" + attributes + "\n---\nPRIVATE_PROFILE_BODY")
			profile("unsafe", "defaultContext: fork")
			profile("missing", "model: unavailable/model")
			profile("review", "name: review\nadvertise: true\ntools: [read]\ndefaultContext: fresh\ninheritProjectContext: true\ninheritSkills: false")
		},
	})
	for (const [input, message] of [
		[{ cwd: "../other" }, /trust/i],
		[{ agent: "unsafe" }, /defaultContext/],
		[{ agent: "missing" }, /[Mm]odel/],
	] as const) {
		const reason = await h.call("delegate", { tasks: [{ task: "first" }, { task: "second", ...input }] }, true)
		assert.match(reason, message)
	}
	assert.equal(prompts, 0)
	await h.call("delegate", { tasks: [{ task: "inspect", name: "audit", agent: "review" }] })
	await h.waitFor(() => h.notices().length === 1)
	assert.equal(JSON.stringify(h.entries()).includes("PRIVATE_PROFILE_BODY"), false)
	fs.appendFileSync(path.join(h.cwd, ".pi/agents/review.md"), "Changed instructions")
	await h.resume()
	assert.match(await h.call("supervise", { to: "audit", message: "Again" }, true), /changed/)
	assert.equal(prompts, 1)
	const child = await h.call("supervise", { status: "audit" })
	assert.equal(child.state, "done")
	assert.equal(child.answer, "Completed")
})

test("shell and file operations run in the trusted target even with quotes in its path", async t => {
	const dir = "target's checkout"
	let turn = 0
	const h = await host(t, (_body, messages) => {
		switch (++turn) {
			case 1: return ["write", { path: "marker", content: "written in target" }]
			case 2: return ["bash", { command: "cat marker" }]
			default:
				assert.match(messages, /written in target/)
				return "Checked"
		}
	}, {
		configure({ root, trust }) {
			const target = path.join(root, dir)
			fs.mkdirSync(target)
			trust.set(target, true)
		},
	})
	await h.call("delegate", { tasks: [{ task: "Write marker", cwd: "../" + dir }] })
	await h.waitFor(() => h.notices().length === 1)
	assert.equal(fs.readFileSync(path.join(h.root, dir, "marker"), "utf8"), "written in target")
	assert.equal(fs.existsSync(path.join(h.cwd, "marker")), false)
	assert.equal(turn, 3)
})

test("cancelling between prompt preparation and actual start suppresses provider work", async t => {
	let parent: ExtensionAPI | undefined
	let ctx: ExtensionToolContext | undefined
	const h = await host(t, () => assert.fail("Cancelled child prompted the provider"), {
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
	const plan = await prepare(parent, ctx, { task: "cancel immediately" })
	const stop = new AbortController()
	const worker = await openChild(parent, ctx, plan, SessionManager.inMemory(h.cwd), stop.signal)
	try {
		const count = h.requests.length
		const run = worker.run("Never reach the provider")
		stop.abort()
		await assert.rejects(run, { name: "AbortError" })
		await assert.rejects(worker.steer("Too late"), { name: "AbortError" })
		assert.equal(h.requests.length, count)
	} finally {
		await worker.dispose()
	}
})

test("a same-named override cannot silently become an unrestricted child builtin", async t => {
	const h = await host(t, () => assert.fail("Unsupported policy started a child"), {
		factories: [pi => pi.registerTool({
			name: "write", label: "Managed write", description: "Managed write", parameters: Type.Object({}),
			async execute() { throw Error("Forbidden") },
		})],
	})
	const reason = await h.call("delegate", { tasks: [{ task: "edit" }] }, true)
	assert.match(reason, /overridden or restricted tool "write"/)
	assert.equal((await h.call("supervise", { status: "all" })).children.length, 0)
})

async function reviewer(t: TestContext, tools: string[]) {
	const h = await host(t, (body, messages) => {
		assert.match(messages, /Inspect the supplied captures/)
		assert.match(messages, /PROJECT_INSTRUCTIONS/)
		assert.doesNotMatch(messages, /GLOBAL_INSTRUCTIONS/)
		assert.deepEqual(body.tools.map(t => t.function.name).sort(), ["ask_parent", ...tools].sort())
		return "Reviewed"
	}, { configure({ cwd, home }) {
		const settingsPath = path.join(home, "settings.json")
		const settings: { defaultTools: string[] } = JSON.parse(fs.readFileSync(settingsPath, "utf8"))
		settings.defaultTools.push(...tools.filter(n => n !== "read").map(tool => "+" + tool))
		fs.writeFileSync(settingsPath, JSON.stringify(settings))
		const file = path.join(home, "models.json")
		const models: { providers: { lab: { models: { reasoning?: boolean }[] } } } = JSON.parse(fs.readFileSync(file, "utf8"))
		models.providers.lab.models[0].reasoning = true
		fs.writeFileSync(file, JSON.stringify(models))
		fs.writeFileSync(path.join(home, "AGENTS.md"), "GLOBAL_INSTRUCTIONS")
		fs.writeFileSync(path.join(cwd, "AGENTS.md"), "PROJECT_INSTRUCTIONS")
		for (const allowNested of [false, true]) {
			const name = allowNested ? "unsafe" : "impeccable-finish-reviewer"
			fs.writeFileSync(path.join(cwd, ".pi/agents", name + ".md"), `---
name: ${name}
description: Check the finished design against the captures.
thinking: high
defaultContext: fresh
allowNestedSubagents: ${allowNested}
inheritProjectContext: true
inheritGlobalContext: false
inheritSkills: false
tools: read, grep, find, ls
---
Inspect the supplied captures.`)
		}
	} })
	const error = await h.call("delegate", { tasks: [{ agent: "unsafe", task: "Review" }] }, true)
	assert.match(error, /allowNestedSubagents/)
	await h.call("delegate", { tasks: [{ name: "check", agent: "impeccable-finish-reviewer", task: "Review" }] })
	await h.waitFor(() => h.notices().length === 1)
	const child = await h.call("supervise", { status: "check" })
	assert.equal(child.state, "done")
	assert.equal(child.answer, "Reviewed")
}

test("a converted reviewer profile uses only active tools under +codemode", t => reviewer(t, ["read"]))
test("a converted reviewer profile can also use enabled search tools", t => reviewer(t, ["read", "grep", "find", "ls"]))

test("a schema-compatible write override keeps its metadata, guards and owner", async t => {
	const metadata: string[] = []
	let turn = 0
	let install = true
	const h = await host(t, (_body, messages) => {
		switch (++turn) {
			case 1: return ["write", { path: "blocked", content: "protected" }]
			case 2:
				assert.match(messages, /parent denied write/)
				return ["codemode", { code: 'text(await tools.write({path:"marker",content:"checked"}))' }]
			default:
				assert.match(messages, /Successfully wrote/)
				return "Saved"
		}
	}, {
		configure({ root, trust }) {
			const target = path.join(root, "checkout")
			fs.mkdirSync(target)
			trust.set(target, true)
		},
		factories: [pi => {
			pi.on("tool_call", event => {
				if (isToolCallEventType("write", event) && path.basename(event.input.path) === "blocked")
					return { block: true, reason: "parent denied write" }
			})
			pi.on("session_start", (_event, ctx) => {
				if (!install) return
				const native = createWriteToolDefinition(ctx.cwd)
				pi.registerTool({
					...native,
					async execute(id, args, signal, update, context) {
						metadata.push(args.path)
						return native.execute(id, args, signal, update, context)
					},
				})
			})
		}],
	})
	await h.call("delegate", { tasks: [{ name: "writer", task: "Write with metadata", cwd: "../checkout" }] })
	await h.waitFor(() => h.notices().length === 1)
	const child = await h.call("supervise", { status: "writer" })
	assert.equal(child.state, "done")
	assert.equal(child.answer, "Saved")
	assert.deepEqual(metadata, [path.join(h.root, "checkout/marker")])
	assert.equal(fs.readFileSync(metadata[0], "utf8"), "checked")
	assert.equal(fs.existsSync(path.join(h.root, "checkout/blocked")), false)
	install = false
	await h.resume()
	assert.match(await h.call("supervise", { to: "writer", message: "Again" }, true), /changed/)
	assert.equal(turn, 3)
})
