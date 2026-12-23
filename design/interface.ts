// Caller contract for v1. Successful calls return data. Invalid calls are Pi tool errors.
type Nonempty<T> = readonly [T, ...T[]]
export type Task = { task: string; agent?: string; name?: string; cwd?: string }
export type Launch = { tasks: Nonempty<Task> }
export type Receipt = { children: Nonempty<string> }

type Status = { status: string; cursor?: string; to?: never; message?: never; cancel?: never }
type FollowUp = { to: string; message: string; status?: never; cursor?: never; cancel?: never }
type Cancel = { cancel: string | Nonempty<string>; status?: never; cursor?: never; to?: never; message?: never }
export type Control = Status | FollowUp | Cancel

export type Outcome =
	| { state: "done"; answer: string; next?: string }
	| { state: "failed" | "cancelled" | "interrupted"; reason: string }
export type Child = { name: string; previous?: string; warning?: string } & (
	| { state: "starting" | "running" | "cancelling" }
	| { state: "waiting"; question: string }
	| Outcome
)
export type Summary = Pick<Child, "name" | "state" | "warning">
export type Overview = { children: readonly Summary[]; next?: string }
export type MessageReceipt = { to: string; accepted: true }
export type Cancellation = { children: Nonempty<Summary> }

export interface Tools {
	delegate(input: Launch): Promise<Receipt>
	supervise(input: Status & { status: "all" }): Promise<Overview>
	supervise<const N extends string>(input: Status & { status: N }): Promise<"all" extends N ? Child | Overview : Child>
	supervise(input: FollowUp): Promise<MessageReceipt>
	supervise(input: Cancel): Promise<Cancellation>
	supervise(input: Control): Promise<Child | Overview | MessageReceipt | Cancellation>
}
