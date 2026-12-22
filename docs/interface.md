# Delegation tools

> **Initial draft.** See the [agreed behavior](decision.md#agreed-behavior) and [current example](../README.md#proposed-use) before using this sketch. The second tool is now called `supervise` and addresses children by name. The group IDs below are obsolete. Launch, profiles, preflight, follow-ups and resumption have also changed.

This proposal defines two Pi tools. [TypeScript declarations](../design/interface.ts) describe successful responses. [Examples](../design/examples.ts) exercise the declarations.

## Run a task

```json
{
  "tasks": [
    { "agent": "reviewer", "task": "Check retry safety" }
  ]
}
```

Pass this object to `delegate`. The call waits for every child. A successful tool call can contain both successful and failed tasks.

```json
{
  "group": "g7",
  "children": [
    { "id": "g7.1", "agent": "reviewer", "state": "done", "answer": "The retry repeats the write." }
  ]
}
```

## Run several tasks in the background

A Codemode script can call the same tools. The parent prepares any worktrees before launch.

```ts
const group = await tools.delegate({
	tasks: [
		{ agent: "implementer", task: "Add retry tests", cwd: "../tests" },
		{ agent: "reviewer", task: "Inspect retry ordering" },
	],
	background: true,
})
console.log(group)
```

The receipt contains a group ID and one child ID per input position. A background call returns after acceptance. The extension attempts one combined result when the parent is idle on the launch branch. After a branch switch or restart, use status to recover missed results. Use background execution when the parent needs to intervene. Foreground calls occupy the caller until they finish.

## Launch rules

| Field | Meaning |
| --- | --- |
| `tasks` | A nonempty array. Results keep the same order even if children finish in reverse. |
| `agent` | Required project profile name. The tool description lists available names and their purposes. |
| `task` | Required nonblank instruction. The child starts with fresh history. |
| `cwd` | Existing directory. Relative paths resolve against the parent's working directory. Omit to use that directory. |
| `background` | Optional boolean. Defaults to false. |

The extension never creates, switches or deletes worktrees. Children can edit the same files when their directories overlap. The caller coordinates writes. A working directory provides no filesystem isolation.

## Inspect or change work

Pass exactly one operation to `delegate_control`. These examples use handles returned by a launch.

| Input | Result |
| --- | --- |
| `{"status":"recent"}` | Counts and IDs for active groups and the ten most recent settled groups visible here. |
| `{"status":"g7"}` | Current group with ordered rows. |
| `{"status":"g7.2"}` | One row with a larger answer budget. |
| `{"status":"g7.2","offset":16384}` | Next answer page. Copy the offset from the previous page's `next` field. |
| `{"steer":"g7.2","message":"Include retries after cancellation"}` | The child ID and a receipt. |
| `{"cancel":"g7.1"}` | Request cancellation of one child and return the group snapshot. |
| `{"cancel":"g7"}` | Request cancellation of unfinished children and return the group snapshot. |

Use status when you need a decision or a missing result. Completion requires no polling. You can recover a lost handle with `recent` after a context compaction.

Steering reaches a running child after its current assistant turn and tool calls. A `queued` receipt means Pi accepted the message. An extension can consume it and return `handled`. A nonrunning child returns `inactive`. None of these receipts confirms that the child acted on the instruction.

Cancellation skips queued work. Running children enter `cancelling` while Pi aborts them. Repeated cancellation leaves settled results intact. If completion wins the race, the result can still be `done`. Changes already made remain on disk.

## Results and errors

A row moves from `queued` to `running` or a terminal state. Terminal states are `done`, `failed`, `cancelled` and `interrupted`. A completed row contains an answer. Other terminal rows include a reason. Interrupted work has no confirmed outcome. Check any filesystem effects before retrying.

The proposed answer budget is 16 KiB of UTF-8 text shared among completed rows. Child status allows 16 KiB per page. Split at code point boundaries. A clipped answer includes the next byte offset. Omit `next` on the last page. Keep IDs and failure reasons visible. A group warning reports incomplete persistence or accounting.

| Failure | Effect |
| --- | --- |
| Invalid shape, unknown fields, blank instructions, ambiguous controls, or failure to record acceptance | Pi tool error with the field and a correction. No child starts. |
| Unknown profile, unavailable model, untrusted target, invalid directory, or execution failure | Only that row fails. Include available names for a profile error. |
| Unavailable handle or invalid page | Tool error. Show only handles visible in the active parent and branch. |
| Parent exits before a terminal record | Recover the row as interrupted. Never restart it automatically. |

A new launch can repeat a write even if its text is identical. After a lost receipt, inspect recent groups before launching again.
