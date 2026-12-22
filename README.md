# pi-delegate

Design and runnable experiment for delegating work to fresh [Pi](https://pi.dev/) sessions. The extension is still in design. There is no installable release.

## Proposed use

In v1, you talk to the main agent. It delegates work, receives questions from children and passes your decisions back to them.

Ask two reviewers to work in parallel with one call. This example uses a project-defined `reviewer` profile. Omit `agent` to work without a profile.

```ts
await tools.delegate({
	tasks: [
		{ agent: "reviewer", name: "retries", task: "Check retry safety" },
		{ agent: "reviewer", task: "Check cancellation during a write" },
	],
})
await tools.supervise({
	to: "retries",
	message: "Also check whether a retry can duplicate a write.",
})
```

Every launch runs in the background. The receipt lists child names in input order. Here the first reviewer is called `retries`. The second gets an available name such as `agent-1`. Use either name with `supervise` to check progress, send a follow-up or cancel work. To cancel several children together, pass their names in one call. Pass an existing worktree through a task's `cwd` when needed.

The same follow-up works after the reviewer finishes, even if you exit Pi and later resume the original parent. The extension must first verify that it can restore the original child safely.

## Explore the design

- [Agreed behavior](docs/decision.md#agreed-behavior) records the current decisions, open questions and rationale.
- [Glossary](GLOSSARY.md) distinguishes a child from its tasks.
- The initial [tool proposal](docs/interface.md), [module design](docs/modules.md) and [typed examples](design/examples.ts) predate the design interview. Where they differ, follow the agreed behavior.

## Verify the experiment

Use Node.js 24 on Linux with Git, Bash and GNU timeout. No provider login is required.

```sh
npm ci --ignore-scripts
npm run check
npm run test:pi
```

The [experiment](experiment/README.md) drives Pi 1.11.0 with scripted responses. It verifies SDK behavior independently of the proposed tools.
