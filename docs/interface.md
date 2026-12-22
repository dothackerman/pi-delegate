# Delegation tools

The parent uses two direct Pi tools. `delegate` accepts work and returns immediately after acceptance. `supervise` inspects or directs a child by name. Both are available in the `delegation` namespace and through Codemode. The extension needs no orchestration skill or built-in profile.

See the [typed contract](../design/interface.ts), [examples](../design/examples.ts) and [glossary](../GLOSSARY.md).

## Delegate

Pass one or more tasks in a single call. This example assumes an existing, trusted checkout at `../tests`. All three children use the parent's model.

```json
{
  "tasks": [
    { "task": "Check retry safety", "name": "retries" },
    { "task": "Review cancellation during a write" },
    { "task": "Add regression tests", "cwd": "../tests", "name": "tests" }
  ]
}
```

A successful call returns a receipt in input order. In a fresh parent this could be the entire response.

```json
{ "children": ["retries", "agent-1", "tests"] }
```

| Task field | Rule |
| --- | --- |
| `task` | Required, nonblank instruction. Every child starts with fresh conversation history. |
| `name` | Optional, nonblank and unique for the lifetime of this parent session. Use the exact name from the receipt. `all` is reserved. |
| `agent` | Optional [project profile](setup.md#project-profiles-and-tools) from the trusted parent's `.pi/agents`. The tool description lists advertised names and short purposes. Several children may use the same profile. |
| `cwd` | Existing trusted directory, relative to the parent's working directory or absolute. Defaults to the parent's working directory. |

The extension reserves supplied names before assigning unused names such as `agent-1`. A rejected batch reserves nothing. The parent coordinates overlapping edits and manages any worktrees. A working directory gives no filesystem isolation.

Without a profile, use the parent's resolved model and thinking level, the trusted target's project instructions and the parent’s permitted task tools subject to the target’s restrictions. These can include Codemode, Bash and file edits. Profiles can change the model, thinking and instructions and narrow tool permissions. Children cannot delegate or supervise through either tool path.

## Receive results

The parent can keep working. Suppose `retries` finishes first. The parent gets a notice identifying `retries`, its answer and which children from that launch are still open. It can act immediately. If the parent is in a tool call, it finishes its turn and tools first. Every notice ready then can share the next model request. There is no extra batch recap.

Notices delivered together share 16 KiB for answer text. Short answers leave room for longer ones. If an answer is cut short, pass the arguments after `Continue via supervise` to `supervise`. The cursor starts at the first unread character. A status call without that cursor starts at the beginning of the latest outcome.

A child can explicitly ask its parent a question. The task stays open. Instructions sent before the question stay in the transcript. The child waits for a new reply. The parent can ask the human for a decision and relay the answer with an ordinary follow-up. A question mark in a final answer has no special meaning. The TUI offers no direct human-to-child channel in v1.

The same delivery rule covers a failed task, confirmed cancellation or a live interruption with a known reason. An exited host cannot deliver notices. After resumption, inspect status to recover missed outcomes. Resumption alone never starts work or replays notices.

## Supervise

Pass exactly one operation. The parent never needs a status call before sending a message.

| Input | Successful response |
| --- | --- |
| `{"status":"all"}` | Visible children in launch order with names, states and any warnings. No answer bodies. |
| `{"status":"retries"}` | Latest visible task for this child, including its answer, question or reason when available. |
| `{"status":"retries","cursor":"…"}` | An earlier outcome or another page, using a cursor from the same child's result. |
| `{"to":"retries","message":"Check duplicate writes too."}` | `{"to":"retries","accepted":true}` once the follow-up is accepted. |
| `{"cancel":"retries"}` | A snapshot of the named child in `children`. |
| `{"cancel":["retries","tests"]}` | A snapshot for each target in input order. Other children continue. |

A follow-up to queued work joins its instructions. During execution it steers the child after the current turn and tool calls. It answers a pending clarification or, after success, starts a new task in the same conversation. Acceptance confirms only that the extension took responsibility for the message. Check status for delivery warnings if the transcript is incomplete.

Cancellation addresses the current task of each named child. Check the nonempty, distinct list in full before acting. Skip queued work and clear pending questions. Running work may enter `cancelling` while Pi stops it. Inspect the final notice or status for confirmation. Repeating cancellation leaves a settled outcome intact. Changes already made remain on disk.

### Named status

| State | Additional content | Follow-up behavior |
| --- | --- | --- |
| `queued`, `running` | Any warning | Add instructions or steer. |
| `waiting` | `question` | Answer the clarification on the same task. |
| `done` | `answer` and optional `next` | Continue the same child after checking that it can be restored safely. |
| `cancelling` | Any warning | Reject while stopping. |
| `cancelled`, `failed`, `interrupted` | `reason` | Reject. Inspect possible side effects before starting a new child. |

Copy `next` into `cursor` with the same status selector to read another page. The overview can also have a `next` cursor. A named status can include `previous` to open the preceding outcome from its first page. Repeat to walk back through the child's visible history, including after resumption.

Each answer cursor stays with one immutable outcome. If a reviewer checks a fix between pages, the next page still belongs to the original review. Omit the cursor to see the latest task. Results can carry a `warning` if the transcript, delivery or accounting is incomplete.

## Errors and recovery

- Reject malformed requests, unknown fields, blank messages, ambiguous operations and invalid targets as Pi tool errors. Explain the field and a correction. Never disclose another branch's names or results.
- An unknown profile, untrusted directory or unavailable model prevents the entire launch. The error identifies the task by position, starting at 1. Correct it and resubmit the batch. A failure after acceptance affects only the corresponding child.
- If a launch receipt is lost, inspect `{"status":"all"}` before repeating work. Repeating an identical launch can repeat a write.
- If a cursor is invalid or the original answer is unavailable, explain that. Never substitute another answer.
- If a child cannot be safely reopened on this branch, keep earlier visible outcomes and explain how to return to the owning branch or start fresh. For a confirmed cancellation, say “Child retries was cancelled. No message was delivered. Use delegate to start a new child.”

In Codemode, return the result or print it with `text(...)` so the parent sees the receipt. See the [complete example](../README.md#using-the-tools).
