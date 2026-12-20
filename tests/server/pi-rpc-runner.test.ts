import { mkdir, mkdtemp, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import {
  createEmptyLiveSnapshot,
  createLfLineSplitter,
  extractToolResult,
  LiveTraceTracker,
  persistToolImages,
  readLatestLiveTrace,
} from "../../server/pi-rpc-runner.ts";

const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length) {
    await rm(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("Pi RPC strict LF JSONL framing", () => {
  it("preserves Unicode U+2028/U+2029 inside JSON strings and splits strictly on LF/CRLF", () => {
    const lines: string[] = [];
    const feed = createLfLineSplitter((line) => lines.push(line));
    const json1 = JSON.stringify({ type: "message_update", delta: "line\u2028para\u2029ok" });
    const json2 = JSON.stringify({ type: "agent_settled", aborted: false });

    // Feed split across arbitrary chunk boundaries including CRLF
    const payload = Buffer.from(`${json1}\r\n${json2}\n`, "utf8");
    feed(payload.subarray(0, 15));
    feed(payload.subarray(15, 42));
    feed(payload.subarray(42));

    expect(lines).toHaveLength(2);
    expect(JSON.parse(lines[0]).delta).toBe("line\u2028para\u2029ok");
    expect(JSON.parse(lines[1]).type).toBe("agent_settled");
  });
});

describe("Pi tool image extraction and persistence", () => {
  it("extracts raster images without emitting [image attached] text and persists them safely", async () => {
    const pngBytes = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
    const extracted = extractToolResult({
      content: [
        { type: "text", text: "Read image file [image/png]" },
        { type: "image", data: pngBytes.toString("base64"), mimeType: "image/png" },
      ],
    });

    expect(extracted.text).toBe("Read image file [image/png]");
    expect(extracted.images).toHaveLength(1);
    expect(extracted.images[0]?.mimeType).toBe("image/png");
    expect(extracted.images[0]?.ext).toBe(".png");
    expect(extracted.images[0]?.data.equals(pngBytes)).toBe(true);

    const root = await mkdtemp(join(tmpdir(), "visual-bench-live-img-"));
    tempDirs.push(root);
    const saved = await persistToolImages(root, "run-1/../../tool:call_1", extracted.images);
    expect(saved).toHaveLength(1);
    expect(saved[0]?.url).toMatch(/^\/api\/live\/image\/[a-zA-Z0-9._-]+\.png$/);

    const fileName = decodeURIComponent(saved[0]!.url.replace("/api/live/image/", ""));
    const diskBytes = await readFile(join(root, ".bench-runtime", "live-images", fileName));
    expect(diskBytes.equals(pngBytes)).toBe(true);
  });

  it("falls back to [image attached] for unsupported image mime types like svg", () => {
    const extracted = extractToolResult({
      content: [
        { type: "text", text: "Read image file" },
        { type: "image", data: Buffer.from("<svg/>").toString("base64"), mimeType: "image/svg+xml" },
      ],
    });
    expect(extracted.images).toHaveLength(0);
    expect(extracted.text).toBe("Read image file\n[image attached]");
  });
});

describe("Pi RPC live trace tracking", () => {
  it("counts output once across replies independently of the latest request total", () => {
    const snapshot = createEmptyLiveSnapshot();
    const tracker = new LiveTraceTracker();
    const message = { role: "assistant", usage: { totalTokens: 32000, output: 420, input: 180, cacheRead: 31400, cacheWrite: 0 } };
    tracker.applyEvent(snapshot, { type: "message_update", message });
    tracker.applyEvent(snapshot, { type: "message_end", message });
    tracker.applyEvent(snapshot, { type: "message_end", message: { role: "toolResult" } });
    tracker.applyEvent(snapshot, { type: "message_end", message: {
      role: "assistant", usage: { totalTokens: 32500, output: 32, input: 68, cacheRead: 32400 },
    } });
    expect(snapshot.tokens).toBe(32500);
    expect(snapshot.generatedTokens).toBe(452);
    expect(snapshot.inputTokens).toBe(248);
    expect(snapshot.cacheReadTokens).toBe(63800);
    expect(snapshot.cacheWriteTokens).toBe(0);
  });

  it("suppresses whitespace-only thinking stubs and streams toolcall deltas without duplicating on execution", () => {
    const snapshot = createEmptyLiveSnapshot();
    snapshot.status = "running";
    const tracker = new LiveTraceTracker();

    tracker.applyEvent(snapshot, { type: "turn_start" }, 1000);
    expect(snapshot.turn).toBe(1);
    expect(snapshot.lastEventAt).toBe(1000);
    expect(snapshot.activity).toBe("Waiting for model…");

    // Qwen with thinking off emits a 1-char newline stub before buffering or streaming a tool call
    tracker.applyEvent(
      snapshot,
      {
        type: "message_update",
        assistantMessageEvent: { type: "thinking_start", contentIndex: 0 },
      },
      1050,
    );
    tracker.applyEvent(
      snapshot,
      {
        type: "message_update",
        assistantMessageEvent: { type: "thinking_delta", contentIndex: 0, delta: "\n" },
      },
      1100,
    );
    expect(snapshot.steps).toHaveLength(0);
    expect(snapshot.activity).toBe("Waiting for model…");

    tracker.applyEvent(
      snapshot,
      {
        type: "message_update",
        assistantMessageEvent: { type: "thinking_end", contentIndex: 0, content: "\n" },
      },
      2000,
    );
    expect(snapshot.steps).toHaveLength(0);

    // Streaming tool call deltas update a live tool card + token usage from record.message.usage
    tracker.applyEvent(
      snapshot,
      {
        type: "message_update",
        message: { role: "assistant", usage: { totalTokens: 1200 } },
        assistantMessageEvent: {
          type: "toolcall_start",
          contentIndex: 1,
          partial: {
            content: [
              { type: "thinking", thinking: "\n" },
              { type: "toolCall", id: "call_write_1", name: "write", arguments: {} },
            ],
          },
        },
      },
      2100,
    );
    expect(snapshot.tokens).toBe(1200);
    expect(snapshot.steps).toHaveLength(1);
    expect(snapshot.steps[0]).toMatchObject({
      kind: "tool",
      toolCallId: "call_write_1",
      tool: "write",
      status: "streaming",
    });

    tracker.applyEvent(
      snapshot,
      {
        type: "message_update",
        assistantMessageEvent: {
          type: "toolcall_delta",
          contentIndex: 1,
          delta: '{"path":"index.html","content":"<!doctype html>"}',
          partial: {
            content: [
              { type: "thinking", thinking: "\n" },
              { type: "toolCall", id: "call_write_1", name: "write", arguments: { path: "index.html" } },
            ],
          },
        },
      },
      2200,
    );
    expect(snapshot.steps).toHaveLength(1);
    expect(snapshot.steps[0]).toMatchObject({
      kind: "tool",
      label: "write index.html",
      writesHtml: true,
      status: "streaming",
      argChars: 49,
    });
    expect(snapshot.activity).toBe("Generating write index.html…");

    // toolcall_end finalizes metadata; tool_execution_start reuses the same card in-place
    tracker.applyEvent(
      snapshot,
      {
        type: "message_update",
        assistantMessageEvent: {
          type: "toolcall_end",
          contentIndex: 1,
          toolCall: {
            id: "call_write_1",
            name: "write",
            arguments: { path: "index.html", content: "<!doctype html>\n<html></html>" },
          },
        },
      },
      2300,
    );
    tracker.applyEvent(
      snapshot,
      {
        type: "tool_execution_start",
        toolCallId: "call_write_1",
        toolName: "write",
        args: { path: "index.html", content: "<!doctype html>\n<html></html>" },
      },
      2400,
    );
    expect(snapshot.steps).toHaveLength(1);
    expect(snapshot.steps[0]).toMatchObject({
      kind: "tool",
      toolCallId: "call_write_1",
      label: "write index.html",
      status: "running",
      writesHtml: true,
    });

    const endResult = tracker.applyEvent(
      snapshot,
      {
        type: "tool_execution_end",
        toolCallId: "call_write_1",
        toolName: "write",
        result: { content: [{ type: "text", text: "Wrote index.html" }] },
        isError: false,
        durationMs: 12,
      },
      2412,
    );
    expect(endResult.previewUpdated).toBe(true);
    expect(snapshot.hasHtml).toBe(true);
    expect(snapshot.previewRevision).toBe(1);
    expect(snapshot.steps[0]).toMatchObject({
      kind: "tool",
      status: "done",
      durationMs: 12,
    });
  });

  it("reveals thinking step once real non-whitespace tokens stream in", () => {
    const snapshot = createEmptyLiveSnapshot();
    snapshot.status = "running";
    const tracker = new LiveTraceTracker();

    tracker.applyEvent(snapshot, { type: "turn_start" }, 100);
    tracker.applyEvent(
      snapshot,
      { type: "message_update", assistantMessageEvent: { type: "thinking_start", contentIndex: 0 } },
      110,
    );
    tracker.applyEvent(
      snapshot,
      { type: "message_update", assistantMessageEvent: { type: "thinking_delta", contentIndex: 0, delta: "  \n" } },
      120,
    );
    expect(snapshot.steps).toHaveLength(0);

    tracker.applyEvent(
      snapshot,
      {
        type: "message_update",
        assistantMessageEvent: { type: "thinking_delta", contentIndex: 0, delta: "Plan the cherry tree layout" },
      },
      130,
    );
    expect(snapshot.steps).toHaveLength(1);
    expect(snapshot.steps[0]).toMatchObject({
      kind: "thinking",
      summary: "Plan the cherry tree layout",
      streaming: true,
    });
    expect(snapshot.activity).toBe("Thinking…");

    tracker.applyEvent(
      snapshot,
      {
        type: "message_update",
        assistantMessageEvent: {
          type: "thinking_end",
          contentIndex: 0,
          content: "Plan the cherry tree layout\nAdd falling petals.",
        },
      },
      200,
    );
    expect(snapshot.steps[0]).toMatchObject({
      kind: "thinking",
      summary: "Plan the cherry tree layout",
      streaming: false,
    });
  });

  it("caps streaming thinking body size while preserving total char count and finalizes streaming steps on abort", () => {
    const snapshot = createEmptyLiveSnapshot();
    snapshot.status = "running";
    const tracker = new LiveTraceTracker();

    tracker.applyEvent(snapshot, { type: "turn_start" }, 100);
    tracker.applyEvent(
      snapshot,
      { type: "message_update", assistantMessageEvent: { type: "thinking_start", contentIndex: 0 } },
      110,
    );
    const chunk = "Detailed reasoning line about meadow geometry.\n" + "x".repeat(1000);
    for (let i = 0; i < 10; i++) {
      tracker.applyEvent(
        snapshot,
        { type: "message_update", assistantMessageEvent: { type: "thinking_delta", contentIndex: 0, delta: chunk } },
        120 + i * 10,
      );
    }

    const thinkingStep = snapshot.steps[0];
    expect(thinkingStep?.kind).toBe("thinking");
    if (thinkingStep?.kind === "thinking") {
      expect(thinkingStep.chars).toBe(chunk.length * 10);
      expect(thinkingStep.body.length).toBeLessThanOrEqual(2400);
      expect(thinkingStep.summary).toBe("Detailed reasoning line about meadow geometry.");
      expect(thinkingStep.streaming).toBe(true);
    }

    tracker.finalizeStreaming(snapshot, { aborted: true });
    if (thinkingStep?.kind === "thinking") {
      expect(thinkingStep.streaming).toBe(false);
    }
  });

  it("reads the newest live trace by recency rather than benchmarkId alphabetical order", async () => {
    const root = await mkdtemp(join(tmpdir(), "visual-bench-latest-trace-"));
    tempDirs.push(root);
    const dir = join(root, ".bench-runtime", "live-runs");
    await mkdir(dir, { recursive: true });

    const olderPath = join(dir, "sunset-ocean-study__2026-11-28T15-23-04-972Z.json");
    const newerPath = join(dir, "macro-wildflower-meadow__2026-12-15T12-53-35-411Z.json");
    await writeFile(
      olderPath,
      JSON.stringify({ ...createEmptyLiveSnapshot(), benchmarkId: "sunset-ocean-study", runId: "2026-11-28T15-23-04-972Z" }),
      "utf8",
    );
    await writeFile(
      newerPath,
      JSON.stringify({ ...createEmptyLiveSnapshot(), benchmarkId: "macro-wildflower-meadow", runId: "2026-12-15T12-53-35-411Z" }),
      "utf8",
    );
    await utimes(olderPath, new Date("2026-11-28T15:30:00Z"), new Date("2026-11-28T15:30:00Z"));
    await utimes(newerPath, new Date("2026-12-15T12:55:44Z"), new Date("2026-12-15T12:55:44Z"));

    const latest = await readLatestLiveTrace(root);
    expect(latest?.benchmarkId).toBe("macro-wildflower-meadow");
    expect(latest?.runId).toBe("2026-12-15T12-53-35-411Z");
  });
});
