import type { KnowledgeStatus } from "../types/index.js";
import type { KnowledgeStorage } from "../storage/storage.js";

/**
 * 读取最近一次构建与索引聚合，返回当前知识库状态。
 */
export function getKnowledgeStatus(storage: KnowledgeStorage): KnowledgeStatus {
  const run = storage.getLatestBuildRun();
  const counts = storage.aggregateCounts();
  const embeddingEnabled = storage.hasEmbeddingData();
  const vectorIndexAvailable = storage.hasVectorIndex();
  const embeddedChunkCount = storage.countEmbeddedChunks();

  if (!run) {
    return {
      lastBuildStatus: "idle",
      lastBuildAt: null,
      buildRunId: null,
      sourceSpecJson: null,
      indexVersion: "none",
      degraded: false,
      lastErrorSummary: null,
      parseFailedCount: 0,
      skippedCount: 0,
      durationMs: null,
      documentCount: counts.documents,
      sectionCount: counts.sections,
      evidenceCount: counts.evidence,
      embeddingEnabled,
      vectorIndexAvailable,
      embeddedChunkCount,
    };
  }

  const lastBuildAt = run.finishedAt ?? run.startedAt;
  const lastBuildStatus: KnowledgeStatus["lastBuildStatus"] =
    run.status === "running"
      ? "running"
      : run.status === "success"
        ? "success"
        : "failed";

  return {
    lastBuildStatus,
    lastBuildAt,
    buildRunId: run.id,
    sourceSpecJson: run.sourceSpecJson,
    indexVersion: run.id,
    degraded: run.degraded || (embeddingEnabled && !vectorIndexAvailable),
    lastErrorSummary: run.errorSummary,
    parseFailedCount: run.parseFailedCount,
    skippedCount: run.skippedCount,
    durationMs: run.durationMs,
    documentCount: counts.documents,
    sectionCount: counts.sections,
    evidenceCount: counts.evidence,
    embeddingEnabled,
    vectorIndexAvailable,
    embeddedChunkCount,
  };
}
