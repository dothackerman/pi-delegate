# pi-delegate

Run background subagents in the [Pi coding agent](https://pi.dev/). Ask Pi to review two parts of a change in parallel, keep working, then send one reviewer a follow-up by name. Results and questions arrive in your main session as each reviewer responds.

![Pi terminal with two background reviews. The retries reviewer is running and cancellation is waiting for the parent to answer.](.github/terminal.svg)

Your main agent (the parent) gets two tools, `delegate` and `supervise`. Both work directly and through Codemode. Pi delivers results automatically. Profiles are optional.

Keep a saved Pi session open. Each subagent (a child) starts a fresh conversation in your working directory and keeps its own Pi transcript. Up to four children run at once. Extra tasks queue. Closing Pi stops the work. Children cannot delegate further.

Children can edit shared files and run commands if their tools allow it. To separate edits, set `cwd` to an existing worktree that Pi already trusts. You must create the worktree yourself. Children share the host's filesystem.

## Install

Use a trusted project and a model Pi can access across sessions. Children cannot use providers or credentials configured only for the current session. Tested with Pi 1.11.0 on Linux.

```sh
pi install --local git:github.com/dothackerman/pi-delegate
pi
```

The first command adds the Git package to `.pi/settings.json`. Commit that file to share the extension. Pi runs the TypeScript source directly. To pin a revision, append `@<commit>` to the Git source.

## Try a review

Ask Pi in a repository with a recent commit.

> Use delegate to review the latest commit in parallel. Name one reviewer logic and the other tests. Have logic check for a regression and tests check for a missing test. Report each finding as it arrives. Leave files unchanged.

Look for a receipt naming both reviewers. Active rows show progress above the editor and disappear when each child finishes. Try a follow-up such as “Ask logic for the smallest input that reproduces the problem.” Pi can continue a successful reviewer’s conversation even after you resume the parent session.

Press Ctrl+O to expand a direct launch receipt and see the assignments. If you use Pi CC 1.0.27, add `"delegate"` to `excludeRenderers` in `pi-cc-extensions.json` to keep the compact receipt.

## Use the tools

Pass a `tasks` array to `delegate` even for one task. Include the context the child needs because it starts without the parent's conversation.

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

The receipt `{"children":["retries","cancellation"]}` confirms both tasks were accepted. Answers arrive separately. Use one `supervise` operation at a time.

| Intent | Arguments |
| --- | --- |
| Steer, answer a question or continue a successful child | `{"to":"retries","message":"Also check the timeout path."}` |
| Inspect a result | `{"status":"retries"}` |
| See all children | `{"status":"all"}` |
| Stop one child | `{"cancel":"cancellation"}` |

Use the exact name from the receipt. Each name belongs to one child for the life of the parent session. Pi reserves `all` for status queries. If a result is cut short, pass the arguments after `Continue via supervise` to `supervise`.

## Set up a reviewer

By default, a child uses the parent's model and thinking level. To limit a reviewer to read-only tools, create `.pi/agents/reviewer.md` in the parent project.

```markdown
---
description: Review proposed changes for regressions.
tools: read, grep, find, ls
---

Report reproducible problems with the relevant file and line.
```

Restart Pi and ask it to use the `reviewer` profile. The task can now include `"agent": "reviewer"`. Use `agent` for the profile filename without `.md`. Use `name` to identify the child for follow-ups.

To override the parent's defaults, set `model` to `provider/model` and set `thinking` in the profile header. Children load the target project's instructions by default. Set `inheritSkills: true` to include skills.

The parent sees the profile name and description. Only the child gets the instructions below the header. Set `advertise: false` to hide the profile from the list. The parent can still select it by name.

A profile can narrow the tools that the parent and target project allow. If the reviewer only gets `read` and the automatic `ask_parent` tool, check the parent's `defaultTools`. To enable search alongside Codemode, use `["+codemode", "+grep", "+find", "+ls"]`.

## Resume a review

Resume the saved parent session on the same branch. Ask Pi to check `supervise` with `{"status":"all"}` for outcomes you missed. Pi leaves unfinished work stopped. Send a follow-up by name to reopen a successful child.

To inspect a child's prompts, tool calls, and answers, open its transcript under `<agentDir>/delegations/<parent-session-id>/`. The parent also records child usage. Count it once when calculating costs.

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
