# Who owns a delegation?

One persistent parent Pi session owns each launch. Its child keeps one Pi conversation across tasks. The parent addresses the child by name. Inside the extension, every new task has its own identity, outcome and position in the parent's history.

## Module design

| Module | Interface | Decisions kept inside |
| --- | --- | --- |
| Delegation | Accept a launch and supervise visible children for the bound parent | Names, admission, Pi sessions, follow-ups, scheduling, cancellation, delivery, recovery, ownership and accounting |
| Profiles | Advertise available project roles and resolve a selected role | Frontmatter, defaults, restrictions and diagnostics |
| Pi extension | Register the two tools and bind Pi events to the current parent | Schemas, discovery, Pi invocation context, direct text and Codemode values |

The [two calls](interface.md) form the seam for callers and integration tests. Bind Delegation to a live Pi context. The adapter supplies the invocation and abort signal. Invalidate the binding on shutdown or replacement. Keep one writer for parent decisions, release it before awaiting Pi or external work, then check the binding and task again.

Deleting Delegation would spread ownership checks, cancellation races and recovery across the tools, event handlers and TUI. Keep the queue, record reader and delivery logic private to that module. Test through the same calls with real Pi sessions and temporary files. The scripted model is the external substitute. Pi already owns the transcript format.

## Accept a launch

1. Register `delegate` and `supervise` directly in `delegation` even with tool search disabled. Use the same definitions through Codemode. Validate raw input in `prepareArguments` before coercion. Reject unknown fields and require exactly one supervision operation. Derive implementation types from runtime schemas and test them against the [consumer examples](../design/examples.ts).
2. Require a persistent parent. Resolve each selected role from the trusted parent's `.pi/agents/*.md`. Use the filename stem as its name, the Markdown body for instructions and optional description, model, thinking and tool list. Advertise only short descriptions. Reject unsupported permission or context settings with a correction. Check existing profile fields before migration.
3. Resolve each canonical target directory without changing the host process's working directory. Establish trust in that target before loading its settings or instructions. A different checkout cannot replace the selected profile. Resolve the exact model, thinking level and permissions for each child.
4. Check every task first. Under the parent writer, recheck the live branch, the launch signal and uniqueness across the entire parent history. Reserve supplied names before generating names. Record the ordered batch in one versioned parent entry. Only then return a receipt and enqueue work. A caller abort before acceptance leaves no work. Once accepted, the batch runs independently.
5. Return equivalent compact text and `structuredContent` with an `outputSchema` on success. On a tool error, omit structured success data so Codemode cannot read it as success. Use Pi call IDs for correlation only. A repeated call with the same text or ID can be intentional.

### Child capabilities

Build sessions with an explicit resource loader and the permitted tools for that target. Start fresh, with no parent messages. Check the effective model, thinking, target trust and permitted tools again before a queued start or continuation. Preserve the original choices across resumption. Report changed or unavailable settings rather than accepting a fallback.

A tool name alone cannot establish equivalent permissions. A fresh builtin can bypass a parent's guard. For supported builtins, rebase paths for the child directory and route execution through the parent's `ExtensionToolContext.executeTool` with the child's abort signal. This runs parent guards and emits nested tool events. Preserve a compatible parent `write` implementation only when its schema matches and its owner can be verified. A file-backed owner includes its entry point digest. An inline registration has no stable identity after restart. Reject an unsupported policy before starting work. Exclude automatic extension discovery and nested delegation. When Codemode is permitted, use Pi's factory and check the callable set, including deferred and MCP tools, as well as the declared tools. Permitting Bash allows external commands. Tool filtering alone gives no filesystem or process isolation.

## Manage one child across tasks

Limit the parent initially to four running children, with excess work queued in acceptance order. A stopped or waiting child holds no execution slot. Keep this limit internal until measured.

| Event | Private decision |
| --- | --- |
| Follow-up | Serialize against the child's current task. Record the owning parent entry before submitting input. Attach instructions to queued work, steer running work, answer a clarification or accept a continuation after success. Route once. |
| Explicit clarification | A child-only `ask_parent` tool records one open question. It is absent from the parent’s tools. Finish the current child turn and release capacity. Do not block a tool invocation or Codemode worker waiting for the answer. Save any earlier pending steering in the child transcript. Only a later reply resumes that task, once, in the same session. |
| Success | After Pi's retries and queued input settle, verify the final assistant stop reason and usable answer. Save the exact answer entry. A later continuation gets a distinct private task identity and keeps this outcome intact. |
| Cancellation | Resolve every named target under the writer before any effect. Capture the current task per child. Invalidate pending starts, clear queued input and questions, and abort active work. Confirm only once no pending prompt can still start. |
| Failure or shutdown | Record setup or prompt failure separately. On host loss, mark unfinished work without reliable terminal evidence interrupted. Invalidate callbacks, stop and dispose live sessions. Never replay unfinished writes. |

Use `agent_settled` for child settlement. Check explicit clarification, pending follow-ups and cancellation before finalizing. Pi can report a queued steering message after the child has already settled. Reconcile with the actual child transcript and queue. If delivery cannot be established, expose a warning and retain the evidence. Never issue an uncertain instruction twice. A late callback for an earlier task cannot change a later task. Seal each outcome once.

## Keep evidence in Pi

Use `SessionManager.create(cwd, childDir, { parentSession })` with children under `<agentDir>/delegations/<parent-session-id>/`. Ordinary resume should still find the parent. The native parent link is also used for forks. Verify both sides of every delegation link.

| Place | Evidence |
| --- | --- |
| Parent custom launch | Owner session ID, effective names, task identities in input order, profile and execution choices, target and source call. The entry anchors the accepted work. |
| Parent custom child link | Child name, session ID and relative file reference before the first prompt. Queued work might never need a file. |
| Child custom marker and native messages | Owner, launch and child identity, task and follow-up references, actual prompts, tool activity and answers. Keep prompt bodies out of auxiliary records. |
| Parent custom follow-up | Child, task and owning entry for every input that can change the conversation. A continuation records a fresh task before prompting. |
| Task evidence | Terminal state and reason or exact final answer reference. Keep child-side evidence before attempting parent delivery. Associate an open clarification with its task. |
| Parent custom warning | A delivery warning discovered after settlement, tied to the original task and its owning entry. It remains visible in status after resume. |
| Parent native usage | Child session and source entry key in the usage note. |
| Parent custom message | One notice per outcome or clarification with its private correlation key in details. |

### Branches and recovery

Use `getEntries()` for name allocation and deduplication across the full parent history. Use `getBranch()` and the current parent session ID to authorize each read, mutation and delivery. Verify the launch, the particular task and the latest input that contributed to it. The accepted parent record is enough to inspect or cancel queued work and report a pre-start failure. Before using child evidence or reopening the session, verify the saved child path, header, marker and referenced entries. Flag missing evidence when a file was expected. A copied parent history in a fork grants no live authority.

For example, a parent launches `retries`, receives its review and asks it to verify a fix. The parent then rewinds to just before that follow-up. Both branches contain the launch. Only the first branch owns the fix review. On the earlier branch, show the original outcome and refuse to reopen the advanced conversation. Explain how to return to the owning branch or delegate fresh work. Never infer an outcome from the file's latest answer alone.

While the parent is elsewhere, retain completed evidence in the child and defer parent writes. A setup failure before a child file exists can remain in memory until return. Pi may defer file creation. If a crash removes the only evidence, report interruption. Reopening the parent reconstructs status without starting sessions. Reopen a successful child on an explicit follow-up only.

### Results and pages

Build the overview and named status from the same ownership checks. Use opaque answer cursors bound to the parent, child, immutable outcome and UTF-8 page position. Keep cursors valid across resumption on the owning branch. Recheck visibility on every use. A `previous` cursor points to the start of the preceding visible outcome. For the overview, page by launch order. Never retarget a cursor if history changes.

Start with a 16 KiB answer budget per named page and a shared 16 KiB of inline answers for notices delivered together. Divide the shared space among answers, redistributing unused bytes from short answers. Split on code point boundaries and point each continuation at the first unread byte. Always preserve the child name, state, reason or open question and a way to retrieve clipped answers. Bound overview and sibling lists and point to status for overflow.

## Deliver independent notices

Keep pending notices inside Delegation. Track proposed and recorded notices separately. No result waits for another child. Identify each notice as a child report or question in the actual model-visible content. Include the effective name, outcome or clarification and remaining active siblings at dispatch. Omit questions already answered or cancelled. Keep internal references in metadata. Ordinary state records use Pi custom entries outside model context.

1. For a busy parent, check for new eligible notices at `turn_end` after tool results and again at `agent_before_settle`. Exclude recorded notices and proposals still in flight. Leave the event unchanged if none are ready, the run was aborted or Pi is recovering from an error. Otherwise preserve existing `event.entries`, append separate `custom_message` drafts and request one continuation.
2. For an idle parent, trigger a turn with `pi.sendMessage`. If settlement is in progress, dispatch outside the settled callbacks. Pi can defer requests made inside them. Recheck the binding, user input in progress, idle state, owner and branch immediately before dispatch. If busy again, use the next eligible turn. If ownership is uncertain, withhold the send and keep the result accessible on the owning branch. A user abort must not cause an immediate automatic restart.
3. Reconcile proposed notices against entries actually saved. Later handlers can replace proposals and persistence is sequential. Neither a send call nor a renderer proves receipt. Keep uncertain outcomes accessible via status. Avoid blind retries, timers, final recaps and replay on resumption.

This design targets a long-lived Pi host. A one-shot process cannot wake after it exits. The [delivery experiment](../experiment/README.md#delivering-each-result) verifies the chosen timings. The [adapter tests](../test/adapter.test.mjs) cover navigation before deferred dispatch, asynchronous input and abort. Keep child text out of the deferred trigger until `before_agent_start` confirms its key and current eligibility. Pi can persist an empty hidden withdrawal entry if the trigger is aborted. If another handler consumes input without starting a run, Pi exposes no completion signal. Wait for the next actual prompt before waking the parent.

## Account once

At settlement and recovery compare surviving child usage with all parent entries. Include assistant messages, tool results, compactions, branch summaries and native usage where attributable. Store each child session and source entry key in the same `appendUsage` record as its usage. Under one writer, skip recorded keys across branches and count surviving work before an abort. Never charge it again in the parent tool result. Retrospectives summing raw child records must exclude parent rollups.

Flag missing usage and unknown provider attribution. The experiment covers assistant usage with one writer. Simultaneous host processes writing the same parent file, missing provider usage and lost unflushed data remain outside that guarantee.

## Display active children

The direct tool call ends when the parent gets a receipt. Pi renders that receipt from the existing tool result and original arguments. The widget lives for the active children, independently of the tool call.

Only the interactive terminal subscribes to activity. Delegation projects visible records on the current branch into read-only snapshots. The runtime samples each child's native Pi statistics at session events. Display measurements stay in memory and never enter accounting or the transcript. The widget uses Pi's existing render loop and clears on the last outcome, navigation away from the work or session shutdown. Attaching, detaching or repainting must never start work or acknowledge delivery.
