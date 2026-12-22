import { hash } from "node:crypto"
import { existsSync, readFileSync, readdirSync, realpathSync } from "node:fs"
import { join, sep } from "node:path"
import { parseFrontmatter, type ExtensionAPI } from "@earendil-works/pi-coding-agent"

type Thinking = ReturnType<ExtensionAPI["getThinkingLevel"]>
const thinkingLevels = new Set<unknown>(["off", "minimal", "low", "medium", "high", "xhigh", "max"])
const fields = new Set([
	"name", "description", "model", "thinking", "tools", "advertise", "defaultContext",
	"inheritProjectContext", "inheritGlobalContext", "inheritSkills", "allowNestedSubagents",
])

function catalog(cwd: string) {
	const root = realpathSync(cwd)
	const dir = join(root, ".pi", "agents")
	if (!existsSync(dir)) return new Map<string, string>()
	if (!realpathSync(dir).startsWith(root + sep))
		throw new Error("The project's .pi/agents directory must stay inside the trusted project.")
	const files = new Map<string, string>()
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		if (!entry.isFile() || !entry.name.endsWith(".md")) continue
		const name = entry.name.slice(0, -3)
		if (name.trim() && !/[\x00-\x1f]/.test(name)) files.set(name, join(dir, entry.name))
	}
	return files
}

function readProfile(path: string, name: string) {
	const source = readFileSync(path, "utf8")
	const invalid = (field: string) => new Error(`Unsupported or invalid ${field} in .pi/agents/${name}.md.`)
	if (/^\uFEFF?---\r?\n/.test(source) && !/\n---(?:\r?\n|$)/.test(source)) throw invalid("frontmatter")
	let parsed
	try {
		parsed = parseFrontmatter(source)
	} catch {
		throw invalid("frontmatter")
	}
	const { frontmatter: meta, body } = parsed
	if (typeof meta !== "object" || Array.isArray(meta)) throw invalid("frontmatter")
	for (const field of Object.keys(meta)) if (!fields.has(field)) throw invalid(field)
	if (meta.name !== undefined && meta.name !== name) throw invalid("name")
	if (meta.defaultContext !== undefined && meta.defaultContext !== "fresh") throw invalid("defaultContext")
	if (meta.allowNestedSubagents !== undefined && meta.allowNestedSubagents !== false) throw invalid("allowNestedSubagents")
	function bool(key: string, fallback: boolean) {
		if (meta[key] === undefined) return fallback
		if (typeof meta[key] !== "boolean") throw invalid(key)
		return meta[key]
	}
	function thinking(value: unknown): value is Thinking {
		return thinkingLevels.has(value)
	}
	if (meta.thinking !== undefined && !thinking(meta.thinking)) throw invalid("thinking")
	if (meta.model !== undefined && (typeof meta.model !== "string" || !/^[^/\s]+\/\S+$/.test(meta.model)))
		throw invalid("model (use provider/model)")
	if (meta.description !== undefined && typeof meta.description !== "string") throw invalid("description")
	const tools = typeof meta.tools === "string" ? meta.tools.split(",").map(tool => tool.trim()) : meta.tools
	function validTools(value: unknown): value is string[] {
		return Array.isArray(value) && value.every(tool => typeof tool === "string" && tool.trim())
	}
	if (tools !== undefined && !validTools(tools)) throw invalid("tools")
	return {
		instructions: body,
		digest: hash("sha256", source),
		advertise: bool("advertise", true),
		description: meta.description?.replace(/\s+/g, " ").slice(0, 160),
		model: meta.model,
		thinking: meta.thinking,
		tools,
		project: bool("inheritProjectContext", true),
		global: bool("inheritGlobalContext", false),
		skills: bool("inheritSkills", false),
	}
}

export function describeProfiles(cwd: string): string {
	const descriptions = []
	for (const [name, path] of catalog(cwd)) {
		try {
			const profile = readProfile(path, name)
			if (profile.advertise) descriptions.push(profile.description ? `${name} (${profile.description})` : name)
		} catch {
			// A malformed, unselected profile must not disable unprofiled launches.
		}
	}
	return descriptions.join(", ")
}

export function resolveProfile(cwd: string, agent: string | undefined) {
	if (agent === undefined) return
	const path = catalog(cwd).get(agent)
	if (!path) throw new Error(`Unknown profile ${agent}. Omit agent or choose from ${describeProfiles(cwd) || "the project's .pi/agents directory"}.`)
	return readProfile(path, agent)
}
