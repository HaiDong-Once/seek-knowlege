// ─── Source ────────────────────────────────────────────────

export type SourceSpec =
  | { type: "local_dir"; path: string; include?: string[]; exclude?: string[] }
  | { type: "local_file"; path: string }
  | {
      type: "honghu";
      knowledgeBase: string;
      apiBaseUrl?: string;
      authToken?: string;
    }
  | {
      type: "feishu";
      spaceId: string;
      startNodeToken?: string;
      appId?: string;
      appSecret?: string;
    }
  | {
      type: "feishu_drive";
      folderToken?: string;
      appId?: string;
      appSecret?: string;
    };

export interface SourceItem {
  path: string;
  contentType: ContentType;
  fileSize: number;
  hash: string;
  updatedAt: string;
}

export type ContentType = "markdown" | "text" | "pdf";

export type SourceSkippedReason =
  | "unsupported_extension"
  | "include_filtered"
  | "exclude_filtered"
  | "hidden_path"
  | "not_a_regular_file"
  | "fetch_failed"
  | "empty_content";

export interface SkippedSourceItem {
  path: string;
  reason: SourceSkippedReason;
}

export interface SourceScanResult {
  items: SourceItem[];
  skipped: SkippedSourceItem[];
}

/** 远程数据源拉取到的条目，携带文本内容，不依赖本地磁盘 */
export interface RemoteSourceItem extends SourceItem {
  textContent: string;
  remoteId?: string;
}

export interface RemoteSourceScanResult {
  items: RemoteSourceItem[];
  skipped: SkippedSourceItem[];
}

// ─── Parser ────────────────────────────────────────────────

export interface ParsedDocument {
  path: string;
  title: string;
  contentType: ContentType;
  sections: ParsedSection[];
  rawContent: string;
}

export interface ParsedSection {
  title: string;
  level: number;
  startLine: number;
  endLine: number;
  content: string;
}

// ─── Knowledge Domain Objects ──────────────────────────────

export interface KnowledgeDocument {
  id: string;
  path: string;
  title: string;
  contentType: ContentType;
  hash: string;
  fileSize: number | null;
  updatedAt: string | null;
  createdAt: string;
  lastBuiltAt: string | null;
  buildRunId: string | null;
  parseStatus: "success" | "failed" | "skipped";
  parseErrorSummary: string | null;
}

export interface Section {
  id: string;
  documentId: string;
  parentSectionId: string | null;
  ordinal: number;
  title: string | null;
  level: number | null;
  startLine: number | null;
  endLine: number | null;
  startOffset: number | null;
  endOffset: number | null;
  abstract: string | null;
  sectionType: "heading" | "paragraph" | "page" | "section";
  createdAt: string;
}

export interface EvidenceChunk {
  id: string;
  documentId: string;
  sectionId: string | null;
  ordinal: number;
  content: string;
  tokenEstimate: number | null;
  startLine: number | null;
  endLine: number | null;
  startOffset: number | null;
  endOffset: number | null;
  contentHash: string;
  embedding?: Float32Array;
  createdAt: string;
}

export interface BuildRun {
  id: string;
  sourceSpecJson: string;
  startedAt: string;
  finishedAt: string | null;
  status: "running" | "success" | "failed";
  documentCount: number;
  sectionCount: number;
  evidenceCount: number;
  parseFailedCount: number;
  skippedCount: number;
  durationMs: number | null;
  degraded: boolean;
  errorSummary: string | null;
  createdAt: string;
}

// ─── Embedding Configuration ─────────────────────────────────

export type EmbeddingProvider = "local" | "remote";

export interface EmbeddingConfig {
  enabled: boolean;
  /** "local" 使用 @xenova/transformers，"remote" 调用在线 API（默认 "local"） */
  provider?: EmbeddingProvider;
  modelName?: string;
  dimension?: number;
}

// ─── Build Result ──────────────────────────────────────────

export interface BuildResult {
  runId: string;
  documentCount: number;
  sectionCount: number;
  evidenceCount: number;
  durationMs: number;
}

// ─── Retrieval ─────────────────────────────────────────────

export type RetrievalStrategy = "structure_first" | "evidence_first";

export type EntryLayer = "L0" | "L1" | "L3";

export type ExecutionMode = "map" | "lookup" | "read" | "explore";

/** 结构化检索输入，替代 query + SearchOptions 散装参数 */
export interface SearchInput {
  query: string;
  scope?: {
    paths?: string[];
    tags?: string[];
    docTypes?: ContentType[];
  };
  execution?: {
    mode?: ExecutionMode;
    strategy?: RetrievalStrategy;
    entryLayer?: EntryLayer;
  };
  budget?: {
    maxCandidates?: number;
    maxEvidenceChunks?: number;
  };
  /** 外部语义提示（Skill / MCP），由 Planner 合并进最终计划 */
  planHints?: PlanHints;
}

/** 最小结果元信息 */
export interface RetrievalMeta {
  strategy: RetrievalStrategy;
  entryLayer: EntryLayer;
  degraded: boolean;
  scopeApplied: boolean;
}

/** 问题类型（用于计划与可解释性） */
export type QuestionType =
  | "fact"
  | "definition"
  | "howto"
  | "comparison"
  | "open";

/** V1 检索计划：声明式对象，贯穿检索全链 */
export interface RetrievalPlan {
  query: string;
  intent: {
    mode: ExecutionMode;
    questionType?: QuestionType;
  };
  scope?: SearchInput["scope"];
  execution: {
    strategy: RetrievalStrategy;
    entryLayer: EntryLayer;
    targetLayers: EntryLayer[];
  };
  budget: NonNullable<SearchInput["budget"]>;
  meta: {
    plannedBy: "default_planner" | "skill" | "mcp" | "cli";
    planVersion: string;
  };
}

/** 域外判断：由外部 hints 或内部规则给出 */
export type DomainDecision = "in_domain" | "out_of_domain" | "uncertain";

/**
 * 计划层外部提示：不替代 FTS 细节，仅影响 query 改写、意图、域、执行与排序偏好。
 */
export interface PlanHints {
  rewrittenQuery?: string;
  queryAliases?: string[];
  intent?: {
    questionType?: QuestionType;
  };
  scope?: SearchInput["scope"];
  execution?: {
    mode?: ExecutionMode;
    strategy?: RetrievalStrategy;
    entryLayer?: EntryLayer;
    allowFallback?: boolean;
  };
  budget?: SearchInput["budget"];
  filters?: {
    mustInclude?: string[];
    shouldInclude?: string[];
    exclude?: string[];
  };
  hints?: {
    preferredDocuments?: string[];
    preferredSections?: string[];
    resultStyle?: "compact" | "balanced" | "detailed";
  };
  domain?: {
    decision?: DomainDecision;
    reason?: string;
  };
  meta?: {
    plannedBy?: RetrievalPlan["meta"]["plannedBy"];
    skillName?: string;
  };
}

/** 检索执行步骤 trace */
export interface RetrievalStep {
  step: string;
  layer?: EntryLayer;
  action: string;
  inputCount?: number;
  outputCount?: number;
  durationMs?: number;
  reason?: string;
}

/** 检索 trace */
export interface RetrievalTrace {
  steps: RetrievalStep[];
  fallbackUsed: boolean;
  totalDurationMs: number;
}

/** explain 结果 */
export interface ExplainResult {
  plan: RetrievalPlan;
  trace: RetrievalTrace;
  result: RetrievalResult;
}

export interface RetrievalResult {
  query: string;
  strategy: RetrievalStrategy;
  candidates: RetrievalCandidate[];
  evidence: RetrievalEvidence[];
  /** 可选，向后兼容 */
  meta?: RetrievalMeta;
  plan?: RetrievalPlan;
  trace?: RetrievalTrace;
}

export interface RetrievalCandidate {
  id: string;
  document: string;
  path: string;
  title: string;
  section: string | null;
  content: string;
  score: number;
  /** 检索来源：fts / structure / vector，多通道命中用 "+" 连接，如 "fts+vector" */
  source?: string;
}

export interface RetrievalEvidence {
  documentId: string;
  document: string;
  path: string;
  sectionId: string | null;
  section: string | null;
  content: string;
  startLine: number | null;
  endLine: number | null;
  /** 检索来源：fts / structure / vector，多通道命中用 "+" 连接 */
  source?: string;
}

// ─── Status ────────────────────────────────────────────────

export interface KnowledgeStatus {
  lastBuildStatus: "idle" | "running" | "success" | "failed";
  lastBuildAt: string | null;
  buildRunId: string | null;
  sourceSpecJson: string | null;
  indexVersion: string;
  degraded: boolean;
  lastErrorSummary: string | null;
  parseFailedCount: number;
  skippedCount: number;
  durationMs: number | null;
  documentCount: number;
  sectionCount: number;
  evidenceCount: number;
  // Vector embedding extension
  embeddingEnabled: boolean;
  vectorIndexAvailable: boolean;
  embeddedChunkCount: number;
}
