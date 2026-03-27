import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createLogger, KnowledgeStorage } from "@knowledge/core";
import type { KnowledgeDocument, Section, EvidenceChunk } from "@knowledge/core";
import {
  KNOWLEDGE_SEARCH_TOOL,
  runKnowledgeSearch,
  KnowledgeSearchParamsSchema,
  searchParamsToSearchInput,
} from "./knowledge-search.js";

let storage: KnowledgeStorage;
let logDir = "";
type SearchCandidate = { path: string; content: string };
type SearchEvidence = { content: string };

function insertDocument(
  id: string,
  path: string,
  content: string,
  tags: string[] = ["docs"],
  contentType: KnowledgeDocument["contentType"] = "markdown",
): void {
  const doc: KnowledgeDocument = {
    id,
    path,
    title: path.split("/").pop() ?? path,
    contentType,
    hash: `hash-${id}`,
    fileSize: content.length,
    updatedAt: null,
    createdAt: "2025-01-01T00:00:00Z",
    lastBuiltAt: null,
    buildRunId: null,
    parseStatus: "success",
    parseErrorSummary: null,
  };
  const sectionId = `s-${id}`;
  const section: Section = {
    id: sectionId,
    documentId: id,
    parentSectionId: null,
    ordinal: 0,
    title: "Overview",
    level: 1,
    startLine: 1,
    endLine: 5,
    startOffset: null,
    endOffset: null,
    abstract: "Design overview.",
    sectionType: "heading",
    createdAt: "2025-01-01T00:00:00Z",
  };
  const chunk: EvidenceChunk = {
    id: `e-${id}`,
    documentId: id,
    sectionId,
    ordinal: 0,
    content,
    tokenEstimate: 10,
    startLine: 2,
    endLine: 4,
    startOffset: null,
    endOffset: null,
    contentHash: `chunk-${id}`,
    createdAt: "2025-01-01T00:00:00Z",
  };
  storage.writeDocuments([doc]);
  storage.writeSections([section]);
  storage.writeEvidenceChunks([chunk]);
  storage.writeDocumentTags(id, tags);
}

beforeEach(async () => {
  storage = new KnowledgeStorage(":memory:");
  await storage.initSchema();
  logDir = mkdtempSync(join(tmpdir(), "kb-mcp-search-"));
  insertDocument(
    "d1",
    "docs/design/readme.md",
    "This document describes the design layout and architecture.",
    ["docs", "design", "readme"],
  );
  storage.syncFtsIndex();
});

afterEach(() => {
  storage.close();
  if (logDir) {
    rmSync(logDir, { recursive: true, force: true });
  }
  logDir = "";
});

describe("KnowledgeSearchParamsSchema", () => {
  it("accepts structured input with scope, execution, budget", () => {
    const raw = {
      query: "design",
      scope: { paths: ["docs/"], tags: ["design"] },
      execution: { mode: "read" as const, entryLayer: "L1" as const },
      budget: { maxCandidates: 5, maxEvidenceChunks: 10 },
      verbose: false,
    };
    const parsed = KnowledgeSearchParamsSchema.parse(raw);
    expect(parsed.query).toBe("design");
    expect(parsed.scope?.paths).toEqual(["docs/"]);
    expect(parsed.scope?.tags).toEqual(["design"]);
    expect(parsed.execution?.mode).toBe("read");
    expect(parsed.execution?.entryLayer).toBe("L1");
    expect(parsed.budget?.maxCandidates).toBe(5);
  });

  it("accepts legacy flat params (topK, strategy)", () => {
    const raw = { query: "layout", topK: 4, strategy: "evidence_first" as const };
    const parsed = KnowledgeSearchParamsSchema.parse(raw);
    expect(parsed.query).toBe("layout");
    expect(parsed.topK).toBe(4);
    expect(parsed.strategy).toBe("evidence_first");
  });

  it("accepts plan_hints and maps to SearchInput.planHints", () => {
    const parsed = KnowledgeSearchParamsSchema.parse({
      query: "original",
      plan_hints: {
        rewrittenQuery: "rewritten",
        queryAliases: ["foo", "bar"],
        intent: { questionType: "howto" as const },
        domain: { decision: "in_domain" as const, reason: "test" },
        execution: { allowFallback: false },
        scope: { tags: ["docs"], docTypes: ["md"] },
        filters: { mustInclude: ["x"] },
        meta: { plannedBy: "skill" as const, skillName: "knowledge-skill" },
      },
    });
    const input = searchParamsToSearchInput(parsed);
    expect(input.planHints).toMatchObject({
      rewrittenQuery: "rewritten",
      queryAliases: ["foo", "bar"],
      intent: { questionType: "howto" },
      domain: { decision: "in_domain", reason: "test" },
      execution: { allowFallback: false },
      scope: { tags: ["docs"], docTypes: ["markdown"] },
      filters: { mustInclude: ["x"] },
      meta: { plannedBy: "skill", skillName: "knowledge-skill" },
    });
    expect(KNOWLEDGE_SEARCH_TOOL.inputSchema.properties).toHaveProperty("plan_hints");
  });

  it("accepts supported docType aliases and rejects unsupported values", () => {
    const parsed = KnowledgeSearchParamsSchema.parse({
      query: "design",
      scope: { docTypes: ["md", "pdf"] },
    });
    expect(parsed.scope?.docTypes).toEqual(["md", "pdf"]);
    expect(() =>
      KnowledgeSearchParamsSchema.parse({
        query: "design",
        scope: { docTypes: ["ts"] },
      }),
    ).toThrow();
  });
});

describe("runKnowledgeSearch", () => {
  it("returns query, strategy, meta (entryLayer, degraded, scopeApplied), candidates, evidence", async () => {
    const result = await runKnowledgeSearch(storage, {
      query: "design layout",
      execution: { strategy: "evidence_first" },
    });
    expect(result.query).toBe("design layout");
    expect(typeof result.strategy).toBe("string");
    expect(result.meta).toBeDefined();
    expect(typeof result.meta.entryLayer).toBe("string");
    expect(typeof result.meta.degraded).toBe("boolean");
    expect(typeof result.meta.scopeApplied).toBe("boolean");
    expect(typeof result.meta.hasMore).toBe("boolean");
    expect(typeof result.meta.payloadLimited).toBe("boolean");
    expect(result.meta.payload.returnedContentChars).toBeLessThanOrEqual(
      result.meta.payload.maxContentChars,
    );
    expect(Array.isArray(result.candidates)).toBe(true);
    expect(Array.isArray(result.evidence)).toBe(true);
  });

  it("passes through Core meta when using structured input", async () => {
    const result = await runKnowledgeSearch(storage, {
      query: "design",
      scope: { paths: ["docs/"] },
      execution: { entryLayer: "L3" },
    });
    expect(result.meta.entryLayer).toBe("L3");
    expect(result.meta.scopeApplied).toBe(true);
  });

  it("respects topK compatibility as budget.maxCandidates", async () => {
    const result = await runKnowledgeSearch(storage, {
      query: "design",
      topK: 1,
    });
    expect(result.candidates.length).toBeLessThanOrEqual(1);
    expect(result.evidence.length).toBeLessThanOrEqual(1);
    expect(result.meta.requestedTopK).toBe(1);
  });

  it("uses maxEvidenceChunks to cap evidence payload", async () => {
    insertDocument(
      "d2",
      "docs/design/guide.md",
      "Another design guide covering layout choices and architecture tradeoffs.",
      ["docs", "design"],
    );
    storage.syncFtsIndex();
    const result = await runKnowledgeSearch(storage, {
      query: "design",
      budget: {
        maxCandidates: 5,
        maxEvidenceChunks: 1,
      },
    });
    expect(result.evidence.length).toBeLessThanOrEqual(1);
  });

  it("filters by scope.tags when provided", async () => {
    const result = await runKnowledgeSearch(storage, {
      query: "design",
      scope: { tags: ["readme"] },
    });
    expect(result.meta.scopeApplied).toBe(true);
    const candidates = result.candidates as SearchCandidate[];
    const paths = candidates.map((candidate) => candidate.path);
    expect(paths.every((path) => path.includes("readme"))).toBe(true);
  });

  it("normalizes docType aliases before passing scope to Core", async () => {
    insertDocument(
      "d2",
      "docs/design/notes.txt",
      "design notes in plain text format.",
      ["docs", "design", "notes"],
      "text",
    );
    storage.syncFtsIndex();

    const markdownOnly = await runKnowledgeSearch(storage, {
      query: "design",
      scope: { docTypes: ["md"] },
    });
    const textOnly = await runKnowledgeSearch(storage, {
      query: "design",
      scope: { docTypes: ["txt"] },
    });

    expect(
      markdownOnly.candidates.every(
        (candidate) => (candidate as { path: string }).path.endsWith(".md"),
      ),
    ).toBe(true);
    expect(
      textOnly.candidates.every(
        (candidate) => (candidate as { path: string }).path.endsWith(".txt"),
      ),
    ).toBe(true);
  });

  it("caps total returned content and exposes payload observability", async () => {
    const longText = "design architecture ".repeat(220);
    for (let index = 2; index <= 8; index += 1) {
      insertDocument(
        `d${index}`,
        `docs/design/long-${index}.md`,
        longText,
        ["docs", "design"],
      );
    }
    storage.syncFtsIndex();

    const result = await runKnowledgeSearch(storage, {
      query: "design architecture",
      verbose: true,
      budget: {
        maxCandidates: 8,
        maxEvidenceChunks: 8,
      },
    });

    expect(result.meta.payload.returnedContentChars).toBeLessThanOrEqual(
      result.meta.payload.maxContentChars,
    );
    expect(result.meta.payloadLimited).toBe(true);
    expect(result.meta.hasMore).toBe(true);
    expect(
      result.meta.payload.candidatesDroppedByPayload +
        result.meta.payload.evidenceDroppedByPayload,
    ).toBeGreaterThan(0);
    const candidates = result.candidates as SearchCandidate[];
    const evidence = result.evidence as SearchEvidence[];
    expect(
      candidates.reduce(
        (sum, item) => sum + item.content.length,
        0,
      ) +
        evidence.reduce(
          (sum, item) => sum + item.content.length,
          0,
        ),
    ).toBe(result.meta.payload.returnedContentChars);
  });

  it("reports evidence dedup in payload meta", async () => {
    storage.writeEvidenceChunks([
      {
        id: "e1-duplicate",
        documentId: "d1",
        sectionId: "s-d1",
        ordinal: 1,
        content: "This duplicated design chunk should be collapsed in MCP output.",
        tokenEstimate: 12,
        startLine: 3,
        endLine: 4,
        startOffset: null,
        endOffset: null,
        contentHash: "c1-duplicate",
        createdAt: "2025-01-01T00:00:00Z",
      },
    ]);
    storage.syncFtsIndex();

    const result = await runKnowledgeSearch(storage, {
      query: "design",
    });

    expect(result.meta.hasMore).toBe(true);
    expect(result.meta.payload.evidenceDroppedByDedup).toBeGreaterThan(0);
    expect(result.evidence.length).toBe(1);
  });

  it("writes MCP search events and manifest snapshot when logger is provided", async () => {
    const logger = createLogger({
      rootDir: logDir,
      console: false,
      context: {
        caller: "mcp",
        tool: "knowledge_search",
      },
    });

    const result = await runKnowledgeSearch(
      storage,
      {
        query: "design layout",
        execution: { mode: "lookup", entryLayer: "L3" },
        budget: {
          maxCandidates: 3,
          maxEvidenceChunks: 2,
        },
      },
      { logger },
    );

    const runtimeLog = readFileSync(
      join(logDir, ".knowledge", "logs", "runtime.log"),
      "utf-8",
    );
    const manifest = JSON.parse(
      readFileSync(join(logDir, ".knowledge", "manifest.json"), "utf-8"),
    ) as {
      lastSearch?: Record<string, unknown>;
    };

    expect(runtimeLog).toContain('"event":"search_started"');
    expect(runtimeLog).toContain('"event":"search_finished"');
    expect(runtimeLog).toContain('"caller":"mcp"');
    expect(runtimeLog).toContain('"tool":"knowledge_search"');
    expect(runtimeLog).toContain('"returnedCandidates":');
    expect(runtimeLog).toContain('"returnedEvidence":');
    expect(manifest.lastSearch).toMatchObject({
      caller: "mcp",
      tool: "knowledge_search",
      query: "design layout",
      hasResult: true,
      candidateCount: result.candidates.length,
      evidenceCount: result.evidence.length,
      executionMode: "lookup",
      executionEntryLayer: "L3",
      budgetMaxCandidates: 3,
      budgetMaxEvidenceChunks: 2,
    });
  });

  it("writes search_no_result and empty manifest snapshot for MCP misses", async () => {
    const logger = createLogger({
      rootDir: logDir,
      console: false,
      context: {
        caller: "mcp",
        tool: "knowledge_search",
      },
    });

    const result = await runKnowledgeSearch(
      storage,
      {
        query: "missing keyword",
        execution: { mode: "lookup" },
      },
      { logger },
    );

    const runtimeLog = readFileSync(
      join(logDir, ".knowledge", "logs", "runtime.log"),
      "utf-8",
    );
    const manifest = JSON.parse(
      readFileSync(join(logDir, ".knowledge", "manifest.json"), "utf-8"),
    ) as {
      lastSearch?: Record<string, unknown>;
    };

    expect(result.candidates).toHaveLength(0);
    expect(result.evidence).toHaveLength(0);
    expect(runtimeLog).toContain('"event":"search_no_result"');
    expect(manifest.lastSearch).toMatchObject({
      caller: "mcp",
      tool: "knowledge_search",
      query: "missing keyword",
      hasResult: false,
      candidateCount: 0,
      evidenceCount: 0,
    });
  });
});
