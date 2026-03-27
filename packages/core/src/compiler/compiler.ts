import { createHash, randomUUID } from "node:crypto";
import { basename } from "node:path";
import type {
  EvidenceChunk,
  KnowledgeDocument,
  ParsedDocument,
  ParsedSection,
  Section,
  SourceItem,
} from "../types/index.js";

const SECTION_ABSTRACT_MAX = 220;
const DOC_SUMMARY_LINES = 8;
const CHUNK_MIN = 300;
const CHUNK_MAX = 1200;

export interface CompileInput {
  parsed: ParsedDocument;
  item: SourceItem;
}

export interface CompiledDocumentSet {
  documents: KnowledgeDocument[];
  sections: Section[];
  evidenceChunks: EvidenceChunk[];
  /** 路径派生的文档标签，用于 scope.tags 过滤；同一路径重复构建结果一致 */
  documentTags: { documentId: string; tags: string[] }[];
}

/**
 * 从文档路径派生稳定标签：目录段 + 文件名（无扩展名）。
 * 例如 "docs/design/foo.md" -> ["docs", "design", "foo"]。
 */
export function deriveTagsFromPath(path: string): string[] {
  const normalized = path.replace(/\\/g, "/").replace(/\/+/g, "/").replace(/^\//, "");
  const parts = normalized.split("/").filter(Boolean);
  if (parts.length === 0) return [];
  const dirSegments = parts.slice(0, -1);
  const last = parts[parts.length - 1]!;
  const stem = last.includes(".") ? last.replace(/\.[^.]+$/, "") : last;
  const tags = [...dirSegments];
  if (stem && !tags.includes(stem)) tags.push(stem);
  return [...new Set(tags)];
}

/**
 * L0/L1/L3：从已解析文档生成 documents / sections / evidence_chunks 行数据。
 */
export function compile(
  inputs: CompileInput[],
  buildRunId: string,
): CompiledDocumentSet {
  const documents: KnowledgeDocument[] = [];
  const sections: Section[] = [];
  const evidenceChunks: EvidenceChunk[] = [];
  const documentTags: { documentId: string; tags: string[] }[] = [];

  const now = new Date().toISOString();

  for (const { parsed, item } of inputs) {
    const docId = randomUUID();
    const normalizedSections = ensureSections(parsed);

    const document: KnowledgeDocument = {
      id: docId,
      path: item.path,
      title: parsed.title || basename(item.path),
      contentType: item.contentType,
      hash: item.hash,
      fileSize: item.fileSize,
      updatedAt: item.updatedAt,
      createdAt: now,
      lastBuiltAt: now,
      buildRunId,
      parseStatus: "success",
      parseErrorSummary: null,
    };
    documents.push(document);
    documentTags.push({ documentId: docId, tags: deriveTagsFromPath(item.path) });

    let evidenceOrdinal = 0;

    normalizedSections.forEach((sec, idx) => {
      const sectionId = randomUUID();
      const secAbstract = makeSectionAbstract(sec.content);
      const sectionType = inferSectionType(parsed.contentType, sec);

      sections.push({
        id: sectionId,
        documentId: docId,
        parentSectionId: null,
        ordinal: idx,
        title: sec.title || null,
        level: sec.level,
        startLine: sec.startLine > 0 ? sec.startLine : null,
        endLine: sec.endLine > 0 ? sec.endLine : null,
        startOffset: null,
        endOffset: null,
        abstract: secAbstract,
        sectionType,
        createdAt: now,
      });

      const chunkTexts = splitSectionIntoChunks(sec.content);
      for (let o = 0; o < chunkTexts.length; o++) {
        const text = chunkTexts[o]!;
        if (!text.trim()) continue;
        const { startLine, endLine } = lineRangeForChunk(sec, text, o, chunkTexts);
        const contentHash = createHash("sha256").update(text, "utf8").digest("hex");
        evidenceChunks.push({
          id: randomUUID(),
          documentId: docId,
          sectionId: sectionId,
          ordinal: evidenceOrdinal++,
          content: text,
          tokenEstimate: Math.max(1, Math.ceil(text.length / 4)),
          startLine,
          endLine,
          startOffset: null,
          endOffset: null,
          contentHash,
          createdAt: now,
        });
      }
    });

    // L1 文档级摘要：首段 / 前 N 行，写入第一个 section 的 abstract（文档表无摘要列）
    if (normalizedSections.length > 0) {
      const firstIdx = sections.length - normalizedSections.length;
      const firstRow = sections[firstIdx]!;
      const docSummary = summarizeDocumentRaw(parsed.rawContent);
      if (docSummary.length > (firstRow.abstract?.length ?? 0)) {
        firstRow.abstract = docSummary;
      }
    }
  }

  return { documents, sections, evidenceChunks, documentTags };
}

/** L1：文档摘要 — 首段或前若干行（规则，不调用 LLM） */
function summarizeDocumentRaw(raw: string): string {
  const t = raw.trim();
  if (!t) return "";
  const firstBlock = t.split(/\n\s*\n/)[0]?.trim() ?? t;
  const lines = firstBlock.split("\n").slice(0, DOC_SUMMARY_LINES);
  let s = lines.join(" ").replace(/\s+/g, " ").trim();
  if (s.length > SECTION_ABSTRACT_MAX) {
    s = s.slice(0, SECTION_ABSTRACT_MAX - 1) + "…";
  }
  return s;
}

/** 无 section 但有正文时补一条，便于 L3 建索引 */
export function ensureSections(parsed: ParsedDocument): ParsedSection[] {
  if (parsed.sections.length > 0) return parsed.sections;
  const t = parsed.rawContent.trim();
  if (!t) return [];
  const lines = parsed.rawContent.split("\n");
  return [
    {
      title: parsed.title || basename(parsed.path) || "Body",
      level: 0,
      startLine: 1,
      endLine: Math.max(1, lines.length),
      content: t,
    },
  ];
}

function makeSectionAbstract(content: string): string {
  const t = content.trim();
  if (!t) return "";
  const firstLine = t.split("\n")[0] ?? t;
  const sentenceMatch = firstLine.match(/^.{1,400}?[.!?。！？](\s|$)/);
  let s = sentenceMatch ? sentenceMatch[0]!.trim() : firstLine;
  s = s.replace(/\s+/g, " ").trim();
  if (s.length > SECTION_ABSTRACT_MAX) s = s.slice(0, SECTION_ABSTRACT_MAX) + "…";
  return s;
}

function inferSectionType(
  contentType: ParsedDocument["contentType"],
  sec: ParsedSection,
): Section["sectionType"] {
  if (contentType === "pdf") return "page";
  if (sec.level >= 1) return "heading";
  return "paragraph";
}

function paragraphUnits(content: string): string[] {
  return content
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean);
}

function splitOversized(s: string): string[] {
  const t = s.trim();
  if (t.length <= CHUNK_MAX) return t ? [t] : [];

  const parts: string[] = [];
  let i = 0;
  while (i < t.length) {
    let end = Math.min(i + CHUNK_MAX, t.length);
    if (end < t.length) {
      const slice = t.slice(i, end);
      const breaks = [
        slice.lastIndexOf("\n"),
        slice.lastIndexOf("。"),
        slice.lastIndexOf("！"),
        slice.lastIndexOf("？"),
        slice.lastIndexOf(". "),
        slice.lastIndexOf("! "),
        slice.lastIndexOf("? "),
      ];
      const lastBreak = Math.max(...breaks);
      if (lastBreak >= CHUNK_MIN - 1) {
        end = i + lastBreak + 1;
      }
    }
    const piece = t.slice(i, end).trim();
    if (piece) parts.push(piece);
    i = end;
  }
  return parts;
}

/**
 * 按段落合并，控制单 chunk 约在 CHUNK_MIN–CHUNK_MAX 字符。
 */
export function splitSectionIntoChunks(sectionContent: string): string[] {
  const units = paragraphUnits(sectionContent);
  if (units.length === 0) {
    const single = sectionContent.trim();
    return single ? splitOversized(single) : [];
  }

  const out: string[] = [];
  let acc = "";

  const flushAcc = () => {
    if (!acc.trim()) return;
    out.push(...splitOversized(acc));
    acc = "";
  };

  for (const u of units) {
    if (!acc) {
      acc = u;
      continue;
    }
    const merged = `${acc}\n\n${u}`;
    if (merged.length <= CHUNK_MAX && (acc.length < CHUNK_MIN || merged.length <= CHUNK_MAX)) {
      acc = merged;
    } else {
      if (acc.length < CHUNK_MIN && out.length > 0) {
        const prev = out.pop()!;
        acc = `${prev}\n\n${acc}`;
      }
      flushAcc();
      acc = u;
    }
  }
  if (acc.length < CHUNK_MIN && out.length > 0) {
    const prev = out.pop()!;
    acc = `${prev}\n\n${acc}`;
  }
  flushAcc();

  return out.filter(Boolean);
}

function lineRangeForChunk(
  sec: ParsedSection,
  chunk: string,
  chunkIndex: number,
  allChunks: string[],
): { startLine: number | null; endLine: number | null } {
  if (sec.startLine <= 0 || sec.endLine <= 0) {
    return { startLine: null, endLine: null };
  }

  let offset = 0;
  for (let i = 0; i < chunkIndex; i++) {
    const prev = allChunks[i]!;
    const pos = sec.content.indexOf(prev, offset);
    if (pos >= 0) offset = pos + prev.length;
  }

  const pos = sec.content.indexOf(chunk, offset);
  if (pos < 0) {
    return {
      startLine: sec.startLine,
      endLine: sec.endLine,
    };
  }

  const before = sec.content.slice(0, pos);
  const through = sec.content.slice(0, pos + chunk.length);
  const startLine = sec.startLine + countNewlines(before);
  const endLine = sec.startLine + countNewlines(through);
  return {
    startLine,
    endLine: Math.max(startLine, endLine),
  };
}

function countNewlines(s: string): number {
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    if (s[i] === "\n") n++;
  }
  return n;
}
