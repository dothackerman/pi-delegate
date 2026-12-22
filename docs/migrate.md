# Switch from pi-subagents to pi-delegate

Use this guide if your project already loads `npm:pi-subagents`. Finish or cancel its running tasks first. Keep its session files. Pi-delegate starts new children and cannot resume work from the previous extension.

## 1. Swap the package

In `.pi/settings.json`, replace only the `pi-subagents` entry in `packages`. It may be a string, pin a version or look like this object.

```json
{
  "source": "npm:pi-subagents",
  "skills": [],
  "prompts": []
}
```

Replace the entire entry with this string. Keep the comma if another package follows.

```json
"git:github.com/dothackerman/pi-delegate"
```

Remove the old top-level `subagents` settings, including `disableBuiltins`. Pi-delegate ships no agent profiles. Leave other packages, `defaultTools` and `codemode` unchanged. The two new tools work without an extra skill or a system prompt addition.

## 2. Check the project

- **Profiles.** Keep `.pi/agents/*.md`. Compare their frontmatter with the [supported fields](setup.md#project-profiles-and-tools). The parent sees advertised names and descriptions in `delegate`. It can also delegate without a profile. Unknown fields prevent use of that profile.
- **Tool access.** With `defaultTools: ["+codemode"]`, a profile requesting `read, grep, find, ls` gets `read` and `ask_parent`. If it also requests `bash`, it gets Bash too. To give the parent and eligible profiles the extra search tools, use `["+codemode", "+grep", "+find", "+ls"]`. This is optional.
- **Project instructions.** Check `AGENTS.md`, skills and prompts for instructions to call `subagent` or `subagent_wait`. Remove obsolete tool instructions. A workflow that needs explicit calls can use [delegate and supervise](interface.md). Results arrive automatically.
- **Codespaces.** If `.devcontainer/postCreate.sh` links `pi-subagents.json` to `extensions/subagent/config.json`, remove that one link command. Keep Pi's data directory and its symlink, other extension configs, Herdr and the existing `pi update --extensions --approve` step. Leave old data in place for rollback.
- **Pi CC 1.0.27.** For the compact launch receipt, add `"delegate"` to `excludeRenderers` in your existing `pi-cc-extensions.json`. An empty list becomes `"excludeRenderers": ["delegate"]`. This is optional. Live rows work either way.

## 3. Check the switch without rebuilding

From the trusted repository root, fetch just the new package and list the installed packages. The `--approve` flag trusts project-local files for that command. Review the project first.

```sh
pi update --extension git:github.com/dothackerman/pi-delegate --approve
pi list --approve
```

Expect `pi-delegate` under project packages. If `pi-subagents` still appears, check both project and global package entries before starting a fresh `pi` session. Keep session saving enabled.

> Use delegate once to start two tasks without profiles. Name them setup and tests. Have setup identify the project setup command and tests identify the test command. Read files only. Tell me each answer when it arrives.

Look for two names in the receipt and two results. Fast tasks can finish before you see the live rows. Then ask “Use supervise to ask tests where that command is defined.” The same child should answer. If you use profiles, try one more task with a known profile and confirm its name appears in the active row.

Commit the settings and any setup changes to share them with new Codespaces. Leave generated package folders and session data out of Git.

## Roll back

Stop outstanding tasks, close Pi and restore the previous package entry, settings and any setup lines you changed. Start a fresh session. Neither extension needs the other's transcripts deleted.
