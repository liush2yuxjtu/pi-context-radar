import type { ExtensionAPI, Theme } from "@earendil-works/pi-coding-agent";
import { Box, Text } from "@earendil-works/pi-tui";
import { Type } from "typebox";
import { attachContextRadar } from "./radar-runtime.ts";
import type { RecallArtifactDetails, RecallArtifactParams } from "./recall.ts";
import { REPORT_ENTRY_TYPE, type RadarReportEntryData } from "./types.ts";

export const recallArtifactParameters = Type.Object({
	id: Type.String({
		description: "Artifact handle ID (e.g. art_001). Pass 'list' to list available archived handles.",
	}),
	startLine: Type.Optional(
		Type.Integer({
			minimum: 1,
			description: "1-based inclusive start line to retrieve from the archived output.",
		}),
	),
	endLine: Type.Optional(
		Type.Integer({
			minimum: 1,
			description: "1-based inclusive end line to retrieve from the archived output.",
		}),
	),
	grep: Type.Optional(
		Type.String({
			description:
				"Regular expression pattern to match lines within the archived output (or within startLine..endLine).",
		}),
	),
	contextLines: Type.Optional(
		Type.Integer({
			minimum: 0,
			maximum: 20,
			description: "Number of surrounding context lines before and after each grep match (default: 0).",
		}),
	),
	caseInsensitive: Type.Optional(
		Type.Boolean({
			description: "When true, grep matching is case-insensitive (default: false).",
		}),
	),
});

export default function piContextRadarExtension(pi: ExtensionAPI): void {
	pi.registerEntryRenderer<RadarReportEntryData>(REPORT_ENTRY_TYPE, (entry, { expanded }, theme: Theme) => {
		const data = entry.data ?? {
			title: "Context Radar",
			lines: [],
			level: "info" as const,
			timestamp: Date.now(),
		};
		const titleColor =
			data.level === "error" ? "error" : data.level === "warning" ? "warning" : "accent";
		const box = new Box(1, 1, (text) => theme.bg("customMessageBg", text));
		box.addChild(new Text(theme.fg(titleColor, theme.bold(`[radar] ${data.title}`)), 0, 0));

		const visibleLines = expanded ? data.lines : data.lines.slice(0, 12);
		for (const line of visibleLines) {
			box.addChild(new Text(theme.fg("muted", line), 0, 0));
		}
		if (!expanded && data.lines.length > 12) {
			box.addChild(
				new Text(theme.fg("dim", `... ${data.lines.length - 12} more line(s)`), 0, 0),
			);
		}
		return box;
	});

	attachContextRadar(pi, {
		recallParameters: recallArtifactParameters,
		renderRecallCall(args: RecallArtifactParams, theme: Theme) {
			let text = theme.fg("toolTitle", theme.bold("recall_artifact ")) + theme.fg("accent", args.id);
			if (args.startLine !== undefined || args.endLine !== undefined) {
				text += theme.fg("muted", ` L${args.startLine ?? 1}-${args.endLine ?? "end"}`);
			}
			if (args.grep) {
				text += theme.fg("dim", ` /${args.grep}/`);
			}
			return new Text(text, 0, 0);
		},
		renderRecallResult(
			result: { content: Array<{ type: string; text?: string }>; details?: RecallArtifactDetails; isError?: boolean },
			{ expanded, isPartial }: { expanded: boolean; isPartial: boolean },
			theme: Theme,
		) {
			if (isPartial) {
				return new Text(theme.fg("warning", "Recalling archived artifact..."), 0, 0);
			}
			const details = result.details;
			if (result.isError || details?.action === "error") {
				const errMsg = details?.error ?? result.content[0]?.text ?? "Recall failed";
				return new Text(theme.fg("error", `Error: ${errMsg}`), 0, 0);
			}
			if (!details) {
				return new Text(result.content[0]?.text ?? "", 0, 0);
			}
			if (details.action === "list") {
				const count = details.availableIds?.length ?? 0;
				let text = theme.fg("success", `✓ ${count} archived handle(s)`);
				if (expanded && result.content[0]?.text) {
					text += `\n${theme.fg("dim", result.content[0].text)}`;
				}
				return new Text(text, 0, 0);
			}
			let summary =
				theme.fg("success", `✓ ${details.id}`) +
				theme.fg(
					"muted",
					` (${details.lineCount ?? 0} lines` +
						(details.returnedStartLine
							? `, L${details.returnedStartLine}-${details.returnedEndLine}/${details.totalLines ?? 0}`
							: "") +
						(details.matchCount !== undefined ? `, ${details.matchCount} match(es)` : "") +
						")",
				);
			if (details.truncated) {
				summary += theme.fg("warning", " [truncated]");
			}
			if (expanded && result.content[0]?.text) {
				const previewLines = result.content[0].text.split("\n").slice(0, 24);
				summary += `\n${theme.fg("dim", previewLines.join("\n"))}`;
			}
			return new Text(summary, 0, 0);
		},
	});
}
