import { createHash } from "node:crypto";
import type {
  ContentType,
  RemoteSourceItem,
  RemoteSourceScanResult,
  SkippedSourceItem,
  SourceSpec,
} from "../types/index.js";

type HonghuSpec = Extract<SourceSpec, { type: "honghu" }>;

const DEFAULT_API_BASE = "https://elks.tcljd.com/elks";

interface HonghuFileEntry {
  id: string;
  name: string;
  updatedAt?: string;
}

/**
 * 从鸿鹄知识库接口拉取文件列表及文本内容。
 */
export async function scanHonghuSource(
  spec: HonghuSpec,
): Promise<RemoteSourceScanResult> {
  const baseUrl = (spec.apiBaseUrl ?? DEFAULT_API_BASE).replace(/\/+$/, "");
  const token = spec.authToken ?? process.env.HONGHU_AUTH_TOKEN ?? "";

  const files = await fetchFileList(baseUrl, spec.knowledgeBase, token);

  const items: RemoteSourceItem[] = [];
  const skipped: SkippedSourceItem[] = [];

  for (const file of files) {
    try {
      const text = await fetchFileContent(
        baseUrl,
        spec.knowledgeBase,
        file.id,
        token,
      );
      if (!text.trim()) {
        skipped.push({ path: file.name, reason: "empty_content" });
        continue;
      }
      items.push({
        path: `honghu://${spec.knowledgeBase}/${file.name}`,
        contentType: inferContentType(file.name),
        fileSize: Buffer.byteLength(text, "utf-8"),
        hash: createHash("sha256").update(text, "utf-8").digest("hex"),
        updatedAt: file.updatedAt ?? new Date().toISOString(),
        textContent: text,
        remoteId: file.id,
      });
    } catch (err) {
      skipped.push({ path: file.name, reason: "fetch_failed" });
    }
  }

  return { items, skipped };
}

// ─── Internal helpers ──────────────────────────────────────

function authHeaders(token: string): Record<string, string> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (token) {
    headers["Authorization"] = `Bearer ${token}`;
  }
  return headers;
}

async function fetchFileList(
  baseUrl: string,
  knowledgeBase: string,
  token: string,
): Promise<HonghuFileEntry[]> {
  const url = `${baseUrl}/api/knowledge-bases/${encodeURIComponent(knowledgeBase)}/files`;
  const res = await fetch(url, { headers: authHeaders(token) });
  if (!res.ok) {
    throw new Error(`Honghu fetchFileList failed: ${res.status} ${res.statusText}`);
  }
  const data = (await res.json()) as { data?: HonghuFileEntry[] };
  return data.data ?? [];
}

async function fetchFileContent(
  baseUrl: string,
  knowledgeBase: string,
  fileId: string,
  token: string,
): Promise<string> {
  const url = `${baseUrl}/api/knowledge-bases/${encodeURIComponent(knowledgeBase)}/file-content?file_id=${encodeURIComponent(fileId)}`;
  const res = await fetch(url, { headers: authHeaders(token) });
  if (!res.ok) {
    throw new Error(`Honghu fetchFileContent failed: ${res.status} ${res.statusText}`);
  }
  const data = (await res.json()) as { data?: { content?: string } };
  return data.data?.content ?? "";
}

function inferContentType(filename: string): ContentType {
  const lower = filename.toLowerCase();
  if (lower.endsWith(".md") || lower.endsWith(".markdown")) return "markdown";
  if (lower.endsWith(".pdf")) return "pdf";
  // 默认当作 markdown（远程知识库文档多为富文本/markdown）
  return "markdown";
}
