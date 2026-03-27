import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { KnowledgeStorage } from "../storage/storage.js";
import type {
  KnowledgeDocument,
  Section,
  EvidenceChunk,
} from "../types/index.js";
import {
  search,
  planQuery,
  buildFtsMatchQuery,
  searchStructureFirst,
  normalizeSearchInput,
  buildRetrievalPlan,
  explain,
  applyPlanHints,
  isOutOfDomainQuery,
} from "./retrieval.js";

let storage: KnowledgeStorage;

beforeEach(async () => {
  storage = new KnowledgeStorage(":memory:");
  await storage.initSchema();
  const doc: KnowledgeDocument = {
    id: "d1",
    path: "a/b.md",
    title: "b.md",
    contentType: "markdown",
    hash: "h1",
    fileSize: 10,
    updatedAt: null,
    createdAt: "2025-01-01T00:00:00Z",
    lastBuiltAt: null,
    buildRunId: null,
    parseStatus: "success",
    parseErrorSummary: null,
  };
  const secIntro: Section = {
    id: "s-intro",
    documentId: "d1",
    parentSectionId: null,
    ordinal: 0,
    title: "项目目录说明",
    level: 1,
    startLine: 1,
    endLine: 5,
    startOffset: null,
    endOffset: null,
    abstract: null,
    sectionType: "heading",
    createdAt: "2025-01-01T00:00:00Z",
  };
  const secOther: Section = {
    id: "s-other",
    documentId: "d1",
    parentSectionId: null,
    ordinal: 1,
    title: "其他",
    level: 2,
    startLine: 6,
    endLine: 20,
    startOffset: null,
    endOffset: null,
    abstract: null,
    sectionType: "heading",
    createdAt: "2025-01-01T00:00:00Z",
  };
  const ch1: EvidenceChunk = {
    id: "e1",
    documentId: "d1",
    sectionId: "s-intro",
    ordinal: 0,
    content: "本节描述仓库目录结构 layout",
    tokenEstimate: 10,
    startLine: 2,
    endLine: 3,
    startOffset: null,
    endOffset: null,
    contentHash: "c1",
    createdAt: "2025-01-01T00:00:00Z",
  };
  const ch2: EvidenceChunk = {
    id: "e2",
    documentId: "d1",
    sectionId: "s-other",
    ordinal: 0,
    content: "无关内容",
    tokenEstimate: 5,
    startLine: 7,
    endLine: 8,
    startOffset: null,
    endOffset: null,
    contentHash: "c2",
    createdAt: "2025-01-01T00:00:00Z",
  };
  storage.writeDocuments([doc]);
  storage.writeSections([secIntro, secOther]);
  storage.writeEvidenceChunks([ch1, ch2]);
  storage.syncFtsIndex();
});

afterEach(() => {
  storage.close();
});

describe("planQuery", () => {
  it("evidence_first when no structure hint", () => {
    expect(planQuery("XSS 防护")).toBe("evidence_first");
  });
  it("structure_first when 目录 present", () => {
    expect(planQuery("项目的目录是什么")).toBe("structure_first");
  });
});

describe("buildFtsMatchQuery", () => {
  it("wraps ascii tokens", () => {
    expect(buildFtsMatchQuery("foo bar")).toContain("foo");
    expect(buildFtsMatchQuery("foo bar")).toContain("bar");
  });
});

describe("search", () => {
  it("evidence_first finds by content", () => {
    const r = search("layout", storage, { topK: 5 });
    expect(r.strategy).toBe("evidence_first");
    expect(r.evidence.some((e) => e.content.includes("layout"))).toBe(true);
  });

  it("structure_first returns sections matching title", () => {
    const r = search("结构 目录说明", storage, { topK: 5 });
    expect(r.strategy).toBe("structure_first");
    expect(
      r.evidence.some(
        (e) => e.section?.includes("目录") || e.content.includes("目录"),
      ),
    ).toBe(true);
  });

  it("structure_first keeps structural intent when only正文命中", () => {
    const r = search("整体结构说明不存在的章节名", storage, { topK: 5 });
    expect(r.strategy).toBe("structure_first");
  });

  it("options.strategy overrides planQuery", () => {
    const r = search("项目的目录是什么", storage, {
      topK: 5,
      strategy: "evidence_first",
    });
    expect(r.strategy).toBe("evidence_first");
  });

  it("does not pin hardcoded docs ahead of stronger generic matches", () => {
    storage.writeDocuments([
      {
        id: "d-guide",
        path: "docs/development-guide.md",
        title: "development-guide.md",
        contentType: "markdown",
        hash: "h-guide",
        fileSize: 10,
        updatedAt: null,
        createdAt: "2025-01-01T00:00:00Z",
        lastBuiltAt: null,
        buildRunId: null,
        parseStatus: "success",
        parseErrorSummary: null,
      },
      {
        id: "d-generic",
        path: "docs/request-headers.md",
        title: "request-headers.md",
        contentType: "markdown",
        hash: "h-generic",
        fileSize: 10,
        updatedAt: null,
        createdAt: "2025-01-01T00:00:00Z",
        lastBuiltAt: null,
        buildRunId: null,
        parseStatus: "success",
        parseErrorSummary: null,
      },
    ]);
    storage.writeSections([
      {
        id: "s-guide",
        documentId: "d-guide",
        parentSectionId: null,
        ordinal: 0,
        title: "API 请求规范",
        level: 1,
        startLine: 1,
        endLine: 3,
        startOffset: null,
        endOffset: null,
        abstract: null,
        sectionType: "heading",
        createdAt: "2025-01-01T00:00:00Z",
      },
      {
        id: "s-generic",
        documentId: "d-generic",
        parentSectionId: null,
        ordinal: 0,
        title: "认证 headers",
        level: 1,
        startLine: 1,
        endLine: 4,
        startOffset: null,
        endOffset: null,
        abstract: null,
        sectionType: "heading",
        createdAt: "2025-01-01T00:00:00Z",
      },
    ]);
    storage.writeEvidenceChunks([
      {
        id: "e-guide",
        documentId: "d-guide",
        sectionId: "s-guide",
        ordinal: 0,
        content: "这里只描述通用约束，不列出具体 headers 字段。",
        tokenEstimate: 8,
        startLine: 1,
        endLine: 1,
        startOffset: null,
        endOffset: null,
        contentHash: "c-guide",
        createdAt: "2025-01-01T00:00:00Z",
      },
      {
        id: "e-generic",
        documentId: "d-generic",
        sectionId: "s-generic",
        ordinal: 0,
        content: "API 请求会自动带上 Authorization、Content-Type 和 X-Trace-Id 这些 headers。",
        tokenEstimate: 12,
        startLine: 1,
        endLine: 1,
        startOffset: null,
        endOffset: null,
        contentHash: "c-generic",
        createdAt: "2025-01-01T00:00:00Z",
      },
    ]);
    storage.syncFtsIndex();

    const r = search("API 请求 headers", storage, {
      topK: 5,
      strategy: "evidence_first",
    });
    expect(r.candidates[0]!.path).toBe("docs/request-headers.md");
    expect(r.candidates[0]!.content).toContain("Authorization");
  });
});

describe("search with SearchInput", () => {
  it("accepts SearchInput and returns result with meta", () => {
    const input = {
      query: "layout",
      execution: { strategy: "evidence_first" as const, entryLayer: "L1" as const },
      budget: { maxCandidates: 5, maxEvidenceChunks: 10 },
    };
    const r = search(input, storage);
    expect(r.query).toBe("layout");
    expect(r.strategy).toBe("evidence_first");
    expect(r.meta).toBeDefined();
    expect(r.meta!.strategy).toBe("evidence_first");
    expect(r.meta!.entryLayer).toBe("L1");
    expect(typeof r.meta!.degraded).toBe("boolean");
    expect(typeof r.meta!.scopeApplied).toBe("boolean");
  });

  it("applies scope filter and sets scopeApplied in meta", () => {
    const input = {
      query: "layout",
      scope: { paths: ["a/"] },
      execution: { strategy: "evidence_first" as const, entryLayer: "L0" as const },
    };
    const r = search(input, storage);
    expect(r.meta?.scopeApplied).toBe(true);
    expect(r.evidence.some((e) => e.content.includes("layout"))).toBe(true);
  });

  it("applies budget maxCandidates and maxEvidenceChunks", () => {
    storage.writeEvidenceChunks([
      {
        id: "e3",
        documentId: "d1",
        sectionId: "s-intro",
        ordinal: 1,
        content: "layout 细节补充一",
        tokenEstimate: 5,
        startLine: 3,
        endLine: 3,
        startOffset: null,
        endOffset: null,
        contentHash: "c3",
        createdAt: "2025-01-01T00:00:00Z",
      },
      {
        id: "e4",
        documentId: "d1",
        sectionId: "s-intro",
        ordinal: 2,
        content: "layout 细节补充二",
        tokenEstimate: 5,
        startLine: 4,
        endLine: 4,
        startOffset: null,
        endOffset: null,
        contentHash: "c4",
        createdAt: "2025-01-01T00:00:00Z",
      },
    ]);
    storage.syncFtsIndex();
    const input = {
      query: "layout",
      budget: { maxCandidates: 1, maxEvidenceChunks: 4 },
      execution: { strategy: "evidence_first" as const, entryLayer: "L1" as const },
    };
    const r = search(input, storage);
    expect(r.candidates.length).toBeLessThanOrEqual(1);
    expect(r.evidence.length).toBeGreaterThan(1);
    expect(r.evidence.length).toBeLessThanOrEqual(4);
  });

  it("execution.mode map defaults to structure_first and L0", () => {
    const input = {
      query: "目录 结构",
      execution: { mode: "map" as const },
    };
    const r = search(input, storage);
    expect(r.meta).toBeDefined();
    expect(r.strategy).toBe("structure_first");
    expect(r.meta!.entryLayer).toBe("L0");
  });

  it("execution.mode lookup defaults to evidence_first and reports L3", () => {
    const input = {
      query: "layout",
      execution: { mode: "lookup" as const },
    };
    const r = search(input, storage);
    expect(r.meta).toBeDefined();
    expect(r.strategy).toBe("evidence_first");
    expect(r.meta!.entryLayer).toBe("L3");
  });

  it("execution.mode read defaults to structure_first and L1", () => {
    const input = {
      query: "layout",
      execution: { mode: "read" as const },
    };
    const r = search(input, storage);
    expect(r.meta).toBeDefined();
    expect(r.strategy).toBe("structure_first");
    expect(r.meta!.entryLayer).toBe("L1");
  });

  it("entryLayer L0 does not override explicit strategy", () => {
    const input = {
      query: "layout",
      execution: { entryLayer: "L0" as const, strategy: "evidence_first" as const },
    };
    const r = search(input, storage);
    expect(r.strategy).toBe("evidence_first");
    expect(r.meta!.entryLayer).toBe("L0");
  });

  it("entryLayer L3 does not override explicit strategy", () => {
    const input = {
      query: "目录 结构",
      execution: { entryLayer: "L3" as const, strategy: "structure_first" as const },
    };
    const r = search(input, storage);
    expect(r.strategy).toBe("structure_first");
    expect(r.meta!.entryLayer).toBe("L3");
  });

  it("scopeApplied is true only when scope filters are actually applied", () => {
    const withPaths = search(
      { query: "layout", scope: { paths: ["a/"] }, execution: { strategy: "evidence_first" as const } },
      storage,
    );
    expect(withPaths.meta?.scopeApplied).toBe(true);

    const noScope = search(
      { query: "layout", execution: { strategy: "evidence_first" as const } },
      storage,
    );
    expect(noScope.meta?.scopeApplied).toBe(false);
  });

  it("filters by scope.tags when document_tags are present", () => {
    storage.writeDocumentTags("d1", ["a", "b"]);
    const withTagA = search(
      { query: "layout", scope: { tags: ["a"] }, execution: { strategy: "evidence_first" as const } },
      storage,
    );
    expect(withTagA.meta?.scopeApplied).toBe(true);
    expect(withTagA.candidates.length).toBeGreaterThanOrEqual(0);
    expect(withTagA.evidence.some((e) => e.path === "a/b.md")).toBe(true);

    const withTagC = search(
      { query: "layout", scope: { tags: ["c"] }, execution: { strategy: "evidence_first" as const } },
      storage,
    );
    expect(withTagC.candidates.length).toBe(0);
    expect(withTagC.evidence.length).toBe(0);
  });

  it("applies scope before retrieval so scoped hits are not lost by global ranking", () => {
    const docs: KnowledgeDocument[] = [];
    const sections: Section[] = [];
    const chunks: EvidenceChunk[] = [];
    for (let i = 0; i < 90; i++) {
      docs.push({
        id: `out-${i}`,
        path: `outside/doc-${i}.md`,
        title: `outside-${i}.md`,
        contentType: "markdown",
        hash: `h-out-${i}`,
        fileSize: 10,
        updatedAt: null,
        createdAt: "2025-01-01T00:00:00Z",
        lastBuiltAt: null,
        buildRunId: null,
        parseStatus: "success",
        parseErrorSummary: null,
      });
      sections.push({
        id: `s-out-${i}`,
        documentId: `out-${i}`,
        parentSectionId: null,
        ordinal: 0,
        title: "无关章节",
        level: 1,
        startLine: 1,
        endLine: 3,
        startOffset: null,
        endOffset: null,
        abstract: null,
        sectionType: "heading",
        createdAt: "2025-01-01T00:00:00Z",
      });
      chunks.push({
        id: `e-out-${i}`,
        documentId: `out-${i}`,
        sectionId: `s-out-${i}`,
        ordinal: 0,
        content: "needle",
        tokenEstimate: 3,
        startLine: 1,
        endLine: 1,
        startOffset: null,
        endOffset: null,
        contentHash: `c-out-${i}`,
        createdAt: "2025-01-01T00:00:00Z",
      });
    }
    docs.push({
      id: "d-scope",
      path: "scoped/inside.md",
      title: "inside.md",
      contentType: "markdown",
      hash: "h-scope",
      fileSize: 10,
      updatedAt: null,
      createdAt: "2025-01-01T00:00:00Z",
      lastBuiltAt: null,
      buildRunId: null,
      parseStatus: "success",
      parseErrorSummary: null,
    });
    sections.push({
      id: "s-scope",
      documentId: "d-scope",
      parentSectionId: null,
      ordinal: 0,
      title: "命中章节",
      level: 1,
      startLine: 1,
      endLine: 3,
      startOffset: null,
      endOffset: null,
      abstract: null,
      sectionType: "heading",
      createdAt: "2025-01-01T00:00:00Z",
    });
    chunks.push({
      id: "e-scope",
      documentId: "d-scope",
      sectionId: "s-scope",
      ordinal: 0,
      content: "needle in scoped document with extra words",
      tokenEstimate: 8,
      startLine: 1,
      endLine: 1,
      startOffset: null,
      endOffset: null,
      contentHash: "c-scope",
      createdAt: "2025-01-01T00:00:00Z",
    });
    storage.writeDocuments(docs);
    storage.writeSections(sections);
    storage.writeEvidenceChunks(chunks);
    storage.syncFtsIndex();

    const r = search(
      {
        query: "needle",
        scope: { paths: ["scoped/"] },
        execution: { strategy: "evidence_first" as const },
        budget: { maxCandidates: 1, maxEvidenceChunks: 1 },
      },
      storage,
    );
    expect(r.meta?.scopeApplied).toBe(true);
    expect(r.candidates).toHaveLength(1);
    expect(r.candidates[0]!.path).toBe("scoped/inside.md");
    expect(r.evidence[0]!.path).toBe("scoped/inside.md");
  });
});

describe("applyPlanHints / planHints", () => {
  it("rewrittenQuery replaces retrieval query for FTS while plan keeps original query", () => {
    const input = {
      query: "__no_such_token_xyz__",
      planHints: { rewrittenQuery: "layout" },
      execution: { strategy: "evidence_first" as const, entryLayer: "L3" as const },
    };
    const applied = applyPlanHints(input);
    expect(applied.effectiveQuery).toBe("layout");
    expect(applied.mergedInput.query).toBe("__no_such_token_xyz__");
    const n = normalizeSearchInput(applied.mergedInput, applied.effectiveQuery);
    expect(n.query).toBe("layout");

    const noRewrite = search(
      { ...input, planHints: undefined },
      storage,
    );
    const withRewrite = search(input, storage);
    expect(noRewrite.evidence.length).toBe(0);
    expect(withRewrite.evidence.some((e) => e.content.includes("layout"))).toBe(true);
    expect(withRewrite.plan?.query).toBe("__no_such_token_xyz__");
  });

  it("queryAliases boost rerank so alias-matching chunk ranks ahead", () => {
    storage.writeEvidenceChunks([
      {
        id: "e-boost-a",
        documentId: "d1",
        sectionId: "s-intro",
        ordinal: 2,
        content: "boosttoken boosttoken boosttoken alpha branch",
        tokenEstimate: 6,
        startLine: 10,
        endLine: 10,
        startOffset: null,
        endOffset: null,
        contentHash: "c-boost-a",
        createdAt: "2025-01-01T00:00:00Z",
      },
      {
        id: "e-boost-b",
        documentId: "d1",
        sectionId: "s-other",
        ordinal: 1,
        content: "boosttoken beta 无关",
        tokenEstimate: 6,
        startLine: 10,
        endLine: 10,
        startOffset: null,
        endOffset: null,
        contentHash: "c-boost-b",
        createdAt: "2025-01-01T00:00:00Z",
      },
    ]);
    storage.syncFtsIndex();

    const rBaseline = search(
      {
        query: "boosttoken",
        execution: { strategy: "evidence_first" as const, entryLayer: "L3" as const },
      },
      storage,
    );
    const rAlias = search(
      {
        query: "boosttoken",
        planHints: { queryAliases: ["无关"] },
        execution: { strategy: "evidence_first" as const, entryLayer: "L3" as const },
      },
      storage,
    );
    expect(rBaseline.evidence.length).toBeGreaterThan(0);
    expect(rBaseline.evidence[0]!.content).toContain("alpha");
    expect(rAlias.evidence.length).toBeGreaterThan(0);
    expect(rAlias.evidence[0]!.content).toContain("无关");
  });

  it("intent.questionType overrides inferQuestionType in buildRetrievalPlan", () => {
    const plan = buildRetrievalPlan({
      query: "如何安装 Node",
      planHints: { intent: { questionType: "definition" } },
    });
    expect(plan.intent.questionType).toBe("definition");
    const without = buildRetrievalPlan({ query: "如何安装 Node" });
    expect(without.intent.questionType).toBe("howto");
  });

  it("domain out_of_domain yields empty search when allowFallback is not true", () => {
    const r = search(
      {
        query: "layout",
        planHints: { domain: { decision: "out_of_domain" as const } },
        execution: { strategy: "evidence_first" as const },
      },
      storage,
    );
    expect(r.candidates).toHaveLength(0);
    expect(r.evidence).toHaveLength(0);
  });

  it("domain out_of_domain with allowFallback still runs search", () => {
    const r = search(
      {
        query: "layout",
        planHints: {
          domain: { decision: "out_of_domain" as const },
          execution: { allowFallback: true },
        },
        execution: { strategy: "evidence_first" as const },
      },
      storage,
    );
    expect(r.evidence.some((e) => e.content.includes("layout"))).toBe(true);
  });

  it("domain in_domain bypasses hardcoded out-of-domain rules", () => {
    storage.writeDocuments([
      {
        id: "d-redis",
        path: "ops/redis.md",
        title: "redis.md",
        contentType: "markdown",
        hash: "h-redis",
        fileSize: 10,
        updatedAt: null,
        createdAt: "2025-01-01T00:00:00Z",
        lastBuiltAt: null,
        buildRunId: null,
        parseStatus: "success",
        parseErrorSummary: null,
      },
    ]);
    storage.writeSections([
      {
        id: "s-redis",
        documentId: "d-redis",
        parentSectionId: null,
        ordinal: 0,
        title: "Redis",
        level: 1,
        startLine: 1,
        endLine: 3,
        startOffset: null,
        endOffset: null,
        abstract: null,
        sectionType: "heading",
        createdAt: "2025-01-01T00:00:00Z",
      },
    ]);
    storage.writeEvidenceChunks([
      {
        id: "e-redis",
        documentId: "d-redis",
        sectionId: "s-redis",
        ordinal: 0,
        content: "Redis Sentinel 高可用说明",
        tokenEstimate: 8,
        startLine: 1,
        endLine: 1,
        startOffset: null,
        endOffset: null,
        contentHash: "c-redis",
        createdAt: "2025-01-01T00:00:00Z",
      },
    ]);
    storage.syncFtsIndex();

    const q = "Redis Sentinel 高可用";
    expect(isOutOfDomainQuery(q)).toBe(true);
    expect(isOutOfDomainQuery(q, { domain: { decision: "in_domain" } })).toBe(false);

    const blocked = search(
      { query: q, execution: { strategy: "evidence_first" as const } },
      storage,
    );
    expect(blocked.candidates).toHaveLength(0);

    const allowed = search(
      {
        query: q,
        planHints: { domain: { decision: "in_domain" as const } },
        execution: { strategy: "evidence_first" as const },
      },
      storage,
    );
    expect(allowed.evidence.some((e) => e.path === "ops/redis.md")).toBe(true);
  });

  it("hints.preferredDocuments boost finalizeCandidateOrder", () => {
    storage.writeDocuments([
      {
        id: "d-pref-a",
        path: "docs/alpha.md",
        title: "alpha.md",
        contentType: "markdown",
        hash: "h-a",
        fileSize: 10,
        updatedAt: null,
        createdAt: "2025-01-01T00:00:00Z",
        lastBuiltAt: null,
        buildRunId: null,
        parseStatus: "success",
        parseErrorSummary: null,
      },
      {
        id: "d-pref-b",
        path: "docs/beta-longer-name.md",
        title: "beta-longer-name.md",
        contentType: "markdown",
        hash: "h-b",
        fileSize: 10,
        updatedAt: null,
        createdAt: "2025-01-01T00:00:00Z",
        lastBuiltAt: null,
        buildRunId: null,
        parseStatus: "success",
        parseErrorSummary: null,
      },
    ]);
    storage.writeSections([
      {
        id: "s-pref-a",
        documentId: "d-pref-a",
        parentSectionId: null,
        ordinal: 0,
        title: "章节",
        level: 1,
        startLine: 1,
        endLine: 2,
        startOffset: null,
        endOffset: null,
        abstract: null,
        sectionType: "heading",
        createdAt: "2025-01-01T00:00:00Z",
      },
      {
        id: "s-pref-b",
        documentId: "d-pref-b",
        parentSectionId: null,
        ordinal: 0,
        title: "章节",
        level: 1,
        startLine: 1,
        endLine: 2,
        startOffset: null,
        endOffset: null,
        abstract: null,
        sectionType: "heading",
        createdAt: "2025-01-01T00:00:00Z",
      },
    ]);
    storage.writeEvidenceChunks([
      {
        id: "e-pref-a",
        documentId: "d-pref-a",
        sectionId: "s-pref-a",
        ordinal: 0,
        content: "sharedkeyword alpha line",
        tokenEstimate: 6,
        startLine: 1,
        endLine: 1,
        startOffset: null,
        endOffset: null,
        contentHash: "c-pa",
        createdAt: "2025-01-01T00:00:00Z",
      },
      {
        id: "e-pref-b",
        documentId: "d-pref-b",
        sectionId: "s-pref-b",
        ordinal: 0,
        content: "sharedkeyword beta line",
        tokenEstimate: 6,
        startLine: 1,
        endLine: 1,
        startOffset: null,
        endOffset: null,
        contentHash: "c-pb",
        createdAt: "2025-01-01T00:00:00Z",
      },
    ]);
    storage.syncFtsIndex();

    const base = search(
      {
        query: "sharedkeyword",
        execution: { strategy: "evidence_first" as const, entryLayer: "L3" as const },
        budget: { maxCandidates: 2, maxEvidenceChunks: 4 },
      },
      storage,
    );
    const boosted = search(
      {
        query: "sharedkeyword",
        planHints: { hints: { preferredDocuments: ["beta-longer"] } },
        execution: { strategy: "evidence_first" as const, entryLayer: "L3" as const },
        budget: { maxCandidates: 2, maxEvidenceChunks: 4 },
      },
      storage,
    );
    expect(base.candidates.map((c) => c.path)).toContain("docs/alpha.md");
    expect(boosted.candidates[0]?.path).toBe("docs/beta-longer-name.md");
  });

  it("planHints scope merges without overriding non-empty input scope", () => {
    const r = search(
      {
        query: "layout",
        scope: { paths: ["a/"] },
        planHints: { scope: { paths: ["docs/"] } },
        execution: { strategy: "evidence_first" as const },
      },
      storage,
    );
    expect(r.meta?.scopeApplied).toBe(true);
    expect(r.evidence.every((e) => e.path.startsWith("a/"))).toBe(true);
  });

  it("planHints scope fills missing paths from hints", () => {
    const r = search(
      {
        query: "layout",
        planHints: { scope: { paths: ["a/"] } },
        execution: { strategy: "evidence_first" as const },
      },
      storage,
    );
    expect(r.meta?.scopeApplied).toBe(true);
    expect(r.evidence.some((e) => e.path === "a/b.md")).toBe(true);
  });

  it("planHints execution fields override defaults when input omits them", () => {
    const r = search(
      {
        query: "layout",
        execution: { mode: "explore" as const },
        planHints: {
          execution: { strategy: "evidence_first" as const, entryLayer: "L3" as const },
        },
      },
      storage,
    );
    expect(r.strategy).toBe("evidence_first");
    expect(r.meta?.entryLayer).toBe("L3");
  });

  it("filters.mustInclude and shouldInclude participate in scoring terms (rerank)", () => {
    storage.writeEvidenceChunks([
      {
        id: "e-filt-a",
        documentId: "d1",
        sectionId: "s-intro",
        ordinal: 3,
        content: "filtshared alpha 仓库 layout",
        tokenEstimate: 8,
        startLine: 11,
        endLine: 11,
        startOffset: null,
        endOffset: null,
        contentHash: "c-filt-a",
        createdAt: "2025-01-01T00:00:00Z",
      },
      {
        id: "e-filt-b",
        documentId: "d1",
        sectionId: "s-other",
        ordinal: 2,
        content: "filtshared filtshared filtshared beta plain",
        tokenEstimate: 8,
        startLine: 11,
        endLine: 11,
        startOffset: null,
        endOffset: null,
        contentHash: "c-filt-b",
        createdAt: "2025-01-01T00:00:00Z",
      },
    ]);
    storage.syncFtsIndex();

    const baseline = search(
      {
        query: "filtshared",
        execution: { strategy: "evidence_first" as const, entryLayer: "L3" as const },
      },
      storage,
    );
    const filtered = search(
      {
        query: "filtshared",
        planHints: {
          filters: { mustInclude: ["仓库"], shouldInclude: ["layout"] },
        },
        execution: { strategy: "evidence_first" as const, entryLayer: "L3" as const },
      },
      storage,
    );
    expect(baseline.evidence.length).toBeGreaterThan(0);
    expect(baseline.evidence[0]!.content).toContain("beta");
    expect(filtered.evidence[0]!.content).toContain("仓库");
    expect(filtered.evidence[0]!.content).toContain("layout");
  });
});

describe("normalizeSearchInput", () => {
  it("derives strategy and entryLayer from mode when not provided", () => {
    const n = normalizeSearchInput({ query: "q", execution: { mode: "map" } });
    expect(n.strategy).toBe("structure_first");
    expect(n.entryLayer).toBe("L0");

    const n2 = normalizeSearchInput({ query: "q", execution: { mode: "lookup" } });
    expect(n2.strategy).toBe("evidence_first");
    expect(n2.entryLayer).toBe("L3");
  });

  it("uses mode-specific budget defaults and lets evidence budget raise retrieval topK", () => {
    const read = normalizeSearchInput({ query: "q", execution: { mode: "read" } });
    expect(read.strategy).toBe("structure_first");
    expect(read.budget.maxCandidates).toBe(6);
    expect(read.budget.maxEvidenceChunks).toBe(12);
    expect(read.topK).toBe(6);

    const explore = normalizeSearchInput({
      query: "q",
      execution: { mode: "explore" },
    });
    expect(explore.budget.maxCandidates).toBe(12);
    expect(explore.budget.maxEvidenceChunks).toBe(24);
    expect(explore.topK).toBe(12);

    const explicitEvidence = normalizeSearchInput({
      query: "q",
      budget: { maxCandidates: 1, maxEvidenceChunks: 4 },
    });
    expect(explicitEvidence.topK).toBe(2);
  });
});

describe("searchStructureFirst", () => {
  it("loads evidence via matched section titles", () => {
    const r = searchStructureFirst("目录 模块", storage, 5);
    expect(r.candidates.length).toBeGreaterThan(0);
    expect(r.candidates[0]!.path).toBe("a/b.md");
  });
});

describe("RetrievalPlan / explain", () => {
  it("buildRetrievalPlan matches normalizeSearchInput for mode/strategy/entryLayer", () => {
    const input = {
      query: "仓库目录结构",
      execution: { mode: "map" as const },
    };
    const plan = buildRetrievalPlan(input, "cli");
    const n = normalizeSearchInput(input);
    expect(plan.intent.mode).toBe("map");
    expect(plan.execution.strategy).toBe(n.strategy);
    expect(plan.execution.entryLayer).toBe(n.entryLayer);
    expect(plan.budget).toEqual(n.budget);
    expect(plan.meta.plannedBy).toBe("cli");
    expect(plan.meta.planVersion).toMatch(/^\d+\.\d+\.\d+$/);
  });

  it("search(SearchInput) attaches plan without trace", () => {
    const r = search(
      { query: "layout 目录", execution: { mode: "lookup" } },
      storage,
    );
    expect(r.plan).toBeDefined();
    expect(r.plan?.execution.strategy).toBe("evidence_first");
    expect(r.trace).toBeUndefined();
  });

  it("explain returns plan, trace, and result with nested plan/trace", () => {
    const out = explain(
      { query: "layout 目录", execution: { mode: "read" } },
      storage,
    );
    expect(out.plan.execution.strategy).toBe("structure_first");
    expect(out.trace.totalDurationMs).toBeGreaterThanOrEqual(0);
    expect(out.trace.steps.some((s) => s.step === "plan_query")).toBe(true);
    expect(out.trace.steps.some((s) => s.step === "search_fts")).toBe(true);
    expect(out.trace.steps.some((s) => s.step === "search_structure")).toBe(true);
    expect(out.trace.steps.some((s) => s.step === "assemble_results")).toBe(true);
    for (const s of out.trace.steps) {
      expect(s.durationMs).toBeDefined();
      expect(typeof s.durationMs).toBe("number");
    }
    expect(out.result.plan).toEqual(out.plan);
    expect(out.result.trace).toEqual(out.trace);
  });
});
