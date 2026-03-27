import { z } from "zod";
import { statSync } from "node:fs";
import { resolve } from "node:path";
import { buildKnowledge } from "@knowledge/core";
import type { KnowledgeStorage } from "@knowledge/core";
import type { SourceSpec } from "@knowledge/core";

export const KnowledgeBuildParamsSchema = z.object({
  sourceType: z
    .enum(["local", "honghu", "feishu", "feishu_drive"])
    .optional()
    .default("local")
    .describe("数据源类型：local（本地目录/文件）、honghu（鸿鹄知识库）、feishu（飞书知识空间）、feishu_drive（飞书云文档）"),
  source: z.string().optional().describe("本地源目录或文件路径（sourceType=local 时必填）"),
  include: z.array(z.string()).optional().describe("包含 glob 列表（仅 local）"),
  exclude: z.array(z.string()).optional().describe("排除 glob 列表（仅 local）"),
  knowledgeBase: z.string().optional().describe("鸿鹄知识库 ID（sourceType=honghu 时必填）"),
  apiBaseUrl: z.string().optional().describe("鸿鹄 API base URL（可选）"),
  authToken: z.string().optional().describe("鸿鹄鉴权 token（可选，也可通过 HONGHU_AUTH_TOKEN 环境变量）"),
  spaceId: z.string().optional().describe("飞书知识空间 ID（sourceType=feishu 时必填）"),
  startNodeToken: z.string().optional().describe("飞书起始节点 token（可选）"),
  folderToken: z.string().optional().describe("飞书云文档文件夹 token（sourceType=feishu_drive 时可选，不填则扫描根目录）"),
  appId: z.string().optional().describe("飞书 App ID（可选，也可通过 FEISHU_APP_ID 环境变量）"),
  appSecret: z.string().optional().describe("飞书 App Secret（可选，也可通过 FEISHU_APP_SECRET 环境变量）"),
});

export type KnowledgeBuildParams = z.infer<typeof KnowledgeBuildParamsSchema>;

export const KNOWLEDGE_BUILD_TOOL = {
  name: "knowledge_build",
  description:
    "全量构建知识库索引。支持本地目录/文件、鸿鹄知识库、飞书文档三种数据源，返回 runId、文档/章节/证据块数量与耗时",
  inputSchema: {
    type: "object" as const,
    properties: {
      sourceType: {
        type: "string",
        enum: ["local", "honghu", "feishu", "feishu_drive"],
        description: "数据源类型，默认 local",
      },
      source: { type: "string", description: "本地源目录或文件路径（sourceType=local 时必填）" },
      include: { type: "array", items: { type: "string" }, description: "包含 glob 列表（仅 local）" },
      exclude: { type: "array", items: { type: "string" }, description: "排除 glob 列表（仅 local）" },
      knowledgeBase: { type: "string", description: "鸿鹄知识库 ID（sourceType=honghu 时必填）" },
      apiBaseUrl: { type: "string", description: "鸿鹄 API base URL（可选）" },
      authToken: { type: "string", description: "鸿鹄鉴权 token（可选）" },
      spaceId: { type: "string", description: "飞书知识空间 ID（sourceType=feishu 时必填）" },
      startNodeToken: { type: "string", description: "飞书起始节点 token（可选）" },
      folderToken: { type: "string", description: "飞书云文档文件夹 token（sourceType=feishu_drive 时可选）" },
      appId: { type: "string", description: "飞书 App ID（可选）" },
      appSecret: { type: "string", description: "飞书 App Secret（可选）" },
    },
    required: [] as string[],
  },
};

function resolveSourceSpec(
  cwd: string,
  params: KnowledgeBuildParams,
): SourceSpec {
  const sourceType = params.sourceType ?? "local";

  if (sourceType === "honghu") {
    if (!params.knowledgeBase) {
      throw new Error("sourceType=honghu 时 knowledgeBase 为必填");
    }
    return {
      type: "honghu",
      knowledgeBase: params.knowledgeBase,
      apiBaseUrl: params.apiBaseUrl,
      authToken: params.authToken,
    };
  }

  if (sourceType === "feishu") {
    if (!params.spaceId) {
      throw new Error("sourceType=feishu 时 spaceId 为必填");
    }
    return {
      type: "feishu",
      spaceId: params.spaceId,
      startNodeToken: params.startNodeToken,
      appId: params.appId,
      appSecret: params.appSecret,
    };
  }

  if (sourceType === "feishu_drive") {
    return {
      type: "feishu_drive",
      folderToken: params.folderToken,
      appId: params.appId,
      appSecret: params.appSecret,
    };
  }

  // local
  if (!params.source) {
    throw new Error("sourceType=local 时 source 为必填");
  }
  const abs = resolve(cwd, params.source);
  try {
    const st = statSync(abs);
    if (st.isFile()) {
      return { type: "local_file", path: abs };
    }
  } catch {
    throw new Error(`源路径不存在或不可访问: ${abs}`);
  }
  return {
    type: "local_dir",
    path: abs,
    include: params.include?.length ? params.include : undefined,
    exclude: params.exclude?.length ? params.exclude : undefined,
  };
}

/**
 * 执行 knowledge_build：根据 sourceType 构造 SourceSpec，调用 core buildKnowledge。
 */
export async function runKnowledgeBuild(
  storage: KnowledgeStorage,
  cwd: string,
  params: KnowledgeBuildParams,
): Promise<{
  runId: string;
  documentCount: number;
  sectionCount: number;
  evidenceCount: number;
  durationMs: number;
}> {
  const spec = resolveSourceSpec(cwd, params);
  const result = await buildKnowledge(spec, storage, {});
  return {
    runId: result.runId,
    documentCount: result.documentCount,
    sectionCount: result.sectionCount,
    evidenceCount: result.evidenceCount,
    durationMs: result.durationMs,
  };
}
