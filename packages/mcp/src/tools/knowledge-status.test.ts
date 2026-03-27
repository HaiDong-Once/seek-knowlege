import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { KnowledgeStorage } from "@knowledge/core";
import { runKnowledgeStatus } from "./knowledge-status.js";

let storage: KnowledgeStorage;

beforeEach(async () => {
  storage = new KnowledgeStorage(":memory:");
  await storage.initSchema();
});

afterEach(() => {
  storage.close();
});

describe("runKnowledgeStatus", () => {
  it("surfaces latest build source and runtime fields through MCP", () => {
    const source = {
      type: "local_dir" as const,
      path: "/workspace/fixtures/files",
      exclude: ["**/node_modules/**"],
    };
    const runId = storage.beginBuildRun(source);
    storage.finishBuildRun(runId, {
      status: "failed",
      documentCount: 5,
      sectionCount: 12,
      evidenceCount: 30,
      parseFailedCount: 3,
      skippedCount: 2,
      durationMs: 456,
      degraded: true,
      errorSummary: "pdf parser unavailable",
    });

    const result = runKnowledgeStatus(storage);

    expect(result.lastBuildStatus).toBe("failed");
    expect(result.buildRunId).toBe(runId);
    expect(result.sourceSpecJson).toBe(JSON.stringify(source));
    expect(result.parseFailedCount).toBe(3);
    expect(result.skippedCount).toBe(2);
    expect(result.durationMs).toBe(456);
    expect(result.lastErrorSummary).toBe("pdf parser unavailable");
  });
});
