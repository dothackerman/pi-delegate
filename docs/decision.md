# Delegation design

The parent needs to delegate work, receive answers and intervene occasionally. A critique that runs two assessments should require one launch. An implementer working in another checkout needs one extra field, `cwd`. Neither task requires a lesson in managing sessions.

## Agreed behavior

See the [glossary](../GLOSSARY.md), [caller contract](interface.md) and [module design](modules.md). The design rounds below describe how we got here.

- **Tools.** Register `delegate` and `supervise` as direct tools in the `delegation` namespace. Cross-reference them in their descriptions. `delegate` returns child names. `supervise` uses them to check status, message a child or cancel work.
- **Communication.** In v1 the user gives instructions to the parent. Only the parent directs children and answers their clarification requests. If a decision needs the user's input, the parent asks the user and relays the answer. The extension exposes no direct user-to-child messaging or intervention relay.
- **Launch.** `delegate` always runs work in the background. The parent receives a receipt and can continue without polling. A task can use a project profile or run without one. The extension ships no profiles.
- **Child defaults.** Without a profile, a child starts with fresh conversation history and the parent's model and thinking level. Load project instructions from its trusted working directory. Give it the parent's permitted task tools, including Codemode, shell access and file changes when enabled. Exclude delegation and supervision, including through Codemode. A profile can narrow tool access.
- **Names.** The parent can supply a `name` for each child independently of its `agent` profile. When omitted, assign an available name such as `agent-1` or `agent-2`. The receipt returns the effective names in input order. Each name stays unique within the parent session and refers to the same child across continuations and restarts.
- **Batching.** The extension can associate tasks internally for accounting and transcript analysis. The caller never receives or targets a group ID. Use `supervise({ status: "all" })` for an overview or `supervise({ cancel: ["retries", "interaction"] })` to stop the current work of specific children together.
- **Preflight.** Check the whole batch before starting any child. For example, one unknown profile prevents the entire launch. Once accepted, a failure in one task leaves its siblings running.
- **Follow-up.** The parent sends one message to a child without checking its state first. The extension steers ongoing work, answers an open clarification or starts further work with the same child after success. The previous result stays available.
- **Cancellation.** Keep the transcript. Once cancellation is confirmed, reject further messages and leave the child stopped. For example, return `Child retries was cancelled. No message was delivered. Use delegate to start a new child.`
- **Resumption.** A parent that resumes its original Pi session can explicitly continue a successful child on the owning branch. Restore the child only on a follow-up. Verify the saved session, owner, profile, permissions, model and working directory first. If restoration fails, explain what changed and how to proceed. Never silently substitute a model, create a replacement child or retry interrupted work.

### Result delivery

Notify the parent as each task finishes, including failure or confirmed cancellation. Include the child name, the result or reason, and which siblings are still working. A clarification requests an answer while the task stays open. Never hold a ready result or question for a sibling.

Wake an idle parent on the owning branch. If the parent is busy, let it finish its current turn and tool calls. Deliver all notices ready at that point together, with each result identified separately. Avoid a timer, an extra final recap and automatic replay on restart. The parent decides which results it needs before acting.

### Architecture decisions

1. [Keep each child's history in a Pi session](adr/0001-keep-child-history-in-pi.md)
2. [Return on acceptance for every launch](adr/0002-return-on-acceptance.md)
3. [Keep task outcomes when a child continues](adr/0003-preserve-task-outcomes.md)
4. [Reopen completed children on demand](adr/0004-reopen-completed-children.md)
5. [Deliver each task’s result independently](adr/0005-deliver-results-individually.md)

### Human interaction

The human directs the parent. Keep the TUI removable without changing any work, model requests or transcript entries.

Show active children above the editor on the current branch. Put the effective child name first, preferring the supplied name. Include the profile only when used, state, provider and model, thinking level, context used and child cost. Show a working directory only when it differs from the parent's. Keep waiting children visible. Retire each row when that task ends.

Display whole percentages used, rounded down as in Pi CC. The denominator is the child's context window minus its automatic compaction reserve, including any model override. Use the full window if compaction is disabled or the threshold is invalid. Keep an unknown estimate distinct from zero. Cache hits do not affect this calculation.

Collapse a direct launch to a receipt with the assigned names. Expand it with Pi's native controls to see the original tasks. Rendering and expanding leave the caller's receipt and the session transcript unchanged.

## First design round

Three independent designs explored different costs for the caller.

| Approach | Advantage | Cost |
| --- | --- | --- |
| Launch and one control tool | One request shape covers one or many tasks. | The adapter must reject ambiguous control objects. |
| Reopenable group objects with methods | Multiple views can subscribe and reconnect. | Each consumer must handle stale objects after navigation. |
| Separate single and batch launches | Shortest single request. | Two entry points require separate discovery, examples and schemas. |

The draft kept one launch and proposed three deferred controls. All three subsequent Arena candidates chose one directly available control tool. Tool search can be inactive. A short control declaration keeps intervention available in that configuration.

## Arena review

The runners received the same task and experiment evidence in separate Git worktrees. Each score is the lead reviewer's judgment from zero to four. Four means the proposal addressed the criterion with specific behavior. A two leaves important choices unresolved.

| Criterion | A | B | C |
| --- | ---: | ---: | ---: |
| Caller effort and retrieval | 4 | 3 | 3 |
| Lifecycle and cancellation | 4 | 3 | 3 |
| Recovery and accounting | 3 | 3 | 3 |
| Module depth and locality | 4 | 4 | 4 |
| Tests and child restrictions | 4 | 3 | 4 |
| Total | 19 | 16 | 17 |

A supplied the base. It preserved both steering receipts, kept answers bounded on every page and checked stored child identities. B and C allowed unbounded child responses. B gave the parent a way to recover a lost receipt. C narrowed child tools to parent permissions and explained why a long foreground Codemode call occupies a worker.

The first synthesis borrowed recent groups and a shared answer budget from B, and capability limits and a parent-wide queue from C. The final design replaces group lookup with a visible child overview. Four running children and 16 KiB of inline answer text are initial implementation choices. The experiment measured neither limit.

The review rejected an extra slash-command interface and automatic worktree management. It also removed retry deduplication based on Pi call IDs. A nested call ID can recur after a new execution. For now, use status before repeating uncertain work.

All candidates completed. The available runners were OpenAI sessions. They replaced the configured Claude and Gemini seats. Arena requires another vendor for the cross-judge, so that step was skipped. Agreement here is a design preference, with no independent cross-vendor score.

## Evidence and open tests

The [session experiment](../experiment/README.md) exercises real Pi sessions with a scripted model. Its first run verified steering, cancellation, worktree paths, a combined notification and the resumed total. A forced exit exposed missing usage. The recovery test now reads surviving assistant usage twice and checks for duplicates.

A separate Pi 1.11.0 SDK probe used two linked sessions and a scripted provider. Prompts sent directly to the running and idle child stayed out of the parent's transcript and model requests. A parent `appendEntry` persisted only in the log. A parent `sendMessage` with `triggerTurn: false` reached the next model request without waking the idle parent. This probe tested message delivery outside the TUI and is separate from the checked-in experiment.

The delivery fixture for Pi 1.11.0 held two child responses until released in reverse order. With the parent idle, the first result started a parent request while the other child was still running. With a parent tool in progress, two separate steering messages under the default one-at-a-time setting took two subsequent parent requests. Appending the two ready result entries together at `turn_end` took one. Both results appeared separately in the saved parent transcript. These counts describe the scripted cases only.

Separate in-memory Pi 1.11.0 probes forced two races. A second settlement handler navigated away after an initial ownership check. A send requested inside the first handler reached the new branch. Rechecking after settlement prevented it in that scenario. Delaying a steering input hook past settlement produced a queued message in an idle child with no further request. Another handler could replace proposed notices before append. Even a hidden custom message reached the model as user-role text. These observations inform the [dispatch rules](modules.md#deliver-independent-notices). They came from local SDK probes outside the checked-in experiment.

The extension has [integration tests](../test/integration.test.mjs), [delivery and validation tests](../test/adapter.test.mjs), [history tests](../test/history.test.mjs) and [runtime tests](../test/runtime.test.mjs). The terminal tests exercise [widget lifetime](../test/widget.test.mjs), [rows](../test/rows.test.mjs), [metrics](../test/metrics.test.mjs) and [receipt expansion](../test/receipt.test.mjs). The table lists acceptance criteria. Remaining checks include arbitrary extension ordering, live provider billing, hard crashes during native writes and races during provider retry. A scripted provider does not establish those guarantees.

| Case | Acceptance condition |
| --- | --- |
| Direct and Codemode calls | Both reject ambiguous inputs before launch and return equivalent structured outcomes on success. |
| Omitted profile | The child starts with fresh history, the parent's model and thinking level, trusted project instructions and permitted task tools. Neither direct calls nor Codemode can delegate again. |
| Clarification needs user input | The child asks the parent. The parent can consult the user and send the answer to the same child. The extension exposes no direct child prompt. |
| Invalid profile in a batch | The parent sees the invalid profile and no child starts. |
| Selective cancellation | A single call stops the named children while an unlisted sibling from the same launch continues. |
| Two children share a profile, one with a supplied name | The receipt preserves the supplied name and gives the other child a distinct generated name. Each name still addresses the correct child after resumption. |
| Out-of-order completion and one runtime failure | Each outcome is available independently. Completion order cannot reorder the receipt or stop successful siblings. |
| Follow-up to a completed child | The child uses the earlier conversation and both results remain available. |
| Resume the parent after exiting Pi | Resumption starts no work. A follow-up reaches the same completed child with its prior evidence and adds only new usage. |
| Resume with a missing child file, unavailable model, changed permissions or untrusted directory | Report the specific problem before sending a prompt. Preserve the original outcome. |
| Follow-up after confirmed cancellation | The caller sees an actionable error. No child starts and no message enters a queue. |
| Restricted child in a different checkout | Parent profile stays fixed. Only trusted target context loads. A nested call cannot expand permissions. |
| Long Unicode response | Continue the child between pages and restart. An earlier cursor still reconstructs exactly the original answer. Reject a wrong child, owner or unknown cursor. |
| Cancellation during setup, retry or final output | A slot settles once. A queued child never starts after cancellation. |
| Parent navigates, forks or reloads before delivery | No new notice enters an ineligible branch. A valid owner can still inspect the outcome. |
| Crash before a file exists, during accounting or around delivery | No implicit relaunch. Missing evidence is visible. Surviving usage is counted once. |
| Competing names | Reserve explicit names before generated ones, including a later explicit `agent-1`. Reject `all` and concurrent duplicates without partial acceptance. |
| Reply races with cancellation | Clear stale questions. Release capacity while waiting. Under a one-child limit, a second child can run before the first receives a reply. |
| Delayed steering input | Hold an input hook past settlement. One follow-up reaches the intended task once or its undelivered state is visible. A queued receipt alone is insufficient. |
| One invalid cancellation target | No target changes. A delayed abort for an earlier task cannot stop a continuation. |
| Parent rewinds past a follow-up | Earlier outcomes remain readable. The other branch cannot read the new result or reuse its child history. A fork gains no control. |
| Crash after accepting a continuation | Recover the new task as interrupted if evidence is missing. Never report the previous answer as its success. |
| Parent has a guarded tool | A matching builtin or registered MCP tool cannot bypass restrictions, even through Codemode. |
| Last arrival at settlement | Finish after the last turn hook. Deliver without further user input. Preserve a user prompt already in preparation. |
| Another extension changes the proposed messages | Preserve the other handler's entries. Distinguish recorded notices from missing ones after replacement, partial append or abort. Status still works. |
| TUI attached, detached or absent | Same tool outcomes, parent prompts and persisted records. Rerendering never resends a notice. |
