import {
	getRadarArgumentCompletions,
	handleRadarCommand,
} from "./commands.ts";
import {
	ContextRadar,
	formatDropNotification,
	formatStatusText,
} from "./detector.ts";
import {
	executeRecallArtifact,
	type RecallArtifactDetails,
	type RecallArtifactParams,
} from "./recall.ts";
import {
	ArtifactStore,
	extractTextFromContent,
	resolveStoreLocation,
	shouldArchiveOutput,
	tryReadFullOutputFile,
} from "./store.ts";
import {
	CONFIG_ENTRY_TYPE,
	type CompactionReason,
	type ContentBlockLike,
	type MessageLike,
	type PersistedRadarConfig,
	type RadarConfig,
	REPORT_ENTRY_TYPE,
	type RadarReportEntryData,
	STATUS_KEY,
} from "./types.ts";

export const RECALL_TOOL_NAME = "recall_artifact";

export const DEFAULT_RECALL_PARAMETERS_SCHEMA = {
	type: "object",
	properties: {
		id: {
			type: "string",
			description: "Artifact handle ID (e.g. art_001). Pass 'list' to list available archived handles.",
		},
		startLine: {
			type: "integer",
			minimum: 1,
			description: "1-based inclusive start line to retrieve from the archived output.",
		},
		endLine: {
			type: "integer",
			minimum: 1,
			description: "1-based inclusive end line to retrieve from the archived output.",
		},
		grep: {
			type: "string",
			description: "Regular expression pattern to match lines within the archived output (or within startLine..endLine).",
		},
		contextLines: {
			type: "integer",
			minimum: 0,
			maximum: 20,
			description: "Number of surrounding context lines before and after each grep match (default: 0).",
		},
		caseInsensitive: {
			type: "boolean",
			description: "When true, grep matching is case-insensitive (default: false).",
		},
	},
	required: ["id"],
} as const;

export interface SessionEntryLike {
	type: string;
	customType?: string;
	data?: unknown;
	message?: MessageLike;
}

export interface SessionManagerLike {
	getSessionDir(): string;
	getSessionId(): string;
	getSessionFile(): string | undefined;
	getBranch(): SessionEntryLike[];
	buildContextEntries?: () => SessionEntryLike[];
}

export interface ExtensionUILike {
	notify(message: string, type?: "info" | "warning" | "error"): void;
	setStatus(key: string, text: string | undefined): void;
}

export interface ExtensionContextLike {
	mode: string;
	hasUI: boolean;
	sessionManager: SessionManagerLike;
	ui: ExtensionUILike;
}

export interface HostExtensionAPILike {
	on(event: string, handler: (event: any, ctx: any) => any): any;
	registerTool(definition: any): void;
	registerCommand(name: string, options: any): void;
	appendEntry?: (customType: string, data?: unknown) => void;
}

export interface AttachContextRadarOptions {
	config?: Partial<RadarConfig>;
	recallParameters?: unknown;
	renderRecallCall?: (...args: any[]) => any;
	renderRecallResult?: (...args: any[]) => any;
}

export interface ContextRadarHandle {
	getStore(): ArtifactStore | null;
	getRadar(): ContextRadar;
}

function collectActiveBranchInfo(sessionManager: SessionManagerLike): {
	activeToolCallIds: Set<string>;
	hasCompactionInBranch: boolean;
} {
	const branch = typeof sessionManager.getBranch === "function" ? sessionManager.getBranch() : [];
	const hasCompactionInBranch = branch.some((entry) => entry.type === "compaction");
	const contextEntries =
		typeof sessionManager.buildContextEntries === "function"
			? sessionManager.buildContextEntries()
			: branch;

	const activeToolCallIds = new Set<string>();
	for (const entry of contextEntries) {
		if (
			entry.type === "message" &&
			entry.message?.role === "toolResult" &&
			typeof entry.message.toolCallId === "string"
		) {
			activeToolCallIds.add(entry.message.toolCallId);
		}
	}
	return { activeToolCallIds, hasCompactionInBranch };
}

function restorePersistedConfig(sessionManager: SessionManagerLike, radar: ContextRadar): void {
	const branch = typeof sessionManager.getBranch === "function" ? sessionManager.getBranch() : [];
	for (const entry of branch) {
		if (entry.type === "custom" && entry.customType === CONFIG_ENTRY_TYPE && entry.data && typeof entry.data === "object") {
			const data = entry.data as PersistedRadarConfig;
			if (typeof data.thresholdPct === "number" && Number.isInteger(data.thresholdPct) && data.thresholdPct >= 5 && data.thresholdPct <= 99) {
				radar.setThresholdPct(data.thresholdPct);
			}
			if (typeof data.injectManifest === "boolean") {
				radar.setInjectManifest(data.injectManifest);
			}
		}
	}
}

export function attachContextRadar(
	pi: HostExtensionAPILike,
	options: AttachContextRadarOptions = {},
): ContextRadarHandle {
	const radar = new ContextRadar(options.config);
	let store: ArtifactStore | null = null;
	let lastSentStatus: string | undefined = undefined;

	const ensureStore = (ctx: ExtensionContextLike): ArtifactStore => {
		const sessionDir = typeof ctx.sessionManager?.getSessionDir === "function" ? ctx.sessionManager.getSessionDir() : "";
		const sessionId = typeof ctx.sessionManager?.getSessionId === "function" ? ctx.sessionManager.getSessionId() : "default";
		const sessionFile = typeof ctx.sessionManager?.getSessionFile === "function" ? ctx.sessionManager.getSessionFile() : undefined;
		const resolved = resolveStoreLocation(sessionDir, sessionId, sessionFile);

		if (store && store.storeDir === resolved.storeDir) {
			return store;
		}
		store?.dispose();
		store = new ArtifactStore(resolved);
		store.loadIfExists();
		return store;
	};

	const updateStatus = (ctx: ExtensionContextLike): void => {
		if (!ctx.hasUI || !ctx.ui) return;
		const count = store?.count() ?? 0;
		const text = formatStatusText(radar.getLastDetection(), count);
		if (text === lastSentStatus) return;
		lastSentStatus = text;
		ctx.ui.setStatus(STATUS_KEY, text);
	};

	pi.on("session_start", (_event, ctx: ExtensionContextLike) => {
		radar.resetSession();
		lastSentStatus = undefined;
		const activeStore = ensureStore(ctx);
		restorePersistedConfig(ctx.sessionManager, radar);
		if (activeStore.count() > 0) {
			const { activeToolCallIds, hasCompactionInBranch } = collectActiveBranchInfo(ctx.sessionManager);
			radar.syncActiveBranch(activeStore.list(), activeToolCallIds, hasCompactionInBranch);
		}
		updateStatus(ctx);
	});

	pi.on("session_tree", (_event, ctx: ExtensionContextLike) => {
		const activeStore = ensureStore(ctx);
		const { activeToolCallIds, hasCompactionInBranch } = collectActiveBranchInfo(ctx.sessionManager);
		radar.syncActiveBranch(activeStore.list(), activeToolCallIds, hasCompactionInBranch);
		updateStatus(ctx);
	});

	pi.on("session_before_compact", (event: { reason?: CompactionReason }) => {
		radar.onBeforeCompact(event.reason ?? "manual");
	});

	pi.on("session_compact", (event: { reason?: CompactionReason }, ctx: ExtensionContextLike) => {
		radar.onCompact(event.reason ?? "manual");
		updateStatus(ctx);
	});

	pi.on("session_compact_failed", () => {
		radar.onCompactFailed();
	});

	pi.on("session_shutdown", () => {
		store?.dispose();
		store = null;
		lastSentStatus = undefined;
		radar.resetSession();
	});

	pi.on("tool_result", (event: {
		toolCallId?: string;
		toolName?: string;
		parentToolCallId?: string;
		input?: Record<string, unknown>;
		content?: string | ContentBlockLike[];
		details?: unknown;
		isError?: boolean;
	}, ctx: ExtensionContextLike) => {
		// Skip nested tool calls (they do not appear as transcript toolResult messages)
		if (event.parentToolCallId) return;
		// Avoid archiving slices returned by recall_artifact itself
		if (event.toolName === RECALL_TOOL_NAME) return;
		if (!event.toolCallId) return;

		const activeStore = ensureStore(ctx);
		const capturedText = extractTextFromContent(event.content);
		const capturedBytes = Buffer.byteLength(capturedText, "utf8");
		const fullFile = tryReadFullOutputFile(event.details, capturedBytes);
		const preTruncated = Boolean(
			(event.details as { truncation?: { truncated?: boolean } } | undefined)?.truncation?.truncated,
		);

		const cfg = radar.getConfig();
		if (
			!shouldArchiveOutput(capturedText, {
				minChars: cfg.minArchiveChars,
				minLines: cfg.minArchiveLines,
				hasFullOutputFile: Boolean(fullFile),
				preTruncated,
			})
		) {
			return;
		}

		const record = activeStore.archive({
			toolCallId: event.toolCallId,
			toolName: event.toolName ?? "tool",
			input: event.input,
			text: capturedText,
			fullText: fullFile?.fullText,
			sourceFullOutputPath: fullFile?.fullOutputPath,
			isError: Boolean(event.isError),
			preTruncated,
		});

		radar.markArtifactLive(record.id);
		updateStatus(ctx);
	});

	pi.on("context", (event: { messages: MessageLike[] }, ctx: ExtensionContextLike) => {
		const activeStore = ensureStore(ctx);
		const outcome = radar.inspectContext(event.messages, activeStore.list());
		updateStatus(ctx);

		if (outcome.shouldNotify && ctx.hasUI && ctx.ui) {
			ctx.ui.notify(formatDropNotification(outcome.detection), "warning");
		}

		if (outcome.updatedMessages) {
			return { messages: outcome.updatedMessages };
		}
		return undefined;
	});

	pi.registerTool({
		name: RECALL_TOOL_NAME,
		label: "Recall Artifact",
		description:
			"Retrieve exact line-numbered slices or regex matches from locally archived tool outputs by handle ID (e.g. art_001). Pass id='list' to list all archived handles.",
		promptSnippet: "Recall exact line slices or regex matches from archived tool outputs by handle ID (e.g. art_001)",
		promptGuidelines: [
			"Use recall_artifact with the exact handle ID (such as art_001) whenever a pi-context-radar notice indicates a prior tool output vanished, was cleared, or was truncated, instead of guessing its contents.",
		],
		annotations: {
			readOnlyHint: true,
			destructiveHint: false,
			idempotentHint: true,
			openWorldHint: false,
		},
		parameters: options.recallParameters ?? DEFAULT_RECALL_PARAMETERS_SCHEMA,
		async execute(
			_toolCallId: string,
			params: RecallArtifactParams,
			_signal: AbortSignal | undefined,
			_onUpdate: unknown,
			ctx: ExtensionContextLike,
		): Promise<{ content: Array<{ type: "text"; text: string }>; details: RecallArtifactDetails; isError?: boolean }> {
			const activeStore = ensureStore(ctx);
			return executeRecallArtifact(params, activeStore, radar);
		},
		...(options.renderRecallCall ? { renderCall: options.renderRecallCall } : {}),
		...(options.renderRecallResult ? { renderResult: options.renderRecallResult } : {}),
	});

	pi.registerCommand("radar", {
		description: "Inspect context-drop radar status, list/show archived tool outputs, set drop threshold, or clear archive",
		getArgumentCompletions: (prefix: string) => {
			if (!store) {
				// Return static subcommands even before session_start creates a store
				const emptyStore = new ArtifactStore({ storeDir: "", sessionId: "default", ephemeral: true });
				return getRadarArgumentCompletions(prefix, emptyStore);
			}
			return getRadarArgumentCompletions(prefix, store);
		},
		handler: async (args: string, ctx: ExtensionContextLike) => {
			const activeStore = ensureStore(ctx);
			const outcome = handleRadarCommand(args, activeStore, radar);

			if (outcome.persistConfig && typeof pi.appendEntry === "function") {
				try {
					pi.appendEntry(CONFIG_ENTRY_TYPE, outcome.persistConfig);
				} catch {
					// Ignore persistence errors in ephemeral/mock contexts
				}
			}

			if (outcome.refreshStatus) {
				updateStatus(ctx);
			}

			if (ctx.mode === "tui" && typeof pi.appendEntry === "function" && outcome.lines.length > 1) {
				try {
					const entryData: RadarReportEntryData = {
						title: outcome.title,
						lines: outcome.lines,
						level: outcome.level,
						timestamp: Date.now(),
					};
					pi.appendEntry(REPORT_ENTRY_TYPE, entryData);
				} catch {
					// Fall back to notify below
				}
			}

			if (ctx.hasUI && ctx.ui) {
				ctx.ui.notify(outcome.notifyText, outcome.level);
			}
		},
	});

	return {
		getStore: () => store,
		getRadar: () => radar,
	};
}
