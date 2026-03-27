import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { KnowledgeStorage } from "../storage/storage.js";
import { getKnowledgeStatus } from "./status.js";
import type { KnowledgeDocument, Section, EvidenceChunk } from "../types/index.js";

let storage: KnowledgeStorage;

function insertIndexedDocument(id: string, path: string, contentType: KnowledgeDocument["contentType"]): void {
  const document: KnowledgeDocument = {
    id,
    path,
    title: path.split("/").pop() ?? path,
    contentType,
    hash: `hash-${id}`,
    fileSize: 100,
    updatedAt: null,
    createdAt: "2025-01-01T00:00:00Z",
    lastBuiltAt: "2025-01-01T00:00:00Z",
    buildRunId: "run-1",
    parseStatus: "success",
    parseErrorSummary: null,
  };
  const section: Section = {
    id: `section-${id}`,
    documentId: id,
    parentSectionId: null,
    ordinal: 0,
    title: "Overview",
    level: 1,
    startLine: 1,
    endLine: 3,
    startOffset: null,
    endOffset: null,
    abstract: "summary",
    sectionType: "heading",
    createdAt: "2025-01-01T00:00:00Z",
  };
  const evidence: EvidenceChunk = {
    id: `evidence-${id}`,
    documentId: id,
    sectionId: section.id,
    ordinal: 0,
    content: "indexed evidence",
    tokenEstimate: 3,
    startLine: 1,
    endLine: 2,
    startOffset: null,
    endOffset: null,
    contentHash: `content-${id}`,
    createdAt: "2025-01-01T00:00:00Z",
  };
  storage.writeDocuments([document]);
  storage.writeSections([section]);
  storage.writeEvidenceChunks([evidence]);
}

beforeEach(async () => {
  storage = new KnowledgeStorage(":memory:");
  await storage.initSchema();
});

afterEach(() => {
  storage.close();
});

describe("getKnowledgeStatus", () => {
  it("idle when no build run", () => {
    const s = getKnowledgeStatus(storage);
    expect(s.lastBuildStatus).toBe("idle");
    expect(s.lastBuildAt).toBeNull();
    expect(s.buildRunId).toBeNull();
    expect(s.sourceSpecJson).toBeNull();
    expect(s.indexVersion).toBe("none");
    expect(s.parseFailedCount).toBe(0);
    expect(s.skippedCount).toBe(0);
    expect(s.durationMs).toBeNull();
    expect(s.documentCount).toBe(0);
  });

  it("reflects latest build run source and runtime info", () => {
    const source = {
      type: "local_dir" as const,
      path: "/x",
      include: ["docs/**/*.md"],
    };
    const id = storage.beginBuildRun(source);
    storage.finishBuildRun(id, {
      status: "success",
      documentCount: 3,
      sectionCount: 10,
      evidenceCount: 40,
      parseFailedCount: 2,
      skippedCount: 1,
      durationMs: 100,
      degraded: true,
      errorSummary: "partial parse failures",
    });
    insertIndexedDocument("doc-1", "docs/guide.md", "markdown");
    insertIndexedDocument("doc-2", "notes.txt", "text");

    const s = getKnowledgeStatus(storage);
    expect(s.lastBuildStatus).toBe("success");
    expect(s.buildRunId).toBe(id);
    expect(s.sourceSpecJson).toBe(JSON.stringify(source));
    expect(s.indexVersion).toBe(id);
    expect(s.degraded).toBe(true);
    expect(s.lastErrorSummary).toBe("partial parse failures");
    expect(s.parseFailedCount).toBe(2);
    expect(s.skippedCount).toBe(1);
    expect(s.durationMs).toBe(100);
    expect(s.documentCount).toBe(2);
    expect(s.sectionCount).toBe(2);
    expect(s.evidenceCount).toBe(2);
  });
});
