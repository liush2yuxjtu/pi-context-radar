import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	ContextRadar,
	formatDropNotification,
	formatStatusText,
} from "../src/detector.ts";
import { sha256Hex, splitLines } from "../src/store.ts";
import {
	type ArtifactRecord,
	MANIFEST_CUSTOM_TYPE,
	type MessageLike,
} from "../src/types.ts";

function makeRecord(id: string, toolCallId: string, toolName: string, text: string): ArtifactRecord {
	const hash = sha256Hex(text);
	return {
		id,
		toolCallId,
		toolName,
		summary: `${toolName}(test-${id})`,
		preview: text.split("\n")[0].slice(0, 60),
		sha256: hash,
		capturedSha256: hash,
		bytes: Buffer.byteLength(text, "utf8"),
		chars: text.length,
		capturedChars: text.length,
		lines: splitLines(text).length,
		isError: false,
		preTruncated: false,
		createdAt: Date.now(),
		fileName: `${id}.txt`,
	};
}

function toolResultMsg(toolCallId: string, toolName: string, text: string): MessageLike {
	return {
		role: "toolResult",
		toolCallId,
		toolName,
		content: [{ type: "text", text }],
		isError: false,
		timestamp: Date.now(),
	};
}

describe("ContextRadar detector", () => {
	it("stays completely cache-friendly (no message mutations) on healthy turns", () => {
		const radar = new ContextRadar();
		const big = "line of output with details\n".repeat(120);
		const rec = makeRecord("art_001", "tc_1", "bash", big);

		const turn1 = radar.inspectContext(
			[{ role: "user", content: "Inspect the repo" }],
			[],
		);
		assert.equal(turn1.detection.isSilentLoss, false);
		assert.equal(turn1.shouldNotify, false);
		assert.equal(turn1.updatedMessages, undefined);

		const turn2 = radar.inspectContext(
			[
				{ role: "user", content: "Inspect the repo" },
				toolResultMsg("tc_1", "bash", big),
			],
			[rec],
		);
		assert.equal(turn2.detection.isSilentLoss, false);
		assert.equal(turn2.detection.affected.length, 0);
		assert.equal(turn2.shouldNotify, false);
		assert.equal(turn2.updatedMessages, undefined);
		assert.equal(formatStatusText(turn2.detection, 1), "radar: 1 archived");
	});

	it("detects vanished tool outputs and volume drop below 60% and deduplicates notifications", () => {
		const radar = new ContextRadar();
		const out1 = "output-one\n".repeat(250);
		const out2 = "output-two\n".repeat(250);
		const out3 = "output-three\n".repeat(250);
		const records = [
			makeRecord("art_002", "tc_2", "bash", out1),
			makeRecord("art_005", "tc_5", "read", out2),
			makeRecord("art_007", "tc_7", "grep", out3),
		];

		// Turn 1: all 3 outputs live
		const healthy = radar.inspectContext(
			[
				{ role: "user", content: "Run diagnostics" },
				toolResultMsg("tc_2", "bash", out1),
				toolResultMsg("tc_5", "read", out2),
				toolResultMsg("tc_7", "grep", out3),
			],
			records,
		);
		assert.equal(healthy.detection.isSilentLoss, false);

		// Turn 2: all 3 silently vanished!
		const dropped = radar.inspectContext(
			[
				{ role: "user", content: "Run diagnostics" },
				{ role: "user", content: "What failed?" },
			],
			records,
		);
		assert.equal(dropped.detection.volumeDropped, true);
		assert.equal(dropped.detection.isSilentLoss, true);
		assert.equal(dropped.shouldNotify, true);
		assert.equal(dropped.detection.affected.length, 3);
		assert.deepEqual(
			dropped.detection.affected.map((a) => a.record.id),
			["art_002", "art_005", "art_007"],
		);
		assert.equal(
			formatStatusText(dropped.detection, 3),
			"⚠ Context drop (0%): 3 tool outputs vanished (art_002, art_005, art_007)",
		);
		assert.match(formatDropNotification(dropped.detection), /art_002, art_005, art_007/);

		// Tail manifest injected
		assert.ok(dropped.updatedMessages);
		const manifest = dropped.updatedMessages[dropped.updatedMessages.length - 1];
		assert.equal(manifest.role, "custom");
		assert.equal(manifest.customType, MANIFEST_CUSTOM_TYPE);
		assert.equal(manifest.display, false);
		assert.match(String(manifest.content), /art_002/);
		assert.match(String(manifest.content), /art_005/);
		assert.match(String(manifest.content), /art_007/);
		assert.match(String(manifest.content), /recall_artifact/);

		// Turn 3: same vanished state -> manifest remains available, toast NOT duplicated
		const nextTurn = radar.inspectContext(
			[
				{ role: "user", content: "Run diagnostics" },
				{ role: "user", content: "What failed?" },
				{ role: "assistant", content: [{ type: "text", text: "Let me recall art_002." }] },
			],
			records,
		);
		assert.equal(nextTurn.detection.isSilentLoss, true);
		assert.equal(nextTurn.shouldNotify, false);
		assert.ok(nextTurn.updatedMessages);
	});

	it("detects in-place cleared placeholders and silent truncation even without aggregate drop", () => {
		const radar = new ContextRadar();
		const bigA = "A".repeat(4000) + "\nend-a";
		const bigB = Array.from({ length: 100 }, (_, i) => `B-line-${i + 1}: ${"x".repeat(60)}`).join("\n");
		const hugeUnrelated = "Z".repeat(25000);
		const recA = makeRecord("art_001", "tc_a", "bash", bigA);
		const recB = makeRecord("art_002", "tc_b", "read", bigB);

		radar.inspectContext(
			[
				{ role: "user", content: hugeUnrelated },
				toolResultMsg("tc_a", "bash", bigA),
				toolResultMsg("tc_b", "read", bigB),
			],
			[recA, recB],
		);

		// Turn 2: tc_a replaced with cleared stub; tc_b silently truncated to 40%
		const truncatedB = `${bigB.slice(0, Math.floor(bigB.length * 0.4))}\n[Output truncated]`;
		const res = radar.inspectContext(
			[
				{ role: "user", content: hugeUnrelated },
				toolResultMsg("tc_a", "bash", "[tool result cleared]"),
				toolResultMsg("tc_b", "read", truncatedB),
			],
			[recA, recB],
		);

		assert.equal(res.detection.volumeDropped, false);
		assert.equal(res.detection.isSilentLoss, true);
		assert.equal(res.detection.affected.length, 2);
		assert.equal(res.detection.affected[0].reason, "cleared");
		assert.equal(res.detection.affected[1].reason, "truncated");
		assert.equal(radar.getArtifactStatus("art_001"), "cleared");
		assert.equal(radar.getArtifactStatus("art_002"), "truncated");
	});

	it("suppresses silent-drop alarm after explicit manual /compact, but NOT after failed compaction or auto-compact", () => {
		const radar = new ContextRadar();
		const big = "important log line\n".repeat(300);
		const rec1 = makeRecord("art_001", "tc_1", "bash", big);

		radar.inspectContext(
			[{ role: "user", content: "start" }, toolResultMsg("tc_1", "bash", big)],
			[rec1],
		);

		// Manual /compact
		radar.onBeforeCompact("manual");
		radar.onCompact("manual");

		const postManual = radar.inspectContext(
			[{ role: "compactionSummary", summary: "Compacted summary" }],
			[rec1],
		);
		assert.equal(postManual.detection.suppressedByManualCompact, true);
		assert.equal(postManual.detection.isSilentLoss, false);
		assert.equal(postManual.shouldNotify, false);
		assert.equal(postManual.updatedMessages, undefined);
		assert.equal(radar.getArtifactStatus("art_001"), "compacted");

		// Now add art_002 and simulate FAILED compaction followed by silent drop
		const big2 = "second critical output\n".repeat(300);
		const rec2 = makeRecord("art_002", "tc_2", "read", big2);
		radar.markArtifactLive("art_002");

		radar.inspectContext(
			[{ role: "compactionSummary", summary: "Compacted summary" }, toolResultMsg("tc_2", "read", big2)],
			[rec1, rec2],
		);

		radar.onBeforeCompact("manual");
		radar.onCompactFailed();

		const silentAfterFailed = radar.inspectContext(
			[{ role: "compactionSummary", summary: "Compacted summary" }],
			[rec1, rec2],
		);
		assert.equal(silentAfterFailed.detection.isSilentLoss, true);
		assert.equal(silentAfterFailed.detection.affected.length, 1);
		assert.equal(silentAfterFailed.detection.affected[0].record.id, "art_002");

		// Auto-compaction (threshold) IS surfaced so model retains recall handles
		const big3 = "third output\n".repeat(300);
		const rec3 = makeRecord("art_003", "tc_3", "bash", big3);
		radar.markArtifactLive("art_003");
		radar.inspectContext([toolResultMsg("tc_3", "bash", big3)], [rec1, rec3]);

		radar.onBeforeCompact("threshold");
		radar.onCompact("threshold");
		const postAuto = radar.inspectContext(
			[{ role: "compactionSummary", summary: "Auto compacted" }],
			[rec1, rec3],
		);
		assert.equal(postAuto.detection.compactionReason, "threshold");
		assert.equal(postAuto.detection.isSilentLoss, true);
		assert.equal(postAuto.detection.affected[0].record.id, "art_003");
		assert.match(formatStatusText(postAuto.detection, 2) ?? "", /Auto-compact/);
	});

	it("respects configurable drop threshold percentage and manifest toggle", () => {
		const radar = new ContextRadar({ thresholdPct: 80, injectManifest: false });
		const big = "x".repeat(5000);
		const rec = makeRecord("art_001", "tc_1", "bash", big);

		radar.inspectContext([toolResultMsg("tc_1", "bash", big)], [rec]);

		// Drop to 70% (< 80% custom threshold)
		const shrunk = "x".repeat(3500);
		const res = radar.inspectContext([toolResultMsg("tc_1", "bash", shrunk)], [rec]);
		assert.equal(res.detection.volumeDropped, true);
		assert.equal(res.detection.isSilentLoss, true);
		// Manifest injection disabled -> updatedMessages stays undefined
		assert.equal(res.updatedMessages, undefined);
	});
});
