import { readFileSync } from "node:fs";
import type { ParsedDocument, ParsedSection, SourceItem } from "../types/index.js";
import { extractTitle } from "./utils.js";

const HEADING_RE = /^(#{1,6})\s+(.+)$/;

export function parseMarkdown(item: SourceItem): ParsedDocument {
  const rawContent = readFileSync(item.path, "utf-8");
  return parseMarkdownFromText(item.path, rawContent);
}

/** 从文本直接解析 Markdown，不读磁盘（供远程数据源使用） */
export function parseMarkdownFromText(
  path: string,
  rawContent: string,
): ParsedDocument {
  const lines = rawContent.split("\n");
  const sections = splitByHeadings(lines);
  const title = extractTitle(path, sections, lines);

  return {
    path,
    title,
    contentType: "markdown",
    sections,
    rawContent,
  };
}

function splitByHeadings(lines: string[]): ParsedSection[] {
  const sections: ParsedSection[] = [];
  let currentSection: {
    title: string;
    level: number;
    startLine: number;
    contentLines: string[];
  } | null = null;

  let inCodeBlock = false;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];

    if (line.trimStart().startsWith("```")) {
      inCodeBlock = !inCodeBlock;
    }

    if (inCodeBlock) {
      currentSection?.contentLines.push(line);
      continue;
    }

    const match = line.match(HEADING_RE);
    if (match) {
      if (currentSection) {
        sections.push(finalizeSection(currentSection, i - 1));
      }
      currentSection = {
        title: match[2].trim(),
        level: match[1].length,
        startLine: i + 1,
        contentLines: [line],
      };
    } else {
      if (currentSection) {
        currentSection.contentLines.push(line);
      } else if (line.trim()) {
        currentSection = {
          title: "(preamble)",
          level: 0,
          startLine: 1,
          contentLines: [line],
        };
      }
    }
  }

  if (currentSection) {
    sections.push(finalizeSection(currentSection, lines.length));
  }

  return sections;
}

function finalizeSection(
  section: { title: string; level: number; startLine: number; contentLines: string[] },
  endLineIdx: number,
): ParsedSection {
  return {
    title: section.title,
    level: section.level,
    startLine: section.startLine,
    endLine: endLineIdx + 1,
    content: section.contentLines.join("\n").trim(),
  };
}
