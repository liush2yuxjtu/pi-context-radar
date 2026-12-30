import {
	extractTextFromContent,
	formatBytes,
	hasClearedPlaceholder,
	hasTruncationMarkers,
	sha256Hex,
	splitLines,
} from "./store.ts";
import {
	type AffectedArtifact,
	type ArtifactRecord,
	type ArtifactStatus,
	type CompactionReason,
	createDefaultConfig,
	type DropDetectionResult,
	type LiveToolSnapshot,
	type LossReason,
	MANIFEST_CUSTOM_TYPE,
	MAX_DROP_HISTORY,
	type MessageLike,
	type RadarConfig,
	type TurnSnapshot,
} from "./types.ts";

function safeJsonLength(value: unknown): number {
	if (value === undefined || value === null) return 0;
	try {
		return JSON.stringify(value).length;
	} catch {
		return 0;
	}
}

export function measureMessageChars(msg: MessageLike): number {
	if (!msg || typeof msg !== "object") return 0;
	if (msg.role === "custom" && msg.customType === MANIFEST_CUSTOM_TYPE) {
		return 0;
	}
	if (msg.role === "bashExecution") {
		if (msg.excludeFromContext) return 0;
		return (typeof msg.command === "string" ? msg.command.length : 0) + (typeof msg.output === "string" ? msg.output.length : 0);
	}
	if (msg.role === "branchSummary" || msg.role === "compactionSummary") {
		return typeof msg.summary === "string" ? msg.summary.length : 0;
	}
	if (typeof msg.content === "string") {
		return msg.content.length;
	}
	if (Array.isArray(msg.content)) {
		let total = 0;
		for (const block of msg.content) {
			if (!block || typeof block !== "object") continue;
			if (block.type === "text" && typeof block.text === "string") {
				total += block.text.length;
			} else if (block.type === "thinking" && typeof block.thinking === "string") {
				total += block.thinking.length;
			} else if (block.type === "toolCall") {
				total += (typeof block.name === "string" ? block.name.length : 0) + safeJsonLength(block.arguments);
			} else if (block.type === "image") {
				total += 256;
			}
		}
		return total;
	}
	return 0;
}

export function measureMessages(messages: readonly MessageLike[], turnNumber: number): TurnSnapshot {
	let totalChars = 0;
	let toolResultCount = 0;
	const toolResults = new Map<string, LiveToolSnapshot>();

	for (const msg of messages) {
		totalChars += measureMessageChars(msg);
		if (msg.role === "toolResult" && typeof msg.toolCallId === "string" && msg.toolCallId.length > 0) {
			toolResultCount += 1;
			const text = extractTextFromContent(msg.content);
			toolResults.set(msg.toolCallId, {
				toolCallId: msg.toolCallId,
				toolName: typeof msg.toolName === "string" ? msg.toolName : "tool",
				chars: text.length,
				lines: splitLines(text).length,
				sha256: sha256Hex(text),
				text,
			});
		}
	}

	return {
		turnNumber,
		totalChars,
		estimatedTokens: Math.ceil(totalChars / 4),
		toolResultCount,
		toolResults,
	};
}

function summarizeLossVerb(affected: readonly AffectedArtifact[]): string {
	const reasons = new Set<LossReason>(affected.map((item) => item.reason));
	if (reasons.size === 1) {
		return affected[0].reason;
	}
	return "lost/truncated";
}

function formatHandleIds(affected: readonly AffectedArtifact[], maxShow = 4): string {
	const ids = affected.map((item) => item.record.id);
	if (ids.length <= maxShow) return ids.join(", ");
	return `${ids.slice(0, maxShow).join(", ")}, +${ids.length - maxShow} more`;
}

export function formatStatusText(
	detection: DropDetectionResult | null,
	archivedCount: number,
): string | undefined {
	if (detection?.isSilentLoss) {
		const pct = Math.round(detection.retainedPct);
		if (detection.affected.length > 0) {
			const count = detection.affected.length;
			const noun = count === 1 ? "tool output" : "tool outputs";
			const verb = summarizeLossVerb(detection.affected);
			const idList = formatHandleIds(detection.affected);
			if (detection.compactionReason === "threshold" || detection.compactionReason === "overflow") {
				return `⚠ Auto-compact (${pct}%): ${count} ${noun} ${verb} (${idList})`;
			}
			if (detection.volumeDropped) {
				return `⚠ Context drop (${pct}%): ${count} ${noun} ${verb} (${idList})`;
			}
			return `⚠ Context drop: ${count} ${noun} ${verb} (${idList})`;
		}
		if (detection.volumeDropped) {
			return `⚠ Context drop: ${pct}% of prev turn (${detection.previousChars}→${detection.currentChars} chars)`;
		}
	}
	if (archivedCount > 0) {
		return `radar: ${archivedCount} archived`;
	}
	return undefined;
}

export function formatDropNotification(detection: DropDetectionResult): string {
	const pct = Math.round(detection.retainedPct);
	if (detection.affected.length > 0) {
		const count = detection.affected.length;
		const noun = count === 1 ? "tool output" : "tool outputs";
		const verb = summarizeLossVerb(detection.affected);
		const idList = formatHandleIds(detection.affected, 5);
		const prefix =
			detection.compactionReason === "threshold" || detection.compactionReason === "overflow"
				? `⚠ Auto-compaction (${detection.compactionReason}, ${pct}% kept)`
				: detection.volumeDropped
					? `⚠ Context drop (${pct}% of prev turn)`
					: "⚠ Context drop";
		return `${prefix}: ${count} ${noun} ${verb} (${idList}). Use /radar list or recall_artifact.`;
	}
	return `⚠ Context drop (${pct}% of prev turn: ${detection.previousChars} → ${detection.currentChars} chars, threshold ${detection.thresholdPct}%). Use /radar status.`;
}

export function buildHandleManifestText(
	detection: DropDetectionResult,
	maxHandles: number,
): string {
	const sorted = [...detection.affected].sort((a, b) => a.record.id.localeCompare(b.record.id));
	const visible = sorted.length > maxHandles ? sorted.slice(sorted.length - maxHandles) : sorted;
	const omitted = sorted.length - visible.length;

	const header =
		detection.compactionReason === "threshold" || detection.compactionReason === "overflow"
			? `[pi-context-radar] Automatic compaction (${detection.compactionReason}) removed ${sorted.length} archived tool output(s) from active context.`
			: detection.volumeDropped
				? `[pi-context-radar] Silent context loss detected (context dropped to ${detection.retainedPct}% of previous turn: ${detection.previousChars} -> ${detection.currentChars} chars).`
				: `[pi-context-radar] Silent tool-output loss detected (${sorted.length} archived tool output(s) vanished or truncated in active context).`;

	const lines: string[] = [
		header,
		"Do not guess missing tool output. Use `recall_artifact` with the exact handle ID to read verbatim lines:",
	];

	for (const item of visible) {
		const rec = item.record;
		const statusLabel =
			item.reason === "vanished"
				? "vanished"
				: item.reason === "cleared"
					? `cleared (${item.retainedPct}% kept)`
					: `truncated (${item.retainedPct}% kept)`;
		lines.push(
			`- ${rec.id} | ${rec.summary} | ${rec.lines} lines, ${formatBytes(rec.bytes)} | ${statusLabel} | preview: "${rec.preview}"`,
		);
	}

	if (omitted > 0) {
		lines.push(`- (+${omitted} older handle(s) omitted; call recall_artifact({ id: "list" }) to see all)`);
	}

	const sampleId = visible[0]?.record.id ?? "art_001";
	lines.push(
		`Example: recall_artifact({ id: "${sampleId}", startLine: 1, endLine: 100 }) or recall_artifact({ id: "${sampleId}", grep: "pattern" })`,
	);

	return lines.join("\n");
}

export interface InspectContextOutcome {
	detection: DropDetectionResult;
	shouldNotify: boolean;
	updatedMessages?: MessageLike[];
}

export class ContextRadar {
	private config: RadarConfig;
	private turnNumber = 0;
	private previousSnapshot: TurnSnapshot | null = null;
	private lastDetection: DropDetectionResult | null = null;
	private readonly notifiedLossKeys = new Set<string>();
	private compactionInFlight: CompactionReason | null = null;
	private completedCompactionReason: CompactionReason | null = null;
	private readonly statuses = new Map<string, ArtifactStatus>();
	private readonly excludedArtifactIds = new Set<string>();
	private readonly history: DropDetectionResult[] = [];

	constructor(overrides?: Partial<RadarConfig>) {
		this.config = createDefaultConfig(overrides);
	}

	getConfig(): RadarConfig {
		return { ...this.config };
	}

	setThresholdPct(pct: number): void {
		this.config.thresholdPct = pct;
	}

	setInjectManifest(enabled: boolean): void {
		this.config.injectManifest = enabled;
	}

	getTurnCount(): number {
		return this.turnNumber;
	}

	getPreviousSnapshot(): TurnSnapshot | null {
		return this.previousSnapshot;
	}

	getLastDetection(): DropDetectionResult | null {
		return this.lastDetection;
	}

	getDropHistory(): readonly DropDetectionResult[] {
		return this.history;
	}

	getArtifactStatus(id: string): ArtifactStatus {
		return this.statuses.get(id) ?? "archived";
	}

	markArtifactLive(id: string): void {
		this.excludedArtifactIds.delete(id);
		this.statuses.set(id, "live");
	}

	onBeforeCompact(reason: CompactionReason): void {
		this.compactionInFlight = reason;
	}

	onCompact(reason: CompactionReason): void {
		this.compactionInFlight = null;
		this.completedCompactionReason = reason;
	}

	onCompactFailed(): void {
		this.compactionInFlight = null;
		this.completedCompactionReason = null;
	}

	isCompactionInFlight(): CompactionReason | null {
		return this.compactionInFlight;
	}

	syncActiveBranch(records: readonly ArtifactRecord[], activeToolCallIds: ReadonlySet<string>, hasCompactionInBranch: boolean): void {
		this.previousSnapshot = null;
		this.lastDetection = null;
		this.notifiedLossKeys.clear();
		this.compactionInFlight = null;
		this.completedCompactionReason = null;

		for (const rec of records) {
			if (activeToolCallIds.has(rec.toolCallId)) {
				this.excludedArtifactIds.delete(rec.id);
				this.statuses.set(rec.id, "live");
			} else {
				this.excludedArtifactIds.add(rec.id);
				this.statuses.set(rec.id, hasCompactionInBranch ? "compacted" : "archived");
			}
		}
	}

	resetSession(): void {
		this.turnNumber = 0;
		this.previousSnapshot = null;
		this.lastDetection = null;
		this.notifiedLossKeys.clear();
		this.compactionInFlight = null;
		this.completedCompactionReason = null;
		this.statuses.clear();
		this.excludedArtifactIds.clear();
		this.history.length = 0;
	}

	inspectContext(messages: readonly MessageLike[], records: readonly ArtifactRecord[], now = Date.now()): InspectContextOutcome {
		this.turnNumber += 1;
		const current = measureMessages(messages, this.turnNumber);
		const prev = this.previousSnapshot;

		const compactionReason = this.completedCompactionReason;
		this.completedCompactionReason = null;
		const suppressedByManualCompact = compactionReason === "manual";

		const previousChars = prev?.totalChars ?? 0;
		const previousTokens = prev?.estimatedTokens ?? 0;
		const retainedPct =
			previousChars > 0 ? Math.round((current.totalChars / previousChars) * 1000) / 10 : 100;

		const volumeDropped =
			previousChars >= this.config.minBaselineChars &&
			current.totalChars / previousChars < this.config.thresholdPct / 100;

		const affected: AffectedArtifact[] = [];

		for (const record of records) {
			if (this.excludedArtifactIds.has(record.id)) {
				continue;
			}
			const live = current.toolResults.get(record.toolCallId);
			const prevLive = prev?.toolResults.get(record.toolCallId);

			if (!live) {
				if (suppressedByManualCompact) {
					this.excludedArtifactIds.add(record.id);
					this.statuses.set(record.id, "compacted");
					continue;
				}
				this.statuses.set(record.id, "vanished");
				affected.push({
					record,
					reason: "vanished",
					previousChars: prevLive?.chars ?? record.capturedChars,
					currentChars: 0,
					retainedPct: 0,
				});
				continue;
			}

			if (live.sha256 === record.capturedSha256) {
				this.statuses.set(record.id, "live");
				continue;
			}

			const baselineChars = Math.max(record.capturedChars, prevLive?.chars ?? 0);
			const artRetainedPct =
				baselineChars > 0 ? Math.round((live.chars / baselineChars) * 1000) / 10 : 100;

			let lossReason: LossReason | null = null;
			if (
				live.chars === 0 ||
				(live.chars <= 200 && baselineChars > 0 && live.chars < baselineChars * 0.25) ||
				(hasClearedPlaceholder(live.text) && live.chars < baselineChars * 0.5)
			) {
				lossReason = "cleared";
			} else if (
				(baselineChars > 0 && live.chars < baselineChars * this.config.shrinkRatio) ||
				(hasTruncationMarkers(live.text) && live.chars < baselineChars)
			) {
				lossReason = "truncated";
			}

			if (lossReason) {
				this.statuses.set(record.id, lossReason);
				affected.push({
					record,
					reason: lossReason,
					previousChars: baselineChars,
					currentChars: live.chars,
					retainedPct: artRetainedPct,
				});
			} else {
				this.statuses.set(record.id, "live");
			}
		}

		const isSilentLoss = !suppressedByManualCompact && (volumeDropped || affected.length > 0);

		const sigParts = affected
			.map((a) => `${a.reason}:${a.record.id}`)
			.sort();
		if (volumeDropped && !suppressedByManualCompact) {
			sigParts.push(`drop:${Math.round(retainedPct)}`);
		}
		if (compactionReason && !suppressedByManualCompact) {
			sigParts.push(`compact:${compactionReason}`);
		}
		const signature = isSilentLoss ? sigParts.join("|") : "";

		const detection: DropDetectionResult = {
			turnNumber: this.turnNumber,
			previousChars,
			currentChars: current.totalChars,
			previousTokens,
			currentTokens: current.estimatedTokens,
			retainedPct,
			thresholdPct: this.config.thresholdPct,
			volumeDropped,
			affected,
			isSilentLoss,
			compactionReason,
			suppressedByManualCompact,
			signature,
			timestamp: now,
		};

		this.previousSnapshot = current;
		this.lastDetection = detection;

		// Remove recovered artifacts from notifiedLossKeys so future regressions alert again
		const currentLossKeys = new Set<string>(affected.map((a) => `${a.reason}:${a.record.id}`));
		for (const key of Array.from(this.notifiedLossKeys)) {
			if (!currentLossKeys.has(key)) {
				this.notifiedLossKeys.delete(key);
			}
		}

		let shouldNotify = false;
		if (isSilentLoss) {
			let hasNewAffected = false;
			for (const key of currentLossKeys) {
				if (!this.notifiedLossKeys.has(key)) {
					hasNewAffected = true;
					this.notifiedLossKeys.add(key);
				}
			}
			const hasNewAutoCompact = compactionReason !== null && !suppressedByManualCompact;
			if (volumeDropped || hasNewAffected || hasNewAutoCompact) {
				shouldNotify = true;
				this.history.push(detection);
				if (this.history.length > MAX_DROP_HISTORY) {
					this.history.shift();
				}
			}
		} else {
			this.notifiedLossKeys.clear();
		}

		// Cache-friendly manifest injection:
		// Return undefined on healthy turns so Pi keeps the cached prompt prefix untouched.
		let updatedMessages: MessageLike[] | undefined;
		if (this.config.injectManifest && isSilentLoss && affected.length > 0) {
			const manifestText = buildHandleManifestText(detection, this.config.maxManifestHandles);
			const baseMessages = messages.filter(
				(msg) => !(msg.role === "custom" && msg.customType === MANIFEST_CUSTOM_TYPE),
			);
			const manifestMessage: MessageLike = {
				role: "custom",
				customType: MANIFEST_CUSTOM_TYPE,
				content: manifestText,
				display: false,
				details: {
					turnNumber: detection.turnNumber,
					retainedPct: detection.retainedPct,
					affectedIds: affected.map((a) => a.record.id),
				},
				timestamp: now,
			};
			updatedMessages = [...baseMessages, manifestMessage];
		}

		return {
			detection,
			shouldNotify,
			updatedMessages,
		};
	}
}
