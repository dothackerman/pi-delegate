# pi-delegate

Give [Pi](https://pi.dev/) a task, a name and optionally a project role. Every child works in the background. The main agent gets results and questions as they arrive and can steer the work without polling.

Use a long-lived Pi session. The terminal shows active children above the editor. Delegation also works without the display.

## Try it

From the root of a trusted project, load this checkout for one session with `pi -e /absolute/path/to/pi-delegate/src/index.ts`. Use a persistent session with a configured model. There is no build step for Pi.

For a shared project, add the following string to the existing `packages` array in `.pi/settings.json`. Pi can also pin the Git source with `@<ref>`.

```json
"git:github.com/dothackerman/pi-delegate"
```

When replacing another delegation extension, remove its package entry to avoid offering the parent two tool sets. Keep the project profiles you want to use. There is no required extension config, bundled agent or orchestration skill.

Try asking Pi to “Delegate two independent reviews of this change. Name one retries and the other cancellation. Tell me about blocking issues as soon as either review finds one.”

## In the terminal

Each row starts with the child's name. It shows the profile when used, state, provider/model, thinking level, context used and cost. A different working directory appears at the end. Narrow terminals drop less important details first. Finished children leave the display immediately. A child waiting for clarification stays visible until the parent replies or cancels it.

`9% used` means the child has used 9% of its own context budget up to automatic compaction. With compaction disabled, the budget is the full window. `ctx ?` means Pi has no current estimate. Cost comes from the child's session. The `sub` marker indicates a subscription.

A direct `delegate` call leaves a one-line receipt. Use Pi's expand-tools shortcut (normally Ctrl+O) to see the original assignments. Codemode renders its own calls.

With `pi-cc-extensions` 1.0.27, the live rows work with the default renderers. For the compact receipt as well, add `"delegate"` to `excludeRenderers` in your existing `pi-cc-extensions.json`. For example, if the list is empty, set `"excludeRenderers": ["delegate"]`. Pi CC can still group adjacent calls under **Multiple Tools**.

## Using the tools

The parent uses `delegate` and `supervise` directly or through Codemode. This example assumes a project profile called `reviewer`. Omit `agent` to start without a profile.

```ts
text(await tools.delegate({
	tasks: [
		{ agent: "reviewer", name: "retries", task: "Check retry safety" },
		{ agent: "reviewer", task: "Check cancellation during a write" },
	],
}))
text(await tools.supervise({
	to: "retries",
	message: "Also check whether a retry can duplicate a write.",
}))
```

A receipt such as `{"children":["retries","agent-1"]}` confirms acceptance in input order. The same message steers a running reviewer, answers its question or starts a continuation after success. Earlier answers remain available. Only the parent communicates with the user.

Use `supervise({status:"all"})` for a snapshot, `supervise({status:"retries"})` for one answer and `supervise({cancel:["retries","agent-1"]})` to stop both. Check filesystem effects before repeating interrupted work. A confirmed cancellation closes that child.

## Project profiles and tools

Profiles live in the trusted parent's `.pi/agents/*.md`. The filename without the extension is the profile name. For example, `.pi/agents/reviewer.md` can contain the following.

```markdown
---
description: Review proposed changes for regressions.
tools: read, grep, find, ls
advertise: true
---

Report reproducible problems with the relevant file and line.
```

- The child starts fresh with the parent's model and thinking level. Profiles can set `model` to `provider/model`, set `thinking` and restrict `tools` with a list or comma-separated names.
- The default context loads trusted target project instructions. Optional flags are `inheritProjectContext` (true), `inheritGlobalContext` (false) and `inheritSkills` (false). Profiles may specify `defaultContext: fresh` and `allowNestedSubagents: false`. Unsupported settings fail preflight.
- A profile cannot grant tools the parent lacks. For example, with just `["+codemode"]` in Pi's `defaultTools`, the reviewer above gets `read` and the child-only `ask_parent` tool. For its full search set, enable `["+codemode", "+grep", "+find", "+ls"]` on the parent where appropriate.
- Give `cwd` an existing directory, including a worktree you have prepared. Another directory requires a saved Pi trust decision covering that directory. Children can change shared files. Tool selection and working directories provide no process isolation.

## Runtime limits

- The parent runs up to four children concurrently. A child waiting for clarification releases its slot. The extension keeps one native Pi transcript per child and records links, task outcomes and usage in the parent. Use a single writer per parent session.
- Closing the host stops execution. Resuming the same parent on the owning branch restores inspectable outcomes. An explicit message can reopen a successful child after verification. Unfinished work without reliable evidence becomes interrupted. There is no automatic replay.
- Use a persistently configured provider. Session-only providers and credentials cannot be recreated. Child tools use the parent's permission checks. Unsupported overrides are rejected. A compatible `write` override, including Pi CC's diff capture, stays in the execution path.
- Busy parents receive ready results together after their tool calls. An abort or an input consumed by another extension can defer an idle notification until the next user turn. Status remains available. A late branch switch may leave a hidden, empty withdrawal marker if Pi already deferred a wake.

See the [caller contract](docs/interface.md), [typed examples](design/examples.ts), [glossary](GLOSSARY.md), [decisions](docs/decision.md) and [module design](docs/modules.md).

## Verify

Tested with Pi 1.11.0 on Linux. Use Node.js 22.19 or 24 with npm, Git, Bash and GNU timeout. The tests use temporary homes and scripted providers on loopback. No model account is required.

```sh
npm ci --ignore-scripts
npm run check
npm test
npm run test:pi
```

`npm test` builds the TypeScript and exercises the extension, including a source-only package loaded from Pi project settings. `npm run test:pi` runs the separate [SDK experiments](experiment/README.md).
