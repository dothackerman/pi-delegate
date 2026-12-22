# Run the Pi session experiment

Use Linux, Node.js 24, npm, Git, Bash and GNU timeout. From the repository root, run these commands.

```sh
npm ci --ignore-scripts
npm run test:pi
```

The script creates disposable Git worktrees, isolates the Pi home directory and starts a scripted provider on the loopback interface. It removes the temporary checkout and transcripts on exit. It needs no provider login.

## Expected results

- The parent starts two Pi sessions. Both stream at the same time. A sees the steering message after its file read. B reads a different file via Codemode, fails to access the delegation tool, and then receives an abort.
- The parent receives one combined result. A new process resumes the parent with 84 synthetic tokens. The parent used 48, A used 24 and B used 12.
- The crash scenario exits with code 73 while both children are active. The recovery process opens the surviving sessions twice. Each pass reports a cumulative 12 child tokens. The second pass adds zero.

The fixture tests Pi 1.11.0. Its private tools hard-code the scenario. It exercises one follow-up, assistant usage and a single writer. It does not implement the proposed extension, verify branch changes, or predict provider billing. The watchdog limits test duration only.
