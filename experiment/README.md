# Run the Pi session experiment

Use Linux, Node.js 24, npm, Git, Bash and GNU timeout. From the repository root, run these commands.

```sh
npm ci --ignore-scripts
npm run test:pi
```

The command compiles the TypeScript fixtures and runs them from `dist/experiment`. The script creates disposable Git worktrees, isolates the Pi home directory and starts a scripted provider on the loopback interface. It removes the temporary checkout and transcripts on exit. It needs no provider login.

## Expected results

- The parent starts two Pi sessions. Both stream at the same time. A sees the steering message after its file read. B reads a different file via Codemode, fails to access the delegation tool, and then receives an abort.
- The parent receives one combined result. A new process resumes the parent with 84 synthetic tokens. The parent used 48, A used 24 and B used 12.
- The crash scenario exits with code 73 while both children are active. The recovery process opens the surviving sessions twice. Each pass reports a cumulative 12 child tokens. The second pass adds zero.

The fixture tests Pi 1.11.0. Its private tools hard-code the scenario. It exercises one follow-up, assistant usage and a single writer. It does not implement the proposed extension, verify branch changes, or predict provider billing. The watchdog limits test duration only.

## Delivering each result

`delivery.ts` holds both child responses and releases B before A. It checks the actual messages sent to the scripted provider and reopens the parent transcript to verify two distinct result entries. Counts include the parent's initial request.

| Case | When results arrive | Parent requests |
| --- | --- | ---: |
| `idle` | B wakes the idle parent while A is still running. A wakes it again. | 3 |
| `combined` | Both finish during a parent tool call. The fixture appends both entries at `turn_end`. | 2 |
| `split` | B reaches the parent after its tool finishes, while A is still running. A arrives later. | 3 |
| `naive` | Both finish during the tool call. Separate steering messages use Pi's default one-at-a-time setting. | 3 |

In each busy case the tool finishes before the next model request. These scripted cases show how Pi 1.11.0 handles the chosen timing. They do not cover navigation, restart, cancellation during delivery or a result arriving between the final `turn_end` and idle.
