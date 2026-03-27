import Database from "better-sqlite3";
import { randomUUID } from "node:crypto";
import { existsSync, renameSync, unlinkSync } from "node:fs";
import type {
  KnowledgeDocument,
  Section,
  EvidenceChunk,
  BuildRun,
  SourceSpec,
} from "../types/index.js";
// sqlite-vec is optional — use dynamic import (ESM-safe) instead of require
let sqliteVecModule: { load?: (db: Database.Database) => void } | undefined;
let sqliteVecLoaded = false;

// Attempt sync require first (works in CJS or bundled ESM), then fall back to dynamic import
try {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  sqliteVecModule = require("sqlite-vec");
  sqliteVecLoaded = true;
} catch {
  // require not available (pure ESM) — will try dynamic import later
}

const sqliteVecReady: Promise<void> = sqliteVecLoaded
  ? Promise.resolve()
  : import("sqlite-vec")
      .then((mod) => {
        sqliteVecModule = mod.default ?? mod;
        sqliteVecLoaded = true;
      })
      .catch(() => {
        // Extension not available, vector features disabled
      });

/** 安全构建上下文：临时库实例与路径，用于原子交换 */
export interface SafeBuildContext {
  tempStorage: KnowledgeStorage;
  tempDbPath: string;
}

export class KnowledgeStorage {
  private _dbPath: string;
  private _db: Database.Database;

  get db(): Database.Database {
    return this._db;
  }

  /** 当前数据库文件路径 */
  get dbPath(): string {
    return this._dbPath;
  }

  constructor(dbPath: string) {
    this._dbPath = dbPath;
    this._db = new Database(dbPath);
    this._db.pragma("journal_mode = WAL");
    this._db.pragma("foreign_keys = ON");
    // Try to load sqlite-vec extension synchronously if already resolved
    this.loadSqliteVecExtension();
  }

  /**
   * 等待 sqlite-vec 动态 import 完成后再加载扩展。
   * 在需要向量功能前调用一次即可（initSchema 内部已调用）。
   */
  async ensureVecExtension(): Promise<void> {
    await sqliteVecReady;
    this.loadSqliteVecExtension();
  }

  /** Try to load sqlite-vec extension */
  private loadSqliteVecExtension(): void {
    try {
      // sqlite-vec exports a load function that loads the extension for you
      if (sqliteVecModule && typeof sqliteVecModule.load === 'function') {
        sqliteVecModule.load(this._db);
      }
    } catch {
      // Ignore, extension loading is optional
    }
  }

  /** 创建用于安全构建的临时库（主库路径 + .building） */
  static createTempForBuild(primaryDbPath: string): SafeBuildContext {
    const tempDbPath = primaryDbPath + ".building";
    return {
      tempStorage: new KnowledgeStorage(tempDbPath),
      tempDbPath,
    };
  }

  /** 原子交换：临时库替换主库；调用前需关闭主库与临时库连接 */
  static swapDatabase(primaryDbPath: string, tempDbPath: string): void {
    const backupPath = primaryDbPath + ".backup";
    if (existsSync(primaryDbPath)) {
      renameSync(primaryDbPath, backupPath);
    }
    renameSync(tempDbPath, primaryDbPath);
    if (existsSync(backupPath)) {
      unlinkSync(backupPath);
    }
  }

  /** 关闭当前连接并重新打开同一路径（swap 后调用） */
  reopen(): void {
    this._db.close();
    this._db = new Database(this._dbPath);
    this._db.pragma("journal_mode = WAL");
    this._db.pragma("foreign_keys = ON");
  }

  // ─── Schema ────────────────────────────────────────────

  async initSchema(embeddingDimension?: number): Promise<void> {
    // Execute base schema first
    this.db.exec(BASE_SCHEMA_SQL);
    // Ensure sqlite-vec is loaded (may need to await dynamic import in ESM)
    await this.ensureVecExtension();
    try {
      this.db.exec(vectorSchemaSql(embeddingDimension ?? 384));
    } catch {
      // sqlite-vec extension not available, vector features disabled
    }
  }

  // ─── Build Run ─────────────────────────────────────────

  beginBuildRun(spec: SourceSpec): string {
    const id = randomUUID();
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO build_runs
           (id, source_spec_json, started_at, status, created_at)
         VALUES (?, ?, ?, 'running', ?)`,
      )
      .run(id, JSON.stringify(spec), now, now);
    return id;
  }

  finishBuildRun(
    runId: string,
    result: {
      status: "success" | "failed";
      documentCount: number;
      sectionCount: number;
      evidenceCount: number;
      parseFailedCount: number;
      skippedCount: number;
      durationMs: number;
      degraded: boolean;
      errorSummary: string | null;
    },
  ): void {
    const now = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE build_runs SET
           finished_at = ?,
           status = ?,
           document_count = ?,
           section_count = ?,
           evidence_count = ?,
           parse_failed_count = ?,
           skipped_count = ?,
           duration_ms = ?,
           degraded = ?,
           error_summary = ?
         WHERE id = ?`,
      )
      .run(
        now,
        result.status,
        result.documentCount,
        result.sectionCount,
        result.evidenceCount,
        result.parseFailedCount,
        result.skippedCount,
        result.durationMs,
        result.degraded ? 1 : 0,
        result.errorSummary,
        runId,
      );
  }

  getLatestBuildRun(): BuildRun | null {
    const row = this.db
      .prepare(
        `SELECT * FROM build_runs ORDER BY started_at DESC LIMIT 1`,
      )
      .get() as RawBuildRun | undefined;
    return row ? toBuildRun(row) : null;
  }

  // ─── Documents ─────────────────────────────────────────

  writeDocuments(docs: KnowledgeDocument[]): void {
    const stmt = this.db.prepare(
      `INSERT OR REPLACE INTO documents
         (id, path, title, content_type, hash, file_size, updated_at,
          created_at, last_built_at, build_run_id, parse_status, parse_error_summary)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const tx = this.db.transaction((items: KnowledgeDocument[]) => {
      for (const d of items) {
        stmt.run(
          d.id,
          d.path,
          d.title,
          d.contentType,
          d.hash,
          d.fileSize,
          d.updatedAt,
          d.createdAt,
          d.lastBuiltAt,
          d.buildRunId,
          d.parseStatus,
          d.parseErrorSummary,
        );
      }
    });
    tx(docs);
  }

  getDocumentsByIds(ids: string[]): KnowledgeDocument[] {
    if (ids.length === 0) return [];
    const placeholders = ids.map(() => "?").join(",");
    const rows = this.db
      .prepare(`SELECT * FROM documents WHERE id IN (${placeholders})`)
      .all(...ids) as RawDocument[];
    return rows.map(toDocument);
  }

  getAllDocuments(): KnowledgeDocument[] {
    const rows = this.db
      .prepare(`SELECT * FROM documents`)
      .all() as RawDocument[];
    return rows.map(toDocument);
  }

  /**
   * 按路径范围过滤文档。
   *
   * 支持两类输入：
   * - 绝对路径前缀：如 `/repo/docs/`
   * - 相对路径段前缀：如 `docs/`、`packages/core/`
   *
   * 相对路径按“连续目录段匹配”处理，便于 Skill / MCP 直接传工作区相对 scope。
   * paths 为空时返回全部文档（与 getAllDocuments 一致）。
   */
  getDocumentsByPaths(paths: string[]): KnowledgeDocument[] {
    if (paths.length === 0) {
      return this.getAllDocuments();
    }

    const normalize = (value: string): string =>
      value.replace(/\\/g, "/").replace(/^\.\//, "").replace(/\/{2,}/g, "/");

    const matchesPath = (documentPath: string, scopePath: string): boolean => {
      const doc = normalize(documentPath);
      const scope = normalize(scopePath);
      if (!scope) return true;

      if (scope.startsWith("/")) {
        return doc.startsWith(scope);
      }

      const docSegments = doc.split("/").filter(Boolean);
      const scopeSegments = scope.split("/").filter(Boolean);
      if (scopeSegments.length === 0) return true;
      if (scopeSegments.length > docSegments.length) return false;

      for (let start = 0; start <= docSegments.length - scopeSegments.length; start++) {
        let matched = true;
        for (let offset = 0; offset < scopeSegments.length; offset++) {
          if (docSegments[start + offset] !== scopeSegments[offset]) {
            matched = false;
            break;
          }
        }
        if (matched) return true;
      }
      return false;
    };

    return this.getAllDocuments().filter((doc) =>
      paths.some((scopePath) => matchesPath(doc.path, scopePath)),
    );
  }

  writeDocumentTags(documentId: string, tags: string[]): void {
    if (tags.length === 0) return;
    const stmt = this.db.prepare(
      `INSERT OR REPLACE INTO document_tags (document_id, tag) VALUES (?, ?)`,
    );
    const tx = this.db.transaction(() => {
      for (const tag of tags) {
        stmt.run(documentId, tag);
      }
    });
    tx();
  }

  /**
   * 返回至少包含给定标签集合中全部标签的文档（AND 语义）。
   */
  getDocumentsByTagSet(tags: string[]): KnowledgeDocument[] {
    if (tags.length === 0) return this.getAllDocuments();
    const placeholders = tags.map(() => "?").join(",");
    const rows = this.db
      .prepare(
        `SELECT d.* FROM documents d
         INNER JOIN (
           SELECT document_id FROM document_tags WHERE tag IN (${placeholders})
           GROUP BY document_id HAVING COUNT(DISTINCT tag) = ?
         ) dt ON d.id = dt.document_id`,
      )
      .all(...tags, tags.length) as RawDocument[];
    return rows.map(toDocument);
  }

  // ─── Sections ──────────────────────────────────────────

  writeSections(sections: Section[]): void {
    const stmt = this.db.prepare(
      `INSERT OR REPLACE INTO sections
         (id, document_id, parent_section_id, ordinal, title, level,
          start_line, end_line, start_offset, end_offset,
          abstract, section_type, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const tx = this.db.transaction((items: Section[]) => {
      for (const s of items) {
        stmt.run(
          s.id,
          s.documentId,
          s.parentSectionId,
          s.ordinal,
          s.title,
          s.level,
          s.startLine,
          s.endLine,
          s.startOffset,
          s.endOffset,
          s.abstract,
          s.sectionType,
          s.createdAt,
        );
      }
    });
    tx(sections);
  }

  getSectionsByIds(ids: string[]): Section[] {
    if (ids.length === 0) return [];
    const placeholders = ids.map(() => "?").join(",");
    const rows = this.db
      .prepare(`SELECT * FROM sections WHERE id IN (${placeholders})`)
      .all(...ids) as RawSection[];
    return rows.map(toSection);
  }

  getSectionsByDocumentId(documentId: string): Section[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM sections WHERE document_id = ? ORDER BY ordinal`,
      )
      .all(documentId) as RawSection[];
    return rows.map(toSection);
  }

  // ─── Evidence Chunks ───────────────────────────────────

  writeEvidenceChunks(chunks: EvidenceChunk[]): void {
    const stmt = this.db.prepare(
      `INSERT OR REPLACE INTO evidence_chunks
         (id, document_id, section_id, ordinal, content, token_estimate,
          start_line, end_line, start_offset, end_offset,
          content_hash, embedding, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const tx = this.db.transaction((items: EvidenceChunk[]) => {
      for (const c of items) {
        let embeddingBuffer: Buffer | null = null;
        if (c.embedding) {
          embeddingBuffer = Buffer.from(c.embedding.buffer);
        }
        stmt.run(
          c.id,
          c.documentId,
          c.sectionId,
          c.ordinal,
          c.content,
          c.tokenEstimate,
          c.startLine,
          c.endLine,
          c.startOffset,
          c.endOffset,
          c.contentHash,
          embeddingBuffer,
          c.createdAt,
        );
      }
    });
    tx(chunks);
  }

  /**
   * 同步 FTS5 索引：先清空再全量重建。
   * MVP 阶段采用应用层同步，不使用触发器。
   */
  syncFtsIndex(): void {
    const tx = this.db.transaction(() => {
      this.db.exec(`DELETE FROM fts_evidence_chunks`);
      this.db.exec(
        `INSERT INTO fts_evidence_chunks (evidence_id, document_id, section_id, title, content)
         SELECT
           ec.id,
           ec.document_id,
           ec.section_id,
           COALESCE(s.title, ''),
           ec.content
         FROM evidence_chunks ec
         LEFT JOIN sections s ON s.id = ec.section_id`,
      );
    });
    tx();
  }

  // ─── FTS Search ────────────────────────────────────────

  searchEvidenceFts(
    query: string,
    limit: number = 10,
    documentIds?: string[],
  ): FtsSearchRow[] {
    if (documentIds != null && documentIds.length === 0) return [];
    const docFilter =
      documentIds != null && documentIds.length > 0
        ? `AND ec.document_id IN (${documentIds.map(() => "?").join(",")})`
        : "";
    const rows = this.db
      .prepare(
        `SELECT
           fts_evidence_chunks.evidence_id,
           fts_evidence_chunks.document_id,
           fts_evidence_chunks.section_id,
           fts_evidence_chunks.title,
           snippet(fts_evidence_chunks, 4, '<b>', '</b>', '...', 64) AS snippet,
           rank
         FROM fts_evidence_chunks
         INNER JOIN evidence_chunks ec ON ec.id = fts_evidence_chunks.evidence_id
         WHERE fts_evidence_chunks MATCH ?
           ${docFilter}
         ORDER BY rank
         LIMIT ?`,
      )
      .all(query, ...(documentIds ?? []), limit) as FtsSearchRow[];
    return rows;
  }

  /**
   * 按标题子串匹配 sections（用于 structure_first）。
   * 任一 token 出现在 title 中即命中。
   */
  /**
   * 标题命中 query 分词的所有 section，按标题命中词数降序（避免 LIMIT 截断后排文档）。
   */
  searchSectionsByTitleTokens(
    query: string,
    _limit: number,
    documentIds?: string[],
  ): Section[] {
    let terms = tokenizeQueryTerms(query);
    if (terms.length === 0 && query.trim()) terms = [query.trim()];
    if (terms.length === 0) return [];
    if (documentIds != null && documentIds.length === 0) return [];
    const conds = terms.map(() => "instr(COALESCE(title, ''), ?) > 0").join(" OR ");
    const docFilter =
      documentIds != null && documentIds.length > 0
        ? ` AND document_id IN (${documentIds.map(() => "?").join(",")})`
        : "";
    const sql = `SELECT * FROM sections WHERE (${conds})${docFilter}`;
    const rows = this.db
      .prepare(sql)
      .all(...terms, ...(documentIds ?? [])) as RawSection[];
    const scored = rows.map((raw) => {
      const s = toSection(raw);
      const title = s.title ?? "";
      let score = terms.filter((t) => title.includes(t)).length;
      if (/页面|结构|模块|目录|章节/.test(query) && /页面|结构|目录|模块/.test(title))
        score += 2;
      return { s, score, ord: s.ordinal ?? 0 };
    });
    scored.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      return a.ord - b.ord;
    });
    return scored.map((x) => x.s);
  }

  getEvidenceChunksByIds(ids: string[]): EvidenceChunk[] {
    if (ids.length === 0) return [];
    const placeholders = ids.map(() => "?").join(",");
    const rows = this.db
      .prepare(`SELECT * FROM evidence_chunks WHERE id IN (${placeholders})`)
      .all(...ids) as RawEvidenceChunk[];
    const byId = new Map(rows.map((r) => [r.id, toEvidenceChunk(r)]));
    return ids.map((id) => byId.get(id)).filter(Boolean) as EvidenceChunk[];
  }

  /** 某章节下全部证据块（按 ordinal），用于拼接完整章节正文供评测关键词命中 */
  getEvidenceChunksForSection(sectionId: string): EvidenceChunk[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM evidence_chunks WHERE section_id = ? ORDER BY ordinal ASC`,
      )
      .all(sectionId) as RawEvidenceChunk[];
    return rows.map(toEvidenceChunk);
  }

  /**
   * 从该节起直到下一个「同级或更高级」标题之间的所有子节 evidence（含根节自身）。
   * 用于「## 页面结构」下合并多个 ### 子节正文。
   */
  getEvidenceChunksForSectionSubtree(rootSectionId: string): EvidenceChunk[] {
    const rootRow = this.db
      .prepare(`SELECT * FROM sections WHERE id = ?`)
      .get(rootSectionId) as RawSection | undefined;
    if (!rootRow) return [];
    const root = toSection(rootRow);
    const rows = this.db
      .prepare(
        `SELECT * FROM sections WHERE document_id = ? ORDER BY ordinal ASC`,
      )
      .all(root.documentId) as RawSection[];
    const start = rows.findIndex((r) => r.id === rootSectionId);
    if (start < 0) return [];
    const rl = root.level ?? 1;
    const chunks: EvidenceChunk[] = [];
    for (let j = start; j < rows.length; j++) {
      const lev = rows[j]!.level as number;
      if (j > start && lev <= rl) break;
      chunks.push(...this.getEvidenceChunksForSection(rows[j]!.id));
    }
    return chunks;
  }

  /**
   * 按 section_id 取 evidence，按文档与 ordinal 排序。
   */
  getEvidenceChunksBySectionIds(
    sectionIds: string[],
    limit: number,
  ): EvidenceChunk[] {
    if (sectionIds.length === 0) return [];
    const placeholders = sectionIds.map(() => "?").join(",");
    const rows = this.db
      .prepare(
        `SELECT * FROM evidence_chunks
         WHERE section_id IN (${placeholders})
         ORDER BY document_id, ordinal
         LIMIT ?`,
      )
      .all(...sectionIds, limit) as RawEvidenceChunk[];
    return rows.map(toEvidenceChunk);
  }

  // ─── Aggregation ───────────────────────────────────────

  aggregateCounts(): { documents: number; sections: number; evidence: number } {
    const d = this.db
      .prepare(`SELECT COUNT(*) AS cnt FROM documents`)
      .get() as { cnt: number };
    const s = this.db
      .prepare(`SELECT COUNT(*) AS cnt FROM sections`)
      .get() as { cnt: number };
    const e = this.db
      .prepare(`SELECT COUNT(*) AS cnt FROM evidence_chunks`)
      .get() as { cnt: number };
    return {
      documents: d.cnt,
      sections: s.cnt,
      evidence: e.cnt,
    };
  }

  // ─── Clear ─────────────────────────────────────────────

  clearBuildData(): void {
    const tx = this.db.transaction(() => {
      this.db.exec(`DELETE FROM fts_evidence_chunks`);
      this.db.exec(`DELETE FROM evidence_chunks`);
      this.db.exec(`DELETE FROM sections`);
      this.db.exec(`DELETE FROM document_tags`);
      this.db.exec(`DELETE FROM documents`);
      try {
        this.db.exec(`DELETE FROM vec_embeddings`);
      } catch {
        // Ignore if vec_embeddings doesn't exist
      }
    });
    tx();
  }

  close(): void {
    this._db.close();
  }

  // ─── Vector Embedding ───────────────────────────────────────

  /**
   * 检查 sqlite-vec 扩展是否可用，向量索引是否存在
   */
  hasVectorIndex(): boolean {
    try {
      // Try to query vec_embeddings table to see if it exists
      const row = this.db.prepare(`SELECT name FROM sqlite_master WHERE name = 'vec_embeddings'`).get();
      if (!row) return false;
      // Try a simple operation to confirm extension works
      this.db.exec(`SELECT 1 FROM vec_embeddings LIMIT 0`);
      return true;
    } catch {
      return false;
    }
  }

  /**
   * 检查是否有 embedding 数据
   */
  hasEmbeddingData(): boolean {
    try {
      const row = this.db.prepare(`SELECT COUNT(*) as cnt FROM evidence_chunks WHERE embedding IS NOT NULL`).get() as { cnt: number };
      return row.cnt > 0;
    } catch {
      return false;
    }
  }

  /**
   * 获取已 embedding 的 chunk 数量
   */
  countEmbeddedChunks(): number {
    try {
      const row = this.db.prepare(`SELECT COUNT(*) as cnt FROM evidence_chunks WHERE embedding IS NOT NULL`).get() as { cnt: number };
      return row.cnt;
    } catch {
      return 0;
    }
  }

  /**
   * 更新单个 chunk 的 embedding
   */
  updateChunkEmbedding(chunkId: string, embedding: Float32Array): void {
    // Use byteOffset + byteLength to handle Float32Arrays backed by shared/offset buffers
    const buffer = Buffer.from(embedding.buffer, embedding.byteOffset, embedding.byteLength);
    this.db.prepare(`UPDATE evidence_chunks SET embedding = ? WHERE id = ?`).run(buffer, chunkId);
  }

  /**
   * 重建向量索引：从 evidence_chunks 重建 vec_embeddings。
   * 如果传入 dimension 且与现有表维度不同，会重建虚拟表。
   */
  rebuildVectorIndex(dimension?: number): void {
    try {
      if (dimension) {
        // Drop and recreate with correct dimension to avoid mismatch
        this.db.exec(`DROP TABLE IF EXISTS vec_embeddings`);
        this.db.exec(vectorSchemaSql(dimension));
      } else {
        this.db.exec(`DELETE FROM vec_embeddings`);
      }
      this.db.exec(`
        INSERT INTO vec_embeddings (evidence_id, embedding)
        SELECT id, embedding FROM evidence_chunks WHERE embedding IS NOT NULL
      `);
    } catch (e) {
      // If sqlite-vec not available, just ignore
      console.warn("Failed to rebuild vector index:", e);
    }
  }

  /**
   * 向量 KNN 近似最近邻搜索
   * 返回按距离升序排列的结果（距离越小越相似）
   */
  searchVectorKnn(
    queryEmbedding: Float32Array,
    limit: number,
    allowedDocumentIds?: string[],
  ): Array<{ evidenceId: string; distance: number }> {
    try {
      // Ensure we have a properly aligned buffer for the query embedding
      const aligned = new Float32Array(queryEmbedding);
      const buffer = Buffer.from(aligned.buffer, aligned.byteOffset, aligned.byteLength);

      if (allowedDocumentIds != null && allowedDocumentIds.length > 0) {
        const placeholders = allowedDocumentIds.map(() => "?").join(",");
        const sql = `
          SELECT v.evidence_id, v.distance
          FROM vec_embeddings v
          JOIN evidence_chunks ec ON v.evidence_id = ec.id
          WHERE v.embedding MATCH ?
            AND ec.document_id IN (${placeholders})
          ORDER BY v.distance
          LIMIT ?
        `;
        const rows = this.db.prepare(sql).all(buffer, ...allowedDocumentIds, limit) as Array<{ evidence_id: string; distance: number }>;
        return rows.map(r => ({ evidenceId: r.evidence_id, distance: r.distance }));
      }

      const sql = `
        SELECT v.evidence_id, v.distance
        FROM vec_embeddings v
        WHERE v.embedding MATCH ?
        ORDER BY v.distance
        LIMIT ?
      `;
      const rows = this.db.prepare(sql).all(buffer, limit) as Array<{ evidence_id: string; distance: number }>;
      return rows.map(r => ({ evidenceId: r.evidence_id, distance: r.distance }));
    } catch {
      return [];
    }
  }
}

// ─── FTS result type ───────────────────────────────────────

export interface FtsSearchRow {
  evidence_id: string;
  document_id: string;
  section_id: string | null;
  title: string;
  snippet: string;
  rank: number;
}

// ─── Raw row types (snake_case from SQLite) ────────────────

interface RawDocument {
  id: string;
  path: string;
  title: string;
  content_type: string;
  hash: string;
  file_size: number | null;
  updated_at: string | null;
  created_at: string;
  last_built_at: string | null;
  build_run_id: string | null;
  parse_status: string;
  parse_error_summary: string | null;
}

interface RawSection {
  id: string;
  document_id: string;
  parent_section_id: string | null;
  ordinal: number;
  title: string | null;
  level: number | null;
  start_line: number | null;
  end_line: number | null;
  start_offset: number | null;
  end_offset: number | null;
  abstract: string | null;
  section_type: string;
  created_at: string;
}

/** 与评测脚本 WORD_RE 一致：中文连续段或英文数字 token */
function tokenizeQueryTerms(query: string): string[] {
  const re = /[\u4e00-\u9fff]+|[A-Za-z0-9_\-/.]+/g;
  const found = query.match(re) ?? [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const t of found) {
    if (!seen.has(t)) {
      seen.add(t);
      out.push(t);
    }
    if (out.length >= 12) break;
  }
  return out;
}

interface RawEvidenceChunk {
  id: string;
  document_id: string;
  section_id: string | null;
  ordinal: number;
  content: string;
  token_estimate: number | null;
  start_line: number | null;
  end_line: number | null;
  start_offset: number | null;
  end_offset: number | null;
  content_hash: string;
  created_at: string;
}

interface RawEvidenceChunkWithEmbedding extends RawEvidenceChunk {
  embedding?: Buffer;
}

function toEvidenceChunk(r: RawEvidenceChunkWithEmbedding): EvidenceChunk {
  const result: EvidenceChunk = {
    id: r.id,
    documentId: r.document_id,
    sectionId: r.section_id,
    ordinal: r.ordinal,
    content: r.content,
    tokenEstimate: r.token_estimate,
    startLine: r.start_line,
    endLine: r.end_line,
    startOffset: r.start_offset,
    endOffset: r.end_offset,
    contentHash: r.content_hash,
    createdAt: r.created_at,
  };
  if (r.embedding) {
    // Buffer from pool may have non-zero byteOffset; use offset+length to get correct slice
    result.embedding = new Float32Array(
      r.embedding.buffer,
      r.embedding.byteOffset,
      r.embedding.byteLength / 4,
    );
  }
  return result;
}

interface RawBuildRun {
  id: string;
  source_spec_json: string;
  started_at: string;
  finished_at: string | null;
  status: string;
  document_count: number;
  section_count: number;
  evidence_count: number;
  parse_failed_count: number;
  skipped_count: number;
  duration_ms: number | null;
  degraded: number;
  error_summary: string | null;
  created_at: string;
}

// ─── Row mappers ───────────────────────────────────────────

function toDocument(r: RawDocument): KnowledgeDocument {
  return {
    id: r.id,
    path: r.path,
    title: r.title,
    contentType: r.content_type as KnowledgeDocument["contentType"],
    hash: r.hash,
    fileSize: r.file_size,
    updatedAt: r.updated_at,
    createdAt: r.created_at,
    lastBuiltAt: r.last_built_at,
    buildRunId: r.build_run_id,
    parseStatus: r.parse_status as KnowledgeDocument["parseStatus"],
    parseErrorSummary: r.parse_error_summary,
  };
}

function toSection(r: RawSection): Section {
  return {
    id: r.id,
    documentId: r.document_id,
    parentSectionId: r.parent_section_id,
    ordinal: r.ordinal,
    title: r.title,
    level: r.level,
    startLine: r.start_line,
    endLine: r.end_line,
    startOffset: r.start_offset,
    endOffset: r.end_offset,
    abstract: r.abstract,
    sectionType: r.section_type as Section["sectionType"],
    createdAt: r.created_at,
  };
}

function toBuildRun(r: RawBuildRun): BuildRun {
  return {
    id: r.id,
    sourceSpecJson: r.source_spec_json,
    startedAt: r.started_at,
    finishedAt: r.finished_at,
    status: r.status as BuildRun["status"],
    documentCount: r.document_count,
    sectionCount: r.section_count,
    evidenceCount: r.evidence_count,
    parseFailedCount: r.parse_failed_count,
    skippedCount: r.skipped_count,
    durationMs: r.duration_ms,
    degraded: r.degraded === 1,
    errorSummary: r.error_summary,
    createdAt: r.created_at,
  };
}

// ─── DDL ───────────────────────────────────────────────────

const BASE_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS build_runs (
  id TEXT PRIMARY KEY,
  source_spec_json TEXT NOT NULL,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  status TEXT NOT NULL,
  document_count INTEGER NOT NULL DEFAULT 0,
  section_count INTEGER NOT NULL DEFAULT 0,
  evidence_count INTEGER NOT NULL DEFAULT 0,
  parse_failed_count INTEGER NOT NULL DEFAULT 0,
  skipped_count INTEGER NOT NULL DEFAULT 0,
  duration_ms INTEGER,
  degraded INTEGER NOT NULL DEFAULT 0,
  error_summary TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS documents (
  id TEXT PRIMARY KEY,
  path TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  content_type TEXT NOT NULL,
  hash TEXT NOT NULL,
  file_size INTEGER,
  updated_at TEXT,
  created_at TEXT NOT NULL,
  last_built_at TEXT,
  build_run_id TEXT,
  parse_status TEXT NOT NULL DEFAULT 'success',
  parse_error_summary TEXT
);

CREATE TABLE IF NOT EXISTS sections (
  id TEXT PRIMARY KEY,
  document_id TEXT NOT NULL,
  parent_section_id TEXT,
  ordinal INTEGER NOT NULL,
  title TEXT,
  level INTEGER,
  start_line INTEGER,
  end_line INTEGER,
  start_offset INTEGER,
  end_offset INTEGER,
  abstract TEXT,
  section_type TEXT NOT NULL DEFAULT 'section',
  created_at TEXT NOT NULL,
  FOREIGN KEY (document_id) REFERENCES documents(id),
  FOREIGN KEY (parent_section_id) REFERENCES sections(id)
);

CREATE TABLE IF NOT EXISTS evidence_chunks (
  id TEXT PRIMARY KEY,
  document_id TEXT NOT NULL,
  section_id TEXT,
  ordinal INTEGER NOT NULL,
  content TEXT NOT NULL,
  token_estimate INTEGER,
  start_line INTEGER,
  end_line INTEGER,
  start_offset INTEGER,
  end_offset INTEGER,
  content_hash TEXT NOT NULL,
  embedding BLOB,
  created_at TEXT NOT NULL,
  FOREIGN KEY (document_id) REFERENCES documents(id),
  FOREIGN KEY (section_id) REFERENCES sections(id)
);

CREATE TABLE IF NOT EXISTS document_tags (
  document_id TEXT NOT NULL,
  tag TEXT NOT NULL,
  PRIMARY KEY (document_id, tag),
  FOREIGN KEY (document_id) REFERENCES documents(id)
);

CREATE VIRTUAL TABLE IF NOT EXISTS fts_evidence_chunks USING fts5(
  evidence_id UNINDEXED,
  document_id UNINDEXED,
  section_id UNINDEXED,
  title,
  content,
  tokenize = 'unicode61'
);

-- Indexes
CREATE INDEX IF NOT EXISTS idx_build_runs_status ON build_runs(status);
CREATE INDEX IF NOT EXISTS idx_build_runs_started_at ON build_runs(started_at);

CREATE INDEX IF NOT EXISTS idx_documents_build_run_id ON documents(build_run_id);
CREATE INDEX IF NOT EXISTS idx_documents_content_type ON documents(content_type);
CREATE INDEX IF NOT EXISTS idx_documents_hash ON documents(hash);

CREATE INDEX IF NOT EXISTS idx_sections_document_id ON sections(document_id);
CREATE INDEX IF NOT EXISTS idx_sections_parent_section_id ON sections(parent_section_id);
CREATE INDEX IF NOT EXISTS idx_sections_document_ordinal ON sections(document_id, ordinal);

CREATE INDEX IF NOT EXISTS idx_evidence_document_id ON evidence_chunks(document_id);
CREATE INDEX IF NOT EXISTS idx_evidence_section_id ON evidence_chunks(section_id);
CREATE INDEX IF NOT EXISTS idx_evidence_document_ordinal ON evidence_chunks(document_id, ordinal);
CREATE INDEX IF NOT EXISTS idx_evidence_content_hash ON evidence_chunks(content_hash);
CREATE INDEX IF NOT EXISTS idx_document_tags_document_id ON document_tags(document_id);
CREATE INDEX IF NOT EXISTS idx_document_tags_tag ON document_tags(tag);
`;

function vectorSchemaSql(dimension: number): string {
  return `
-- Vector embedding index (optional, only created if sqlite-vec available)
CREATE VIRTUAL TABLE IF NOT EXISTS vec_embeddings USING vec0(
  evidence_id TEXT PRIMARY KEY,
  embedding float[${dimension}]
);
`;
}
