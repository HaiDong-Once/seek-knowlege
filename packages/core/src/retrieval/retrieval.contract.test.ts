import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { basename, resolve } from "node:path";
import { readFileSync } from "node:fs";
import { buildKnowledge, KnowledgeStorage, search } from "../index.js";

type RegressionCase = {
  id: string;
  query: string;
  expectation: {
    preferred_documents: string[];
    acceptable_documents: string[];
    acceptable_sections: string[];
    expected_keywords: string[];
  };
};

const FIXTURE_DIR = resolve(import.meta.dirname, "../../../../fixtures/files");
/** 避免评测说明文档中的示例 query 污染 FTS 召回 */
const FIXTURE_BUILD_EXCLUDE = ["**/测试集使用说明.md"];
const REGRESSION_SUITE_PATH = resolve(
  import.meta.dirname,
  "../../../../fixtures/regression/mvp-query-suite.json",
);

const regressionSuite = JSON.parse(
  readFileSync(REGRESSION_SUITE_PATH, "utf8"),
) as { query_cases: RegressionCase[] };

function getCase(id: string): RegressionCase {
  const queryCase = regressionSuite.query_cases.find((item) => item.id === id);
  if (!queryCase) {
    throw new Error(`Missing regression case: ${id}`);
  }
  return queryCase;
}

function candidateDocs(result: ReturnType<typeof search>): string[] {
  return result.candidates.map((candidate) => basename(candidate.path));
}

function combinedEvidenceText(result: ReturnType<typeof search>): string {
  return result.evidence
    .map((evidence) => `${evidence.section ?? ""}\n${evidence.content}`)
    .join("\n");
}

function countKeywordHits(text: string, keywords: string[]): number {
  return keywords.filter((keyword) => text.includes(keyword)).length;
}

let storage: KnowledgeStorage;

beforeAll(async () => {
  storage = new KnowledgeStorage(":memory:");
  await buildKnowledge(
    { type: "local_dir", path: FIXTURE_DIR, exclude: FIXTURE_BUILD_EXCLUDE },
    storage,
  );
});

afterAll(() => {
  storage.close();
});

describe("search fixture corpus regression contracts", () => {
  it("keeps structure queries aligned with map mode expectations", () => {
    const queryCase = getCase("mvp-001");
    const result = search(
      {
        query: queryCase.query,
        execution: { mode: "map" },
        budget: { maxCandidates: 3, maxEvidenceChunks: 6 },
      },
      storage,
    );

    expect(result.meta).toMatchObject({
      strategy: "structure_first",
      entryLayer: "L0",
      scopeApplied: false,
    });
    expect(
      candidateDocs(result)
        .slice(0, 3)
        .some((document) => queryCase.expectation.acceptable_documents.includes(document)),
    ).toBe(true);
    expect(result.evidence.length).toBeGreaterThan(0);
  });

  it("keeps read mode queries aligned with design-reading expectations", () => {
    const queryCase = getCase("mvp-007");
    const result = search(
      {
        query: queryCase.query,
        execution: { mode: "read" },
      },
      storage,
    );

    expect(result.meta).toMatchObject({
      strategy: "structure_first",
      entryLayer: "L1",
    });
    expect(
      candidateDocs(result)
        .slice(0, 3)
        .some((document) => queryCase.expectation.acceptable_documents.includes(document)),
    ).toBe(true);
    expect(
      countKeywordHits(
        `${result.candidates[0]?.content ?? ""}\n${combinedEvidenceText(result)}`,
        queryCase.expectation.expected_keywords,
      ),
    ).toBeGreaterThanOrEqual(2);
  });

  it("keeps lookup mode queries aligned with fact lookup expectations", () => {
    const queryCase = getCase("mvp-019");
    const result = search(
      {
        query: queryCase.query,
        execution: { mode: "lookup" },
      },
      storage,
    );

    expect(result.meta).toMatchObject({
      strategy: "evidence_first",
      entryLayer: "L3",
    });
    expect(queryCase.expectation.acceptable_documents).toContain(candidateDocs(result)[0]);
    expect(
      countKeywordHits(
        `${result.candidates[0]?.content ?? ""}\n${combinedEvidenceText(result)}`,
        queryCase.expectation.expected_keywords,
      ),
    ).toBeGreaterThanOrEqual(3);
  });

  it("keeps no-result queries empty instead of forcing noisy matches", () => {
    const queryCase = getCase("mvp-021");
    const result = search(
      {
        query: queryCase.query,
        execution: { mode: "lookup" },
      },
      storage,
    );

    expect(result.meta).toMatchObject({
      strategy: "evidence_first",
      entryLayer: "L3",
    });
    expect(result.candidates).toHaveLength(0);
    expect(result.evidence).toHaveLength(0);
  });
});
