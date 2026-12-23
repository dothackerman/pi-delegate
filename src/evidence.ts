import { getAgentDir, SessionManager, type ExtensionAPI, type UsageRecord } from "@earendil-works/pi-coding-agent"
import { existsSync, lstatSync, mkdirSync } from "node:fs"
import { basename, join } from "node:path"

// Linked child transcripts live outside Pi's default list of resumable parents.
export type Link = { child: string; file: string }
type Origin = { owner: string; launch: string; name: string; cwd: string; parentSession: string }
const marker = "pi-delegate/v1/child"

function directory(owner: string, create: boolean) {
	if (!/^[a-z0-9][a-z0-9_.-]*$/i.test(owner)) throw Error("Invalid parent session ID.")
	let dir = getAgentDir()
	for (const part of ["delegations", owner]) {
		dir = join(dir, part)
		if (create && !existsSync(dir)) mkdirSync(dir, { recursive: true, mode: 0o700 })
		if (!lstatSync(dir, { throwIfNoEntry: false })?.isDirectory())
			throw Error("The delegation directory is missing or unsafe. Restore the original directory.")
	}
	return dir
}

export function createSession(origin: Origin) {
	const session = SessionManager.create(origin.cwd, directory(origin.owner, true), { parentSession: origin.parentSession })
	session.appendCustomEntry(marker, { owner: origin.owner, launch: origin.launch, name: origin.name })
	const file = session.getSessionFile()
	if (!file) throw Error("Pi did not create a persistent child session.")
	return { session, link: { child: session.getSessionId(), file: basename(file) } }
}

export function openSession(origin: Origin, link: Link) {
	const dir = directory(origin.owner, false)
	if (basename(link.file) !== link.file || !link.file.endsWith(`_${link.child}.jsonl`))
		throw Error("Invalid child transcript link.")
	const path = join(dir, link.file)
	// SessionManager.open would initialize a missing or empty file.
	const stat = lstatSync(path, { throwIfNoEntry: false })
	if (!stat?.isFile() || !stat.size)
		throw Error("Child transcript is missing, empty or unsafe. Restore the original file or delegate fresh work.")
	const session = SessionManager.open(path, dir)
	const header = session.getHeader()
	const first = session.getEntries()[0]
	const data = first?.type === "custom" && first.customType === marker ? first.data : undefined
	if (header?.id !== link.child || header.parentSession !== origin.parentSession || header.cwd !== origin.cwd
		|| !data || typeof data !== "object"
		|| !("owner" in data) || data.owner !== origin.owner
		|| !("launch" in data) || data.launch !== origin.launch
		|| !("name" in data) || data.name !== origin.name)
		throw Error("Child transcript identity changed. Restore the original file or delegate fresh work.")
	return session
}

// Match Pi's own usage breakdown. Tool and summary entries have no provider.
export function reconcileUsage(pi: Pick<ExtensionAPI, "appendUsage">, child: SessionManager, seen: Set<string>) {
	const warnings = new Set<string>()
	for (const entry of child.getEntries()) {
		const note = `pi-delegate/${child.getSessionId()}/${entry.id}`
		if (seen.has(note)) continue
		let charge: Pick<UsageRecord, "provider" | "model" | "usage"> | undefined
		if (entry.type === "usage") {
			charge = entry
		} else if (entry.type === "message" && entry.message.role === "assistant") {
			const m = entry.message
			charge = { provider: m.provider, model: m.responseModel ?? m.model, usage: m.usage }
		} else {
			const usage = entry.type === "compaction" || entry.type === "branch_summary"
				? entry.usage
				: entry.type === "message" && entry.message.role === "toolResult" ? entry.message.usage : undefined
			if (usage) {
				charge = { provider: "Tools", model: "summaries", usage }
				warnings.add("Tool or summary usage has no provider attribution.")
			}
		}
		if (!charge) continue
		const { provider, model, usage } = charge
		if (!usage) {
			warnings.add("Some child usage is missing.")
			continue
		}
		if (!provider || !model) warnings.add("Some child usage has unknown provider or model.")
		pi.appendUsage({ kind: "subagent", provider: provider || "unknown", model: model || "unknown", usage, note })
		seen.add(note)
	}
	return [...warnings]
}
