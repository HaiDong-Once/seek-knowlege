import { readFileSync } from "node:fs";
import { basename } from "node:path";
import type { ParsedDocument, ParsedSection, SourceItem } from "../types/index.js";

export async function parsePdf(item: SourceItem): Promise<ParsedDocument> {
  const { PDFParse } = await import("pdf-parse");
  const buffer = readFileSync(item.path);

  const parser = new PDFParse({ data: new Uint8Array(buffer) });
  const textResult = await parser.getText();

  let infoTitle: string | undefined;
  try {
    const info = await parser.getInfo();
    infoTitle = info.info?.Title as string | undefined;
  } catch {
    // metadata extraction is best-effort
  }

  await parser.destroy();

  const rawContent = cleanPdfText(textResult.text);
  const sections = splitByPages(textResult.pages);
  const title = infoTitle || basename(item.path, ".pdf");

  return {
    path: item.path,
    title,
    contentType: "pdf",
    sections,
    rawContent,
  };
}

function cleanPdfText(text: string): string {
  return text.replace(/\n*-- \d+ of \d+ --\n*/g, "\n").trim();
}

function splitByPages(
  pages: Array<{ num: number; text: string }>,
): ParsedSection[] {
  const sections: ParsedSection[] = [];

  for (const page of pages) {
    const content = page.text.trim();
    if (!content) continue;

    sections.push({
      title: `Page ${page.num}`,
      level: 0,
      startLine: 0,
      endLine: 0,
      content,
    });
  }

  return sections;
}
