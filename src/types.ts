export const MANIFEST_CUSTOM_TYPE = "pi-context-radar-manifest";
export const CONFIG_ENTRY_TYPE = "pi-context-radar-config";
export const REPORT_ENTRY_TYPE = "pi-context-radar-report";
export const STATUS_KEY = "pi-context-radar";

export const DEFAULT_DROP_THRESHOLD_PCT = 60;
export const MIN_DROP_THRESHOLD_PCT = 5;
export const MAX_DROP_THRESHOLD_PCT = 99;

export const DEFAULT_MIN_BASELINE_CHARS = 1000;
export const DEFAULT_MIN_ARCHIVE_CHARS = 256;
export const DEFAULT_MIN_ARCHIVE_LINES = 8;
export const DEFAULT_SHRINK_RATIO = 0.75;
export const DEFAULT_MAX_MANIFEST_HANDLES = 20;
export const DEFAULT_MAX_RECALL_BYTES = 48 * 1024;
export const DEFAULT_DEFAULT_RECALL_LINES = 200;
export const DEFAULT_HARD_MAX_RECALL_LINES = 2000;
export const MAX_FULL_OUTPUT_FILE_BYTES = 10 * 1024 * 1024;
export const MAX_DROP_HISTORY = 50;

export type ArtifactStatus = "live" | "vanished" | "cleared" | "truncated" | "compacted" | "archived";

export type LossReason = "vanished" | "cleared" | "truncated";

export type CompactionReason = "manual" | "threshold" | "overflow";

export interface ArtifactRecord {
	id: string;
	toolCallId: string;
	toolName: string;
	summary: string;
	preview: string;
	sha256: string;
	capturedSha256: string;
	bytes: number;
	chars: number;
	capturedChars: number;
	lines: number;
	isError: boolean;
	preTruncated: boolean;
	sourceFullOutputPath?: string;
	createdAt: number;
	fileName: string;
}

export interface ArtifactIndexFile {
	version: 1;
	sessionId: string;
	nextSeq: number;
	records: ArtifactRecord[];
}

export interface ArchiveToolResultInput {
	toolCallId: string;
	toolName: string;
	input?: Record<string, unknown>;
	text: string;
	fullText?: string;
	sourceFullOutputPath?: string;
	isError?: boolean;
	preTruncated?: boolean;
	createdAt?: number;
}

export interface RecallSliceRequest {
	startLine?: number;
	endLine?: number;
	grep?: string;
	contextLines?: number;
	caseInsensitive?: boolean;
	maxLines?: number;
	maxBytes?: number;
}

export interface RecalledLine {
	lineNumber: number;
	text: string;
	isMatch?: boolean;
}

export interface RecallSliceResult {
	record: ArtifactRecord;
	totalLines: number;
	requestedStartLine: number;
	requestedEndLine: number;
	returnedStartLine: number;
	returnedEndLine: number;
	lines: RecalledLine[];
	rawLines: string[];
	matchCount?: number;
	truncated: boolean;
	truncatedBy?: "lines" | "bytes";
	nextStartLine?: number;
}

export interface LiveToolSnapshot {
	toolCallId: string;
	toolName: string;
	chars: number;
	lines: number;
	sha256: string;
	text: string;
}

export interface TurnSnapshot {
	turnNumber: number;
	totalChars: number;
	estimatedTokens: number;
	toolResultCount: number;
	toolResults: Map<string, LiveToolSnapshot>;
}

export interface AffectedArtifact {
	record: ArtifactRecord;
	reason: LossReason;
	previousChars: number;
	currentChars: number;
	retainedPct: number;
}

export interface DropDetectionResult {
	turnNumber: number;
	previousChars: number;
	currentChars: number;
	previousTokens: number;
	currentTokens: number;
	retainedPct: number;
	thresholdPct: number;
	volumeDropped: boolean;
	affected: AffectedArtifact[];
	isSilentLoss: boolean;
	compactionReason: CompactionReason | null;
	suppressedByManualCompact: boolean;
	signature: string;
	timestamp: number;
}

export interface RadarConfig {
	thresholdPct: number;
	injectManifest: boolean;
	minArchiveChars: number;
	minArchiveLines: number;
	minBaselineChars: number;
	shrinkRatio: number;
	maxManifestHandles: number;
}

export interface PersistedRadarConfig {
	thresholdPct?: number;
	injectManifest?: boolean;
}

export interface RadarReportEntryData {
	title: string;
	lines: string[];
	level: "info" | "warning" | "error";
	timestamp: number;
}

export interface TextContentLike {
	type: "text";
	text: string;
}

export interface ImageContentLike {
	type: "image";
	mimeType?: string;
	data?: string;
}

export interface ThinkingContentLike {
	type: "thinking";
	thinking?: string;
}

export interface ToolCallContentLike {
	type: "toolCall";
	id?: string;
	name?: string;
	arguments?: unknown;
}

export type ContentBlockLike =
	| TextContentLike
	| ImageContentLike
	| ThinkingContentLike
	| ToolCallContentLike
	| { type: string; [key: string]: unknown };

export interface MessageLike {
	role: string;
	content?: string | ContentBlockLike[];
	toolCallId?: string;
	toolName?: string;
	isError?: boolean;
	customType?: string;
	display?: boolean;
	details?: unknown;
	command?: string;
	output?: string;
	excludeFromContext?: boolean;
	summary?: string;
	timestamp?: number;
	[key: string]: unknown;
}

export function createDefaultConfig(overrides?: Partial<RadarConfig>): RadarConfig {
	return {
		thresholdPct: overrides?.thresholdPct ?? DEFAULT_DROP_THRESHOLD_PCT,
		injectManifest: overrides?.injectManifest ?? true,
		minArchiveChars: overrides?.minArchiveChars ?? DEFAULT_MIN_ARCHIVE_CHARS,
		minArchiveLines: overrides?.minArchiveLines ?? DEFAULT_MIN_ARCHIVE_LINES,
		minBaselineChars: overrides?.minBaselineChars ?? DEFAULT_MIN_BASELINE_CHARS,
		shrinkRatio: overrides?.shrinkRatio ?? DEFAULT_SHRINK_RATIO,
		maxManifestHandles: overrides?.maxManifestHandles ?? DEFAULT_MAX_MANIFEST_HANDLES,
	};
}
