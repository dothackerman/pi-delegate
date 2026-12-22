# Who owns a delegation?

> **Initial draft.** See the [agreed behavior](decision.md#agreed-behavior) for changes to launch, profiles, preflight, supervision and resumption. The first draft below assumes one task per child and uses the earlier name for `supervise`.

One parent Pi session owns the work it starts. A group represents one accepted call. A child represents one task in that group. Each child has a fresh Pi session. A profile supplies the instructions and permissions for that task.

## Module design

| Module | Interface | Decisions kept inside |
| --- | --- | --- |
| Delegation | Launch a group, control work, observe visible snapshots | Scheduling, lifecycle, child sessions, results, branch ownership, delivery, recovery and usage |
| Profiles | Build a parent catalog with short descriptions and a resolver for a named profile | Frontmatter, defaults, tool restrictions and diagnostics |
| Pi extension | Register tools and render progress | Pi schemas, discovery, direct tool text, Codemode values, TUI layout and session hooks |

The seam for tools and tests is a parent-bound delegation module. Supply the Pi extension context when binding the module. Dispose the binding on shutdown. The adapter supplies the current invocation and cancellation signal internally. The model sees only the [two tool inputs](interface.md).

```ts
interface Delegation {
	launch(input: Launch, invocation: Invocation): Promise<Group>
	control(input: Control): Promise<Group | Child | Recent | Receipt>
	watch(render: (groups: readonly Group[]) => void): () => void
}
```

The declarations above summarize the internal interface. The [caller contract](../design/interface.ts) narrows responses by input. A watcher receives an immediate snapshot, then updates. Unsubscribing stops observation and leaves work running.

Removing the owner would spread cancellation races, branch checks and recovery across tool handlers and the TUI. Keep the queue, record reader and usage reconciliation private. Use Pi's real SDK and temporary files in integration tests. The scripted provider substitutes for the external model. A separate session abstraction or database would add another format to maintain.

## Discover tools and profiles

Register `delegate` and `delegate_control` as direct tools. Pi can run with tool search disabled. Describe available profile names and one-line purposes at launch. Show control examples when the parent receives handles. The parent can start work without loading a skill.

Use the same Pi definitions for direct calls and Codemode. At implementation time, derive input types from the runtime schemas. Use an object schema for controls and check exclusive operations before execution. Some provider schemas cannot express the full TypeScript union. Validate raw input in `prepareArguments` before Pi coerces values. Check the same behavior through Codemode. Keep tool errors free of structured success data. Return a compact text rendering and the equivalent `structuredContent` with an `outputSchema`. Keep the launch receipt and any next offset visible in both forms.

Resolve profiles from the trusted parent's `.pi/agents/*.md`. Use the filename stem as the profile name. Read the Markdown body as instructions. Support an optional description, model, thinking level and tool list. Omitted model and thinking use the parent's resolved choices. A profile can narrow the permitted tool set. Fail a profile with unsupported permission or context settings and explain the field. Inventory existing profile fields before migrating projects.

Take a snapshot at acceptance. Later changes apply after reload. Resolve the child's canonical working directory separately. Check target trust before loading its settings, project instructions or skills. Never change the host process's working directory. A target checkout cannot replace the parent's selected profile.

Create each fresh session with an explicit resource loader and allowed tools. Enable Codemode through its factory when permitted. Exclude discovered extensions and delegation from the child's registered and callable tools. Verify both the model declaration and a nested Codemode attempt. Bash remains capable of external execution. Tool filtering alone cannot sandbox a child.

## Admit and run work

1. Validate the request and parent binding. Require a persistent parent in this first version. Report an actionable error for an ephemeral session.
2. Allocate a group ID unique across the parent's full history and ordered child IDs. Reserve their identities with one versioned parent launch entry before starting prompts. Include the owner session, mode, profile names, target directories and Pi call correlation. Keep instructions out of auxiliary logs.
3. Resolve per-row setup failures independently. Limit the parent to four active children initially. Queue excess work in acceptance order. Keep this limit internal until measurements justify configuration.
4. A single writer serializes parent changes. Release it before awaiting a provider, a child or an abort. Each child writes its own transcript. A foreground abort requests cancellation of unfinished children. A background group detaches when accepted.
5. Use `agent_settled` after automatic retries and queued input. Inspect the abort flag and final assistant stop reason. Treat a final error or missing usable answer as a failure. Handle setup and prompt rejection separately. Finalize each slot once, even when signals race.
6. On shutdown, invalidate callbacks, abort active sessions and dispose them. Work cannot survive loss of the host process. A later launch is a new operation.

Use Pi tool IDs to correlate events. Nested calls can reuse IDs across executions. A fresh call with identical arguments may be intentional. Avoid deduplication by prompt, call ID or a guessed time window.

## Store the minimum evidence

Use `SessionManager.create(cwd, childDir, { parentSession })`. Put children under `<agentDir>/delegations/<parent-session-id>/` so ordinary resume still finds the parent. A parent link alone is ambiguous because Pi also uses it for forks and clones.

| Place | Evidence |
| --- | --- |
| Parent custom launch | Owner, group, ordered slots, mode and source call. Its entry ID anchors the group to the launch branch. |
| Parent custom child link | Slot, child session ID and relative file reference, written before the first prompt. A queued slot might never need a file. |
| Child custom marker | Owner, launch entry and slot. The native user message holds the task. |
| Parent terminal record | Slot, outcome, failure reason or final answer entry reference. |
| Parent native usage | Child session and source entry IDs in the usage note. |
| Parent result | The foreground tool result or a background custom message tagged with group identity. |

Read the active branch to authorize controls. Match the owner session ID and require the launch in its ancestry. A fork can copy entries without inheriting ownership. Use the whole session to locate related terminal records and reconcile usage. Check the child path, file existence, header and marker before opening or reading an answer. Pi can delay creating a file until the first conversation message.

If the parent leaves the launch branch, retain completed evidence in the child and defer parent writes until the owner is eligible. Record child-side terminal evidence before attempting delivery. A setup failure with no child file can remain in memory until return. After a crash with no reliable terminal evidence, report interruption. Surface missing or inconsistent evidence explicitly. Never silently rerun a task.

## Deliver one result

Foreground calls return ordered outcomes directly. Background groups attempt one combined notification. While the parent is busy, hold the pending group in the owner. A queued Pi follow-up has no branch address. After the parent settles, schedule delivery outside the settled callback. Recheck the live binding, idle state, session ID and launch ancestry immediately before calling `pi.sendMessage` with `triggerTurn: true`. If the parent is busy again, defer to the next idle event.

A persisted group message confirms recording. Sending alone cannot prove receipt. After navigation or an uncertain send, leave results available through status. Avoid automatic replay on resume. Test branch changes during the final dispatch window before relying on automatic delivery.

## Account for interrupted work

At settlement and on recovery, compare child usage with all parent entries. Pi counts assistant messages, tool results, compactions, branch summaries and native usage entries. Use one source key per child session and entry. Include that key in the same `appendUsage` record as the usage. A crash between two separate writes could otherwise double count a charge.

Append missing records under one writer. Skip recorded keys, including those on another branch. Keep completed work before an abort. Flag missing usage or unknown provider attribution. Avoid reporting the same usage through the parent tool result. Retrospectives that sum raw child entries must exclude parent rollups.

The [experiment](../experiment/README.md) verifies assistant usage with a single writer. Concurrent processes writing the same parent file, incomplete provider usage, and loss of unflushed data remain outside that guarantee.
