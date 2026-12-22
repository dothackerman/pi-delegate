import assert from "node:assert/strict"
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { SessionManager } from "@earendil-works/pi-coding-agent"
import { History } from "../dist/src/history.js"

const usage = {
	input: 5, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 6,
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
}

function bind(manager) {
	return new History({
		appendEntry: (...args) => manager.appendCustomEntry(...args),
		appendUsage: ({ kind, provider, model, usage, note }) => manager.appendUsage(kind, provider, model, usage, note),
	}, { sessionManager: manager })
}

function fixture(t) {
	const home = mkdtempSync(join(tmpdir(), "delegate-history-"))
	const before = process.env.PI_CODING_AGENT_DIR
	process.env.PI_CODING_AGENT_DIR = home
	t.after(() => {
		if (before) process.env.PI_CODING_AGENT_DIR = before
		else delete process.env.PI_CODING_AGENT_DIR
		rmSync(home, { recursive: true, force: true })
	})
	const parent = SessionManager.create(home)
	const start = user(parent, "delegate")
	const plan = { cwd: home, provider: "lab", model: "test", thinking: "off", tools: [] }
	const history = bind(parent)
	const [task] = history.launch([{ name: "review", plan }], "call-0")
	const resume = () => bind(SessionManager.open(parent.getSessionFile()))
	return { parent, history, task, start, resume }
}

function user(session, content) {
	return session.appendMessage({ role: "user", content, timestamp: Date.now() })
}

function answer(session, text) {
	return session.appendMessage({
		role: "assistant", api: "openai-completions", provider: "lab", model: "test", stopReason: "stop",
		content: [{ type: "text", text }], timestamp: Date.now(), usage,
	})
}

function finish(history, task, text) {
	const session = history.session(task)
	user(session, "the task body")
	const entryId = answer(session, text)
	history.set(task, { state: "done", entryId })
	return session
}

test("Unicode pages keep their outcome through continuation, cancellation and two restarts", t => {
	const { history, task, resume, parent } = fixture(t)
	const long = "x".repeat(16383) + "🪁" + "Zürich ÄÖÜ".repeat(3000)
	const original = finish(history, task, long)
	let page = history.inspect("review")
	assert.equal(Buffer.byteLength(page.answer), 16383)
	const cursor = history.cursor(task)
	assert(!readFileSync(parent.getSessionFile(), "utf8").includes("the task body"))
	const continued = history.follow(task)
	assert.notEqual(continued.id, task.id)
	assert.equal(history.inspect("review").previous, cursor)
	const second = finish(history, continued, "revision")
	assert.equal(second.getSessionId(), original.getSessionId())
	history.set(task, { state: "cancelled", reason: "late callback" })
	assert.equal(history.inspect("review").answer, "revision")
	const next = resume()
	const third = next.follow(next.current("review"))
	next.set(third, { state: "cancelled", reason: "stop" })
	const final = resume()
	const cancellation = final.inspect("review")
	assert.equal(cancellation.state, "cancelled")
	assert.throws(() => final.follow(final.current("review")), /cancelled/)
	const revision = final.inspect("review", cancellation.previous)
	assert.equal(revision.answer, "revision")
	assert.equal(revision.previous, cursor)
	let result = page.answer
	while (page.next) {
		page = final.inspect("review", page.next)
		assert(Buffer.byteLength(page.answer) <= 16384)
		result += page.answer
	}
	assert.equal(result, long)
	assert.throws(() => final.inspect("review", cursor + "x"), /Invalid page/)
	assert.throws(() => final.inspect("all", cursor), /Invalid page/)
	const other = final.launch([{ name: "other", plan: task.plan }], "call-1")[0]
	assert.throws(() => final.inspect(other.name, cursor), /Invalid page/)
})

test("restarting a parent midway through a continuation never attributes the preceding answer to the new task", t => {
	const { history, task, resume } = fixture(t)
	finish(history, task, "before")
	history.follow(task)
	const current = resume()
	assert.equal(current.inspect("review").state, "interrupted")
	assert.equal(current.inspect("review", current.inspect("review").previous).answer, "before")
	assert.throws(() => current.follow(current.current("review")), /interrupted/)
	assert.equal(resume().inspect("review").state, "interrupted")
})

test("a branch sharing the launch sees the earlier answer only, a fork inherits no control", t => {
	const { history, task, parent, start } = fixture(t)
	finish(history, task, "first")
	const original = parent.getLeafId()
	const continued = history.follow(task)
	finish(history, continued, "private")
	const foreign = history.cursor(continued)
	const advanced = parent.getLeafId()
	parent.branch(original)
	user(parent, "other branch")
	assert.equal(history.inspect("review").answer, "first")
	assert.throws(() => history.current("review"), /advanced/)
	assert.throws(() => history.inspect("review", foreign), /Invalid page/)
	assert(!history.visible(continued))
	const fork = SessionManager.forkFrom(parent.getSessionFile(), parent.getCwd(), join(parent.getCwd(), "fork"))
	assert.deepEqual(bind(fork).inspect("all").children, [])
	parent.branch(start)
	assert.deepEqual(history.inspect("all").children, [])
	assert.throws(() => history.launch([{ name: task.name, plan: task.plan }], "call"), /distinct/)
	parent.branch(advanced)
	assert.equal(history.inspect("review").answer, "private")
})

test("deferred parent writes are recovered from the child without duplicate usage", t => {
	const { history, task, start, parent, resume } = fixture(t)
	const session = history.session(task)
	user(session, "go")
	const entryId = answer(session, "ready")
	parent.branch(start)
	history.set(task, { state: "done", entryId })
	assert.equal(parent.getEntries().filter(e => e.type === "usage").length, 0)
	assert.throws(() => history.result(task), /No such child/)
	// The persisted parent file still ends at the link. Simulate host loss before a parent outcome write.
	assert.equal(resume().inspect("review").answer, "ready")
	assert.equal(resume().inspect("review").answer, "ready")
	const saved = SessionManager.open(parent.getSessionFile()).getEntries().filter(e => e.type === "usage")
	assert.equal(saved.length, 1)
	assert.equal(saved[0].usage.totalTokens, 6)
})

test("a crash after provider work preserves assistant, summary, tool and explicit usage once each", t => {
	const { history, task, parent, resume } = fixture(t)
	const session = history.session(task)
	const prompt = user(session, "go")
	answer(session, "unconfirmed")
	session.appendUsage("extra", "lab", "model", usage)
	session.appendMessage({ role: "toolResult", toolCallId: "a", toolName: "fixture", content: [], isError: false, timestamp: Date.now(), usage })
	session.appendCompaction("summary", prompt, 1, undefined, false, usage)
	session.branchWithSummary(prompt, "branch", undefined, false, usage)
	for (let i = 0; i < 2; i++) {
		const child = resume().inspect("review")
		assert.equal(child.state, "interrupted")
		assert.match(child.warning, /attribution/)
		const entries = SessionManager.open(parent.getSessionFile()).getEntries().filter(e => e.type === "usage")
		assert.equal(entries.length, 5)
		assert.equal(new Set(entries.map(e => e.note)).size, 5)
	}
})

test("a clarification stays in its task and an off-branch input blocks access", t => {
	const { history, task, parent } = fixture(t)
	const session = history.session(task)
	user(session, "go")
	history.set(task, { state: "waiting", question: "What target?" })
	assert.equal(history.inspect("review").question, "What target?")
	assert.deepEqual(history.active(), [task])
	const before = parent.getLeafId()
	assert.equal(history.follow(task), task)
	assert.equal(history.inspect("review").state, "queued")
	assert.equal(history.inspect("review").question, undefined)
	finish(history, task, "fine")
	parent.branch(before)
	assert.throws(() => history.inspect("review"), /No such child/)
	assert.throws(() => history.current("review"), /advanced/)
})

test("pre-file cancellation survives and inspection rejects missing, replaced, empty or advanced child transcripts", t => {
	const { history, task, resume } = fixture(t)
	const record = history.launch([{ name: "queued", plan: task.plan }], "call")[0]
	history.set(record, { state: "cancelled", reason: "stop" })
	const child = finish(history, task, "ready")
	assert.equal(resume().inspect("queued").state, "cancelled")
	const file = child.getSessionFile()
	const raw = readFileSync(file, "utf8")
	user(child, "external change")
	assert.throws(() => history.follow(task), /advanced/)
	writeFileSync(file, raw.replace(child.getSessionId(), "bogus"))
	assert.throws(() => history.follow(task), /identity/)
	writeFileSync(file, "")
	assert.throws(() => history.inspect("review"), /missing/)
	assert.equal(readFileSync(file, "utf8"), "")
	rmSync(file)
	assert.throws(() => history.follow(task), /missing/)
	symlinkSync("other.jsonl", file)
	assert.throws(() => history.inspect("review"), /unsafe/)
})

test("an ephemeral parent can bind but cannot launch work", () => {
	const h = bind(SessionManager.inMemory())
	assert.throws(() => h.launch([{ name: "review", plan: {} }], "call"), /persistent/)
})

test("a deferred outcome is written once when its branch becomes eligible again", t => {
	const { history, task, parent, start } = fixture(t)
	const session = history.session(task)
	user(session, "go")
	const entryId = answer(session, "old branch")
	const branch = parent.getLeafId()
	parent.branch(start)
	user(parent, "new branch")
	history.set(task, { state: "done", entryId })
	history.refresh()
	const usage = () => parent.getEntries().filter(e => e.type === "usage")
	assert.deepEqual(usage(), [])
	parent.branch(branch)
	history.refresh()
	history.refresh()
	assert.equal(usage().length, 1)
	assert.equal(history.inspect("review").answer, "old branch")
})

test("the overview pages in acceptance order, scoped to the active branch", t => {
	const { history, parent, task } = fixture(t)
	const branch = parent.getLeafId()
	const batch = Array.from({ length: 51 }, (_, i) => ({ name: "child-" + i, plan: task.plan }))
	history.launch(batch, "batch")
	const page = history.inspect("all")
	assert.equal(page.children.length, 50)
	assert.equal(page.children[0].name, "review")
	assert.deepEqual(history.inspect("all", page.next).children.map(c => c.name), ["child-49", "child-50"])
	parent.branch(branch)
	assert.throws(() => history.inspect("all", page.next), /Invalid page/)
})

test("a changed child marker or outcome is rejected before reusing the conversation", t => {
	const { history, task, parent } = fixture(t)
	const child = finish(history, task, "ready")
	const file = child.getSessionFile()
	const raw = readFileSync(file, "utf8")
	writeFileSync(file, raw.replace('"name":"review"', '"name":"other"'))
	assert.throws(() => history.inspect("review"), /identity/)
	writeFileSync(file, raw.replace('"entryId":"', '"entryId":"other'))
	const before = parent.getLeafId()
	assert.throws(() => history.follow(task), /match/)
	assert.equal(parent.getLeafId(), before)
})

test("a missing or changed transcript leaves the clarification open and records no reply", t => {
	const { history, task, parent } = fixture(t)
	const child = history.session(task)
	user(child, "review")
	history.set(task, { state: "waiting", question: "Scope?" })
	const file = child.getSessionFile()
	const saved = readFileSync(file)
	const before = parent.getLeafId()
	user(SessionManager.open(file), "outside input")
	assert.throws(() => history.follow(task), /changed outside/)
	rmSync(file)
	assert.throws(() => history.follow(task), /missing/)
	assert.equal(parent.getLeafId(), before)
	assert.equal(history.inspect("review").question, "Scope?")
	assert.throws(() => readFileSync(file), { code: "ENOENT" })
	writeFileSync(file, saved)
	assert.equal(history.follow(task), task)
	assert.equal(task.state, "queued")
})

test("steering preserves the active manager and checks the file once Pi has flushed it", t => {
	const { history, task } = fixture(t)
	const child = history.session(task)
	history.set(task, { state: "running" })
	assert.equal(history.follow(task), task)
	user(child, "review")
	history.follow(task)
	assert.equal(history.session(task), child)
	rmSync(child.getSessionFile())
	assert.throws(() => history.follow(task), /missing/)
	history.set(task, { state: "cancelled", reason: "stop" })
	assert.equal(history.inspect("review").state, "cancelled")
	assert.match(task.warning, /missing/)
	assert.throws(() => readFileSync(child.getSessionFile()), { code: "ENOENT" })
})
