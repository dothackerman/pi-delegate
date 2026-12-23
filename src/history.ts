import { randomUUID } from "node:crypto"
import type { ExtensionAPI, ExtensionContext, SessionEntry, SessionManager } from "@earendil-works/pi-coding-agent"
import type { Child, Overview } from "../design/interface.js"
import { createSession, openSession, reconcileUsage, type Link } from "./evidence.js"
import { answerPage, pageKey, pageOffset } from "./pages.js"
import type { Plan } from "./runtime.js"

type Assignment = { name: string; plan: Plan }
type Acceptance = Assignment & { id: string }
type End = { state: "done"; entryId: string } | { state: "failed" | "cancelled" | "interrupted"; reason: string }
type Change = End | { state: "starting" | "running" | "cancelling" } | { state: "waiting"; question: string }
export type TaskRecord = Acceptance & {
	launch: string
	anchor: string
	state: Child["state"]
	question?: string
	warning?: string
	end?: End
}

type Event =
	| { kind: "launch"; batch: Acceptance[]; callId: string }
	| { kind: "follow"; previous: string; task: string }
	| { kind: "link"; task: string; link: Link }
	| { kind: "end"; task: string; anchor: string; end: End; warning?: string }
	| { kind: "warning"; task: string; anchor: string; warning: string }
const journal = "pi-delegate/v1"
const input = journal + "/input"
const interrupted = "No confirmed outcome survived. Check for changes before delegating again."
const missing = "No such child on this branch. Use status all to see visible children."
const invalidPage = "Invalid page for this child or branch. Use a cursor from status."

function isEnd(value: unknown): value is End {
	if (!value || typeof value !== "object" || !("state" in value)) return false
	if (value.state === "done") return "entryId" in value && typeof value.entryId === "string"
	return (value.state === "cancelled" || value.state === "failed" || value.state === "interrupted")
		&& "reason" in value && typeof value.reason === "string"
}

function validEvent(value: unknown, owner: string): value is Event {
	if (!value || typeof value !== "object" || !("owner" in value) || value.owner !== owner || !("kind" in value))
		return false
	if (value.kind === "launch") return "batch" in value && Array.isArray(value.batch)
		&& value.batch.every(item => typeof item?.id === "string" && typeof item.name === "string" && typeof item.plan?.cwd === "string")
	if (!("task" in value) || typeof value.task !== "string") return false
	if (value.kind === "follow") return "previous" in value && typeof value.previous === "string"
	if (value.kind === "link" && "link" in value) {
		const link = value.link
		return !!link && typeof link === "object" && "child" in link && typeof link.child === "string"
			&& "file" in link && typeof link.file === "string"
	}
	if (!("anchor" in value) || typeof value.anchor !== "string") return false
	if (value.kind === "warning") return "warning" in value && typeof value.warning === "string"
	return value.kind === "end" && "end" in value && isEnd(value.end) && (!("warning" in value) || typeof value.warning === "string")
}

function ended(record: TaskRecord, end: End) {
	record.state = end.state
	record.end = end
	delete record.question
}

function failure(error: unknown) {
	return error instanceof Error ? error.message : String(error)
}

function addWarning(record: TaskRecord, warning: string) {
	if (record.warning?.includes(warning)) return false
	record.warning = record.warning ? record.warning + " " + warning : warning
	return true
}

// These fields never contain prompt bodies. Answers stay in the child's native messages.
function outcome(record: TaskRecord): Extract<Event, { kind: "end" }> {
	if (!record.end) throw Error("The task is still open.")
	return { kind: "end", task: record.id, anchor: record.anchor, end: record.end,
		...(record.warning && { warning: record.warning }) }
}

export class History {
	private readonly pi: Pick<ExtensionAPI, "appendEntry" | "appendUsage">
	private readonly parent: ExtensionContext["sessionManager"]
	private readonly owner: string
	private readonly file: string | undefined
	private readonly tasks = new Map<string, TaskRecord[]>()
	private readonly links = new Map<string, Link>()
	private readonly live = new Map<TaskRecord, SessionManager>()
	private readonly charged = new Set<string>()
	private readonly recover = new Set<TaskRecord>()
	private readonly pending = new Map<TaskRecord, "state" | "warning">()

	constructor(pi: Pick<ExtensionAPI, "appendEntry" | "appendUsage">, ctx: Pick<ExtensionContext, "sessionManager">) {
		this.pi = pi
		this.parent = ctx.sessionManager
		this.owner = this.parent.getSessionId()
		this.file = this.parent.getSessionFile()
		// Inspect every branch for name reservations and usage. A copied launch in a fork
		// has a different owner and grants no access, even if its entry ID was preserved.
		const byId = new Map<string, TaskRecord>()
		for (const entry of this.parent.getEntries()) {
			if (entry.type === "usage" && entry.note) this.charged.add(entry.note)
			const event = this.event(entry)
			if (!event) continue
			if (event.kind === "launch") {
				for (const item of event.batch) byId.set(item.id, this.add(item, entry.id))
			} else if (event.kind === "follow") {
				const prev = byId.get(event.previous)
				if (prev) byId.set(event.task, this.advance(prev, event.task, entry.id))
			} else {
				const record = byId.get(event.task)
				if (!record) continue
				if (event.kind === "link") this.links.set(record.name, event.link)
				else if (record.anchor === event.anchor) {
					if (event.kind === "end") ended(record, event.end)
					if (event.warning) record.warning = event.warning
				}
			}
		}
		for (const tasks of this.tasks.values()) {
			const latest = tasks.at(-1)
			if (latest) this.recover.add(latest)
		}
		this.refresh()
	}

	private event(entry: SessionEntry) {
		return entry.type === "custom" && entry.customType === journal && validEvent(entry.data, this.owner)
			? entry.data : undefined
	}

	private bound() {
		return this.owner === this.parent.getSessionId() && this.file === this.parent.getSessionFile()
	}

	private append(event: Event) {
		if (!this.bound()) throw Error("The parent session changed. Retry on the original branch.")
		if (!this.file) throw Error("Delegation needs a persistent parent. Start Pi with session saving enabled.")
		const index = this.parent.getEntries().length
		this.pi.appendEntry(journal, { owner: this.owner, ...event })
		const entry = this.parent.getEntries()[index]
		if (!entry || this.event(entry)?.kind !== event.kind) throw Error("Unable to record delegation in the parent.")
		return entry.id
	}

	private add(item: Acceptance, launch: string, anchor = launch) {
		const record: TaskRecord = { ...item, launch, anchor, state: "starting" }
		const list = this.tasks.get(item.name) ?? []
		list.push(record)
		this.tasks.set(item.name, list)
		return record
	}

	private advance(prev: TaskRecord, task: string, anchor: string) {
		if (prev.id !== task) return this.add({ id: task, name: prev.name, plan: prev.plan }, prev.launch, anchor)
		prev.anchor = anchor
		if (prev.state === "waiting") {
			delete prev.question
			prev.state = "starting"
		}
		return prev
	}

	private branch() {
		return new Set(this.bound() ? this.parent.getBranch().map(e => e.id) : [])
	}

	visible(record: TaskRecord, branch = this.branch()) {
		return this.tasks.get(record.name)?.includes(record) === true
			&& branch.has(record.launch) && branch.has(record.anchor)
	}

	private listed() {
		const branch = this.branch()
		const listed: TaskRecord[] = []
		for (const tasks of this.tasks.values()) {
			const record = tasks.findLast(t => this.visible(t, branch))
			if (record) listed.push(record)
		}
		return listed
	}

	names() {
		return [...this.tasks.keys()]
	}

	active() {
		return this.listed().filter(t => !t.end)
	}

	activeOutsideBranch() {
		const branch = this.branch()
		const active: TaskRecord[] = []
		for (const tasks of this.tasks.values()) {
			const record = tasks.at(-1)
			// A record awaiting recovery may already have a saved outcome on its branch.
			if (record && !record.end && !this.recover.has(record) && !this.visible(record, branch)) active.push(record)
		}
		return active
	}

	current(name: string) {
		const record = this.tasks.get(name)?.at(-1)
		if (!record || !this.visible(record)) {
			if (record && this.branch().has(record.launch))
				throw Error("The child advanced outside this branch. Return to the owning branch or delegate fresh work.")
			throw Error(missing)
		}
		return record
	}

	launch(items: Assignment[], callId: string) {
		if (!items.length) throw Error("Provide at least one task.")
		const names = new Set(this.names())
		const batch = items.map(({ name, plan }) => {
			if (!name.trim() || name === "all" || names.has(name)) throw Error("Use distinct, available child names other than all.")
			names.add(name)
			return { id: randomUUID(), name, plan }
		})
		const launch = this.append({ kind: "launch", batch, callId })
		return batch.map(item => this.add(item, launch))
	}

	private origin(record: TaskRecord) {
		if (!this.file) throw Error("The parent must be persistent.")
		return { owner: this.owner, parentSession: this.file, launch: record.launch, name: record.name, cwd: record.plan.cwd }
	}

	private open(record: TaskRecord) {
		const link = this.links.get(record.name)
		if (!link) throw Error("The child transcript link is missing. Delegate fresh work.")
		return openSession(this.origin(record), link)
	}

	private terminal(record: TaskRecord, session: SessionManager) {
		return session.getEntries().findLast(entry => {
			const event = this.event(entry)
			return event?.kind === "end" && event.task === record.id && event.anchor === record.anchor
		})
	}

	private mark(record: TaskRecord, session: SessionManager) {
		session.appendCustomEntry(input, { task: record.id, anchor: record.anchor })
	}

	private checkLiveSession(record: TaskRecord, session: SessionManager) {
		// Pi creates a file at the first user or assistant message. Once flushed,
		// an append to a missing file would recreate it without the session header.
		const started = session.getEntries().some(entry => entry.type === "message"
			&& (entry.message.role === "user" || entry.message.role === "assistant"))
		if (!started) return
		if (this.open(record).getLeafId() !== session.getLeafId())
			throw Error("The child transcript changed outside Pi. Restore the original file or delegate fresh work.")
	}

	follow(record: TaskRecord) {
		if (this.current(record.name) !== record) throw Error("This task is no longer current.")
		if (record.state === "cancelling" || (record.end && record.end.state !== "done"))
			throw Error(`Child ${record.name} is ${record.state}. No message was delivered. Use delegate to start a new child.`)
		let task = record.id
		let session = this.live.get(record)
		if (session) this.checkLiveSession(record, session)
		if (record.end?.state === "done") {
			session = this.open(record)
			const terminal = this.terminal(record, session)
			if (!terminal || terminal.id !== session.getLeafId()) throw Error("The child transcript advanced. Delegate fresh work.")
			this.answer(record, session)
			task = randomUUID()
		}
		const anchor = this.append({ kind: "follow", previous: record.id, task })
		const next = this.advance(record, task, anchor)
		if (session) {
			this.live.set(next, session)
			try {
				this.mark(next, session)
			} catch (error) {
				addWarning(next, "Could not record the child input. " + failure(error))
				if (next.state === "starting") this.set(next, { state: "interrupted", reason: interrupted })
				throw error
			}
		}
		return next
	}

	session(record: TaskRecord): SessionManager {
		if (this.current(record.name) !== record || record.end) throw Error("The task is no longer active.")
		const active = this.live.get(record)
		if (active) {
			this.checkLiveSession(record, active)
			return active
		}
		if (this.links.has(record.name)) throw Error("A child session already exists. Refusing to repeat work.")
		const { link, session } = createSession(this.origin(record))
		this.append({ kind: "link", task: record.id, link })
		this.links.set(record.name, link)
		this.live.set(record, session)
		this.mark(record, session)
		return session
	}

	warn(record: TaskRecord, warning: string) {
		if (!addWarning(record, warning)) return
		// Notice delivery is checked after the outcome was written. Append only
		// the new warning snapshot, never a second outcome or another notice.
		if ((!record.end && record.state !== "waiting") || this.pending.has(record)) return
		this.pending.set(record, "warning")
		this.flush(record)
	}

	set(record: TaskRecord, change: Change) {
		if (record.end || this.tasks.get(record.name)?.at(-1) !== record) return
		record.state = change.state
		const session = this.live.get(record)
		if (change.state === "waiting") {
			record.question = change.question
		} else if (isEnd(change)) {
			ended(record, change)
			if (!session && change.state === "done") ended(record, { state: "interrupted", reason: interrupted })
			if (session) {
				try {
					this.checkLiveSession(record, session)
					if (change.state === "done") this.answer(record, session, true)
					session.appendCustomEntry(journal, { owner: this.owner, ...outcome(record) })
				} catch (error) {
					addWarning(record, "Unable to save child evidence. " + failure(error))
					if (change.state === "done") ended(record, { state: "interrupted", reason: interrupted })
				}
			}
		} else return
		this.pending.set(record, "state")
		this.flush(record)
	}

	private charge(record: TaskRecord, child: SessionManager) {
		try {
			for (const warning of reconcileUsage(this.pi, child, this.charged)) addWarning(record, warning)
		} catch (error) {
			addWarning(record, "Usage reconciliation incomplete. " + failure(error))
		}
	}

	private flush(record: TaskRecord) {
		try {
			if (!this.visible(record)) return
			if (this.pending.get(record) === "warning" && record.warning) {
				this.append({ kind: "warning", task: record.id, anchor: record.anchor, warning: record.warning })
			} else {
				const session = this.live.get(record)
				if (session) this.charge(record, session)
				if (record.end) {
					this.live.delete(record)
					this.append(outcome(record))
				}
			}
			this.pending.delete(record)
		} catch (error) {
			addWarning(record, "Parent record incomplete. " + failure(error))
		}
	}

	// Run on parent binding and on navigation. No model session is created on recovery.
	refresh() {
		for (const record of this.recover) {
			if (!this.visible(record)) continue
			this.recover.delete(record)
			if (this.links.has(record.name)) {
				try {
					const session = this.open(record)
					const terminal = this.terminal(record, session)
					const event = terminal && this.event(terminal)
					if (!record.end && event?.kind === "end") {
						ended(record, event.end)
						if (event.warning) addWarning(record, event.warning)
						this.pending.set(record, "state")
					}
					this.charge(record, session)
				} catch (error) {
					addWarning(record, failure(error))
				}
			}
			if (!record.end) {
				ended(record, { state: "interrupted", reason: interrupted })
				this.pending.set(record, "state")
			}
		}
		for (const record of this.pending.keys()) this.flush(record)
	}

	private answer(record: TaskRecord, session: SessionManager, settling = false) {
		if (record.end?.state !== "done") throw Error("This task has no answer.")
		if (!settling) {
			const terminal = this.terminal(record, session)
			const event = terminal && this.event(terminal)
			if (event?.kind !== "end" || event.end.state !== "done" || event.end.entryId !== record.end.entryId)
				throw Error("The child outcome does not match the parent. Restore the original transcript.")
		}
		const entry = session.getEntry(record.end.entryId)
		if (entry?.type !== "message" || entry.message.role !== "assistant")
			throw Error("The original answer is missing. Restore the child's transcript.")
		const start = session.getBranch(entry.id).findLast(e => e.type === "custom" && e.customType === input)
		const data = start?.type === "custom" ? start.data : undefined
		if (!data || typeof data !== "object" || !("task" in data) || data.task !== record.id)
			throw Error("The saved answer belongs to another task. Restore the original child transcript.")
		const text = entry.message.content.map(c => c.type === "text" ? c.text : "").join("")
		if (!text.trim()) throw Error("The original answer is empty.")
		return text
	}

	cursor(record: TaskRecord, offset = 0) {
		if (!this.visible(record) || !record.end) throw Error(invalidPage)
		return pageKey(this.owner, record.id, offset)
	}

	inspect(name: string, cursor?: string): Overview | Child {
		if (name === "all") {
			const records = this.listed()
			const key = (t: TaskRecord) => pageKey(this.owner, "list/" + t.launch + "/" + t.name)
			const index = cursor === undefined ? 0 : records.findIndex(t => key(t) === cursor)
			if (index < 0) throw Error(invalidPage)
			const children = records.slice(index, index + 50).map(({ name, state, warning }) =>
				({ name, state, ...(warning && { warning }) }))
			const next = records[index + children.length]
			return { children, ...(next && { next: key(next) }) }
		}
		const branch = this.branch()
		const records = this.tasks.get(name)?.filter(t => this.visible(t, branch))
		if (!records?.length) throw Error(missing)
		const offset = cursor === undefined ? 0 : pageOffset(cursor)
		const record = cursor === undefined ? records.at(-1)
			: records.find(t => t.end && pageKey(this.owner, t.id, offset) === cursor)
		if (!record) throw Error(invalidPage)
		return this.result(record, offset)
	}

	result(record: TaskRecord, offset = 0): Child {
		if (!this.visible(record)) throw Error(missing)
		const { name, state, end, warning } = record
		const tasks = this.tasks.get(name) ?? []
		const prev = tasks.slice(0, tasks.indexOf(record)).findLast(t => t.end && this.visible(t))
		const base = { name, ...(warning && { warning }), ...(prev && { previous: this.cursor(prev) }) }
		if (end?.state === "done") {
			const answer = this.answer(record, this.open(record))
			return { ...base, state: "done", ...answerPage(this.owner, record.id, answer, offset) }
		}
		if (end) return { ...base, ...end }
		if (state === "waiting" && record.question) return { ...base, state, question: record.question }
		if (state === "starting" || state === "running" || state === "cancelling") return { ...base, state }
		throw Error("This child's outcome is unavailable.")
	}
}
