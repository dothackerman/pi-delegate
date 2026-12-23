import { randomUUID } from "node:crypto"
import type { ExtensionAPI, ExtensionContext, ExtensionToolContext } from "@earendil-works/pi-coding-agent"
import type { Cancellation, Child, Control, Launch, MessageReceipt, Overview, Receipt, Summary } from "../design/interface.js"
import { History, type TaskRecord } from "./history.js"
import type { Metrics } from "./metrics.js"
import { inlineLimit, prefix } from "./pages.js"
import { openChild, prepare, type Plan, type Worker } from "./runtime.js"

export type Notice = { key: string; content: string }
export type Activity = Pick<Plan, "cwd" | "provider" | "model" | "thinking" | "agent"> & Metrics & {
	name: string
	state: "starting" | "running" | "waiting" | "cancelling"
}

type Work = {
	record: TaskRecord
	ctx: ExtensionToolContext
	input: string[]
	stop: AbortController
	worker?: Worker
	steering: Promise<void>
	settling?: boolean
	interrupted?: boolean
}

const branchInterruption = { state: "interrupted", reason: "The parent left this task's branch. Check for changes before delegating again." } as const

function reason(error: unknown) {
	const text = error instanceof Error ? error.message : String(error)
	const clipped = prefix(text, 1024)
	return clipped === text ? text : clipped + "…"
}

function allocate({ tasks }: Launch, reserved: string[]): Receipt {
	const taken = new Set(["all", ...reserved])
	for (const { name } of tasks) {
		if (name === undefined) continue
		if (taken.has(name)) throw new Error(`Child name "${name}" is reserved or in use. Choose another name or omit name.`)
		taken.add(name)
	}
	let next = 1
	function fresh() {
		while (taken.has("agent-" + next)) next++
		return "agent-" + next++
	}
	const [first, ...others] = tasks
	return { children: [first.name ?? fresh(), ...others.map(task => task.name ?? fresh())] }
}

// All changes to shared parent state are synchronous. Work that crosses an await
// checks the captured owner, input and task again before it can change them.
export class Delegation {
	private readonly history: History
	private readonly owner: string
	private readonly work = new Map<TaskRecord, Work>()
	private readonly executions = new Set<Promise<void>>()
	private readonly notices = new Map<string, TaskRecord>()
	private readonly metrics = new WeakMap<TaskRecord, Metrics>()
	private closed = false

	constructor(
		private readonly pi: ExtensionAPI,
		ctx: ExtensionContext,
		private readonly onReady: () => void,
		private readonly onActivity?: (active: readonly Activity[]) => void,
	) {
		this.owner = ctx.sessionManager.getSessionId()
		this.history = new History(pi, ctx)
	}

	private changed() {
		if (!this.onActivity || this.closed) return
		try {
			const active: Activity[] = []
			for (const record of this.history.active()) {
				const { name, state, plan: { agent, cwd, provider, model, thinking } } = record
				if (state === "starting" || state === "running" || state === "waiting" || state === "cancelling")
					active.push({ name, state, cwd, provider, model, thinking, ...(agent && { agent }), ...this.metrics.get(record) })
			}
			this.onActivity(active)
		} catch {
			// A detached display cannot change the outcome of a tool call.
		}
	}

	private bound(ctx: ExtensionContext, signal?: AbortSignal) {
		signal?.throwIfAborted()
		if (this.closed || ctx.sessionManager.getSessionId() !== this.owner)
			throw new Error("The parent session changed. Retry in the original Pi session.")
	}

	async delegate(input: Launch, callId: string, ctx: ExtensionToolContext, signal?: AbortSignal): Promise<Receipt> {
		this.bound(ctx, signal)
		const leaf = ctx.sessionManager.getLeafId()
		const plans = await Promise.all(input.tasks.map(async (task, i) => {
			try {
				return await prepare(this.pi, ctx, task)
			} catch (error) {
				throw Error(`No children started. Task ${i + 1} of ${input.tasks.length}: ${reason(error)}`)
			}
		}))
		this.bound(ctx, signal)
		if (leaf && !ctx.sessionManager.getBranch().some(e => e.id === leaf))
			throw new Error("The parent branch changed during preflight. Launch again on the intended branch.")
		const receipt = allocate(input, this.history.names())
		const records = this.history.launch(plans.map((plan, i) => ({ name: receipt.children[i], plan })), callId)
		for (const [i, record] of records.entries()) this.start(record, input.tasks[i].task, ctx)
		this.changed()
		return receipt
	}

	async supervise(input: Control, ctx: ExtensionToolContext, signal?: AbortSignal):
		Promise<Child | Overview | MessageReceipt | Cancellation> {
		this.bound(ctx, signal)
		if (input.status !== undefined) return this.history.inspect(input.status, input.cursor)
		if (input.cancel !== undefined) {
			const targets = typeof input.cancel === "string" ? [input.cancel] : input.cancel
			const [first, ...others] = targets.map(name => this.history.current(name))
			const children: Cancellation["children"] = [this.cancel(first), ...others.map(record => this.cancel(record))]
			this.changed()
			return { children }
		}
		const { to, message } = input
		const record = this.history.current(to)
		if (record.state === "done" || record.state === "waiting") {
			const anchor = record.anchor
			await prepare(this.pi, ctx, { task: message, cwd: record.plan.cwd }, record.plan)
			this.bound(ctx, signal)
			if (this.history.current(to) !== record || record.anchor !== anchor)
				throw new Error(`Child ${to} changed during setup. Check its status before sending the message again.`)
			this.ensureOpen(record)
			const next = this.history.follow(record)
			if (next === record) this.dropQuestion(record)
			this.start(next, message, ctx)
			this.changed()
		} else {
			this.ensureOpen(record)
			const work = this.work.get(record)
			if (!work || work.settling) throw new Error(`Child ${to} is unavailable. Check its status.`)
			this.history.follow(record)
			if (!work.worker) work.input.push(message)
			else {
				const worker = work.worker
				work.steering = work.steering.then(async () => {
					this.checkBranch(work)
					if (!work.stop.signal.aborted) await worker.steer(message)
				}).catch(error => {
					if (!this.closed && !work.stop.signal.aborted)
						this.history.warn(record, "Could not confirm steering. " + reason(error))
				})
				await work.steering
			}
		}
		return { to, accepted: true }
	}

	private ensureOpen({ name, state }: TaskRecord) {
		if (state === "cancelling" || state === "failed" || state === "cancelled" || state === "interrupted") {
			const problem = state === "cancelling" ? "is stopping" : "was " + state
			throw new Error(`Child ${name} ${problem}. No message was delivered. Use delegate to start a new child.`)
		}
	}

	private start(record: TaskRecord, prompt: string, ctx: ExtensionToolContext) {
		const work: Work = { record, ctx, input: [prompt], stop: new AbortController(), steering: Promise.resolve() }
		this.work.set(record, work)
		const execution = this.run(work).catch(error => {
			// A finalization failure must not reject an unobserved background promise.
			this.history.warn(record, "Could not finalize delegation. " + reason(error))
			this.history.set(record, { state: "interrupted", reason: "Check the child transcript before retrying." })
		}).finally(() => {
			if (this.work.get(record) === work) this.work.delete(record)
			this.executions.delete(execution)
		})
		this.executions.add(execution)
	}

	private checkBranch(work: Work) {
		if (!this.closed && !work.interrupted && !this.history.visible(work.record)) this.interrupt(work.record)
	}

	private async run(work: Work) {
		const { record, stop, ctx } = work
		let outcome: Parameters<History["set"]>[1]
		try {
			const plan = await prepare(this.pi, ctx, { task: work.input[0], cwd: record.plan.cwd }, record.plan)
			this.checkBranch(work)
			stop.signal.throwIfAborted()
			const manager = this.history.session(record)
			const observe = this.onActivity ? (metrics: Metrics) => {
				if (this.closed || record.end || stop.signal.aborted) return
				this.metrics.set(record, metrics)
				this.changed()
			} : undefined
			work.worker = await openChild(this.pi, ctx, plan, manager, stop.signal, observe)
			this.checkBranch(work)
			stop.signal.throwIfAborted()
			this.history.set(record, { state: "running" })
			this.changed()
			outcome = await work.worker.run(work.input.join("\n\n"))
		} catch (error) {
			outcome = { state: "failed", reason: reason(error) }
		}
		work.settling = true
		try {
			await work.steering
		} finally {
			try {
				await work.worker?.dispose()
			} catch (error) {
				this.history.warn(record, "Could not release child resources. " + reason(error))
			}
		}
		this.checkBranch(work)
		if (work.interrupted) outcome = branchInterruption
		else if (this.closed) outcome = { state: "interrupted", reason: "The parent session closed before completion." }
		else if (stop.signal.aborted) outcome = { state: "cancelled", reason: "Cancelled by the parent." }
		this.work.delete(record)
		this.history.set(record, outcome)
		this.changed()
		this.notify(record)
	}

	private interrupt(record: TaskRecord) {
		this.dropQuestion(record)
		const work = this.work.get(record)
		if (work) {
			work.interrupted = true
			this.history.set(record, { state: "cancelling" })
			work.stop.abort()
		} else {
			this.history.set(record, branchInterruption)
			this.notify(record)
		}
	}

	private cancel(record: TaskRecord): Summary {
		const work = this.work.get(record)
		if (record.state === "starting" || record.state === "waiting" || record.state === "running") {
			this.dropQuestion(record)
			if (work) {
				this.history.set(record, { state: "cancelling" })
				work.stop.abort()
			} else {
				this.history.set(record, { state: "cancelled", reason: "Cancelled by the parent." })
				this.notify(record)
			}
		}
		return { name: record.name, state: record.state }
	}

	private dropQuestion(record: TaskRecord) {
		for (const [key, target] of this.notices) if (target === record) this.notices.delete(key)
	}

	private notify(record: TaskRecord) {
		if (this.closed) return
		this.notices.set(randomUUID(), record)
		if (this.history.visible(record)) this.onReady()
	}

	pending(): Notice[] {
		if (this.closed || !this.notices.size) return []
		const ready = [...this.notices].filter(([, record]) => this.history.visible(record))
		if (!ready.length) return []
		const active = this.history.active()
		const sizes: number[] = []
		const outcomes = ready.map(([key, record]) => {
			try {
				const child = this.history.result(record)
				if (child.state === "done") sizes.push(Buffer.byteLength(child.answer))
				return { key, record, child }
			} catch (error) {
				// Missing evidence for one child must not suppress other ready results.
				return { key, content: `Child ${JSON.stringify(record.name)}. Outcome unavailable. ${reason(error)}` }
			}
		})
		const budget = inlineLimit(sizes)
		return outcomes.map(outcome => {
			if (outcome.content !== undefined) return { key: outcome.key, content: outcome.content }
			const { key, record, child } = outcome
			const siblings = active.filter(r => r.launch === record.launch && r.name !== record.name)
			const remaining = siblings.slice(0, 8).map(r => JSON.stringify(r.name)).join(", ")
			let body = ""
			if (child.state === "done") {
				body = prefix(child.answer, budget)
				const cursor = body === child.answer ? child.next : this.history.cursor(record, Buffer.byteLength(body))
				if (cursor) body += "\nContinue via supervise " + JSON.stringify({ status: child.name, cursor })
			} else if (child.state === "waiting") body = "Clarification requested. " + child.question
			else if ("reason" in child) body = child.reason
			const tail = siblings.length > 8 ? " and more (supervise status all)" : ""
			const content = [
				`Child ${JSON.stringify(child.name)} (${child.state}). Open in this batch: ${remaining || "none"}${tail}.`,
				body, child.warning,
			].filter(Boolean).join("\n")
			return { key, content }
		})
	}

	retire(key: string, warning?: string) {
		const record = this.notices.get(key)
		if (record && warning) this.history.warn(record, warning)
		this.notices.delete(key)
	}

	refresh(ctx: ExtensionContext) {
		this.bound(ctx)
		this.history.refresh()
		for (const record of this.history.activeOutsideBranch()) this.interrupt(record)
		this.changed()
	}

	async shutdown() {
		this.closed = true
		for (const work of this.work.values()) work.stop.abort()
		await Promise.allSettled(this.executions)
		this.notices.clear()
	}
}
