import { createHash } from "node:crypto"

const bytesPerPage = 16 * 1024

// Short answers give their unused space to the rest. Only answer text counts.
export function inlineLimit(sizes: number[]) {
	let remaining = bytesPerPage
	sizes.sort((a, b) => a - b)
	for (const [i, size] of sizes.entries()) {
		const share = Math.floor(remaining / (sizes.length - i))
		if (size > share) return share
		remaining -= size
	}
	return bytesPerPage
}

function endOfPrefix(bytes: Buffer, limit: number) {
	let end = Math.min(limit, bytes.length)
	while (end < bytes.length && (bytes[end] & 0xc0) === 0x80) end--
	return end
}

export function prefix(text: string, limit: number) {
	if (Buffer.byteLength(text) <= limit) return text
	const bytes = Buffer.from(text)
	return bytes.toString("utf8", 0, endOfPrefix(bytes, limit))
}

// The digest detects a mismatched page. Authorization always uses live branch ancestry.
export function pageKey(owner: string, task: string, offset = 0) {
	const key = createHash("sha256").update(JSON.stringify([owner, task, offset])).digest("base64url")
	return `${offset}.${key}`
}

export function pageOffset(cursor: string) {
	const offset = Number(cursor.split(".", 1)[0])
	if (Number.isSafeInteger(offset) && offset >= 0) return offset
	throw Error("Invalid page. Use a cursor from status.")
}

export function answerPage(owner: string, task: string, text: string, offset: number) {
	const bytes = Buffer.from(text)
	if (offset >= bytes.length || (bytes[offset] & 0xc0) === 0x80)
		throw Error("Invalid answer page. Read the original outcome again.")
	const end = endOfPrefix(bytes, offset + bytesPerPage)
	const answer = bytes.toString("utf8", offset, end)
	return end < bytes.length ? { answer, next: pageKey(owner, task, end) } : { answer }
}
