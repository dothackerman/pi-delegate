import type { AgentToolResult, ExtensionAPI, ExtensionToolContext } from "@earendil-works/pi-coding-agent"
import { Type, type TSchema } from "typebox"
import { Value } from "typebox/value"
import type { Control, Launch } from "../design/interface.js"
import type { Delegation } from "./delegation.js"
import { receipt } from "./receipt.js"

const closed = { additionalProperties: false }
const text = Type.String({ pattern: "\\S" })
const names = Type.Array(text, { minItems: 1, uniqueItems: true })
const task = Type.Object({
	task: text,
	agent: Type.Optional(text),
	name: Type.Optional(text),
	cwd: Type.Optional(text),
}, closed)
const launch = Type.Object({ tasks: Type.Array(task, { minItems: 1 }) }, closed)
// Keep the provider-facing schema an object. Enforce the exclusive actions before Pi coerces values.
const control = Type.Object({
	status: Type.Optional(text),
	cursor: Type.Optional(text),
	to: Type.Optional(text),
	message: Type.Optional(text),
	cancel: Type.Optional(Type.Union([text, names])),
}, closed)
const state = Type.String({ enum: ["starting", "running", "waiting", "cancelling", "done", "failed", "cancelled", "interrupted"] })
const summary = { name: text, state, warning: Type.Optional(text) }
const result = Type.Union([
	Type.Object({ children: Type.Array(Type.Object(summary, closed)), next: Type.Optional(text) }, closed),
	Type.Object({ to: text, accepted: Type.Literal(true) }, closed),
	Type.Object({
		...summary,
		question: Type.Optional(text),
		answer: Type.Optional(Type.String()),
		reason: Type.Optional(text),
		next: Type.Optional(text),
		previous: Type.Optional(text),
	}, closed),
])

function parse<S extends TSchema>(schema: S, value: unknown) {
	if (Value.Check(schema, value)) return value
	const errors = Value.Errors(schema, value)
	// TypeBox reports each union arm. Skip the string mismatch for an invalid list.
	const { instancePath, keyword, message } = errors.find(e => e.instancePath !== "/cancel" || e.keyword !== "type") ?? errors[0]
	let why = message
	if (keyword === "boolean") why = "remove this unknown field"
	if (keyword === "pattern") why = "provide a nonblank string"
	if (keyword === "minItems") why = instancePath === "/cancel" ? "provide at least one child name" : "provide at least one task"
	if (keyword === "uniqueItems") why = "remove duplicate child names"
	if (keyword === "anyOf") why = "provide a child name or a list of child names"
	throw new Error(`${instancePath || "Arguments"}: ${why}.`)
}

function readLaunch(value: unknown) {
	const { tasks } = parse(launch, value)
	const [first, ...rest] = tasks
	return { tasks: [first, ...rest] } satisfies Launch
}

function readControl(value: unknown) {
	const { status, cursor, to, message, cancel } = parse(control, value)
	if (status !== undefined && to === undefined && message === undefined && cancel === undefined)
		return (cursor === undefined ? { status } : { status, cursor }) satisfies Control
	if (status === undefined && cursor === undefined) {
		if (to !== undefined && message !== undefined && cancel === undefined && to !== "all")
			return { to, message } satisfies Control
		if (cancel !== undefined && to === undefined && message === undefined) {
			if (typeof cancel === "string" && cancel !== "all") return { cancel } satisfies Control
			if (Array.isArray(cancel) && !cancel.includes("all")) {
				const [first, ...rest] = cancel
				return { cancel: [first, ...rest] } satisfies Control
			}
		}
	}
	throw new Error('Use one action: status with optional cursor, to with message, or cancel. "all" is only for status.')
}

function success(data: NonNullable<AgentToolResult<undefined>["structuredContent"]>): AgentToolResult<undefined> {
	return { content: [{ type: "text", text: JSON.stringify(data) }], details: undefined, structuredContent: data }
}

const namespace = { name: "delegation" }
const description = "Start one or more background tasks. Optional agent selects a project profile, name addresses a child, cwd selects an existing directory. Returns names in order. Results and questions arrive automatically. Use supervise to intervene."

export function registerTools(
	pi: ExtensionAPI,
	current: (ctx: ExtensionToolContext) => Pick<Delegation, "delegate" | "supervise">,
	profiles: string,
) {
	pi.registerTool({
		name: "delegate", label: "Delegate", namespace, exposure: "direct",
		...receipt,
		// Codemode adds its script and receipt hint to the tool's base description.
		description: [description, profiles].filter(Boolean).join("\n"),
		parameters: launch,
		outputSchema: Type.Object({ children: names }, closed),
		prepareArguments: readLaunch,
		async execute(id, input, signal, _update, ctx) {
			return success(await current(ctx).delegate(readLaunch(input), id, ctx, signal))
		},
	})
	pi.registerTool({
		name: "supervise", label: "Supervise", namespace, exposure: "direct",
		description: 'Use names returned by delegate. Choose one: status (name or "all", optional cursor), to + message (steer, answer or continue), or cancel (name or list of names). No need to poll.',
		parameters: control,
		outputSchema: result,
		prepareArguments: readControl,
		async execute(_id, input, signal, _update, ctx) {
			return success(await current(ctx).supervise(readControl(input), ctx, signal))
		},
	})
}
