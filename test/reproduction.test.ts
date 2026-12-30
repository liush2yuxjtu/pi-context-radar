import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, it } from "node:test";
import {
	attachContextRadar,
	type ExtensionContextLike,
	type HostExtensionAPILike,
	RECALL_TOOL_NAME,
	type SessionEntryLike,
} from "../src/radar-runtime.ts";
import type { RecallArtifactDetails, RecallToolExecutionOutput } from "../src/recall.ts";
import { MANIFEST_CUSTOM_TYPE, type MessageLike, STATUS_KEY } from "../src/types.ts";

const tempDirs: string[] = [];

function makeTempDir(prefix = "pcr-repro-"): string {
	const dir = mkdtempSync(join(tmpdir(), prefix));
	tempDirs.push(dir);
	return dir;
}

afterEach(() => {
	while (tempDirs.length > 0) {
		const dir = tempDirs.pop();
		if (dir && existsSync(dir)) {
			rmSync(dir, { recursive: true, force: true });
		}
	}
});

interface MockHost {
	pi: HostExtensionAPILike;
	ctx: ExtensionContextLike;
	notifications: Array<{ message: string; type?: string }>;
	statuses: Array<{ key: string; text: string | undefined }>;
	appendedEntries: Array<{ customType: string; data: unknown }>;
	branch: SessionEntryLike[];
	emit(event: string, payload: unknown): Promise<any>;
	runTool(name: string, params: Record<string, unknown>): Promise<RecallToolExecutionOutput>;
	runCommand(name: string, args: string): Promise<void>;
	getCompletions(name: string, prefix: string): any;
}

function createMockHost(sessionDir: string, sessionId: string, mode = "tui"): MockHost {
	const handlers = new Map<string, Array<(event: any, ctx: any) => any>>();
	const tools = new Map<string, any>();
	const commands = new Map<string, any>();
	const notifications: Array<{ message: string; type?: string }> = [];
	const statuses: Array<{ key: string; text: string | undefined }> = [];
	const appendedEntries: Array<{ customType: string; data: unknown }> = [];
	const branch: SessionEntryLike[] = [];

	const ctx: ExtensionContextLike = {
		mode,
		hasUI: mode === "tui" || mode === "rpc",
		sessionManager: {
			getSessionDir: () => sessionDir,
			getSessionId: () => sessionId,
			getSessionFile: () => (sessionDir ? join(sessionDir, `${sessionId}.jsonl`) : undefined),
			getBranch: () => branch,
			buildContextEntries: () => branch,
		},
		ui: {
			notify(message, type) {
				notifications.push({ message, type });
			},
			setStatus(key, text) {
				statuses.push({ key, text });
			},
		},
	};

	const pi: HostExtensionAPILike = {
		on(event, handler) {
			const list = handlers.get(event) ?? [];
			list.push(handler);
			handlers.set(event, list);
			return () => {
				const idx = list.indexOf(handler);
				if (idx >= 0) list.splice(idx, 1);
			};
		},
		registerTool(definition) {
			tools.set(definition.name, definition);
		},
		registerCommand(name, options) {
			commands.set(name, options);
		},
		appendEntry(customType, data) {
			appendedEntries.push({ customType, data });
			branch.push({ type: "custom", customType, data });
		},
	};

	return {
		pi,
		ctx,
		notifications,
		statuses,
		appendedEntries,
		branch,
		async emit(event, payload) {
			let result: any;
			for (const handler of handlers.get(event) ?? []) {
				const out = await handler(payload, ctx);
				if (out !== undefined) result = out;
			}
			return result;
		},
		async runTool(name, params) {
			const tool = tools.get(name);
			assert.ok(tool, `Expected tool ${name} to be registered`);
			return await tool.execute("call_recall", params, undefined, undefined, ctx);
		},
		async runCommand(name, args) {
			const cmd = commands.get(name);
			assert.ok(cmd, `Expected command /${name} to be registered`);
			await cmd.handler(args, ctx);
		},
		getCompletions(name, prefix) {
			const cmd = commands.get(name);
			assert.ok(cmd, `Expected command /${name} to be registered`);
			return cmd.getArgumentCompletions?.(prefix) ?? null;
		},
	};
}

function generate400LineToolOutput(): { fullText: string; lines: string[] } {
	const lines = Array.from({ length: 400 }, (_, idx) => {
		const lineNum = idx + 1;
		if (lineNum === 267) {
			return `267: CRITICAL_MARKER_267 auth_token_refresh_backoff_ms=4500 status=DEGRADED`;
		}
		return `${String(lineNum).padStart(3, "0")}: [worker-${lineNum % 7}] processed chunk_${lineNum} checksum=0x${(lineNum * 2654435761 >>> 0).toString(16).padStart(8, "0")}`;
	});
	return { fullText: lines.join("\n"), lines };
}

describe("Real Issue Reproductions (claude-code#42542 & cline#13263)", () => {
	it("reproduces anthropics/claude-code#42542: detects silent strip of 400-line art_001 (>40% drop) and recalls lines 250-280 verbatim", async () => {
		const sessionDir = makeTempDir();
		const host = createMockHost(sessionDir, "repro-claude-42542");
		attachContextRadar(host.pi);

		await host.emit("session_start", { type: "session_start", reason: "startup" });

		const { fullText, lines } = generate400LineToolOutput();
		assert.equal(lines.length, 400);

		// Turn 1: initial user prompt
		const turn1Result = await host.emit("context", {
			type: "context",
			messages: [{ role: "user", content: "Run full worker diagnostics and inspect line 250-280." }],
		});
		assert.equal(turn1Result, undefined, "Healthy turn 1 must not mutate messages");

		// Tool executes and returns 400-line output -> archived as art_001
		await host.emit("tool_result", {
			type: "tool_result",
			toolCallId: "tc_diag_400",
			toolName: "bash",
			input: { command: "npm run diagnose -- --verbose" },
			content: [{ type: "text", text: fullText }],
			details: {},
			isError: false,
		});

		// Turn 2: healthy turn with full 400-line output in context
		const fullTranscript: MessageLike[] = [
			{ role: "user", content: "Run full worker diagnostics and inspect line 250-280." },
			{
				role: "assistant",
				content: [{ type: "toolCall", id: "tc_diag_400", name: "bash", arguments: { command: "npm run diagnose -- --verbose" } }],
			},
			{
				role: "toolResult",
				toolCallId: "tc_diag_400",
				toolName: "bash",
				content: [{ type: "text", text: fullText }],
				isError: false,
			},
		];
		const turn2Result = await host.emit("context", { type: "context", messages: fullTranscript });
		assert.equal(turn2Result, undefined, "Healthy turn 2 must preserve prompt cache without mutation");
		assert.equal(host.notifications.length, 0);

		// Turn 3: Silent microcompact strips the 400-line tool output without /compact (>95% context drop!)
		const strippedTranscript: MessageLike[] = [
			{ role: "user", content: "Run full worker diagnostics and inspect line 250-280." },
			{ role: "assistant", content: [{ type: "text", text: "Checking diagnostics..." }] },
			{ role: "user", content: "What was the exact checksum and status on lines 250 to 280?" },
		];
		const turn3Result = await host.emit("context", { type: "context", messages: strippedTranscript });

		// 1. Silent drop detected and surfaced to user via status bar + warning notification
		assert.ok(host.notifications.length === 1, "Must notify user once about silent context drop");
		assert.equal(host.notifications[0].type, "warning");
		assert.match(host.notifications[0].message, /Context drop/);
		assert.match(host.notifications[0].message, /art_001/);

		const latestStatus = host.statuses.filter((s) => s.key === STATUS_KEY).at(-1);
		assert.ok(latestStatus?.text?.includes("⚠ Context drop"));
		assert.ok(latestStatus?.text?.includes("art_001"));

		// 2. Cache-friendly tail handle manifest injected with exact vanished handle art_001
		assert.ok(turn3Result?.messages, "Must inject handle manifest when tool output vanishes");
		assert.equal(turn3Result.messages.length, strippedTranscript.length + 1);
		const manifest = turn3Result.messages[turn3Result.messages.length - 1];
		assert.equal(manifest.role, "custom");
		assert.equal(manifest.customType, MANIFEST_CUSTOM_TYPE);
		assert.match(String(manifest.content), /art_001/);
		assert.match(String(manifest.content), /400 lines/);
		assert.match(String(manifest.content), /vanished/);
		assert.match(String(manifest.content), /recall_artifact/);

		// 3. Model invokes recall_artifact({ id: "art_001", startLine: 250, endLine: 280 })
		const recallRes = await host.runTool(RECALL_TOOL_NAME, {
			id: "art_001",
			startLine: 250,
			endLine: 280,
		});
		assert.equal(recallRes.isError, undefined);
		const details = recallRes.details as RecallArtifactDetails;
		assert.equal(details.id, "art_001");
		assert.equal(details.totalLines, 400);
		assert.equal(details.returnedStartLine, 250);
		assert.equal(details.returnedEndLine, 280);
		assert.equal(details.lineCount, 31);

		// Verify EVERY SINGLE LINE 250..280 verbatim!
		const expectedLines = lines.slice(249, 280);
		assert.deepEqual(details.rawLines, expectedLines);

		const textOut = recallRes.content[0].text;
		for (let lineNum = 250; lineNum <= 280; lineNum++) {
			assert.ok(
				textOut.includes(`${lineNum}| ${lines[lineNum - 1]}`),
				`Missing exact verbatim line ${lineNum}`,
			);
		}

		// 4. Regex grep recall retrieves exact critical marker with context
		const grepRes = await host.runTool(RECALL_TOOL_NAME, {
			id: "art_001",
			grep: "CRITICAL_MARKER_267",
			contextLines: 1,
		});
		assert.equal(grepRes.isError, undefined);
		assert.equal(grepRes.details.matchCount, 1);
		assert.deepEqual(grepRes.details.rawLines, [lines[265], lines[266], lines[267]]);
	});

	it("reproduces cline/cline#13263: detects silent in-place truncation of 400-line output (>40% drop) and recalls truncated lines verbatim", async () => {
		const sessionDir = makeTempDir();
		const host = createMockHost(sessionDir, "repro-cline-13263");
		attachContextRadar(host.pi);

		await host.emit("session_start", { type: "session_start", reason: "startup" });

		const { fullText, lines } = generate400LineToolOutput();
		assert.ok(fullText.length > 20_000, "400-line fixture should exceed 20KB");

		await host.emit("tool_result", {
			type: "tool_result",
			toolCallId: "tc_read_large",
			toolName: "read",
			input: { path: "logs/worker-run.log" },
			content: [{ type: "text", text: fullText }],
			details: {},
			isError: false,
		});

		// Turn 1: full file present
		await host.emit("context", {
			type: "context",
			messages: [
				{ role: "user", content: "Inspect logs/worker-run.log" },
				{
					role: "toolResult",
					toolCallId: "tc_read_large",
					toolName: "read",
					content: [{ type: "text", text: fullText }],
					isError: false,
				},
			],
		});
		assert.equal(host.notifications.length, 0);

		// Turn 2: message builder silently truncates output at 8,000 chars (~28% kept -> >70% dropped)
		const truncated = `${fullText.slice(0, 8000)}\n... [Output truncated: remaining lines omitted]`;
		assert.ok(!truncated.includes("CRITICAL_MARKER_267"), "Line 267 must be absent from truncated text");

		const turn2 = await host.emit("context", {
			type: "context",
			messages: [
				{ role: "user", content: "Inspect logs/worker-run.log" },
				{
					role: "toolResult",
					toolCallId: "tc_read_large",
					toolName: "read",
					content: [{ type: "text", text: truncated }],
					isError: false,
				},
				{ role: "user", content: "Inspect lines 250-280" },
			],
		});

		assert.equal(host.notifications.length, 1);
		assert.match(host.notifications[0].message, /truncated/);
		assert.match(host.notifications[0].message, /art_001/);
		assert.ok(turn2?.messages);
		const manifest = turn2.messages[turn2.messages.length - 1];
		assert.match(String(manifest.content), /art_001/);
		assert.match(String(manifest.content), /truncated/);

		// Exact-handle recall recovers lines 250-280 verbatim despite truncation in context!
		const recallRes = await host.runTool(RECALL_TOOL_NAME, {
			id: "art_001",
			startLine: 250,
			endLine: 280,
		});
		assert.deepEqual(recallRes.details.rawLines, lines.slice(249, 280));
	});

	it("handles /radar commands, nested-tool skip, recall self-skip, and session reload", async () => {
		const sessionDir = makeTempDir();
		const host = createMockHost(sessionDir, "repro-commands");
		const handle = attachContextRadar(host.pi);

		await host.emit("session_start", { type: "session_start", reason: "startup" });

		// Nested tool call (parentToolCallId set) must NOT be archived
		await host.emit("tool_result", {
			type: "tool_result",
			toolCallId: "tc_parent/1",
			parentToolCallId: "tc_parent",
			toolName: "read",
			input: { path: "nested.ts" },
			content: [{ type: "text", text: "nested output\n".repeat(40) }],
			isError: false,
		});
		assert.equal(handle.getStore()?.count(), 0);

		// recall_artifact output must NOT archive itself
		await host.emit("tool_result", {
			type: "tool_result",
			toolCallId: "tc_self",
			toolName: RECALL_TOOL_NAME,
			input: { id: "art_001" },
			content: [{ type: "text", text: "recalled output\n".repeat(40) }],
			isError: false,
		});
		assert.equal(handle.getStore()?.count(), 0);

		// Archive a real tool output
		const { fullText, lines } = generate400LineToolOutput();
		await host.emit("tool_result", {
			type: "tool_result",
			toolCallId: "tc_real",
			toolName: "bash",
			input: { command: "cat report.log" },
			content: [{ type: "text", text: fullText }],
			isError: false,
		});
		assert.equal(handle.getStore()?.count(), 1);

		// /radar list, /radar status, /radar show, /radar threshold, completions
		const subCompletions = host.getCompletions("radar", "th");
		assert.deepEqual(
			subCompletions.map((c: any) => c.value),
			["threshold"],
		);
		const showCompletions = host.getCompletions("radar", "show art_");
		assert.deepEqual(
			showCompletions.map((c: any) => c.value),
			["show art_001"],
		);

		await host.runCommand("radar", "status");
		assert.match(host.notifications.at(-1)?.message ?? "", /Archived artifacts: 1/);

		await host.runCommand("radar", "list");
		assert.match(host.notifications.at(-1)?.message ?? "", /art_001/);

		await host.runCommand("radar", "show art_001 250 255");
		const showMsg = host.notifications.at(-1)?.message ?? "";
		assert.ok(showMsg.includes(`250| ${lines[249]}`));
		assert.ok(showMsg.includes(`255| ${lines[254]}`));

		await host.runCommand("radar", "threshold 75");
		assert.equal(handle.getRadar().getConfig().thresholdPct, 75);

		// Invalid threshold rejected cleanly
		await host.runCommand("radar", "threshold 200");
		assert.equal(host.notifications.at(-1)?.type, "error");
		assert.equal(handle.getRadar().getConfig().thresholdPct, 75);

		// Simulate session reload into a brand-new extension instance
		const host2 = createMockHost(sessionDir, "repro-commands");
		host2.branch.push(...host.branch);
		const handle2 = attachContextRadar(host2.pi);
		await host2.emit("session_start", { type: "session_start", reason: "resume" });

		// Persisted threshold & disk artifact both restored!
		assert.equal(handle2.getRadar().getConfig().thresholdPct, 75);
		const recallReloaded = await host2.runTool(RECALL_TOOL_NAME, {
			id: "art_001",
			startLine: 267,
			endLine: 267,
		});
		assert.deepEqual(recallReloaded.details.rawLines, [lines[266]]);

		// /radar clear wipes store and resets status
		await host2.runCommand("radar", "clear");
		assert.equal(handle2.getStore()?.count(), 0);
		assert.equal(host2.statuses.filter((s) => s.key === STATUS_KEY).at(-1)?.text, undefined);
	});
});
