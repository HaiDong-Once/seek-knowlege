import { randomUUID } from "node:crypto";
import { unlinkSync } from "node:fs";
import { basename } from "node:path";
import type { KnowledgeLogger } from "../logging/logger.js";
import { createEmbedder } from "../embedding/embedder.js";
import { listSourceItems } from "../source/source.js";
import { scanHonghuSource } from "../source/honghu-source.js";
import { scanFeishuSource } from "../source/feishu-source.js";
import { scanFeishuDriveSource } from "../source/feishu-drive-source.js";
import { parseDocument, parseRemoteDocument } from "../parser/parser.js";
import { KnowledgeStorage } from "../storage/storage.js";
import type {
  BuildResult,
  EmbeddingConfig,
  KnowledgeDocument,
  RemoteSourceItem,
  SourceItem,
  SourceSpec,
} from "../types/index.js";
import { compile } from "./compiler.js";
import type { CompileInput } from "./compiler.js";

export interface BuildKnowledgeOptions {
  logger?: KnowledgeLogger;
  embedding?: EmbeddingConfig;
}

type BuildStage = "scan" | "parse" | "compile" | "persist" | "index" | "embedding";

/** scan + parse 的中间结果 */
interface ScanParseResult {
  compileInputs: CompileInput[];
  failedDocuments: KnowledgeDocument[];
  parseFailedCount: number;
  skippedCount: number;
  errorParts: string[];
}

/**
 * 统一的 scan + parse 阶段：按 spec.type 分发数据源扫描，然后逐条解析。
 * 本地源走磁盘读取，远程源走内存文本。
 */
async function scanAndParse(
  spec: SourceSpec,
  runId: string,
  buildLogger?: ReturnType<KnowledgeLogger["withBuildLog"]>,
): Promise<ScanParseResult> {
  const compileInputs: CompileInput[] = [];
  const failedDocuments: KnowledgeDocument[] = [];
  let parseFailedCount = 0;
  let skippedCount = 0;
  const errorParts: string[] = [];

  // ── scan ──
  let localItems: SourceItem[] = [];
  let remoteItems: RemoteSourceItem[] = [];

  if (spec.type === "honghu") {
    const result = await scanHonghuSource(spec);
    remoteItems = result.items;
    skippedCount = result.skipped.length;
  } else if (spec.type === "feishu") {
    const result = await scanFeishuSource(spec);
    remoteItems = result.items;
    skippedCount = result.skipped.length;
  } else if (spec.type === "feishu_drive") {
    const result = await scanFeishuDriveSource(spec);
    remoteItems = result.items;
    skippedCount = result.skipped.length;
  } else {
    localItems = listSourceItems(spec);
  }

  // ── parse local items ──
  for (const item of localItems) {
    try {
      const parsed = await parseDocument(item);
      compileInputs.push({ parsed, item });
      buildLogger?.logEvent("document_parsed", {
        path: item.path,
        contentType: item.contentType,
        sectionCount: parsed.sections.length,
      });
    } catch (err) {
      parseFailedCount++;
      const msg = err instanceof Error ? err.message : String(err);
      if (errorParts.length < 10) {
        errorParts.push(`${basename(item.path)}: ${msg}`);
      }
      buildLogger?.logEvent("document_parse_failed", {
        path: item.path,
        contentType: item.contentType,
        error: msg.slice(0, 500),
      });
      failedDocuments.push(makeFailedDocument(item, runId, msg));
    }
  }

  // ── parse remote items ──
  for (const item of remoteItems) {
    try {
      const parsed = await parseRemoteDocument(item);
      compileInputs.push({ parsed, item });
      buildLogger?.logEvent("document_parsed", {
        path: item.path,
        contentType: item.contentType,
        sectionCount: parsed.sections.length,
        remote: true,
      });
    } catch (err) {
      parseFailedCount++;
      const msg = err instanceof Error ? err.message : String(err);
      if (errorParts.length < 10) {
        errorParts.push(`${basename(item.path)}: ${msg}`);
      }
      buildLogger?.logEvent("document_parse_failed", {
        path: item.path,
        contentType: item.contentType,
        error: msg.slice(0, 500),
        remote: true,
      });
      failedDocuments.push(makeFailedDocument(item, runId, msg));
    }
  }

  return { compileInputs, failedDocuments, parseFailedCount, skippedCount, errorParts };
}

/**
 * 全量构建：在临时库上构建，成功则原子替换主库，失败则保留主库并记录失败 run。
 */
export async function buildKnowledge(
  spec: SourceSpec,
  storage: KnowledgeStorage,
  options?: BuildKnowledgeOptions,
): Promise<BuildResult> {
  const logger = options?.logger;
  const useSafeRebuild =
    storage.dbPath !== ":memory:" && !storage.dbPath.startsWith("file:");
  if (!useSafeRebuild) {
    return buildInPlace(spec, storage, options);
  }

  await storage.initSchema();
  const { tempStorage, tempDbPath } = KnowledgeStorage.createTempForBuild(
    storage.dbPath,
  );

  const startedAt = new Date().toISOString();
  const started = Date.now();
  const documents: KnowledgeDocument[] = [];
  let parseFailedCount = 0;
  let skippedCount = 0;
  const errorParts: string[] = [];
  let documentCount = 0;
  let sectionCount = 0;
  let evidenceCount = 0;
  let stage: BuildStage = "scan";

  try {
    await tempStorage.initSchema();
    const runId = tempStorage.beginBuildRun(spec);
    const buildLogger = logger?.withBuildLog(runId);
    buildLogger?.logEvent("build_started", summarizeBuildSource(spec));

    stage = "scan";
    const scanResult = await scanAndParse(spec, runId, buildLogger);
    const compileInputs = scanResult.compileInputs;
    documents.push(...scanResult.failedDocuments);
    parseFailedCount = scanResult.parseFailedCount;
    skippedCount = scanResult.skippedCount;
    errorParts.push(...scanResult.errorParts);

    stage = "compile";
    const compiled = compile(compileInputs, runId);
    documents.push(...compiled.documents);

    stage = "persist";
    tempStorage.writeDocuments(documents);
    for (const { documentId, tags } of compiled.documentTags) {
      tempStorage.writeDocumentTags(documentId, tags);
    }
    tempStorage.writeSections(compiled.sections);
    tempStorage.writeEvidenceChunks(compiled.evidenceChunks);

    stage = "index";
    tempStorage.syncFtsIndex();

    // Generate embeddings if enabled
    let embeddingFailed = false;
    let embeddingFailedCount = 0;
    const embeddingConfig = options?.embedding;
    if (embeddingConfig?.enabled) {
      try {
        stage = "embedding";
        const provider = embeddingConfig.provider ?? "local";
        buildLogger?.logEvent("embedding_started", {
          chunkCount: compiled.evidenceChunks.length,
          provider,
          model: embeddingConfig.modelName ?? (provider === "remote" ? "env" : "Xenova/all-MiniLM-L6-v2"),
        });

        const embedder = await createEmbedder(embeddingConfig);
        const batchSize = embedder.batchSize;
        const allChunks = tempStorage.getEvidenceChunksByIds(
          compiled.evidenceChunks.map(c => c.id)
        );

        for (let i = 0; i < allChunks.length; i += batchSize) {
          const batch = allChunks.slice(i, i + batchSize);
          const vectors = await embedder.embed(batch.map(c => c.content));
          for (let j = 0; j < batch.length; j++) {
            try {
              tempStorage.updateChunkEmbedding(batch[j]!.id, vectors[j]!);
            } catch (e) {
              embeddingFailedCount++;
              const msg = e instanceof Error ? e.message : String(e);
              buildLogger?.logEvent("embedding_chunk_failed", {
                chunkId: batch[j]!.id,
                error: msg.slice(0, 200),
              });
            }
          }
        }

        if (tempStorage.hasVectorIndex()) {
          tempStorage.rebuildVectorIndex(embedder.dimension);
        }

        buildLogger?.logEvent("embedding_finished", {
          total: allChunks.length,
          failed: embeddingFailedCount,
        });

        if (embeddingFailedCount > 0) {
          embeddingFailed = true;
        }
      } catch (e) {
        embeddingFailed = true;
        const msg = e instanceof Error ? e.message : String(e);
        if (errorParts.length < 10) {
          errorParts.push(`embedding: ${msg}`);
        }
        buildLogger?.logEvent("embedding_failed", {
          error: msg.slice(0, 500),
        });
      }
    }

    const durationMs = Date.now() - started;
    documentCount = documents.length;
    sectionCount = compiled.sections.length;
    evidenceCount = compiled.evidenceChunks.length;
    const degraded = parseFailedCount > 0 || embeddingFailed;
    const errorSummary = degraded
      ? errorParts.join("; ") || "parse/embedding failures"
      : null;
    const finishedAt = new Date().toISOString();

    tempStorage.finishBuildRun(runId, {
      status: "success",
      documentCount,
      sectionCount,
      evidenceCount,
      parseFailedCount,
      skippedCount,
      durationMs,
      degraded,
      errorSummary,
    });
    buildLogger?.logEvent("build_finished", {
      documentCount,
      sectionCount,
      evidenceCount,
      parseFailedCount,
      skippedCount,
      durationMs,
      degraded,
    });
    buildLogger?.writeManifestSnapshot({
      lastBuild: {
        runId,
        status: "success",
        startedAt,
        finishedAt,
        sourceType: spec.type,
        sourcePath: sourcePathLabel(spec),
        documentCount,
        sectionCount,
        evidenceCount,
        parseFailedCount,
        skippedCount,
        durationMs,
        degraded,
        errorSummary,
      },
    });

    tempStorage.close();
    storage.close();
    KnowledgeStorage.swapDatabase(storage.dbPath, tempDbPath);
    storage.reopen();

    logger?.logEvent("build_swap_completed", { runId });

    return {
      runId,
      documentCount,
      sectionCount,
      evidenceCount,
      durationMs,
    };
  } catch (err) {
    tempStorage.close();
    try {
      unlinkSync(tempDbPath);
    } catch {
      /* ignore cleanup */
    }

    const durationMs = Date.now() - started;
    const degraded = parseFailedCount > 0;
    const errorMessage = err instanceof Error ? err.message : String(err);
    const errorSummary =
      errorParts.length > 0
        ? [...errorParts, errorMessage].slice(0, 10).join("; ")
        : errorMessage;
    const finishedAt = new Date().toISOString();

    await storage.initSchema();
    const failRunId = storage.beginBuildRun(spec);
    storage.finishBuildRun(failRunId, {
      status: "failed",
      documentCount,
      sectionCount,
      evidenceCount,
      parseFailedCount,
      skippedCount,
      durationMs,
      degraded,
      errorSummary,
    });
    const failLogger = logger?.withBuildLog(failRunId);
    failLogger?.logEvent("build_failed", {
      stage,
      error: errorMessage.slice(0, 500),
      documentCount,
      sectionCount,
      evidenceCount,
      parseFailedCount,
      skippedCount,
      durationMs,
      degraded,
    });
    failLogger?.writeManifestSnapshot({
      lastBuild: {
        runId: failRunId,
        status: "failed",
        startedAt,
        finishedAt,
        stage,
        sourceType: spec.type,
        sourcePath: sourcePathLabel(spec),
        documentCount,
        sectionCount,
        evidenceCount,
        parseFailedCount,
        skippedCount,
        durationMs,
        degraded,
        errorSummary,
      },
    });
    throw err;
  }
}

/** 在存储上直接构建（用于 :memory: 等无法原子交换的场景） */
async function buildInPlace(
  spec: SourceSpec,
  storage: KnowledgeStorage,
  options?: BuildKnowledgeOptions,
): Promise<BuildResult> {
  const logger = options?.logger;
  await storage.initSchema();
  storage.clearBuildData();

  const runId = storage.beginBuildRun(spec);
  const buildLogger = logger?.withBuildLog(runId);
  const startedAt = new Date().toISOString();
  const started = Date.now();
  const documents: KnowledgeDocument[] = [];
  let parseFailedCount = 0;
  let skippedCount = 0;
  const errorParts: string[] = [];
  let documentCount = 0;
  let sectionCount = 0;
  let evidenceCount = 0;
  let stage: BuildStage = "scan";

  buildLogger?.logEvent("build_started", summarizeBuildSource(spec));

  try {
    stage = "scan";
    const scanResult = await scanAndParse(spec, runId, buildLogger);
    const compileInputs = scanResult.compileInputs;
    documents.push(...scanResult.failedDocuments);
    parseFailedCount = scanResult.parseFailedCount;
    skippedCount = scanResult.skippedCount;
    errorParts.push(...scanResult.errorParts);

    stage = "compile";
    const compiled = compile(compileInputs, runId);
    documents.push(...compiled.documents);

    stage = "persist";
    storage.writeDocuments(documents);
    for (const { documentId, tags } of compiled.documentTags) {
      storage.writeDocumentTags(documentId, tags);
    }
    storage.writeSections(compiled.sections);
    storage.writeEvidenceChunks(compiled.evidenceChunks);

    stage = "index";
    storage.syncFtsIndex();

    // Generate embeddings if enabled
    let embeddingFailed = false;
    let embeddingFailedCount = 0;
    const embeddingConfig = options?.embedding;
    if (embeddingConfig?.enabled) {
      try {
        stage = "embedding";
        const provider = embeddingConfig.provider ?? "local";
        buildLogger?.logEvent("embedding_started", {
          chunkCount: compiled.evidenceChunks.length,
          provider,
          model: embeddingConfig.modelName ?? (provider === "remote" ? "env" : "Xenova/all-MiniLM-L6-v2"),
        });

        const embedder = await createEmbedder(embeddingConfig);
        const batchSize = embedder.batchSize;
        const allChunks = storage.getEvidenceChunksByIds(
          compiled.evidenceChunks.map(c => c.id)
        );

        for (let i = 0; i < allChunks.length; i += batchSize) {
          const batch = allChunks.slice(i, i + batchSize);
          const vectors = await embedder.embed(batch.map(c => c.content));
          for (let j = 0; j < batch.length; j++) {
            try {
              storage.updateChunkEmbedding(batch[j]!.id, vectors[j]!);
            } catch (e) {
              embeddingFailedCount++;
              const msg = e instanceof Error ? e.message : String(e);
              buildLogger?.logEvent("embedding_chunk_failed", {
                chunkId: batch[j]!.id,
                error: msg.slice(0, 200),
              });
            }
          }
        }

        if (storage.hasVectorIndex()) {
          storage.rebuildVectorIndex(embedder.dimension);
        }

        buildLogger?.logEvent("embedding_finished", {
          total: allChunks.length,
          failed: embeddingFailedCount,
        });

        if (embeddingFailedCount > 0) {
          embeddingFailed = true;
        }
      } catch (e) {
        embeddingFailed = true;
        const msg = e instanceof Error ? e.message : String(e);
        if (errorParts.length < 10) {
          errorParts.push(`embedding: ${msg}`);
        }
        buildLogger?.logEvent("embedding_failed", {
          error: msg.slice(0, 500),
        });
      }
    }

    const durationMs = Date.now() - started;
    documentCount = documents.length;
    sectionCount = compiled.sections.length;
    evidenceCount = compiled.evidenceChunks.length;
    const degraded = parseFailedCount > 0 || embeddingFailed;
    const errorSummary = degraded
      ? errorParts.join("; ") || "parse/embedding failures"
      : null;
    const finishedAt = new Date().toISOString();

    storage.finishBuildRun(runId, {
      status: "success",
      documentCount,
      sectionCount,
      evidenceCount,
      parseFailedCount,
      skippedCount,
      durationMs,
      degraded,
      errorSummary,
    });
    buildLogger?.logEvent("build_finished", {
      documentCount,
      sectionCount,
      evidenceCount,
      parseFailedCount,
      skippedCount,
      durationMs,
      degraded,
    });
    buildLogger?.writeManifestSnapshot({
      lastBuild: {
        runId,
        status: "success",
        startedAt,
        finishedAt,
        sourceType: spec.type,
        sourcePath: sourcePathLabel(spec),
        documentCount,
        sectionCount,
        evidenceCount,
        parseFailedCount,
        skippedCount,
        durationMs,
        degraded,
        errorSummary,
      },
    });

    return {
      runId,
      documentCount,
      sectionCount,
      evidenceCount,
      durationMs,
    };
  } catch (err) {
    const durationMs = Date.now() - started;
    const degraded = parseFailedCount > 0;
    const errorMessage = err instanceof Error ? err.message : String(err);
    const errorSummary =
      errorParts.length > 0
        ? [...errorParts, errorMessage].slice(0, 10).join("; ")
        : errorMessage;
    const finishedAt = new Date().toISOString();

    storage.finishBuildRun(runId, {
      status: "failed",
      documentCount,
      sectionCount,
      evidenceCount,
      parseFailedCount,
      skippedCount,
      durationMs,
      degraded,
      errorSummary,
    });
    buildLogger?.logEvent("build_failed", {
      stage,
      error: errorMessage.slice(0, 500),
      documentCount,
      sectionCount,
      evidenceCount,
      parseFailedCount,
      skippedCount,
      durationMs,
      degraded,
    });
    buildLogger?.writeManifestSnapshot({
      lastBuild: {
        runId,
        status: "failed",
        startedAt,
        finishedAt,
        stage,
        sourceType: spec.type,
        sourcePath: sourcePathLabel(spec),
        documentCount,
        sectionCount,
        evidenceCount,
        parseFailedCount,
        skippedCount,
        durationMs,
        degraded,
        errorSummary,
      },
    });
    throw err;
  }
}

function makeFailedDocument(
  item: import("../types/index.js").SourceItem,
  buildRunId: string,
  errorMessage: string,
): KnowledgeDocument {
  const now = new Date().toISOString();
  const summary =
    errorMessage.length > 500 ? errorMessage.slice(0, 497) + "…" : errorMessage;

  return {
    id: randomUUID(),
    path: item.path,
    title: basename(item.path),
    contentType: item.contentType,
    hash: item.hash,
    fileSize: item.fileSize,
    updatedAt: item.updatedAt,
    createdAt: now,
    lastBuiltAt: now,
    buildRunId,
    parseStatus: "failed",
    parseErrorSummary: summary,
  };
}

function summarizeBuildSource(spec: SourceSpec): Record<string, unknown> {
  switch (spec.type) {
    case "local_dir":
      return {
        sourceType: spec.type,
        sourcePath: spec.path,
        includeCount: spec.include?.length ?? 0,
        excludeCount: spec.exclude?.length ?? 0,
      };
    case "local_file":
      return {
        sourceType: spec.type,
        sourcePath: spec.path,
      };
    case "honghu":
      return {
        sourceType: spec.type,
        knowledgeBase: spec.knowledgeBase,
        apiBaseUrl: spec.apiBaseUrl ?? "https://elks.tcljd.com/elks",
      };
    case "feishu":
      return {
        sourceType: spec.type,
        spaceId: spec.spaceId,
        startNodeToken: spec.startNodeToken ?? null,
      };
    case "feishu_drive":
      return {
        sourceType: spec.type,
        folderToken: spec.folderToken ?? "root",
      };
  }
}

/** 从任意 SourceSpec 提取可用于日志/manifest 的路径标识 */
function sourcePathLabel(spec: SourceSpec): string {
  switch (spec.type) {
    case "local_dir":
    case "local_file":
      return spec.path;
    case "honghu":
      return `honghu://${spec.knowledgeBase}`;
    case "feishu":
      return `feishu://${spec.spaceId}${spec.startNodeToken ? "/" + spec.startNodeToken : ""}`;
    case "feishu_drive":
      return `feishu-drive://${spec.folderToken ?? "root"}`;
  }
}
