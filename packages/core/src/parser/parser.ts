import type { ParsedDocument, RemoteSourceItem, SourceItem } from "../types/index.js";
import { parseMarkdownFromText } from "./markdown-parser.js";
import { parseMarkdown } from "./markdown-parser.js";
import { parsePdf } from "./pdf-parser.js";
import { parseText } from "./text-parser.js";
import { parseTextFromText } from "./text-parser.js";

export async function parseDocument(item: SourceItem): Promise<ParsedDocument> {
  switch (item.contentType) {
    case "markdown":
      return parseMarkdown(item);
    case "text":
      return parseText(item);
    case "pdf":
      return parsePdf(item);
    default:
      throw new Error(`Unsupported content type: ${(item as any).contentType}`);
  }
}

/**
 * 解析远程数据源条目：直接使用 textContent，不读磁盘。
 * PDF 类远程源暂不支持（需要二进制下载到临时文件）。
 */
export async function parseRemoteDocument(
  item: RemoteSourceItem,
): Promise<ParsedDocument> {
  switch (item.contentType) {
    case "markdown":
      return parseMarkdownFromText(item.path, item.textContent);
    case "text":
      return parseTextFromText(item.path, item.textContent);
    default:
      throw new Error(
        `Remote source unsupported content type: ${item.contentType}`,
      );
  }
}
