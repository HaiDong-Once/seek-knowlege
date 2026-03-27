import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { KnowledgeStorage } from "../storage.js";
import type {
  KnowledgeDocument,
  Section,
  EvidenceChunk,
} from "../../types/index.js";

let storage: KnowledgeStorage;

beforeEach(async () => {
  storage = new KnowledgeStorage(":memory:");
  await storage.initSchema();
});

afterEach(() => {
  storage.close();
});

function makeDoc(overrides: Partial<KnowledgeDocument> = {}): KnowledgeDocument {
  return {
    id: "doc-1",
    path: "/test/readme.md",
    title: "README",
    contentType: "markdown",
    hash: "abc123",
    fileSize: 1024,
    updatedAt: "2025-01-01T00:00:00Z",
    createdAt: "2025-01-01T00:00:00Z",
    lastBuiltAt: null,
    buildRunId: null,
    parseStatus: "success",
    parseErrorSummary: null,
    ...overrides,
  };
}

function makeSection(overrides: Partial<Section> = {}): Section {
  return {
    id: "sec-1",
    documentId: "doc-1",
    parentSectionId: null,
    ordinal: 0,
    title: "Introduction",
    level: 1,
    startLine: 1,
    endLine: 10,
    startOffset: null,
    endOffset: null,
    abstract: "This is the intro.",
    sectionType: "heading",
    createdAt: "2025-01-01T00:00:00Z",
    ...overrides,
  };
}

function makeChunk(overrides: Partial<EvidenceChunk> = {}): EvidenceChunk {
  return {
    id: "ev-1",
    documentId: "doc-1",
    sectionId: "sec-1",
    ordinal: 0,
    content: "XSS 防护措施包括输入过滤和输出编码。",
    tokenEstimate: 20,
    startLine: 3,
    endLine: 5,
    startOffset: null,
    endOffset: null,
    contentHash: "hash1",
    createdAt: "2025-01-01T00:00:00Z",
    ...overrides,
  };
}

describe("KnowledgeStorage", () => {
  describe("initSchema", () => {
    it("should create all tables without error", () => {
      const tables = storage.db
        .prepare(
          `SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name`,
        )
        .all() as { name: string }[];
      const names = tables.map((t) => t.name).sort();
      expect(names).toContain("build_runs");
      expect(names).toContain("documents");
      expect(names).toContain("sections");
      expect(names).toContain("evidence_chunks");
      expect(names).toContain("fts_evidence_chunks");
    });

    it("should be idempotent", async () => {
      await expect(storage.initSchema()).resolves.not.toThrow();
    });
  });

  describe("build_runs", () => {
    it("should begin and finish a build run", () => {
      const runId = storage.beginBuildRun({
        type: "local_dir",
        path: "/test",
      });
      expect(runId).toBeTruthy();

      const running = storage.getLatestBuildRun();
      expect(running).not.toBeNull();
      expect(running!.status).toBe("running");

      storage.finishBuildRun(runId, {
        status: "success",
        documentCount: 5,
        sectionCount: 20,
        evidenceCount: 100,
        parseFailedCount: 0,
        skippedCount: 1,
        durationMs: 1234,
        degraded: false,
        errorSummary: null,
      });

      const finished = storage.getLatestBuildRun();
      expect(finished!.status).toBe("success");
      expect(finished!.documentCount).toBe(5);
      expect(finished!.durationMs).toBe(1234);
      expect(finished!.degraded).toBe(false);
    });
  });

  describe("documents CRUD", () => {
    it("should write and read documents", () => {
      const doc = makeDoc();
      storage.writeDocuments([doc]);

      const result = storage.getDocumentsByIds(["doc-1"]);
      expect(result).toHaveLength(1);
      expect(result[0].path).toBe("/test/readme.md");
      expect(result[0].contentType).toBe("markdown");
    });

    it("should upsert on duplicate id", () => {
      storage.writeDocuments([makeDoc({ title: "V1" })]);
      storage.writeDocuments([makeDoc({ title: "V2" })]);

      const result = storage.getDocumentsByIds(["doc-1"]);
      expect(result).toHaveLength(1);
      expect(result[0].title).toBe("V2");
    });

    it("should return empty array for unknown ids", () => {
      expect(storage.getDocumentsByIds(["nonexistent"])).toEqual([]);
    });

    it("should return empty array for empty id list", () => {
      expect(storage.getDocumentsByIds([])).toEqual([]);
    });

    it("should list all documents", () => {
      storage.writeDocuments([
        makeDoc({ id: "d1", path: "/a.md" }),
        makeDoc({ id: "d2", path: "/b.md" }),
      ]);
      expect(storage.getAllDocuments()).toHaveLength(2);
    });
  });

  describe("sections CRUD", () => {
    it("should write and read sections", () => {
      storage.writeDocuments([makeDoc()]);
      storage.writeSections([makeSection()]);

      const result = storage.getSectionsByIds(["sec-1"]);
      expect(result).toHaveLength(1);
      expect(result[0].title).toBe("Introduction");
      expect(result[0].sectionType).toBe("heading");
    });

    it("should query sections by document id", () => {
      storage.writeDocuments([makeDoc()]);
      storage.writeSections([
        makeSection({ id: "s1", ordinal: 0 }),
        makeSection({ id: "s2", ordinal: 1, title: "Details" }),
      ]);

      const result = storage.getSectionsByDocumentId("doc-1");
      expect(result).toHaveLength(2);
      expect(result[0].ordinal).toBe(0);
      expect(result[1].ordinal).toBe(1);
    });
  });

  describe("evidence_chunks CRUD", () => {
    it("should write evidence chunks", () => {
      storage.writeDocuments([makeDoc()]);
      storage.writeSections([makeSection()]);
      storage.writeEvidenceChunks([makeChunk()]);

      const counts = storage.aggregateCounts();
      expect(counts.evidence).toBe(1);
    });
  });

  describe("FTS search", () => {
    beforeEach(() => {
      storage.writeDocuments([makeDoc()]);
      storage.writeSections([makeSection()]);
      storage.writeEvidenceChunks([
        makeChunk({
          id: "ev-1",
          content: "XSS 防护措施包括输入过滤和输出编码。",
          contentHash: "h1",
        }),
        makeChunk({
          id: "ev-2",
          ordinal: 1,
          content: "SQL 注入是常见的安全漏洞。",
          contentHash: "h2",
        }),
      ]);
      storage.syncFtsIndex();
    });

    it("should find evidence by FTS query", () => {
      const results = storage.searchEvidenceFts("XSS");
      expect(results.length).toBeGreaterThanOrEqual(1);
      expect(results[0].evidence_id).toBe("ev-1");
    });

    it("should return empty for unmatched query", () => {
      const results = storage.searchEvidenceFts("nonexistent_term_xyz");
      expect(results).toHaveLength(0);
    });

    it("should respect limit", () => {
      const results = storage.searchEvidenceFts("安全 OR XSS", 1);
      expect(results.length).toBeLessThanOrEqual(1);
    });

    it("should restrict FTS search by document ids", () => {
      storage.writeDocuments([
        makeDoc({ id: "doc-2", path: "/test/other.md", title: "Other" }),
      ]);
      storage.writeSections([
        makeSection({ id: "sec-2", documentId: "doc-2", title: "Other" }),
      ]);
      storage.writeEvidenceChunks([
        makeChunk({
          id: "ev-3",
          documentId: "doc-2",
          sectionId: "sec-2",
          content: "XSS 也出现在另一个文档里。",
          contentHash: "h3",
        }),
      ]);
      storage.syncFtsIndex();

      const results = storage.searchEvidenceFts("XSS", 10, ["doc-2"]);
      expect(results).toHaveLength(1);
      expect(results[0]!.document_id).toBe("doc-2");
    });
  });

  describe("aggregateCounts", () => {
    it("should return zero counts on empty db", () => {
      const counts = storage.aggregateCounts();
      expect(counts).toEqual({ documents: 0, sections: 0, evidence: 0 });
    });

    it("should return correct counts after writes", () => {
      storage.writeDocuments([makeDoc()]);
      storage.writeSections([makeSection()]);
      storage.writeEvidenceChunks([makeChunk()]);

      const counts = storage.aggregateCounts();
      expect(counts).toEqual({ documents: 1, sections: 1, evidence: 1 });
    });
  });

  describe("document_tags", () => {
    it("should write and query by tag set", () => {
      storage.writeDocuments([
        makeDoc({ id: "d1", path: "/a/foo.md" }),
        makeDoc({ id: "d2", path: "/b/bar.md" }),
      ]);
      storage.writeDocumentTags("d1", ["a", "foo", "docs"]);
      storage.writeDocumentTags("d2", ["b", "bar", "docs"]);

      const withA = storage.getDocumentsByTagSet(["a"]);
      expect(withA).toHaveLength(1);
      expect(withA[0]!.path).toBe("/a/foo.md");

      const withDocs = storage.getDocumentsByTagSet(["docs"]);
      expect(withDocs).toHaveLength(2);

      const withAAndDocs = storage.getDocumentsByTagSet(["a", "docs"]);
      expect(withAAndDocs).toHaveLength(1);
      expect(withAAndDocs[0]!.id).toBe("d1");

      const withAAndB = storage.getDocumentsByTagSet(["a", "b"]);
      expect(withAAndB).toHaveLength(0);
    });

    it("should return all documents for empty tag set", () => {
      storage.writeDocuments([makeDoc()]);
      storage.writeDocumentTags("doc-1", ["x"]);
      expect(storage.getDocumentsByTagSet([])).toHaveLength(1);
    });
  });

  describe("getDocumentsByPaths", () => {
    it("supports workspace-relative path prefixes for absolute document paths", () => {
      storage.writeDocuments([
        makeDoc({ id: "d1", path: "/repo/docs/Skill能力接入设计.md" }),
        makeDoc({ id: "d2", path: "/repo/fixtures/files/example.md" }),
      ]);

      const docsOnly = storage.getDocumentsByPaths(["docs/"]);
      expect(docsOnly).toHaveLength(1);
      expect(docsOnly[0]!.path).toBe("/repo/docs/Skill能力接入设计.md");
    });
  });

  describe("searchSectionsByTitleTokens", () => {
    it("supports restricting title matches by document ids", () => {
      storage.writeDocuments([
        makeDoc({ id: "d1", path: "/repo/docs/a.md", title: "A" }),
        makeDoc({ id: "d2", path: "/repo/docs/b.md", title: "B" }),
      ]);
      storage.writeSections([
        makeSection({ id: "s1", documentId: "d1", title: "认证模块" }),
        makeSection({ id: "s2", documentId: "d2", title: "认证模块" }),
      ]);

      const sections = storage.searchSectionsByTitleTokens("认证", 10, ["d2"]);
      expect(sections).toHaveLength(1);
      expect(sections[0]!.documentId).toBe("d2");
    });
  });

  describe("clearBuildData", () => {
    it("should clear all build data but keep build_runs", () => {
      const runId = storage.beginBuildRun({
        type: "local_dir",
        path: "/test",
      });
      storage.writeDocuments([makeDoc({ buildRunId: runId })]);
      storage.writeSections([makeSection()]);
      storage.writeEvidenceChunks([makeChunk()]);
      storage.writeDocumentTags("doc-1", ["tag1"]);
      storage.syncFtsIndex();

      storage.clearBuildData();

      const counts = storage.aggregateCounts();
      expect(counts).toEqual({ documents: 0, sections: 0, evidence: 0 });

      const run = storage.getLatestBuildRun();
      expect(run).not.toBeNull();
    });
  });
});
