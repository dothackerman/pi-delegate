// Design contract for successful calls. Pi reports invalid calls as tool errors.
export type Task = { agent: string; task: string; cwd?: string }
export type Launch = { tasks: readonly [Task, ...Task[]]; background?: boolean }
export type GroupId = `g${bigint}`
export type ChildId = `${GroupId}.${bigint}`

type Identity = { id: ChildId; agent: string }
export type Outcome = Identity & (
	| { state: "done"; answer: string; next?: number }
	| { state: "failed" | "cancelled" | "interrupted"; reason: string }
)
export type Child = Outcome | (Identity & { state: "queued" | "running" | "cancelling" })
export type Group<Row extends Child = Child> = {
	group: GroupId
	children: readonly [Row, ...Row[]]
	warning?: string
}
type Recent = { recent: readonly { group: GroupId; pending: number; total: number }[] }
type Receipt = { steer: ChildId; receipt: "queued" | "handled" | "inactive" }

type Status = (
	| { status: GroupId | "recent"; offset?: never }
	| { status: ChildId; offset?: number }
) & { steer?: never; message?: never; cancel?: never }
type Steer = { steer: ChildId; message: string; status?: never; cancel?: never; offset?: never }
type Cancel = { cancel: GroupId | ChildId; status?: never; steer?: never; message?: never; offset?: never }
export type Control = Status | Steer | Cancel

export interface Tools {
	delegate(input: Launch & { background?: false }): Promise<Group<Outcome>>
	delegate(input: Launch): Promise<Group>
	delegate_control(input: Status & { status: "recent" }): Promise<Recent>
	delegate_control(input: Status & { status: ChildId }): Promise<Child>
	delegate_control(input: (Status & { status: GroupId }) | Cancel): Promise<Group>
	delegate_control(input: Steer): Promise<Receipt>
	delegate_control(input: Control): Promise<Recent | Child | Group | Receipt>
}
