import type { ContextRadar } from "./detector.ts";
import { formatArtifactListLines, formatRecallSlice } from "./recall.ts";
import { type ArtifactStore, formatBytes } from "./store.ts";
import {
	MAX_DROP_THRESHOLD_PCT,
	MIN_DROP_THRESHOLD_PCT,
	type PersistedRadarConfig,
} from "./types.ts";

export interface RadarCommandOutcome {
	title: string;
	lines: string[];
	notifyText: string;
	level: "info" | "warning" | "error";
	persistConfig?: PersistedRadarConfig;
	refreshStatus?: boolean;
}

export interface CommandCompletionItem {
	value: string;
	label: string;
	description?: string;
}

const SUBCOMMANDS: readonly CommandCompletionItem[] = [
	{ value: "status", label: "status", description: "Show radar metrics, threshold, and recent drops" },
	{ value: "list", label: "list", description: "List archived tool outputs and handle IDs" },
	{ value: "show", label: "show <id> [start] [end]", description: "Inspect verbatim lines of an archived artifact" },
	{ value: "threshold", label: "threshold <pct>", description: "Set silent context-drop alert threshold (5-99%)" },
	{ value: "manifest", label: "manifest <on|off>", description: "Toggle model handle-manifest injection on loss" },
	{ value: "clear", label: "clear", description: "Delete archived artifacts and reset radar alerts" },
	{ value: "help", label: "help", description: "Show /radar command usage" },
];

export function getRadarArgumentCompletions(
	prefix: string,
	store: ArtifactStore,
): CommandCompletionItem[] | null {
	const trimmedStart = prefix.trimStart();
	const parts = trimmedStart.split(/\s+/);

	if (parts.length <= 1 && !prefix.endsWith(" ")) {
		const token = parts[0] ?? "";
		const filtered = SUBCOMMANDS.filter((item) => item.value.startsWith(token.toLowerCase()));
		return filtered.length > 0 ? filtered : null;
	}

	const sub = parts[0]?.toLowerCase() ?? "";
	const argPrefix = prefix.endsWith(" ") ? "" : (parts[1] ?? "");

	if (sub === "show") {
		const items = store
			.list()
			.filter((rec) => rec.id.startsWith(argPrefix))
			.map((rec) => ({
				value: `show ${rec.id}`,
				label: `${rec.id} (${rec.summary})`,
				description: `${rec.lines} lines, ${formatBytes(rec.bytes)}`,
			}));
		return items.length > 0 ? items : null;
	}

	if (sub === "manifest") {
		const items = ["on", "off"]
			.filter((opt) => opt.startsWith(argPrefix.toLowerCase()))
			.map((opt) => ({ value: `manifest ${opt}`, label: opt }));
		return items.length > 0 ? items : null;
	}

	if (sub === "threshold") {
		const presets = ["50", "60", "70", "80"];
		const items = presets
			.filter((pct) => pct.startsWith(argPrefix))
			.map((pct) => ({ value: `threshold ${pct}`, label: `${pct}%` }));
		return items.length > 0 ? items : null;
	}

	return null;
}

export function handleRadarCommand(
	rawArgs: string,
	store: ArtifactStore,
	radar: ContextRadar,
): RadarCommandOutcome {
	const trimmed = rawArgs.trim();
	const parts = trimmed.length > 0 ? trimmed.split(/\s+/) : [];
	const sub = (parts[0] ?? "status").toLowerCase();

	if (sub === "help" || sub === "-h" || sub === "--help") {
		const lines = [
			"Usage: /radar <subcommand>",
			"  /radar status                 Show threshold, store path, context stats, and drop alerts",
			"  /radar list                   List all archived tool output handles",
			"  /radar show <id> [start end]  Inspect an archived artifact verbatim",
			"  /radar threshold <pct>        Set drop threshold % (default 60; alerts when context < pct%)",
			"  /radar manifest <on|off>      Toggle handle manifest injection when loss occurs",
			"  /radar clear                  Clear session artifact archive and reset radar state",
		];
		return {
			title: "Context Radar Help",
			lines,
			notifyText: lines.join("\n"),
			level: "info",
		};
	}

	if (sub === "status") {
		const cfg = radar.getConfig();
		const prev = radar.getPreviousSnapshot();
		const last = radar.getLastDetection();
		const history = radar.getDropHistory();
		const records = store.list();
		const lostRecords = records.filter((rec) => {
			const status = radar.getArtifactStatus(rec.id);
			return status === "vanished" || status === "cleared" || status === "truncated";
		});

		const lines = [
			`Threshold: < ${cfg.thresholdPct}% of previous turn (min baseline: ${cfg.minBaselineChars} chars)`,
			`Manifest injection: ${cfg.injectManifest ? "on" : "off"}`,
			`Store: ${store.storeDir}${store.ephemeral ? " (ephemeral)" : ""}`,
			`Archived artifacts: ${records.length} (${formatBytes(store.totalBytes())})`,
			`Observed turns: ${radar.getTurnCount()}`,
			prev
				? `Last context size: ${prev.totalChars} chars (~${prev.estimatedTokens} tokens), ${prev.toolResultCount} live tool result(s)`
				: "Last context size: (no LLM turn observed yet)",
			`Silent drop events detected: ${history.length}`,
		];

		if (lostRecords.length > 0) {
			lines.push(
				`Affected handles: ${lostRecords.map((r) => `${r.id} (${radar.getArtifactStatus(r.id)})`).join(", ")}`,
			);
		}
		if (last?.isSilentLoss) {
			lines.push(
				`Latest alert: turn #${last.turnNumber}, retained ${last.retainedPct}% (${last.previousChars} -> ${last.currentChars} chars)`,
			);
		}

		return {
			title: "Context Radar Status",
			lines,
			notifyText: lines.join("\n"),
			level: lostRecords.length > 0 || last?.isSilentLoss ? "warning" : "info",
		};
	}

	if (sub === "list") {
		const lines = formatArtifactListLines(store, radar);
		return {
			title: "Archived Tool Outputs",
			lines,
			notifyText: lines.join("\n"),
			level: "info",
		};
	}

	if (sub === "show") {
		const id = parts[1];
		if (!id) {
			const msg = "Usage: /radar show <id> [startLine] [endLine] (example: /radar show art_001 1 40)";
			return { title: "Context Radar", lines: [msg], notifyText: msg, level: "error" };
		}

		const record = store.get(id);
		if (!record) {
			const ids = store.list().map((r) => r.id);
			const msg =
				ids.length > 0
					? `Artifact "${id}" not found. Available: ${ids.join(", ")}`
					: `Artifact "${id}" not found. No artifacts archived yet.`;
			return { title: "Context Radar", lines: [msg], notifyText: msg, level: "error" };
		}

		let startLine = 1;
		let endLine = Math.min(record.lines, 40);
		if (parts[2] !== undefined) {
			const parsedStart = Number.parseInt(parts[2], 10);
			if (!Number.isInteger(parsedStart) || parsedStart < 1) {
				const msg = `Invalid startLine "${parts[2]}". Expected an integer >= 1.`;
				return { title: "Context Radar", lines: [msg], notifyText: msg, level: "error" };
			}
			startLine = parsedStart;
			endLine = Math.min(record.lines, startLine + 39);
		}
		if (parts[3] !== undefined) {
			const parsedEnd = Number.parseInt(parts[3], 10);
			if (!Number.isInteger(parsedEnd) || parsedEnd < startLine) {
				const msg = `Invalid endLine "${parts[3]}". Expected an integer >= ${startLine}.`;
				return { title: "Context Radar", lines: [msg], notifyText: msg, level: "error" };
			}
			endLine = parsedEnd;
		}

		try {
			const slice = store.slice(id, { startLine, endLine, maxLines: 200 });
			const formatted = formatRecallSlice(slice);
			return {
				title: `Artifact ${id}`,
				lines: formatted.split("\n"),
				notifyText: formatted,
				level: "info",
			};
		} catch (err) {
			const msg = err instanceof Error ? err.message : String(err);
			return { title: "Context Radar", lines: [msg], notifyText: msg, level: "error" };
		}
	}

	if (sub === "threshold") {
		const rawVal = parts[1];
		if (!rawVal) {
			const current = radar.getConfig().thresholdPct;
			const msg = `Current context-drop threshold is ${current}%. Usage: /radar threshold <pct> (${MIN_DROP_THRESHOLD_PCT}-${MAX_DROP_THRESHOLD_PCT})`;
			return { title: "Context Radar", lines: [msg], notifyText: msg, level: "info" };
		}
		const normalized = rawVal.endsWith("%") ? rawVal.slice(0, -1) : rawVal;
		const parsed = Number(normalized);
		if (!Number.isFinite(parsed) || !Number.isInteger(parsed) || parsed < MIN_DROP_THRESHOLD_PCT || parsed > MAX_DROP_THRESHOLD_PCT) {
			const msg = `Invalid threshold "${rawVal}". Enter a whole percentage between ${MIN_DROP_THRESHOLD_PCT} and ${MAX_DROP_THRESHOLD_PCT}.`;
			return { title: "Context Radar", lines: [msg], notifyText: msg, level: "error" };
		}
		radar.setThresholdPct(parsed);
		const msg = `Context-drop threshold set to ${parsed}% (alerts when context drops below ${parsed}% of previous turn).`;
		return {
			title: "Context Radar",
			lines: [msg],
			notifyText: msg,
			level: "info",
			persistConfig: { thresholdPct: parsed },
			refreshStatus: true,
		};
	}

	if (sub === "manifest") {
		const rawVal = parts[1]?.toLowerCase();
		if (rawVal !== "on" && rawVal !== "off") {
			const state = radar.getConfig().injectManifest ? "on" : "off";
			const msg = `Handle manifest injection is currently ${state}. Usage: /radar manifest <on|off>`;
			return { title: "Context Radar", lines: [msg], notifyText: msg, level: "info" };
		}
		const enabled = rawVal === "on";
		radar.setInjectManifest(enabled);
		const msg = `Handle manifest injection turned ${rawVal}.`;
		return {
			title: "Context Radar",
			lines: [msg],
			notifyText: msg,
			level: "info",
			persistConfig: { injectManifest: enabled },
		};
	}

	if (sub === "clear") {
		const removed = store.clear();
		radar.resetSession();
		const msg = `Cleared ${removed} archived artifact(s) and reset radar state.`;
		return {
			title: "Context Radar",
			lines: [msg],
			notifyText: msg,
			level: "info",
			refreshStatus: true,
		};
	}

	const msg = `Unknown /radar subcommand "${parts[0]}". Try: /radar status | list | show <id> | threshold <pct> | manifest <on|off> | clear | help`;
	return {
		title: "Context Radar",
		lines: [msg],
		notifyText: msg,
		level: "error",
	};
}
