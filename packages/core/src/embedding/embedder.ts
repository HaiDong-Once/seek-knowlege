import type { EmbeddingConfig } from "../types/index.js";

/**
 * 统一的 embedding 接口：接收一批文本，返回对应的向量数组。
 */
export interface Embedder {
  embed(texts: string[]): Promise<Float32Array[]>;
  readonly dimension: number;
  /** 建议的批处理大小 */
  readonly batchSize: number;
}

/**
 * 根据 EmbeddingConfig.provider 创建对应的 Embedder。
 */
export async function createEmbedder(config: EmbeddingConfig): Promise<Embedder> {
  const provider = config.provider ?? "local";
  if (provider === "remote") {
    const { RemoteEmbedder } = await import("./remote-embedder.js");
    return new RemoteEmbedder(config);
  }
  const { LocalEmbedder } = await import("./local-embedder.js");
  return LocalEmbedder.create(config);
}
