# pi-delegate

Design and runnable experiment for delegating work to fresh [Pi](https://pi.dev/) sessions. The extension is still in design. There is no installable release.

## Proposed use

Ask two reviewers to work in parallel with one call. This example uses a project-defined `reviewer` profile. Omit `agent` to work without a profile.

```ts
const receipt = await tools.delegate({
	tasks: [
		{ agent: "reviewer", task: "Check retry safety" },
		{ agent: "reviewer", task: "Check cancellation during a write" },
	],
})
const [retryReviewer] = receipt.children
await tools.supervise({
	to: retryReviewer.id,
	message: "Also check whether a retry can duplicate a write.",
})
```

Every launch runs in the background. The parent receives IDs on acceptance and gets the answers separately. Use `supervise` to check progress, send a follow-up or cancel work. Pass an existing worktree through a task's `cwd` when needed.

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
