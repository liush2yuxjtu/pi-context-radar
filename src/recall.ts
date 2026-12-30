import type { ContextRadar } from "./detector.ts";
import { type ArtifactStore, formatBytes } from "./store.ts";
import type { ArtifactRecord, RecallSliceResult } from "./types.ts";

export interface RecallArtifactParams {
	id: string;
	startLine?: number;
	endLine?: number;
	grep?: string;
	contextLines?: number;
	caseInsensitive?: boolean;
}

export interface RecallArtifactDetails {
	id: string;
	action: "list" | "slice" | "error";
	toolName?: string;
	summary?: string;
	sha256?: string;
	totalLines?: number;
	returnedStartLine?: number;
	returnedEndLine?: number;
	lineCount?: number;
	matchCount?: number;
	truncated?: boolean;
	nextStartLine?: number;
	rawLines?: string[];
	availableIds?: string[];
	error?: string;
}

export interface RecallToolExecutionOutput {
	content: Array<{ type: "text"; text: string }>;
	details: RecallArtifactDetails;
	isError?: boolean;
}

export function formatArtifactListLines(store: ArtifactStore, radar: ContextRadar): string[] {
	const records = store.list();
	if (records.length === 0) {
		return ["No archived tool outputs in this session yet."];
	}
	const lines: string[] = [
		`Archived tool outputs (${records.length}, total ${formatBytes(store.totalBytes())}):`,
	];
	for (const rec of records) {
		const status = radar.getArtifactStatus(rec.id);
		const preTag = rec.preTruncated ? " [pre-truncated]" : "";
		lines.push(
			`- ${rec.id} | ${status}${preTag} | ${rec.summary} | ${rec.lines} lines, ${formatBytes(rec.bytes)} | sha256:${rec.sha256.slice(0, 12)} | "${rec.preview}"`,
		);
	}
	return lines;
}

export function formatRecallSlice(result: RecallSliceResult, grepPattern?: string): string {
	const rec: ArtifactRecord = result.record;
	const headerParts = [
		`[Artifact ${rec.id}] ${rec.summary}`,
		`${result.totalLines} lines (${formatBytes(rec.bytes)}, sha256:${rec.sha256.slice(0, 12)})`,
	];
	if (grepPattern) {
		headerParts.push(`grep=/${grepPattern}/ matches=${result.matchCount ?? 0}`);
	} else if (result.returnedStartLine > 0) {
		headerParts.push(`lines ${result.returnedStartLine}-${result.returnedEndLine}`);
	}

	const output: string[] = [headerParts.join(" | ")];

	if (result.lines.length === 0) {
		if (grepPattern) {
			output.push(
				`No lines matched /${grepPattern}/ within lines ${result.requestedStartLine}-${result.requestedEndLine}.`,
			);
		} else if (result.totalLines === 0) {
			output.push("(artifact body is empty)");
		} else {
			output.push(
				`Requested startLine ${result.requestedStartLine} exceeds total line count (${result.totalLines}).`,
			);
		}
		return output.join("\n");
	}

	let prevLineNumber: number | null = null;
	for (const item of result.lines) {
		if (grepPattern && prevLineNumber !== null && item.lineNumber > prevLineNumber + 1) {
			output.push("--");
		}
		output.push(`${item.lineNumber}| ${item.text}`);
		prevLineNumber = item.lineNumber;
	}

	if (result.truncated) {
		const nextHint =
			result.nextStartLine !== undefined
				? ` Call recall_artifact({ id: "${rec.id}", startLine: ${result.nextStartLine}, endLine: ${Math.min(result.totalLines, result.nextStartLine + 199)} }) to continue.`
				: "";
		output.push(
			`[Slice truncated by ${result.truncatedBy ?? "limit"}: showed ${result.lines.length} line(s) through line ${result.returnedEndLine} of ${result.totalLines}.${nextHint}]`,
		);
	}

	return output.join("\n");
}

export function executeRecallArtifact(
	params: RecallArtifactParams,
	store: ArtifactStore,
	radar: ContextRadar,
): RecallToolExecutionOutput {
	const id = params.id.trim();
	if (id.toLowerCase() === "list") {
		const records = store.list();
		const text = formatArtifactListLines(store, radar).join("\n");
		return {
			content: [{ type: "text", text }],
			details: {
				id: "list",
				action: "list",
				availableIds: records.map((r) => r.id),
			},
		};
	}

	const record = store.get(id);
	if (!record) {
		const availableIds = store.list().map((r) => r.id);
		const hint =
			availableIds.length > 0
				? `Available handles: ${availableIds.join(", ")}`
				: "No artifacts are currently archived in this session.";
		const error = `Artifact handle "${id}" not found. ${hint}`;
		return {
			content: [{ type: "text", text: error }],
			details: {
				id,
				action: "error",
				availableIds,
				error,
			},
			isError: true,
		};
	}

	try {
		const slice = store.slice(id, {
			startLine: params.startLine,
			endLine: params.endLine,
			grep: params.grep,
			contextLines: params.contextLines,
			caseInsensitive: params.caseInsensitive,
		});

		const text = formatRecallSlice(slice, params.grep);
		return {
			content: [{ type: "text", text }],
			details: {
				id: record.id,
				action: "slice",
				toolName: record.toolName,
				summary: record.summary,
				sha256: record.sha256,
				totalLines: slice.totalLines,
				returnedStartLine: slice.returnedStartLine,
				returnedEndLine: slice.returnedEndLine,
				lineCount: slice.lines.length,
				matchCount: slice.matchCount,
				truncated: slice.truncated,
				nextStartLine: slice.nextStartLine,
				rawLines: slice.rawLines,
			},
		};
	} catch (err) {
		const error = err instanceof Error ? err.message : String(err);
		return {
			content: [{ type: "text", text: `Error recalling ${id}: ${error}` }],
			details: {
				id,
				action: "error",
				error,
			},
			isError: true,
		};
	}
}
