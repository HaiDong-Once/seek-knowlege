import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { KnowledgeStorage } from "@knowledge/core";

/**
 * 知识库数据目录（与 CLI 一致）
 */
export function knowledgeDir(cwd: string): string {
  return join(cwd, ".knowledge");
}

/**
 * SQLite 数据库路径
 */
export function dbPath(cwd: string): string {
  return join(knowledgeDir(cwd), "db.sqlite");
}

/**
 * 打开知识库存储，若目录不存在则创建
 */
export function openStorage(cwd: string): KnowledgeStorage {
  mkdirSync(knowledgeDir(cwd), { recursive: true });
  return new KnowledgeStorage(dbPath(cwd));
}
