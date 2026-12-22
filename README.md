# pi-delegate

Design and runnable experiment for delegating work to fresh [Pi](https://pi.dev/) sessions. The extension is still in design. There is no installable release.

## Proposed use

Ask two reviewers to work in parallel with one call. The parent gets both answers in input order.

```ts
const review = await tools.delegate({
	tasks: [
		{ agent: "reviewer", task: "Check retry safety" },
		{ agent: "reviewer", task: "Check cancellation during a write" },
	],
})
console.log(review.children)
```

Use `background: true` when the parent needs to continue. The parent can then inspect, steer or cancel work with `delegate_control`. Pass an existing worktree through a task's `cwd` when needed.

## Explore the design

- [Tool reference](docs/interface.md) covers requests, results and failures.
- [Module design](docs/modules.md) explains ownership, Pi sessions and crash recovery.
- [Design decision](docs/decision.md) compares alternatives and lists open tests.
- [TypeScript examples](design/examples.ts) check valid calls and expected type errors.

## Verify the experiment

Use Node.js 24 on Linux with Git, Bash and GNU timeout. No provider login is required.

```sh
npm ci --ignore-scripts
npm run check
npm run test:pi
```

The [experiment](experiment/README.md) drives Pi 1.11.0 with scripted responses. It verifies SDK behavior independently of the proposed tools.
