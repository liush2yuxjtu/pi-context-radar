import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, it } from "node:test";
import {
	ArtifactStore,
	extractTextFromContent,
	resolveStoreLocation,
	sanitizeSessionId,
	sha256Hex,
	shouldArchiveOutput,
	splitLines,
	tryReadFullOutputFile,
} from "../src/store.ts";

const tempDirs: string[] = [];

function makeTempDir(prefix = "pcr-store-test-"): string {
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

describe("ArtifactStore", () => {
	it("archives verbatim text with SHA-256, reloads from disk, and keeps monotonic handle IDs", () => {
		const sessionDir = makeTempDir();
		const loc = resolveStoreLocation(sessionDir, "sess-alpha", join(sessionDir, "sess-alpha.jsonl"));
		assert.equal(loc.ephemeral, false);
		assert.equal(loc.storeDir, join(sessionDir, "context-radar", "sess-alpha"));

		const store = new ArtifactStore(loc);
		// Lazy: directory must not exist before first archive
		assert.equal(existsSync(loc.storeDir), false);

		const body1 = Array.from({ length: 20 }, (_, i) => `alpha line ${i + 1}: payload`).join("\n") + "\n";
		const rec1 = store.archive({
			toolCallId: "tc_1",
			toolName: "read",
			input: { path: "src/app.ts" },
			text: body1,
		});

		assert.equal(rec1.id, "art_001");
		assert.equal(rec1.lines, 20);
		assert.equal(rec1.sha256, sha256Hex(body1));
		assert.equal(rec1.capturedSha256, rec1.sha256);
		assert.equal(rec1.summary, "read(src/app.ts)");
		assert.equal(existsSync(join(loc.storeDir, "art_001.txt")), true);
		assert.equal(existsSync(join(loc.storeDir, "index.json")), true);

		// Deduplicate same toolCallId
		const rec1Updated = store.archive({
			toolCallId: "tc_1",
			toolName: "read",
			input: { path: "src/app.ts" },
			text: body1,
		});
		assert.equal(rec1Updated.id, "art_001");
		assert.equal(store.count(), 1);

		// Second artifact gets art_002
		const body2 = "second tool output\n".repeat(30);
		const rec2 = store.archive({
			toolCallId: "tc_2",
			toolName: "bash",
			input: { command: "npm test" },
			text: body2,
		});
		assert.equal(rec2.id, "art_002");
		assert.equal(rec2.summary, "bash(npm test)");

		// Reload in a brand-new store instance
		const reloaded = new ArtifactStore(loc);
		const loadedCount = reloaded.loadIfExists();
		assert.equal(loadedCount, 2);
		assert.equal(reloaded.readFullText("art_001"), body1);
		assert.equal(reloaded.getByToolCallId("tc_2")?.id, "art_002");

		// Next handle continues monotonically at art_003
		const rec3 = reloaded.archive({
			toolCallId: "tc_3",
			toolName: "grep",
			input: { pattern: "TODO", path: "src" },
			text: "line\n".repeat(15),
		});
		assert.equal(rec3.id, "art_003");
		assert.equal(rec3.summary, "grep(TODO in src)");
	});

	it("supports exact line slicing, regex grep with contextLines, and truncation bounds", () => {
		const sessionDir = makeTempDir();
		const store = new ArtifactStore({
			storeDir: join(sessionDir, "context-radar", "slice-sess"),
			sessionId: "slice-sess",
		});

		const lines = Array.from({ length: 120 }, (_, idx) => {
			const n = idx + 1;
			return n === 55 || n === 92 ? `ERROR_CODE_${n}: failed checksum` : `ok line ${n} value=${n * 10}`;
		});
		const body = lines.join("\n");
		store.archive({
			toolCallId: "tc_slice",
			toolName: "bash",
			input: { command: "run-checks" },
			text: body,
		});

		// Exact range slice
		const range = store.slice("art_001", { startLine: 54, endLine: 56 });
		assert.equal(range.returnedStartLine, 54);
		assert.equal(range.returnedEndLine, 56);
		assert.deepEqual(range.rawLines, [
			"ok line 54 value=540",
			"ERROR_CODE_55: failed checksum",
			"ok line 56 value=560",
		]);
		assert.equal(range.truncated, false);

		// Regex grep with contextLines
		const grepped = store.slice("art_001", {
			grep: "error_code_\\d+",
			caseInsensitive: true,
			contextLines: 1,
		});
		assert.equal(grepped.matchCount, 2);
		assert.deepEqual(
			grepped.lines.map((l) => l.lineNumber),
			[54, 55, 56, 91, 92, 93],
		);

		// Byte limit truncation
		const bounded = store.slice("art_001", { startLine: 1, endLine: 120, maxBytes: 200 });
		assert.equal(bounded.truncated, true);
		assert.equal(bounded.truncatedBy, "bytes");
		assert.ok(bounded.nextStartLine && bounded.nextStartLine > 1);

		// Invalid regex throws cleanly
		assert.throws(() => store.slice("art_001", { grep: "[unclosed" }), /Invalid grep regular expression/);
		// Invalid line order throws cleanly
		assert.throws(() => store.slice("art_001", { startLine: 50, endLine: 20 }), /cannot be less than/);
	});

	it("sanitizes session IDs, enriches fullOutputPath, and cleans up ephemeral stores on dispose", () => {
		assert.equal(sanitizeSessionId("../../etc/passwd"), ".._.._etc_passwd");
		assert.equal(sanitizeSessionId(".."), "default");

		const dir = makeTempDir();
		const fullPath = join(dir, "full-bash.log");
		const fullBody = "full line\n".repeat(100);
		writeFileSync(fullPath, fullBody, "utf8");

		const found = tryReadFullOutputFile({ fullOutputPath: fullPath }, 100);
		assert.equal(found?.fullText, fullBody);
		assert.equal(found?.fullOutputPath, fullPath);

		// Ephemeral store cleans up on dispose
		const ephLoc = resolveStoreLocation("", "ephemeral-1", undefined);
		assert.equal(ephLoc.ephemeral, true);
		const ephStore = new ArtifactStore(ephLoc);
		ephStore.archive({ toolCallId: "tc_e", toolName: "bash", text: "x".repeat(300) });
		assert.equal(existsSync(ephLoc.storeDir), true);
		ephStore.dispose();
		assert.equal(existsSync(ephLoc.storeDir), false);

		// Persistent store survives dispose, clears on clear()
		const persLoc = resolveStoreLocation(dir, "pers-1", join(dir, "pers-1.jsonl"));
		const persStore = new ArtifactStore(persLoc);
		persStore.archive({ toolCallId: "tc_p", toolName: "bash", text: "y".repeat(300) });
		persStore.dispose();
		assert.equal(existsSync(persLoc.storeDir), true);
		const removed = persStore.clear();
		assert.equal(removed, 1);
		assert.equal(existsSync(persLoc.storeDir), false);
	});

	it("checks helper utilities for splitting, extraction, and archive threshold", () => {
		assert.deepEqual(splitLines(""), []);
		assert.deepEqual(splitLines("a\nb\n"), ["a", "b"]);
		assert.deepEqual(splitLines("a\r\nb\r\n"), ["a", "b"]);
		assert.equal(
			extractTextFromContent([
				{ type: "text", text: "hello" },
				{ type: "image", mimeType: "image/png", data: "abc" },
				{ type: "text", text: "world" },
			]),
			"hello\nworld",
		);
		assert.equal(shouldArchiveOutput("short ok"), false);
		assert.equal(shouldArchiveOutput("short [Output truncated: 10 of 100 lines]"), true);
		assert.equal(shouldArchiveOutput("a\n".repeat(8)), true);
		assert.equal(shouldArchiveOutput("x".repeat(256)), true);
	});
});
