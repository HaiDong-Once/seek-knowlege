import { pipeline } from "@xenova/transformers";
import type { EmbeddingConfig } from "../types/index.js";
import type { Embedder } from "./embedder.js";

export class LocalEmbedder implements Embedder {
  readonly dimension: number;
  readonly batchSize = 32;
  private extractor: Awaited<ReturnType<typeof pipeline>>;

  private constructor(extractor: Awaited<ReturnType<typeof pipeline>>, dimension: number) {
    this.extractor = extractor;
    this.dimension = dimension;
  }

  static async create(config: EmbeddingConfig): Promise<LocalEmbedder> {
    const modelName = config.modelName ?? "Xenova/all-MiniLM-L6-v2";
    const dimension = config.dimension || 384;
    const extractor = await pipeline("feature-extraction", modelName);
    return new LocalEmbedder(extractor, dimension);
  }

  async embed(texts: string[]): Promise<Float32Array[]> {
    if (texts.length === 0) return [];
    const result = await (this.extractor as Function)(texts, { pooling: "mean", normalize: true });
    const data = (result as { data: Float32Array }).data;
    const vectors: Float32Array[] = [];
    for (let i = 0; i < texts.length; i++) {
      vectors.push(data.slice(i * this.dimension, (i + 1) * this.dimension));
    }
    return vectors;
  }
}
