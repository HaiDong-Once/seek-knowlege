import { z } from "zod";
import { getKnowledgeStatus } from "@knowledge/core";
import type { KnowledgeStorage } from "@knowledge/core";

export const KnowledgeStatusParamsSchema = z.object({});

export type KnowledgeStatusParams = z.infer<typeof KnowledgeStatusParamsSchema>;

export const KNOWLEDGE_STATUS_TOOL = {
  name: "knowledge_status",
  description: "获取当前知识库索引状态（最近构建来源、运行信息、文档/章节/证据块数量等）",
  inputSchema: {
    type: "object" as const,
    properties: {},
    required: [] as string[],
  },
};

/**
 * 执行 knowledge_status：返回 KnowledgeStatus 对象。
 */
export function runKnowledgeStatus(storage: KnowledgeStorage): ReturnType<typeof getKnowledgeStatus> {
  return getKnowledgeStatus(storage);
}
