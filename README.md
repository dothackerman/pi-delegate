# pi-delegate

Run background subagents in the [Pi coding agent](https://pi.dev/). Ask Pi to review two parts of a change in parallel, keep working, then send one reviewer a follow-up by name. Each reviewer can ask for clarification while you work.

![Pi terminal with two background reviews. The retries reviewer is running and cancellation is waiting for a clarification reply.](.github/terminal.svg)

Your Pi session is the parent. It gets two tools, `delegate` and `supervise`. Both work directly and through Codemode. Pi sends the parent a notice for each clarification or task outcome. Profiles are optional.

Keep a saved Pi session open. Each subagent starts a fresh conversation in your working directory and keeps its own Pi transcript. The parent decides how many tasks to run in parallel. Pi-delegate sets no concurrency limit. Closing Pi stops the work. Subagents cannot delegate further.

Subagents can edit shared files and run commands if their tools allow it. To separate edits, set `cwd` to an existing worktree that Pi already trusts. You must create the worktree yourself. Subagents share the host's filesystem.

## Install

Use a trusted project and a model Pi can access across sessions. Subagents cannot use providers or credentials configured only for the current session. Tested with Pi 1.11.0 on Linux.

```sh
pi install --local git:github.com/dothackerman/pi-delegate
pi
```

The first command adds the Git package to `.pi/settings.json`. Commit that file to share the extension. Pi runs the TypeScript source directly. To pin a revision, append `@<commit>` to the Git source.

## Try a review

Ask Pi in a repository with a recent commit.

> Use delegate to review the latest commit in parallel. Name one reviewer logic and the other tests. Have logic check for a regression and tests check for a missing test. Report each finding as it arrives. Leave files unchanged.

Look for a receipt naming both reviewers. Active rows show progress above the editor and disappear when each subagent finishes. Try a follow-up such as “Ask logic for the smallest input that reproduces the problem.” Pi can continue a successful reviewer’s conversation even after you resume the parent session.

Press Ctrl+O to expand a direct launch receipt and see the tasks. If you use Pi CC 1.0.27, add `"delegate"` to `excludeRenderers` in `pi-cc-extensions.json` to keep the compact receipt.

## Use the tools

Pass a `tasks` array to `delegate` even for one task. Include the context the subagent needs because it starts without the parent's conversation.

```json
{"tasks":[{"task":"Review the latest commit for regressions. Leave files unchanged."}]}
```

In Codemode, give each reviewer a name so you can send follow-ups.

```js
text(await tools.delegate({
	tasks: [
		{ name: "retries", task: "Check whether a retry can duplicate a write." },
		{ name: "cancellation", task: "Review cancellation during a write." }
	]
}))
```

The receipt `{"children":["retries","cancellation"]}` confirms that Pi accepted the batch. The `children` field lists subagent names in task order. Use one `supervise` operation at a time.

| Intent | Arguments |
| --- | --- |
| Steer a task, reply to a clarification, or request a continuation | `{"to":"retries","message":"Also check the timeout path."}` |
| Check a task’s state or outcome | `{"status":"retries"}` |
| See all subagents | `{"status":"all"}` |
| Stop one subagent | `{"cancel":"cancellation"}` |

Use the exact name from the receipt. Each name belongs to one subagent for the life of the parent session. Pi reserves `all` for status queries.

Notices delivered together share 16 KiB of answer text. If a notice contains only part of an answer, pass the arguments after `Continue via supervise` to `supervise`. For each subsequent page, use `next` as the `cursor` with the same subagent name. Stop when the response has no `next`. Reading more of an answer starts no new work.

## Set up a reviewer

By default, a subagent uses the parent's model and thinking level. To limit a reviewer to read-only tools, create `.pi/agents/reviewer.md` in the parent project.

```markdown
---
description: Review proposed changes for regressions.
tools: read, grep, find, ls
---

Report reproducible problems with the relevant file and line.
```

Restart Pi and ask it to use the `reviewer` profile. The task can now include `"agent": "reviewer"`. Use `agent` for the profile filename without `.md`. Use `name` to identify the subagent for follow-ups.

To override the parent's defaults, set `model` to `provider/model` and set `thinking` in the profile header. Subagents load the target project's instructions by default. Set `inheritSkills: true` to include skills.

The parent sees the profile name and description. Only the subagent gets the instructions below the header. Set `advertise: false` to hide the profile from the list. The parent can still select it by name.

A profile can narrow the tools that the parent and target project allow. If the reviewer only gets `read` and the automatic `ask_parent` tool, check the parent's `defaultTools`. To enable search alongside Codemode, use `["+codemode", "+grep", "+find", "+ls"]`.

## How tasks and follow-ups relate

Two subagents can share the `reviewer` profile. Their names identify separate conversations. A follow-up goes to one subagent by name.

| When the subagent receives a follow-up | What happens |
| --- | --- |
| The task is running | Steering changes the instructions for the same task. |
| The subagent asked for clarification | A clarification reply lets the same task proceed. |
| The task succeeded | A continuation starts a new task in the same conversation. The earlier outcome stays available. |

A follow-up receipt confirms acceptance. A notice reports a clarification or an outcome. See the [glossary](GLOSSARY.md) for the full terminology.

## Navigate the conversation

Browsing `/tree` leaves work running. After navigation, Pi-delegate interrupts a task if its launch or most recent follow-up is missing from the active branch.

For example, you start two reviews and then ask one reviewer to edit a file. Moving back to just before that follow-up interrupts the edit. The other review continues. When you return to the original branch, the parent receives one interruption notice. This can trigger a model request. Pi-delegate never restarts the edit or undoes changes already made.

Confirming `/fork` opens a separate session and stops unfinished work in the original session. The new parent cannot supervise the original subagents.

## Resume a review

Resume the saved parent session on the same branch. Use `supervise` with `{"status":"all"}` to list task states. Use `{"status":"logic"}` to inspect the outcome for `logic`. Resumption alone starts no work. If the latest task succeeded, send a follow-up by name to request a continuation.

To inspect a subagent's prompts, tool calls, and answers, open its transcript under `<agentDir>/delegations/<parent-session-id>/`. The parent also records subagent usage. Count it once when calculating costs.

## Verify

Use Node.js 22.19 or 24 with npm, Git, Bash and GNU timeout. The tests use temporary homes and scripted providers on loopback. No model account is required.

```sh
npm ci --ignore-scripts
npm run check
npm test
npm run test:pi
```

`npm test` builds the TypeScript and exercises the extension, including a source-only package loaded from Pi project settings. `npm run test:pi` runs the separate [SDK experiments](experiment/README.md).

[Typed tool contract](design/interface.ts) · [Examples](design/examples.ts) · [Glossary](GLOSSARY.md) · [Architecture decisions](docs/adr)
