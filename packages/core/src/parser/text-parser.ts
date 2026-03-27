import { readFileSync } from "node:fs";
import type { ParsedDocument, ParsedSection, SourceItem } from "../types/index.js";
import { extractTitle } from "./utils.js";

const MAX_LINES_PER_SECTION = 50;

export function parseText(item: SourceItem): ParsedDocument {
  const rawContent = readFileSync(item.path, "utf-8");
  return parseTextFromText(item.path, rawContent);
}

/** 从文本直接解析，不读磁盘（供远程数据源使用） */
export function parseTextFromText(
  path: string,
  rawContent: string,
): ParsedDocument {
  const lines = rawContent.split("\n");
  const sections = splitByParagraphs(lines);
  const title = extractTitle(path, sections, lines);

  return {
    path,
    title,
    contentType: "text",
    sections,
    rawContent,
  };
}

function splitByParagraphs(lines: string[]): ParsedSection[] {
  const sections: ParsedSection[] = [];
  let currentLines: string[] = [];
  let startLine = 1;
  let sectionIndex = 0;

  const flush = (endLine: number) => {
    const content = currentLines.join("\n").trim();
    if (content) {
      sectionIndex++;
      sections.push({
        title: `Paragraph ${sectionIndex}`,
        level: 0,
        startLine,
        endLine,
        content,
      });
    }
    currentLines = [];
    startLine = endLine + 1;
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const lineNum = i + 1;

    const isBlankLine = line.trim() === "";
    const exceedsMax = currentLines.length >= MAX_LINES_PER_SECTION;

    if ((isBlankLine && currentLines.length > 0) || exceedsMax) {
      flush(isBlankLine ? lineNum - 1 : lineNum);
      if (isBlankLine) {
        startLine = lineNum + 1;
        continue;
      }
    }

    if (!isBlankLine || currentLines.length > 0) {
      if (currentLines.length === 0) {
        startLine = lineNum;
      }
      currentLines.push(line);
    }
  }

  if (currentLines.length > 0) {
    flush(lines.length);
  }

  return sections;
}
