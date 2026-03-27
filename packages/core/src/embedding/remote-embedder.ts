import type { EmbeddingConfig } from "../types/index.js";
import type { Embedder } from "./embedder.js";

/**
 * 远程 API embedder，兼容 OpenAI /v1/embeddings 格式。
 *
 * 所有连接参数从环境变量读取：
 *   EMBEDDING_API_ENDPOINT  - API 端点（必填）
 *   EMBEDDING_API_KEY       - API Key（必填）
 *   EMBEDDING_MODEL         - 模型名（可被 CLI --embedding-model 覆盖）
 *   EMBEDDING_DIMENSION     - 向量维度（可被 CLI --embedding-dimension 覆盖）
 *   EMBEDDING_BATCH_SIZE    - 每批请求文本数（默认 32）
 *   EMBEDDING_TIMEOUT_MS    - 请求超时毫秒（默认 30000）
 */
export class RemoteEmbedder implements Embedder {
  readonly dimension: number;
  readonly batchSize: number;
  private endpoint: string;
  private apiKey: string;
  private model: string;
  private timeoutMs: number;

  constructor(config: EmbeddingConfig) {
    this.endpoint = process.env.EMBEDDING_API_ENDPOINT ?? "";
    this.apiKey = process.env.EMBEDDING_API_KEY ?? "";
    if (!this.endpoint) {
      throw new Error("远程 embedding 需要环境变量 EMBEDDING_API_ENDPOINT");
    }
    if (!this.apiKey) {
      throw new Error("远程 embedding 需要环境变量 EMBEDDING_API_KEY");
    }
    this.model = config.modelName ?? process.env.EMBEDDING_MODEL ?? "text-embedding-3-small";
    this.dimension = config.dimension || parseInt(process.env.EMBEDDING_DIMENSION ?? "1536", 10);
    this.batchSize = parseInt(process.env.EMBEDDING_BATCH_SIZE ?? "32", 10);
    this.timeoutMs = parseInt(process.env.EMBEDDING_TIMEOUT_MS ?? "30000", 10);
  }

  async embed(texts: string[]): Promise<Float32Array[]> {
    if (texts.length === 0) return [];
    return this.request(texts);
  }

  private async request(input: string[]): Promise<Float32Array[]> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const res = await fetch(this.endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${this.apiKey}`,
        },
        body: JSON.stringify({ model: this.model, input }),
        signal: controller.signal,
      });
      if (!res.ok) {
        const body = await res.text().catch(() => "");
        throw new Error(`远程 embedding 请求失败: ${res.status} ${body.slice(0, 300)}`);
      }
      const json = (await res.json()) as {
        data: Array<{ embedding: number[]; index: number }>;
      };
      return json.data
        .sort((a, b) => a.index - b.index)
        .map((d) => new Float32Array(d.embedding));
    } finally {
      clearTimeout(timer);
    }
  }
}
