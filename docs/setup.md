# Project setup and runtime

[Install pi-delegate](../README.md#install) · [Switch from pi-subagents](migrate.md) · [Tool reference](interface.md)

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

- Pi shows the parent each profile's name and short description in the `delegate` tool definition. Use `advertise: false` to hide a profile from that list. The parent can still select it by name. Only the selected child gets the instructions below the frontmatter. Restart Pi after editing profiles to refresh the list.
- A child starts fresh with the parent's model and thinking level. Profiles can set `model` to `provider/model`, set `thinking` and restrict `tools` with a list or comma-separated names.
- The default context loads trusted target project instructions. Optional flags are `inheritProjectContext` (true), `inheritGlobalContext` (false) and `inheritSkills` (false). Profiles may specify `defaultContext: fresh` and `allowNestedSubagents: false`. If present, `name` must match the filename stem. An invalid profile stays off the list. Selecting it rejects the entire launch with a diagnostic.

### Tool access

The `tools` field accepts `read`, `write`, `edit`, `bash`, `grep`, `find`, `ls`, `powershell` and `codemode`. An unknown tool name rejects the launch. Pi-delegate omits supported tools that the parent has disabled or the target project excludes. Every child gets `ask_parent` automatically.

For example, with just `["+codemode"]` in Pi's `defaultTools`, the reviewer above gets `read` and `ask_parent`. For its full search set, enable `["+codemode", "+grep", "+find", "+ls"]` on the parent where appropriate.

Give `cwd` an existing directory, including a worktree you have prepared. Another directory requires a saved Pi trust decision covering that directory. Children can change shared files. Tool selection and working directories provide no process isolation.

## In the terminal

Each row starts with the child's name. It shows the profile when used, state, provider/model, thinking level, context used and cost. A different working directory appears at the end. Narrow terminals drop less important details first. Finished children leave the display immediately. A child waiting for clarification stays visible until the parent replies or cancels it.

`9% used` means the child has used 9% of its own context budget up to automatic compaction. With compaction disabled, the budget is the full window. `ctx ?` means Pi has no current estimate. Cost comes from the child's session. The `sub` marker indicates a subscription.

A direct `delegate` call leaves a one-line receipt. Use Pi's expand-tools shortcut (normally Ctrl+O) to see the original assignments. Codemode renders its own calls.

With `pi-cc-extensions` 1.0.27, the live rows work with the default renderers. For the compact receipt as well, add `"delegate"` to `excludeRenderers` in your existing `pi-cc-extensions.json`. For example, if the list is empty, set `"excludeRenderers": ["delegate"]`. Pi CC can still group adjacent calls under **Multiple Tools**.

## Session history

The parent transcript records which child took each task and links to its native Pi session under `<agentDir>/delegations/<parent-session-id>/`. Use the child transcript to inspect its prompts, tool calls and answers. For usage totals, count the parent's recorded child usage or the original child entries once. Adding the two together counts the same work twice.

## Runtime limits

- The parent runs up to four children concurrently. A child waiting for clarification releases its slot. The extension keeps one native Pi transcript per child and records links, task outcomes and usage in the parent. Use a single writer per parent session.
- Closing the host stops execution. Resuming the same parent on the owning branch restores inspectable outcomes. An explicit message can reopen a successful child after verification. Unfinished work without reliable evidence becomes interrupted. There is no automatic replay.
- Use a persistently configured provider. Session-only providers and credentials cannot be recreated. Child tools use the parent's permission checks. Unsupported overrides are rejected. A compatible `write` override, including Pi CC's diff capture, stays in the execution path.
- Busy parents receive ready results together after their tool calls. An abort or an input consumed by another extension can defer an idle notification until the next user turn. Status remains available. A late branch switch may leave a hidden, empty withdrawal marker if Pi already deferred a wake.
