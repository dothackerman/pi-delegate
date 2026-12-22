// A real Pi parent and real children, with only the provider scripted.
// Tests control ordering by releasing provider responses, never with sleep.
import assert from "node:assert/strict"
import fs from "node:fs"
import http from "node:http"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import {
	createAgentSession, createCodemodeExtension, DefaultResourceLoader, ProjectTrustStore,
	SessionManager, SettingsManager,
} from "@earendil-works/pi-coding-agent"

function stream(response, id, answer) {
	if (response.destroyed) return
	response.writeHead(200, { "content-type": "text/event-stream" })
	function chunk(delta, finish_reason = null, usage) {
		const data = {
			id: "chatcmpl-" + id, object: "chat.completion.chunk", created: 123, model: "fixture",
			choices: [{ index: 0, delta, finish_reason }], usage,
		}
		response.write("data: " + JSON.stringify(data) + "\n\n")
	}
	chunk({ role: "assistant", content: "" })
	const text = typeof answer === "string"
	if (text) chunk({ content: answer })
	else {
		const [name, args] = answer
		chunk({ tool_calls: [{ index: 0, id: "call_" + id, type: "function",
			function: { name, arguments: JSON.stringify(args) } }] })
	}
	chunk({}, text ? "stop" : "tool_calls", { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 })
	response.end("data: [DONE]\n\n")
}

export async function host(t, child, options = {}) {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "pi-delegate-"))
	const cwd = path.join(root, "project")
	const home = path.join(root, "home")
	const saved = { ...process.env }
	process.env.HOME = root
	process.env.PI_CODING_AGENT_DIR = home
	fs.mkdirSync(path.join(cwd, ".pi/agents"), { recursive: true })
	fs.mkdirSync(home)
	const requests = [], errors = [], commands = []
	let session
	const server = http.createServer(async (req, res) => {
		let raw = ""
		for await (const part of req) raw += part
		try {
			const body = JSON.parse(raw)
			const id = requests.push(body)
			if (id > 100) throw Error("Unexpected request loop")
			const messages = JSON.stringify(body.messages)
			const parent = messages.includes("PARENT_SESSION")
			const answer = parent ? commands.shift() ?? "Parent acknowledged" : await child(body, messages)
			stream(res, id, answer)
		} catch (error) {
			errors.push(error)
			stream(res, "error", "Fixture failed")
		}
	})
	t.after(() => {
		session?.dispose()
		server.closeAllConnections()
		server.close()
		for (const key of ["HOME", "PI_CODING_AGENT_DIR"]) {
			if (saved[key] === undefined) delete process.env[key]
			else process.env[key] = saved[key]
		}
		fs.rmSync(root, { recursive: true, force: true })
		assert.deepEqual(errors, [])
	})
	await new Promise(resolve => server.listen(0, "127.0.0.1", resolve))
	fs.writeFileSync(path.join(home, "models.json"), JSON.stringify({ providers: { lab: {
		baseUrl: "http://127.0.0.1:" + server.address().port + "/v1",
		api: "openai-completions", apiKey: "dummy", models: [{ id: "fixture" }],
	} } }))
	fs.writeFileSync(path.join(home, "settings.json"), JSON.stringify({
		defaultProvider: "lab", defaultModel: "fixture", retry: { enabled: false },
		defaultTools: ["+codemode"],
	}))
	const trust = new ProjectTrustStore(home)
	trust.set(cwd, true)
	if (options.configure) options.configure({ cwd, home, root, trust })

	async function start(file) {
		const settingsManager = SettingsManager.create(cwd, home, { projectTrusted: true })
		const resourceLoader = new DefaultResourceLoader({
			cwd, agentDir: home, settingsManager, noExtensions: !options.manifest,
			// Load the same TypeScript entry point as a Pi package installation.
			additionalExtensionPaths: options.adapter === false || options.manifest ? [] : [fileURLToPath(new URL("../src/index.ts", import.meta.url))],
			extensionFactories: [createCodemodeExtension({ mode: "on" }), ...(options.factories ?? [])],
		})
		await resourceLoader.reload()
		assert.deepEqual(resourceLoader.getExtensions().errors, [])
		const result = await createAgentSession({
			cwd, settingsManager, resourceLoader,
			sessionManager: file ? SessionManager.open(file) : SessionManager.create(cwd),
		})
		session = result.session
		await session.bindExtensions({ ...options.bindings, onError: e => errors.push(e.error) })
		if (options.adapter !== false) assert.ok(session.getActiveToolNames().includes("delegate"))
	}
	await start()
	const entries = () => session.sessionManager.getBranch()
	const notices = () => entries().filter(e => e.type === "custom_message" && e.customType === "pi-delegate:notice")
	async function call(name, input, expectError = false) {
		const before = entries().length
		commands.push([name, input])
		await session.prompt("PARENT_SESSION call " + name)
		const entry = entries().slice(before).find(e => e.type === "message" && e.message.role === "toolResult" && e.message.toolName === name)
		assert.ok(entry, "missing result for " + name)
		const { isError, content } = entry.message
		const text = content.map(b => b.text).join("")
		assert.equal(!!isError, expectError, text)
		return expectError || name === "codemode" ? text : JSON.parse(text)
	}
	async function waitFor(predicate) {
		const controller = new AbortController()
		const timeout = setTimeout(() => controller.abort(), 10000)
		try {
			await new Promise((resolve, reject) => {
				const unsubscribe = session.subscribe(check)
				function check() {
					if (controller.signal.aborted) {
						unsubscribe()
						reject(Error("Missing event. " + JSON.stringify({ errors, notices: notices().map(e => e.content.slice(0, 240)) })))
					} else if (predicate()) {
						unsubscribe()
						resolve()
					}
				}
				controller.signal.addEventListener("abort", check, { once: true })
				check()
			})
			await session.waitForIdle()
		} finally {
			clearTimeout(timeout)
		}
	}
	return {
		get session() { return session },
		cwd, root, home, requests, commands, notices, entries, call, waitFor,
		async resume() {
			const file = session.sessionManager.getSessionFile()
			session.dispose()
			await start(file)
		},
	}
}

// Release the scripted responses while the parent prepares input. Every outcome
// must be recorded before the parent can propose notices for that turn.
export async function finishTogether(h, parent, release, expected) {
	const finished = Promise.withResolvers()
	let outcomes = 0
	const unsubscribe = h.session.subscribe(({ type, entry }) => {
		if (type !== "entry_appended" || entry.customType !== "pi-delegate/v1" || entry.data.kind !== "end") return
		if (++outcomes === expected) finished.resolve()
	})
	const off = parent.on("before_agent_start", async () => {
		off()
		release.resolve()
		await finished.promise
	})
	try {
		await h.session.prompt("PARENT_SESSION carry on")
		assert.equal(outcomes, expected)
	} finally {
		unsubscribe()
	}
}
