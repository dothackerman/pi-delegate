import assert from "node:assert/strict"
import type { SessionEntry } from "@earendil-works/pi-coding-agent"

export type WorkerId = "A" | "B"
export type Outcome = "settled" | "cancelled"

export interface Launch {
	id: WorkerId
	file: string
	child: string
	call: string
}

export function readLaunches(entries: SessionEntry[]): Launch[] {
	return entries
		.filter((entry) => entry.type === "custom")
		.filter((entry) => entry.customType === "launch")
		.map(({ data }) => {
			assert(data && typeof data === "object")
			assert("id" in data && (data.id === "A" || data.id === "B"))
			assert("file" in data && typeof data.file === "string")
			assert("child" in data && typeof data.child === "string")
			assert("call" in data && typeof data.call === "string")
			return { id: data.id, file: data.file, child: data.child, call: data.call }
		})
}
