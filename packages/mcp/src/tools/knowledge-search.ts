import { z } from "zod";
import { basename } from "node:path";
import { search, normalizeSearchInput } from "@knowledge/core";
import type { KnowledgeStorage } from "@knowledge/core";
import type {
  ContentType,
  KnowledgeLogger,
  PlanHints,
  SearchInput,
} from "@knowledge/core";

const DEFAULT_TOP_K = 6;
const PREVIEW_CONTENT_LIMIT = 480;
const MAX_RETURN_CONTENT_CHARS = 6_000;
const MAX_CANDIDATE_CONTENT_CHARS = 2_400;
const MAX_EVIDENCE_CONTENT_CHARS = MAX_RETURN_CONTENT_CHARS - MAX_CANDIDATE_CONTENT_CHARS;
const DOC_TYPE_ALIASES = {
  markdown: "markdown",
  md: "markdown",
  text: "text",
  txt: "text",
  pdf: "pdf",
} as const satisfies Record<string, ContentType>;
const docTypeInputSchema = z.enum(["markdown", "md", "text", "txt", "pdf"]);
type KnowledgeSearchDocType = z.infer<typeof docTypeInputSchema>;

const scopeObjectSchema = z.object({
  paths: z.array(z.string()).optional(),
  tags: z.array(z.string()).optional(),
  docTypes: z.array(docTypeInputSchema).optional(),
});
const scopeSchema = scopeObjectSchema.optional();

const executionSchema = z
  .object({
    mode: z.enum(["map", "lookup", "read", "explore"]).optional(),
    strategy: z.enum(["structure_first", "evidence_first"]).optional(),
    entryLayer: z.enum(["L0", "L1", "L3"]).optional(),
  })
  .optional();

const budgetObjectSchema = z.object({
  maxCandidates: z.number().int().min(1).max(50).optional(),
  maxEvidenceChunks: z.number().int().min(1).max(100).optional(),
});
const budgetSchema = budgetObjectSchema.optional();

/** 与 Core PlanHints 对齐；由 Skill / Agent 传入，供 Planner 合并 */
const planHintsObjectSchema = z.object({
  rewrittenQuery: z.string().optional(),
  queryAliases: z.array(z.string()).optional(),
  intent: z
    .object({
      questionType: z
        .enum(["fact", "definition", "howto", "comparison", "open"])
        .optional(),
    })
    .optional(),
  domain: z
    .object({
      decision: z.enum(["in_domain", "out_of_domain", "uncertain"]).optional(),
      reason: z.string().optional(),
    })
    .optional(),
  execution: z
    .object({
      mode: z.enum(["map", "lookup", "read", "explore"]).optional(),
      strategy: z.enum(["structure_first", "evidence_first"]).optional(),
      entryLayer: z.enum(["L0", "L1", "L3"]).optional(),
      allowFallback: z.boolean().optional(),
    })
    .optional(),
  scope: scopeObjectSchema.optional(),
  budget: budgetObjectSchema.optional(),
  filters: z
    .object({
      mustInclude: z.array(z.string()).optional(),
      shouldInclude: z.array(z.string()).optional(),
      exclude: z.array(z.string()).optional(),
    })
    .optional(),
  hints: z
    .object({
      preferredDocuments: z.array(z.string()).optional(),
      preferredSections: z.array(z.string()).optional(),
      resultStyle: z.enum(["compact", "balanced", "detailed"]).optional(),
    })
    .optional(),
  meta: z
    .object({
      plannedBy: z.enum(["default_planner", "skill", "mcp", "cli"]).optional(),
      skillName: z.string().optional(),
    })
    .optional(),
});

export const KnowledgeSearchParamsSchema = z
  .object({
    query: z.string().describe("检索语句"),
    scope: scopeSchema,
    execution: executionSchema,
    budget: budgetSchema,
    verbose: z
      .boolean()
      .optional()
      .describe("是否返回未截断的完整正文；仅控制展示裁剪，非检索参数"),
    topK: z
      .number()
      .int()
      .min(1)
      .max(20)
      .optional()
      .describe("兼容字段，等价于 budget.maxCandidates；与 budget 同时存在时以 budget 为准"),
    strategy: z
      .enum(["structure_first", "evidence_first"])
      .optional()
      .describe("兼容：检索策略，建议使用 execution.strategy"),
    entryLayer: z.enum(["L0", "L1", "L3"]).optional().describe("兼容：建议使用 execution.entryLayer"),
    plan_hints: planHintsObjectSchema
      .optional()
      .describe(
        "外部计划提示（与 Core SearchInput.planHints 对齐）：改写 query、意图、域判断、执行偏好、scope/budget 补充、过滤与排序偏好等",
      ),
  })
  .refine((v) => v.query?.trim?.()?.length > 0, { message: "query 不能为空", path: ["query"] });

export type KnowledgeSearchParams = z.infer<typeof KnowledgeSearchParamsSchema>;

export interface RunKnowledgeSearchOptions {
  logger?: KnowledgeLogger;
}

const planHintsJsonSchemaProperties = {
  rewrittenQuery: {
    type: "string",
    description: "改写后的检索用语；存在时由 Planner 用于实际检索（原始 query 仍保留在计划中）",
  },
  queryAliases: {
    type: "array",
    items: { type: "string" },
    description: "额外评分词/别名，参与重排，不替代 FTS 主查询",
  },
  intent: {
    type: "object",
    description: "意图提示",
    properties: {
      questionType: {
        type: "string",
        enum: ["fact", "definition", "howto", "comparison", "open"],
        description: "问题类型，覆盖 Planner 默认推断",
      },
    },
  },
  domain: {
    type: "object",
    description: "域内/域外判断（可与内部规则组合）",
    properties: {
      decision: {
        type: "string",
        enum: ["in_domain", "out_of_domain", "uncertain"],
      },
      reason: { type: "string" },
    },
  },
  execution: {
    type: "object",
    description: "执行偏好（可补充或覆盖顶层 execution 中未设置的字段）",
    properties: {
      mode: { type: "string", enum: ["map", "lookup", "read", "explore"] },
      strategy: { type: "string", enum: ["structure_first", "evidence_first"] },
      entryLayer: { type: "string", enum: ["L0", "L1", "L3"] },
      allowFallback: { type: "boolean", description: "域外等场景下是否允许回退检索" },
    },
  },
  scope: {
    type: "object",
    description: "与顶层 scope 合并（hints 补充已有字段，不覆盖已有 paths/tags/docTypes）",
    properties: {
      paths: { type: "array", items: { type: "string" } },
      tags: { type: "array", items: { type: "string" } },
      docTypes: {
        type: "array",
        items: { type: "string", enum: ["markdown", "md", "text", "txt", "pdf"] },
      },
    },
  },
  budget: {
    type: "object",
    description: "与顶层 budget 合并（hints 补充未设置项）",
    properties: {
      maxCandidates: { type: "number" },
      maxEvidenceChunks: { type: "number" },
    },
  },
  filters: {
    type: "object",
    description: "关键词过滤偏好，参与评分加权",
    properties: {
      mustInclude: { type: "array", items: { type: "string" } },
      shouldInclude: { type: "array", items: { type: "string" } },
      exclude: { type: "array", items: { type: "string" } },
    },
  },
  hints: {
    type: "object",
    description: "结果与排序偏好",
    properties: {
      preferredDocuments: { type: "array", items: { type: "string" } },
      preferredSections: { type: "array", items: { type: "string" } },
      resultStyle: { type: "string", enum: ["compact", "balanced", "detailed"] },
    },
  },
  meta: {
    type: "object",
    description: "计划来源元数据",
    properties: {
      plannedBy: {
        type: "string",
        enum: ["default_planner", "skill", "mcp", "cli"],
      },
      skillName: { type: "string" },
    },
  },
} as const;

export const KNOWLEDGE_SEARCH_TOOL = {
  name: "knowledge_search",
  description:
    "在知识库中检索：支持 scope / execution / budget 与可选 plan_hints（外部语义提示，与 Core SearchInput.planHints 对齐）；默认返回适合 MCP 的轻量候选与证据",
  inputSchema: {
    type: "object" as const,
    properties: {
      query: { type: "string", description: "检索语句" },
      scope: {
        type: "object",
        description: "知识域范围：paths 路径前缀、tags 文档标签、docTypes 类型",
        properties: {
          paths: { type: "array", items: { type: "string" } },
          tags: { type: "array", items: { type: "string" } },
          docTypes: {
            type: "array",
            items: {
              type: "string",
              enum: ["markdown", "md", "text", "txt", "pdf"],
            },
          },
        },
      },
      execution: {
        type: "object",
        description: "执行偏好：mode、strategy、entryLayer",
        properties: {
          mode: {
            type: "string",
            enum: ["map", "lookup", "read", "explore"],
            description: "检索模式",
          },
          strategy: {
            type: "string",
            enum: ["structure_first", "evidence_first"],
            description: "检索策略",
          },
          entryLayer: {
            type: "string",
            enum: ["L0", "L1", "L3"],
            description: "首轮入口层",
          },
        },
      },
      budget: {
        type: "object",
        description: "候选与证据规模",
        properties: {
          maxCandidates: { type: "number", description: "候选条数上限" },
          maxEvidenceChunks: { type: "number", description: "证据块数上限" },
        },
      },
      verbose: {
        type: "boolean",
        description: "是否返回未截断正文；仅控制展示裁剪",
      },
      topK: {
        type: "number",
        description: "兼容：候选条数上限，建议使用 budget.maxCandidates",
      },
      strategy: {
        type: "string",
        enum: ["structure_first", "evidence_first"],
        description: "兼容：检索策略，建议使用 execution.strategy",
      },
      entryLayer: {
        type: "string",
        enum: ["L0", "L1", "L3"],
        description: "兼容：建议使用 execution.entryLayer",
      },
      plan_hints: {
        type: "object",
        description:
          "计划层外部提示（Skill/Agent）：改写 query、意图、域、执行与排序偏好等；由 Core Planner 与顶层参数合并",
        properties: planHintsJsonSchemaProperties,
      },
    },
    required: ["query"] as string[],
  },
};

function normalizeDocTypes(
  docTypes: KnowledgeSearchDocType[] | undefined,
): ContentType[] | undefined {
  if (!docTypes || docTypes.length === 0) {
    return undefined;
  }
  return [...new Set(docTypes.map((docType) => DOC_TYPE_ALIASES[docType]))];
}

function compactContent(content: string, verbose = false): { text: string; truncated: boolean } {
  if (verbose || content.length <= PREVIEW_CONTENT_LIMIT) {
    return { text: content, truncated: false };
  }
  return {
    text: `${content.slice(0, PREVIEW_CONTENT_LIMIT)}…`,
    truncated: true,
  };
}

function truncateToLimit(content: string, limit: number): { text: string; truncated: boolean } {
  if (limit <= 0) {
    return { text: "", truncated: content.length > 0 };
  }
  if (content.length <= limit) {
    return { text: content, truncated: false };
  }
  if (limit === 1) {
    return { text: "…", truncated: true };
  }
  return {
    text: `${content.slice(0, limit - 1)}…`,
    truncated: true,
  };
}

type PayloadItem = {
  content: string;
  truncated: boolean;
};

type PayloadLimitResult<T extends PayloadItem> = {
  items: T[];
  usedChars: number;
  droppedCount: number;
  payloadTrimmedCount: number;
  truncatedCount: number;
};

type SearchHit = {
  path: string;
};

function applyPayloadLimit<T extends PayloadItem>(
  items: T[],
  maxChars: number,
): PayloadLimitResult<T> {
  const limited: T[] = [];
  let remaining = maxChars;
  let usedChars = 0;
  let droppedCount = 0;
  let payloadTrimmedCount = 0;
  let truncatedCount = 0;

  for (const item of items) {
    if (remaining <= 0) {
      droppedCount += 1;
      continue;
    }

    const limitedContent = truncateToLimit(item.content, remaining);
    if (limitedContent.text.length === 0) {
      droppedCount += 1;
      continue;
    }

    const nextItem = {
      ...item,
      content: limitedContent.text,
      truncated: item.truncated || limitedContent.truncated,
    };
    limited.push(nextItem);
    remaining -= nextItem.content.length;
    usedChars += nextItem.content.length;

    if (limitedContent.truncated) {
      payloadTrimmedCount += 1;
    }
    if (nextItem.truncated) {
      truncatedCount += 1;
    }
  }

  return {
    items: limited,
    usedChars,
    droppedCount,
    payloadTrimmedCount,
    truncatedCount,
  };
}

function planHintsFromParams(ph: z.infer<typeof planHintsObjectSchema>): PlanHints {
  const out: PlanHints = {};
  if (ph.rewrittenQuery !== undefined) {
    out.rewrittenQuery = ph.rewrittenQuery;
  }
  if (ph.queryAliases !== undefined) {
    out.queryAliases = ph.queryAliases;
  }
  if (ph.intent !== undefined) {
    out.intent = ph.intent;
  }
  if (ph.domain !== undefined) {
    out.domain = ph.domain;
  }
  if (ph.execution !== undefined) {
    out.execution = ph.execution;
  }
  if (ph.budget !== undefined) {
    out.budget = { ...ph.budget };
  }
  if (ph.filters !== undefined) {
    out.filters = ph.filters;
  }
  if (ph.hints !== undefined) {
    out.hints = ph.hints;
  }
  if (ph.meta !== undefined) {
    out.meta = ph.meta;
  }
  if (ph.scope?.paths?.length || ph.scope?.tags?.length || ph.scope?.docTypes?.length) {
    out.scope = {
      paths: ph.scope.paths,
      tags: ph.scope.tags,
      docTypes: normalizeDocTypes(ph.scope.docTypes),
    };
  }
  return out;
}

/** 将 MCP knowledge_search / knowledge_explain 参数转为 Core SearchInput */
export function searchParamsToSearchInput(params: KnowledgeSearchParams): SearchInput {
  const input: SearchInput = {
    query: params.query.trim(),
  };
  if (params.budget || params.topK != null) {
    const maxCandidates =
      params.budget?.maxCandidates ?? params.topK ?? DEFAULT_TOP_K;
    const maxEvidenceChunks =
      params.budget?.maxEvidenceChunks ?? maxCandidates;
    input.budget = {
      maxCandidates,
      maxEvidenceChunks,
    };
  }
  if (
    params.scope &&
    (params.scope.paths?.length || params.scope.tags?.length || params.scope.docTypes?.length)
  ) {
    const normalizedDocTypes = normalizeDocTypes(params.scope.docTypes);
    input.scope = {
      paths: params.scope.paths,
      tags: params.scope.tags,
      docTypes: normalizedDocTypes,
    };
  }
  const strategy = params.execution?.strategy ?? (params as { strategy?: "structure_first" | "evidence_first" }).strategy;
  const entryLayer = params.execution?.entryLayer ?? (params as { entryLayer?: "L0" | "L1" | "L3" }).entryLayer;
  if (
    params.execution?.mode != null ||
    strategy != null ||
    entryLayer != null
  ) {
    input.execution = {
      mode: params.execution?.mode,
      strategy: strategy ?? undefined,
      entryLayer: entryLayer ?? undefined,
    };
  }
  if (params.plan_hints) {
    const hints = planHintsFromParams(params.plan_hints);
    if (Object.keys(hints).length > 0) {
      input.planHints = hints;
    }
  }
  return input;
}

function summarizeHitPaths(items: SearchHit[]): string[] {
  return Array.from(new Set(items.map((item) => item.path))).slice(0, 5);
}

function summarizeSearchStart(
  params: KnowledgeSearchParams,
  normalizedInput: ReturnType<typeof normalizeSearchInput>,
): Record<string, unknown> {
  return {
    query: normalizedInput.query,
    topK: normalizedInput.topK,
    strategy: normalizedInput.strategy,
    verbose: params.verbose ?? false,
    scopePathCount: normalizedInput.scope?.paths?.length ?? 0,
    scopeTagCount: normalizedInput.scope?.tags?.length ?? 0,
    scopeDocTypes: normalizedInput.scope?.docTypes ?? [],
    executionMode: normalizedInput.mode,
    executionEntryLayer: normalizedInput.entryLayer,
    budgetMaxCandidates: normalizedInput.budget.maxCandidates,
    budgetMaxEvidenceChunks: normalizedInput.budget.maxEvidenceChunks,
  };
}

/**
 * 执行 knowledge_search：优先使用结构化 SearchInput 调用 Core，返回含 Core meta 的完整结构。
 * verbose 仅用于展示裁剪，不参与检索计划。
 */
export async function runKnowledgeSearch(
  storage: KnowledgeStorage,
  params: KnowledgeSearchParams,
  options?: RunKnowledgeSearchOptions,
): Promise<{
  query: string;
  strategy: string;
  meta: {
    compact: boolean;
    requestedTopK: number;
    returnedCandidates: number;
    returnedEvidence: number;
    hasMore: boolean;
    payloadLimited: boolean;
    payload: {
      maxContentChars: number;
      candidateContentChars: number;
      evidenceContentChars: number;
      returnedContentChars: number;
      candidateItemsTruncated: number;
      evidenceItemsTruncated: number;
      candidatesDroppedByPayload: number;
      evidenceDroppedByPayload: number;
      evidenceDroppedByLimit: number;
      evidenceDroppedByDedup: number;
    };
    entryLayer?: string;
    degraded?: boolean;
    scopeApplied?: boolean;
  };
  candidates: unknown[];
  evidence: unknown[];
}> {
  const verbose = params.verbose ?? false;
  const input = searchParamsToSearchInput(params);
  const normalizedInput = normalizeSearchInput(input);
  const logger = options?.logger;
  const loggerContext = logger?.context ?? {};
  const startedAt = new Date().toISOString();
  const started = Date.now();

  logger?.logEvent("search_started", summarizeSearchStart(params, normalizedInput));

  try {
    const result = await search(input, storage);

    const rawCandidates = result.candidates.map((c) => {
      const content = compactContent(c.content, verbose);
      return {
        id: c.id,
        document: basename(c.path),
        path: c.path,
        title: c.title,
        section: c.section ?? "",
        content: content.text,
        score: c.score,
        source: c.source ?? "",
        truncated: content.truncated,
      };
    });
    const candidates = applyPayloadLimit(rawCandidates, MAX_CANDIDATE_CONTENT_CHARS);

    const evidenceLimit = normalizedInput.budget.maxEvidenceChunks ?? DEFAULT_TOP_K;
    const dedupedEvidence = result.evidence
      .filter(
        (e, index, list) =>
          list.findIndex(
            (item) => item.path === e.path && (item.section ?? "") === (e.section ?? ""),
          ) === index,
      );
    const limitedEvidence = dedupedEvidence.slice(0, evidenceLimit);
    const rawEvidence = limitedEvidence
      .map((e) => {
        const content = compactContent(e.content, verbose);
        return {
          documentId: e.documentId,
          document: basename(e.path),
          path: e.path,
          sectionId: e.sectionId,
          section: e.section ?? "",
          content: content.text,
          startLine: e.startLine,
          endLine: e.endLine,
          source: e.source ?? "",
          truncated: content.truncated,
        };
      });
    const evidence = applyPayloadLimit(rawEvidence, MAX_EVIDENCE_CONTENT_CHARS);
    const evidenceDroppedByDedup = result.evidence.length - dedupedEvidence.length;
    const evidenceDroppedByLimit = Math.max(dedupedEvidence.length - limitedEvidence.length, 0);
    const payloadLimited =
      candidates.droppedCount > 0 ||
      evidence.droppedCount > 0 ||
      candidates.payloadTrimmedCount > 0 ||
      evidence.payloadTrimmedCount > 0;
    const hasMore =
      payloadLimited ||
      evidenceDroppedByDedup > 0 ||
      evidenceDroppedByLimit > 0;

    const meta: {
      compact: boolean;
      requestedTopK: number;
      returnedCandidates: number;
      returnedEvidence: number;
      hasMore: boolean;
      payloadLimited: boolean;
      payload: {
        maxContentChars: number;
        candidateContentChars: number;
        evidenceContentChars: number;
        returnedContentChars: number;
        candidateItemsTruncated: number;
        evidenceItemsTruncated: number;
        candidatesDroppedByPayload: number;
        evidenceDroppedByPayload: number;
        evidenceDroppedByLimit: number;
        evidenceDroppedByDedup: number;
      };
      entryLayer?: string;
      degraded?: boolean;
      scopeApplied?: boolean;
    } = {
      compact: !verbose,
      requestedTopK: normalizedInput.budget.maxCandidates ?? DEFAULT_TOP_K,
      returnedCandidates: candidates.items.length,
      returnedEvidence: evidence.items.length,
      hasMore,
      payloadLimited,
      payload: {
        maxContentChars: MAX_RETURN_CONTENT_CHARS,
        candidateContentChars: candidates.usedChars,
        evidenceContentChars: evidence.usedChars,
        returnedContentChars: candidates.usedChars + evidence.usedChars,
        candidateItemsTruncated: candidates.truncatedCount,
        evidenceItemsTruncated: evidence.truncatedCount,
        candidatesDroppedByPayload: candidates.droppedCount,
        evidenceDroppedByPayload: evidence.droppedCount,
        evidenceDroppedByLimit,
        evidenceDroppedByDedup,
      },
    };
    if (result.meta) {
      meta.entryLayer = result.meta.entryLayer;
      meta.degraded = result.meta.degraded;
      meta.scopeApplied = result.meta.scopeApplied;
    }

    const durationMs = Date.now() - started;
    const finishedAt = new Date().toISOString();
    const hasResult = candidates.items.length > 0 || evidence.items.length > 0;
    const hitPaths = summarizeHitPaths([...candidates.items, ...evidence.items]);

    logger?.logEvent("search_finished", {
      query: result.query,
      strategy: result.strategy,
      candidateCount: candidates.items.length,
      evidenceCount: evidence.items.length,
      hasResult,
      hitPaths,
      durationMs,
      entryLayer: meta.entryLayer,
      scopeApplied: meta.scopeApplied,
      degraded: meta.degraded,
      returnedCandidates: meta.returnedCandidates,
      returnedEvidence: meta.returnedEvidence,
      payloadLimited: meta.payloadLimited,
    });
    if (!hasResult) {
      logger?.logEvent("search_no_result", {
        query: result.query,
        strategy: result.strategy,
        topK: meta.requestedTopK,
        durationMs,
        entryLayer: meta.entryLayer,
        scopeApplied: meta.scopeApplied,
      });
    }
    logger?.writeManifestSnapshot({
      lastSearch: {
        caller: loggerContext.caller,
        tool: loggerContext.tool,
        query: result.query,
        strategy: result.strategy,
        topK: meta.requestedTopK,
        verbose,
        startedAt,
        finishedAt,
        durationMs,
        hasResult,
        candidateCount: candidates.items.length,
        evidenceCount: evidence.items.length,
        hitPaths,
        entryLayer: meta.entryLayer,
        scopeApplied: meta.scopeApplied,
        degraded: meta.degraded,
        returnedCandidates: meta.returnedCandidates,
        returnedEvidence: meta.returnedEvidence,
        payloadLimited: meta.payloadLimited,
        scopePathCount: normalizedInput.scope?.paths?.length ?? 0,
        scopeTagCount: normalizedInput.scope?.tags?.length ?? 0,
        scopeDocTypes: normalizedInput.scope?.docTypes ?? [],
        executionMode: normalizedInput.mode,
        executionEntryLayer: normalizedInput.entryLayer,
        budgetMaxCandidates: normalizedInput.budget.maxCandidates,
        budgetMaxEvidenceChunks: normalizedInput.budget.maxEvidenceChunks,
      },
    });

    return {
      query: result.query,
      strategy: result.strategy,
      meta,
      candidates: candidates.items,
      evidence: evidence.items,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    logger?.logEvent("unexpected_error", {
      query: normalizedInput.query,
      topK: normalizedInput.topK,
      strategy: normalizedInput.strategy,
      error: message.slice(0, 500),
      durationMs: Date.now() - started,
    });
    throw error;
  }
}
