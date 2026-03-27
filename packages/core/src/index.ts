export * from "./types/index.js";
export {
  KnowledgeStorage,
  type SafeBuildContext,
} from "./storage/storage.js";
export { listSourceItems, scanSourceItems, matchGlob } from "./source/source.js";
export { scanHonghuSource } from "./source/honghu-source.js";
export { scanFeishuSource } from "./source/feishu-source.js";
export { scanFeishuDriveSource } from "./source/feishu-drive-source.js";
export { parseDocument, parseRemoteDocument } from "./parser/parser.js";
export { parseMarkdown, parseMarkdownFromText } from "./parser/markdown-parser.js";
export { parseText, parseTextFromText } from "./parser/text-parser.js";
export { parsePdf } from "./parser/pdf-parser.js";
export {
  compile,
  ensureSections,
  splitSectionIntoChunks,
  type CompiledDocumentSet,
  type CompileInput,
} from "./compiler/compiler.js";
export { buildKnowledge } from "./compiler/build.js";
export { createEmbedder, type Embedder } from "./embedding/embedder.js";
export { LocalEmbedder } from "./embedding/local-embedder.js";
export { RemoteEmbedder } from "./embedding/remote-embedder.js";
export {
  search,
  explain,
  buildRetrievalPlan,
  applyPlanHints,
  planQuery,
  buildFtsMatchQuery,
  searchEvidenceFirst,
  searchStructureFirst,
  normalizeSearchInput,
  filterByScope,
  applyBudget,
  RETRIEVAL_PLAN_VERSION,
  type SearchOptions,
  type SearchWithTraceExtras,
} from "./retrieval/retrieval.js";
export { getKnowledgeStatus } from "./status/status.js";
export { createLogger, type KnowledgeLogger } from "./logging/logger.js";
