import { describe, it, expect } from "vitest";
import { resolve } from "node:path";
import { listSourceItems } from "../../source/source.js";
import { parseDocument } from "../parser.js";

const FIXTURES_DIR = resolve(import.meta.dirname, "../../../../../fixtures/files");

describe("source + parser integration with fixtures", () => {
  it("scans all fixture files (md + pdf)", () => {
    const items = listSourceItems({ type: "local_dir", path: FIXTURES_DIR });
    const mdCount = items.filter((i) => i.contentType === "markdown").length;
    const pdfCount = items.filter((i) => i.contentType === "pdf").length;
    expect(mdCount).toBe(23);
    expect(pdfCount).toBe(2);
    expect(items.length).toBe(25);
  });

  it("parses all fixture markdown files successfully", async () => {
    const items = listSourceItems({ type: "local_dir", path: FIXTURES_DIR });
    const mdItems = items.filter((i) => i.contentType === "markdown");

    for (const item of mdItems) {
      const doc = await parseDocument(item);
      expect(doc.path).toBe(item.path);
      expect(doc.contentType).toBe("markdown");
      expect(doc.title).toBeTruthy();
      expect(doc.sections.length).toBeGreaterThan(0);
      expect(doc.rawContent.length).toBeGreaterThan(0);
    }
  });

  it("parses PDF fixture files without errors", async () => {
    const items = listSourceItems({ type: "local_dir", path: FIXTURES_DIR });
    const pdfItems = items.filter((i) => i.contentType === "pdf");

    for (const item of pdfItems) {
      const doc = await parseDocument(item);
      expect(doc.path).toBe(item.path);
      expect(doc.contentType).toBe("pdf");
      expect(doc.title).toBeTruthy();
      // Image-based PDFs may have 0 extractable text sections
      expect(doc.sections.length).toBeGreaterThanOrEqual(0);
    }
  });

  it("extracts meaningful titles from fixture files", async () => {
    const items = listSourceItems({ type: "local_dir", path: FIXTURES_DIR });
    const mdItems = items.filter((i) => i.contentType === "markdown");
    const docs = await Promise.all(mdItems.map((item) => parseDocument(item)));

    const titles = docs.map((d) => d.title);
    expect(titles.every((t) => t.length > 0)).toBe(true);
    expect(titles.some((t) => t.includes("Agentic"))).toBe(true);
  });

  it("sections have valid line ranges", async () => {
    const items = listSourceItems({ type: "local_dir", path: FIXTURES_DIR });

    for (const item of items.slice(0, 5)) {
      const doc = await parseDocument(item);
      for (const section of doc.sections) {
        expect(section.startLine).toBeGreaterThanOrEqual(1);
        expect(section.endLine).toBeGreaterThanOrEqual(section.startLine);
        expect(section.content.length).toBeGreaterThan(0);
      }
    }
  });
});
