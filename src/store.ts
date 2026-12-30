import { createHash } from "node:crypto";
import {
	existsSync,
	mkdirSync,
	readFileSync,
	renameSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	type ArchiveToolResultInput,
	type ArtifactIndexFile,
	type ArtifactRecord,
	type ContentBlockLike,
	DEFAULT_DEFAULT_RECALL_LINES,
	DEFAULT_HARD_MAX_RECALL_LINES,
	DEFAULT_MAX_RECALL_BYTES,
	DEFAULT_MIN_ARCHIVE_CHARS,
	DEFAULT_MIN_ARCHIVE_LINES,
	MAX_FULL_OUTPUT_FILE_BYTES,
	type RecalledLine,
	type RecallSliceRequest,
	type RecallSliceResult,
} from "./types.ts";

const VALID_ARTIFACT_FILENAME = /^art_\d+\.txt$/;

const TRUNCATION_PATTERNS: readonly RegExp[] = [
	/\[output truncated[:\]]/i,
	/\[line truncated\]/i,
	/\[tool[ _-]result[ _-]cleared\]/i,
	/<tool_result_cleared>/i,
	/\[content cleared\]/i,
	/\[truncated\b/i,
	/\.\.\.\s*\d+\s+(?:more\s+)?(?:lines?|chars?|characters?|bytes?)\s+(?:truncated|omitted)/i,
];

const CLEARED_PLACEHOLDER_PATTERNS: readonly RegExp[] = [
	/^\[?\s*(?:tool[ _-]result[ _-]?cleared|cleared|content cleared|omitted|removed|pruned|compacted|result cleared)\s*\]?\.?$/i,
	/^<tool_result_cleared\b[^>]*>.*<\/tool_result_cleared>$/is,
	/^<tool_result_cleared\b[^>]*\/?>$/i,
	/\[tool[ _-]result[ _-]cleared\]/i,
	/cleared (?:by|due to) (?:microcompact|compaction|context)/i,
];

export function sha256Hex(text: string): string {
	return createHash("sha256").update(text, "utf8").digest("hex");
}

export function splitLines(text: string): string[] {
	if (text.length === 0) return [];
	const normalized = text.endsWith("\r\n")
		? text.slice(0, -2)
		: text.endsWith("\n")
			? text.slice(0, -1)
			: text;
	return normalized.split(/\r?\n/);
}

export function formatBytes(bytes: number): string {
	if (bytes < 1024) return `${bytes}B`;
	if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)}KB`;
	return `${(bytes / (1024 * 1024)).toFixed(2)}MB`;
}

export function hasTruncationMarkers(text: string): boolean {
	return TRUNCATION_PATTERNS.some((pattern) => pattern.test(text));
}

export function hasClearedPlaceholder(text: string): boolean {
	const trimmed = text.trim();
	if (trimmed.length === 0) return true;
	return CLEARED_PLACEHOLDER_PATTERNS.some((pattern) => pattern.test(trimmed));
}

export function extractTextFromContent(content: string | ContentBlockLike[] | undefined): string {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	const parts: string[] = [];
	for (const block of content) {
		if (!block || typeof block !== "object") continue;
		if (block.type === "text" && typeof block.text === "string") {
			parts.push(block.text);
		}
	}
	return parts.join("\n");
}

export function sanitizeSessionId(sessionId: string | undefined): string {
	const cleaned = (sessionId ?? "default").replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 96);
	return cleaned.length > 0 && cleaned !== "." && cleaned !== ".." ? cleaned : "default";
}

export function resolveStoreLocation(
	sessionDir: string | undefined,
	sessionId: string | undefined,
	sessionFile?: string | undefined,
): { storeDir: string; sessionId: string; ephemeral: boolean } {
	const safeId = sanitizeSessionId(sessionId);
	const trimmedDir = sessionDir?.trim() ?? "";
	if (trimmedDir.length > 0 && (sessionFile !== undefined || existsSync(trimmedDir))) {
		return {
			storeDir: join(trimmedDir, "context-radar", safeId),
			sessionId: safeId,
			ephemeral: false,
		};
	}
	if (trimmedDir.length > 0 && sessionFile === undefined) {
		// Persisted sessionDir supplied (e.g., before first user turn creates the file)
		return {
			storeDir: join(trimmedDir, "context-radar", safeId),
			sessionId: safeId,
			ephemeral: false,
		};
	}
	return {
		storeDir: join(tmpdir(), "pi-context-radar", `${safeId}-${process.pid}`),
		sessionId: safeId,
		ephemeral: true,
	};
}

function truncateInline(value: string, maxLen: number): string {
	const singleLine = value.replace(/\s+/g, " ").trim();
	if (singleLine.length <= maxLen) return singleLine;
	return `${singleLine.slice(0, Math.max(0, maxLen - 3))}...`;
}

export function buildArtifactSummary(toolName: string, input?: Record<string, unknown>): string {
	if (!input || typeof input !== "object") return toolName;
	if (toolName === "read" && typeof input.path === "string") {
		const range =
			typeof input.offset === "number" || typeof input.limit === "number"
				? `:${input.offset ?? 1}${typeof input.limit === "number" ? `+${input.limit}` : ""}`
				: "";
		return `read(${truncateInline(input.path, 60)}${range})`;
	}
	if ((toolName === "bash" || toolName === "powershell") && typeof input.command === "string") {
		return `${toolName}(${truncateInline(input.command, 60)})`;
	}
	if (toolName === "grep" && typeof input.pattern === "string") {
		const inPath = typeof input.path === "string" ? ` in ${truncateInline(input.path, 30)}` : "";
		return `grep(${truncateInline(input.pattern, 36)}${inPath})`;
	}
	if ((toolName === "find" || toolName === "ls") && typeof input.path === "string") {
		return `${toolName}(${truncateInline(input.path, 60)})`;
	}
	for (const key of ["path", "file", "filePath", "command", "query", "pattern", "url", "id"]) {
		const val = input[key];
		if (typeof val === "string" && val.trim().length > 0) {
			return `${toolName}(${truncateInline(val, 56)})`;
		}
	}
	return toolName;
}

export function buildArtifactPreview(text: string): string {
	const lines = splitLines(text);
	for (const line of lines) {
		const trimmed = line.trim();
		if (trimmed.length > 0) {
			return truncateInline(trimmed, 84);
		}
	}
	return "(empty)";
}

export function tryReadFullOutputFile(
	details: unknown,
	capturedBytes: number,
): { fullText: string; fullOutputPath: string } | undefined {
	if (!details || typeof details !== "object") return undefined;
	const rawPath = (details as { fullOutputPath?: unknown }).fullOutputPath;
	if (typeof rawPath !== "string" || rawPath.trim().length === 0) return undefined;
	try {
		const stat = statSync(rawPath);
		if (!stat.isFile()) return undefined;
		if (stat.size <= capturedBytes || stat.size > MAX_FULL_OUTPUT_FILE_BYTES) return undefined;
		const fullText = readFileSync(rawPath, "utf8");
		if (fullText.length === 0) return undefined;
		return { fullText, fullOutputPath: rawPath };
	} catch {
		return undefined;
	}
}

export function shouldArchiveOutput(
	text: string,
	options?: {
		minChars?: number;
		minLines?: number;
		hasFullOutputFile?: boolean;
		preTruncated?: boolean;
	},
): boolean {
	if (text.length === 0 && !options?.hasFullOutputFile) return false;
	if (options?.hasFullOutputFile || options?.preTruncated) return true;
	if (hasTruncationMarkers(text)) return true;
	const minChars = options?.minChars ?? DEFAULT_MIN_ARCHIVE_CHARS;
	const minLines = options?.minLines ?? DEFAULT_MIN_ARCHIVE_LINES;
	if (text.length >= minChars) return true;
	return splitLines(text).length >= minLines;
}

export interface ArtifactStoreOptions {
	storeDir: string;
	sessionId: string;
	ephemeral?: boolean;
}

export class ArtifactStore {
	readonly storeDir: string;
	readonly sessionId: string;
	readonly ephemeral: boolean;

	private nextSeq = 1;
	private readonly recordsById = new Map<string, ArtifactRecord>();
	private readonly idByToolCallId = new Map<string, string>();
	private readonly textCache = new Map<string, string>();
	private dirCreated = false;

	constructor(options: ArtifactStoreOptions) {
		this.storeDir = options.storeDir;
		this.sessionId = options.sessionId;
		this.ephemeral = options.ephemeral ?? false;
	}

	private get indexPath(): string {
		return join(this.storeDir, "index.json");
	}

	loadIfExists(): number {
		if (!existsSync(this.indexPath)) return 0;
		try {
			const raw = readFileSync(this.indexPath, "utf8");
			const parsed = JSON.parse(raw) as Partial<ArtifactIndexFile>;
			if (parsed.version !== 1 || !Array.isArray(parsed.records)) return 0;
			this.recordsById.clear();
			this.idByToolCallId.clear();
			this.textCache.clear();
			let maxSeq = 0;
			for (const rec of parsed.records) {
				if (!rec || typeof rec.id !== "string" || typeof rec.fileName !== "string") continue;
				if (!VALID_ARTIFACT_FILENAME.test(rec.fileName)) continue;
				this.recordsById.set(rec.id, rec);
				if (typeof rec.toolCallId === "string" && rec.toolCallId.length > 0) {
					this.idByToolCallId.set(rec.toolCallId, rec.id);
				}
				const match = /^art_(\d+)$/.exec(rec.id);
				if (match) {
					const num = Number.parseInt(match[1], 10);
					if (Number.isFinite(num) && num > maxSeq) maxSeq = num;
				}
			}
			const persistedNext = typeof parsed.nextSeq === "number" ? parsed.nextSeq : maxSeq + 1;
			this.nextSeq = Math.max(persistedNext, maxSeq + 1, 1);
			this.dirCreated = true;
			return this.recordsById.size;
		} catch {
			return 0;
		}
	}

	private ensureDir(): void {
		if (this.dirCreated && existsSync(this.storeDir)) return;
		mkdirSync(this.storeDir, { recursive: true });
		this.dirCreated = true;
	}

	private persistIndex(): void {
		this.ensureDir();
		const payload: ArtifactIndexFile = {
			version: 1,
			sessionId: this.sessionId,
			nextSeq: this.nextSeq,
			records: this.list(),
		};
		const tempPath = join(this.storeDir, `.index.${process.pid}.${Date.now()}.tmp`);
		writeFileSync(tempPath, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
		renameSync(tempPath, this.indexPath);
	}

	archive(entry: ArchiveToolResultInput): ArtifactRecord {
		const existingId = entry.toolCallId ? this.idByToolCallId.get(entry.toolCallId) : undefined;
		const id = existingId ?? `art_${String(this.nextSeq++).padStart(3, "0")}`;
		const fileName = `${id}.txt`;

		const fullText = entry.fullText ?? entry.text;
		const capturedText = entry.text;
		const sha256 = sha256Hex(fullText);
		const capturedSha256 = fullText === capturedText ? sha256 : sha256Hex(capturedText);
		const bytes = Buffer.byteLength(fullText, "utf8");
		const lines = splitLines(fullText).length;

		const record: ArtifactRecord = {
			id,
			toolCallId: entry.toolCallId,
			toolName: entry.toolName,
			summary: buildArtifactSummary(entry.toolName, entry.input),
			preview: buildArtifactPreview(fullText),
			sha256,
			capturedSha256,
			bytes,
			chars: fullText.length,
			capturedChars: capturedText.length,
			lines,
			isError: Boolean(entry.isError),
			preTruncated: Boolean(entry.preTruncated) || hasTruncationMarkers(capturedText),
			...(entry.sourceFullOutputPath ? { sourceFullOutputPath: entry.sourceFullOutputPath } : {}),
			createdAt: entry.createdAt ?? Date.now(),
			fileName,
		};

		this.ensureDir();
		const artifactPath = join(this.storeDir, fileName);
		writeFileSync(artifactPath, fullText, "utf8");

		this.recordsById.set(id, record);
		if (entry.toolCallId) {
			this.idByToolCallId.set(entry.toolCallId, id);
		}
		this.textCache.set(id, fullText);
		this.persistIndex();

		return record;
	}

	get(id: string): ArtifactRecord | undefined {
		return this.recordsById.get(id);
	}

	getByToolCallId(toolCallId: string): ArtifactRecord | undefined {
		const id = this.idByToolCallId.get(toolCallId);
		return id ? this.recordsById.get(id) : undefined;
	}

	list(): ArtifactRecord[] {
		return Array.from(this.recordsById.values()).sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));
	}

	count(): number {
		return this.recordsById.size;
	}

	totalBytes(): number {
		let total = 0;
		for (const rec of this.recordsById.values()) {
			total += rec.bytes;
		}
		return total;
	}

	readFullText(id: string): string | undefined {
		const record = this.recordsById.get(id);
		if (!record || !VALID_ARTIFACT_FILENAME.test(record.fileName)) return undefined;
		const cached = this.textCache.get(id);
		if (cached !== undefined) return cached;
		const artifactPath = join(this.storeDir, record.fileName);
		if (!existsSync(artifactPath)) return undefined;
		const text = readFileSync(artifactPath, "utf8");
		this.textCache.set(id, text);
		return text;
	}

	slice(id: string, request: RecallSliceRequest = {}): RecallSliceResult {
		const record = this.recordsById.get(id);
		if (!record) {
			throw new Error(`Artifact handle "${id}" not found.`);
		}
		const fullText = this.readFullText(id);
		if (fullText === undefined) {
			throw new Error(`Archived body file for "${id}" is missing on disk.`);
		}

		const allLines = splitLines(fullText);
		const totalLines = allLines.length;
		const maxBytes = request.maxBytes ?? DEFAULT_MAX_RECALL_BYTES;
		const hasExplicitRange = request.startLine !== undefined || request.endLine !== undefined;
		const maxLines =
			request.maxLines ??
			(hasExplicitRange || request.grep !== undefined
				? DEFAULT_HARD_MAX_RECALL_LINES
				: DEFAULT_DEFAULT_RECALL_LINES);

		const requestedStart = request.startLine ?? 1;
		const requestedEnd = request.endLine ?? totalLines;

		if (!Number.isInteger(requestedStart) || requestedStart < 1) {
			throw new Error(`startLine must be an integer >= 1 (received ${String(request.startLine)}).`);
		}
		if (request.endLine !== undefined && (!Number.isInteger(request.endLine) || request.endLine < 1)) {
			throw new Error(`endLine must be an integer >= 1 (received ${String(request.endLine)}).`);
		}
		if (totalLines > 0 && request.endLine !== undefined && requestedEnd < requestedStart) {
			throw new Error(`endLine (${requestedEnd}) cannot be less than startLine (${requestedStart}).`);
		}

		if (totalLines === 0 || requestedStart > totalLines) {
			return {
				record,
				totalLines,
				requestedStartLine: requestedStart,
				requestedEndLine: Math.min(requestedEnd, totalLines),
				returnedStartLine: 0,
				returnedEndLine: 0,
				lines: [],
				rawLines: [],
				matchCount: request.grep !== undefined ? 0 : undefined,
				truncated: false,
			};
		}

		const clampedStart = requestedStart;
		const clampedEnd = Math.min(Math.max(requestedEnd, clampedStart), totalLines);

		let candidates: RecalledLine[];
		let matchCount: number | undefined;

		if (request.grep !== undefined && request.grep.length > 0) {
			if (request.grep.length > 1000) {
				throw new Error("grep pattern exceeds maximum length of 1000 characters.");
			}
			let regex: RegExp;
			try {
				regex = new RegExp(request.grep, request.caseInsensitive ? "i" : "");
			} catch (err) {
				const message = err instanceof Error ? err.message : String(err);
				throw new Error(`Invalid grep regular expression "${request.grep}": ${message}`);
			}

			const contextLines = Math.max(0, Math.min(20, request.contextLines ?? 0));
			const matchedLineNumbers = new Set<number>();
			const includedLineNumbers = new Set<number>();

			for (let lineNum = clampedStart; lineNum <= clampedEnd; lineNum++) {
				const lineText = allLines[lineNum - 1] ?? "";
				if (regex.test(lineText)) {
					matchedLineNumbers.add(lineNum);
					const from = Math.max(clampedStart, lineNum - contextLines);
					const to = Math.min(clampedEnd, lineNum + contextLines);
					for (let n = from; n <= to; n++) {
						includedLineNumbers.add(n);
					}
				}
			}

			matchCount = matchedLineNumbers.size;
			const sorted = Array.from(includedLineNumbers).sort((a, b) => a - b);
			candidates = sorted.map((lineNumber) => ({
				lineNumber,
				text: allLines[lineNumber - 1] ?? "",
				isMatch: matchedLineNumbers.has(lineNumber),
			}));
		} else {
			candidates = [];
			for (let lineNum = clampedStart; lineNum <= clampedEnd; lineNum++) {
				candidates.push({
					lineNumber: lineNum,
					text: allLines[lineNum - 1] ?? "",
				});
			}
		}

		const kept: RecalledLine[] = [];
		let accumulatedBytes = 0;
		let truncated = false;
		let truncatedBy: "lines" | "bytes" | undefined;

		for (const item of candidates) {
			if (kept.length >= maxLines) {
				truncated = true;
				truncatedBy = "lines";
				break;
			}
			const formattedBytes = Buffer.byteLength(`${item.lineNumber}| ${item.text}\n`, "utf8");
			if (kept.length > 0 && accumulatedBytes + formattedBytes > maxBytes) {
				truncated = true;
				truncatedBy = "bytes";
				break;
			}
			accumulatedBytes += formattedBytes;
			kept.push(item);
		}

		const returnedStartLine = kept.length > 0 ? kept[0].lineNumber : 0;
		const returnedEndLine = kept.length > 0 ? kept[kept.length - 1].lineNumber : 0;
		const nextStartLine =
			truncated && returnedEndLine > 0 && returnedEndLine < clampedEnd ? returnedEndLine + 1 : undefined;

		return {
			record,
			totalLines,
			requestedStartLine: clampedStart,
			requestedEndLine: clampedEnd,
			returnedStartLine,
			returnedEndLine,
			lines: kept,
			rawLines: kept.map((l) => l.text),
			matchCount,
			truncated,
			truncatedBy,
			nextStartLine,
		};
	}

	clear(): number {
		const clearedCount = this.recordsById.size;
		this.recordsById.clear();
		this.idByToolCallId.clear();
		this.textCache.clear();
		this.nextSeq = 1;

		if (existsSync(this.storeDir)) {
			try {
				rmSync(this.storeDir, { recursive: true, force: true });
			} catch {
				// Best-effort local cleanup
			}
		}
		this.dirCreated = false;
		return clearedCount;
	}

	dispose(): void {
		this.textCache.clear();
		if (this.ephemeral && existsSync(this.storeDir)) {
			try {
				rmSync(this.storeDir, { recursive: true, force: true });
			} catch {
				// Best-effort ephemeral cleanup
			}
			this.dirCreated = false;
		}
	}
}
