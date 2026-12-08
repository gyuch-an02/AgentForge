import { test } from "node:test";
import assert from "node:assert/strict";
import { evaluateRetrieval } from "./eval-retrieval.mjs";

test("evaluateRetrieval: computes EN/KO Top-1/Top-3 recall and proactive silence", () => {
  const entries = [
    {
      id: "anthropics-skills-pptx",
      name: "pptx",
      description: "Create and edit PowerPoint presentation decks.",
      tags: ["presentation"],
      verified: false,
      installs: 200_000,
      stars: 10_000,
      search_terms: ["powerpoint", "파워포인트", "발표자료"],
    },
    {
      id: "quick-review",
      name: "Quick Review",
      description: "Focused code review for pull requests.",
      tags: ["code-review"],
      verified: true,
      search_terms: ["코드 리뷰"],
    },
  ];

  const res = evaluateRetrieval(entries, {
    searchCases: [
      { lang: "en", query: "create powerpoint slides", match: /pptx/ },
      { lang: "ko", query: "파워포인트 발표자료 만들어줘", match: /pptx/ },
      { lang: "ko", query: "코드 리뷰 해줘", match: /quick-review/ },
    ],
    silenceCases: [
      { lang: "en", prompt: "fix typo on line 42 in README" },
      { lang: "ko", prompt: "이게 뭐야 설명해줘 좀 자세히" },
    ],
  });

  assert.equal(res.search.top1, 3);
  assert.equal(res.search.top1_pct, 100);
  assert.equal(res.search.en.top1, 1);
  assert.equal(res.search.ko.top1, 2);
  assert.equal(res.silence.false_positives, 0);
});
