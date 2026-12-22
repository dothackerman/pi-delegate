# pi-delegate

Run background subagents in the [Pi coding agent](https://pi.dev/). Ask Pi to review two parts of a change in parallel, keep working, then send one reviewer a follow-up by name. Results and questions arrive in your main session as each reviewer responds.

![Pi terminal with two background reviews. The retries reviewer is running and cancellation is waiting for the parent to answer.](docs/terminal.svg)

Your main agent (the parent) gets two tools, [`delegate` and `supervise`](docs/interface.md). Both work directly and through Codemode. No polling, agent profiles, extra system prompt or orchestration skill required.

**When it fits.** Keep a saved Pi session open. Each subagent (a child) starts a fresh conversation in your working directory and keeps its own Pi transcript. Up to four children run at once. Extra tasks queue. Closing Pi stops the work. Children cannot delegate further.

**Before you run it.** Children can edit shared files and run commands if their tools allow it. Use `cwd` to send work to an existing trusted worktree. The extension creates no worktrees or sandboxes.

## Install

**Replacing `pi-subagents`?** [Switch packages and check your project profiles](docs/migrate.md) before starting Pi.

For a new install, use a trusted project and a model Pi can access across sessions. Children cannot use providers or credentials configured only for the current session. Tested with Pi 1.11.0 on Linux.

```sh
pi install --local git:github.com/dothackerman/pi-delegate
pi
```

The first command adds the Git package to `.pi/settings.json`. Commit that file to share the extension. Pi runs the TypeScript source directly. To pin a revision, append `@<commit>` to the Git source.

## Try a review

Ask Pi in a repository with a recent commit.

> Use delegate to review the latest commit in parallel. Name one reviewer logic and the other tests. Have logic check for a regression and tests check for a missing test. Report each finding as it arrives. Leave files unchanged.

Look for a receipt naming both reviewers. Active rows show progress above the editor and disappear when each child finishes. Try a follow-up such as “Ask logic for the smallest input that reproduces the problem.” Pi can continue a successful reviewer’s conversation even after you resume the parent session.

## Using the tools

Pass a `tasks` array to `delegate` even for one task. Include the context the child needs because it starts without the parent's conversation.

```json
{"tasks":[{"task":"Review the latest commit for regressions. Leave files unchanged."}]}
```

For two named tasks in Pi Codemode, use the same argument shape.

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

Add `agent` to a task to select an optional [project profile](docs/setup.md#project-profiles-and-tools) from `.pi/agents/`. Without one, the child uses the parent's model and thinking level. You talk to the main agent, which handles questions from children.

[Tool reference and errors](docs/interface.md) · [Typed examples](design/examples.ts) · [Terminal and Pi CC](docs/setup.md#in-the-terminal) · [Session history and limits](docs/setup.md#session-history)

## Verify

Use Node.js 22.19 or 24 with npm, Git, Bash and GNU timeout. The tests use temporary homes and scripted providers on loopback. No model account is required.

```sh
npm ci --ignore-scripts
npm run check
npm test
npm run test:pi
```

`npm test` builds the TypeScript and exercises the extension, including a source-only package loaded from Pi project settings. `npm run test:pi` runs the separate [SDK experiments](experiment/README.md).

[Glossary](GLOSSARY.md) · [Design decisions](docs/decision.md) · [Module design](docs/modules.md)
