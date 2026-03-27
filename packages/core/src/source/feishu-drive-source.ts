import { createHash } from "node:crypto";
import type {
  RemoteSourceItem,
  RemoteSourceScanResult,
  SkippedSourceItem,
  SourceSpec,
} from "../types/index.js";

type FeishuDriveSpec = Extract<SourceSpec, { type: "feishu_drive" }>;

const BASE_URL = "https://open.feishu.cn/open-apis";

interface DriveFile {
  token: string;
  name: string;
  type: string;
  parent_token?: string;
  created_time?: string;
  modified_time?: string;
}

/**
 * 从飞书云文档（Drive）扫描文件夹中的文档并获取内容。
 * 不依赖知识空间，直接走 Drive API + Docx raw_content API。
 */
export async function scanFeishuDriveSource(
  spec: FeishuDriveSpec,
): Promise<RemoteSourceScanResult> {
  const appId = spec.appId ?? process.env.FEISHU_APP_ID ?? "";
  const appSecret = spec.appSecret ?? process.env.FEISHU_APP_SECRET ?? "";

  const token = await getTenantToken(appId, appSecret);
  const files = await getAllDocFiles(token, spec.folderToken);

  const items: RemoteSourceItem[] = [];
  const skipped: SkippedSourceItem[] = [];

  for (const file of files) {
    try {
      const text = await getDocContent(token, file.token);
      if (!text.trim()) {
        skipped.push({ path: file.name || file.token, reason: "empty_content" });
        continue;
      }
      items.push({
        path: `feishu-drive://${file.token}/${file.name}`,
        contentType: "markdown",
        fileSize: Buffer.byteLength(text, "utf-8"),
        hash: createHash("sha256").update(text, "utf-8").digest("hex"),
        updatedAt: file.modified_time
          ? new Date(Number(file.modified_time) * 1000).toISOString()
          : new Date().toISOString(),
        textContent: text,
        remoteId: file.token,
      });
    } catch {
      skipped.push({ path: file.name || file.token, reason: "fetch_failed" });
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

/**
 * 列出指定文件夹下的文件。folderToken 为空时列出根目录。
 * 自动分页，递归子文件夹。
 */
async function listDriveFiles(
  token: string,
  folderToken?: string,
): Promise<DriveFile[]> {
  const files: DriveFile[] = [];
  let pageToken: string | undefined;

  do {
    const params = new URLSearchParams({ page_size: "50" });
    if (folderToken) params.set("folder_token", folderToken);
    if (pageToken) params.set("page_token", pageToken);

    const url = `${BASE_URL}/drive/v1/files?${params}`;
    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const data = (await res.json()) as {
      code: number;
      msg: string;
      data?: { files?: DriveFile[]; has_more?: boolean; next_page_token?: string };
    };
    if (data.code !== 0) {
      throw new Error(`Feishu Drive listFiles failed: ${data.msg}`);
    }
    if (data.data?.files) {
      files.push(...data.data.files);
    }
    pageToken = data.data?.has_more ? data.data.next_page_token : undefined;
  } while (pageToken);

  return files;
}

/**
 * 递归获取所有 doc/docx 类型文件。
 */
async function getAllDocFiles(
  token: string,
  folderToken?: string,
): Promise<DriveFile[]> {
  const docFiles: DriveFile[] = [];
  const queue: (string | undefined)[] = [folderToken];

  while (queue.length > 0) {
    const currentFolder = queue.shift();
    const files = await listDriveFiles(token, currentFolder);
    for (const file of files) {
      if (file.type === "doc" || file.type === "docx") {
        docFiles.push(file);
      } else if (file.type === "folder") {
        queue.push(file.token);
      }
    }
  }

  return docFiles;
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
