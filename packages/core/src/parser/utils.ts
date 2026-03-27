import { basename, extname } from "node:path";
import type { ParsedSection } from "../types/index.js";

export function extractTitle(
  filePath: string,
  sections: ParsedSection[],
  lines: string[],
): string {
  for (const section of sections) {
    if (section.level === 1 && section.title !== "(preamble)") {
      return section.title;
    }
  }

  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed) return trimmed.slice(0, 100);
  }

  return basename(filePath, extname(filePath));
}
