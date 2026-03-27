import { createHash } from "node:crypto";
import type {
  RemoteSourceItem,
  RemoteSourceScanResult,
  SkippedSourceItem,
  SourceSpec,
} from "../types/index.js";

type FeishuSpec = Extract<SourceSpec, { type: "feishu" }>;

const BASE_URL = "https://open.feishu.cn/open-apis";

interface FeishuNode {
  node_token: string;
  obj_token: string;
  obj_type: string;
  title: string;
  has_child: boolean;
  updated_time?: string;
}

/**
 * 从飞书知识空间拉取文档列表及文本内容。
 */
export async function scanFeishuSource(
  spec: FeishuSpec,
): Promise<RemoteSourceScanResult> {
  const appId = spec.appId ?? process.env.FEISHU_APP_ID ?? "";
  const appSecret = spec.appSecret ?? process.env.FEISHU_APP_SECRET ?? "";

  const token = await getTenantToken(appId, appSecret);
  const nodesWithPath = await getAllNodes(token, spec.spaceId, spec.startNodeToken);

  const items: RemoteSourceItem[] = [];
  const skipped: SkippedSourceItem[] = [];

  for (const { node, pathPrefix } of nodesWithPath) {
    const docPath = pathPrefix
      ? `${pathPrefix}/${node.title || node.node_token}`
      : node.title || node.node_token;
    try {
      const text = await getDocContent(token, node.obj_token);
      if (!text.trim()) {
        skipped.push({ path: docPath, reason: "empty_content" });
        continue;
      }
      items.push({
        path: docPath,
        contentType: "markdown",
        fileSize: Buffer.byteLength(text, "utf-8"),
        hash: createHash("sha256").update(text, "utf-8").digest("hex"),
        updatedAt: node.updated_time ?? new Date().toISOString(),
        textContent: text,
        remoteId: node.node_token,
      });
    } catch {
      skipped.push({ path: docPath, reason: "fetch_failed" });
    }
  }

  return { items, skipped };
}

// ─── Feishu API helpers ────────────────────────────────────

async function getTenantToken(
  appId: string,
  appSecret: string,
): Promise<string> {
  const res = await fetch(`${BASE_URL}/auth/v3/tenant_access_token/internal`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ app_id: appId, app_secret: appSecret }),
  });
  const data = (await res.json()) as { code: number; msg: string; tenant_access_token?: string };
  if (data.code !== 0) {
    throw new Error(`Feishu auth failed: ${data.msg}`);
  }
  return data.tenant_access_token!;
}

async function listNodes(
  token: string,
  spaceId: string,
  parentNodeToken: string | null = null,
): Promise<FeishuNode[]> {
  const params = new URLSearchParams({ page_size: "50" });
  if (parentNodeToken) params.set("parent_node_token", parentNodeToken);
  const url = `${BASE_URL}/wiki/v2/spaces/${encodeURIComponent(spaceId)}/nodes?${params}`;
  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${token}` },
  });
  const data = (await res.json()) as { code: number; msg: string; data?: { items?: FeishuNode[] } };
  if (data.code !== 0) {
    throw new Error(`Feishu listNodes failed: ${data.msg}`);
  }
  return data.data?.items ?? [];
}

async function getAllNodes(
  token: string,
  spaceId: string,
  startNodeToken?: string | null,
): Promise<Array<{ node: FeishuNode; pathPrefix: string }>> {
  const result: Array<{ node: FeishuNode; pathPrefix: string }> = [];
  // queue 中每项记录 parentToken 和该层的路径前缀
  const queue: Array<{ parentToken: string | null; pathPrefix: string }> = [
    { parentToken: startNodeToken ?? null, pathPrefix: "" },
  ];

  while (queue.length > 0) {
    const { parentToken, pathPrefix } = queue.shift()!;
    const items = await listNodes(token, spaceId, parentToken);
    for (const item of items) {
      if (item.obj_type === "doc" || item.obj_type === "docx") {
        result.push({ node: item, pathPrefix });
      }
      if (item.has_child) {
        const childPrefix = pathPrefix
          ? `${pathPrefix}/${item.title || item.node_token}`
          : item.title || item.node_token;
        queue.push({ parentToken: item.node_token, pathPrefix: childPrefix });
      }
    }
  }

  return result;
}

async function getDocContent(
  token: string,
  documentId: string,
): Promise<string> {
  const url = `${BASE_URL}/docx/v1/documents/${encodeURIComponent(documentId)}/raw_content`;
  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${token}` },
  });
  const data = (await res.json()) as { code: number; msg: string; data?: { content?: string } };
  if (data.code === 403 || data.msg === "forBidden") return "";
  if (data.msg === "field validation failed") return "";
  if (data.code !== 0) {
    throw new Error(`Feishu getDocContent failed: ${data.msg}`);
  }
  return data.data?.content ?? "";
}
