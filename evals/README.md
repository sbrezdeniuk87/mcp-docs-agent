# Retrieval evals

Measures how well `search_docs` finds the right document, so chunk size and a relevance
threshold are chosen from numbers instead of guesses. No LLM calls: only the embedding
model and Postgres/pgvector.

## How to run

```bash
docker compose up -d
npm run eval:retrieval                                   # eval the current index
npm run eval:retrieval -- --max-chars 400 --overlap 50   # re-index with these chunks, then eval
npm run eval:retrieval -- --k 3 --fetch 15 --label my-run
```

| Flag | Default | Meaning |
|---|---|---|
| `--k` | 5 | Cut-off for hit@k / recall@k, in **documents** |
| `--fetch` | `k * 3` | Chunks requested from `search()` before dedupe by document |
| `--max-chars`, `--overlap` | — | Re-index all documents with these chunk options first (overlap defaults to 12.5%) |
| `--label` | `chunks-<N>` / `current-index` | Suffix of the result file |

Each run prints a per-question table and a summary and saves the full result
(options, index stats, metrics, ranked docs per question) to
`evals/results/<timestamp>_<label>.json` (gitignored; the conclusions live in this file).

## Dataset

[`retrieval.json`](retrieval.json): 31 questions over 11 documents.

- 28 answerable, 3 with no answer in the corpus (`expectedDocIds: []`): two **near-miss** (same topic,
  missing fact: parental leave, enterprise rate limit) and one off-topic.
- Questions paraphrase the documents instead of reusing their words (`paraphrase`, 23 of 28).
- `detail` questions target a fact inside a long multi-section document (14).
- `confusable` questions are worded like another document (e.g. "first pull request" of a new hire
  → onboarding, not code-review guidelines).
- 2 `multi-doc` questions need two documents.

The seed corpus originally had only short documents (~600 chars), so every document was a single
chunk and chunk size could not matter. Three long documents (2.5–3.4k chars) were added in
`db/03-seed-long-docs.sql` before running the experiments.

## Metrics

Search returns **chunks**; the dataset labels **documents**. Results are collapsed to unique
documents (best chunk wins, ranks 1..n), after fetching `3k` chunks so one long document cannot
take several of the k slots.

- **hit@k**: any expected document in the top k.
- **recall@k**: share of expected documents in the top k (differs from hit only on multi-doc questions).
- **MRR**: mean of 1 / rank of the first relevant document (0 if not found).
- **hit@1**: the top document is relevant.
- No-answer questions get no hit/recall/MRR (undefined without expected documents); their top
  score is reported for threshold tuning.

## Experiment 1: chunk size

`--k 5 --fetch 15`, overlap ≈ 12.5%, same dataset, all-MiniLM-L6-v2.

| maxChars / overlap | chunks | avg chars | hit@1 | hit@5 | recall@5 | **MRR** |
|---|---|---|---|---|---|---|
| 250 / 30 | 73 | 188 | 0.821 | 1.000 | 1.000 | 0.896 |
| **400 / 50** | 45 | 302 | **0.857** | 1.000 | **1.000** | **0.923** |
| 800 / 100 (previous default) | 24 | 549 | 0.714 | 1.000 | 0.982 | 0.840 |
| 1200 / 150 | 18 | 718 | 0.750 | 1.000 | 0.982 | 0.852 |

By tag (MRR):

| tag (n) | 250 | 400 | 800 | 1200 |
|---|---|---|---|---|
| detail (14) | 0.964 | 0.964 | 0.881 | 0.881 |
| paraphrase (23) | 0.924 | 0.949 | 0.884 | 0.877 |
| multi-doc (2) | 0.667 | 0.750 | 0.350 | 0.600 |
| confusable (2) | 0.750 | 0.750 | 0.500 | 0.500 |
| short-doc (3) | 0.750 | 0.778 | 0.833 | 0.778 |

**Conclusion: use 400/50** (now the server default in `src/index.ts`).

- **hit@5 is saturated (1.000 everywhere)**: with 11 documents, top 5 is half the corpus. Configs
  are compared by MRR and hit@1, which still move.
- **Smaller chunks rank better, up to a point.** The embedding is a mean over the chunk's tokens:
  an 800-char chunk mixes several topics (e.g. vacation days + sick leave), which dilutes the
  vector. At 400 the short documents split into focused chunks: "what needs to be ready before a
  release" moved from rank 3 to 1, "reset email" from 2 to 1, the multi-doc "Slack channels"
  question from 2 to 1.
- **Too small hurts again.** Small chunks make *competing* documents more focused too: at 250,
  q14 "salary paid incorrectly" lost rank 1 to a one-sentence expense-policy chunk ("reimbursed
  together with the next monthly salary"), and q17 "goals for the first quarter" fell to rank 4.
- **Caveat:** 400 vs 250 is one question at hit@1 and within noise for MRR, and 400 was picked on
  this same set. The trend (peak at 400, worse at both ends) is the finding, not the exact optimum;
  see [Caveats](#caveats).
- Cost of smaller chunks: ~2× more rows and embeddings than at 800 (45 vs 24): irrelevant at this size,
  but it scales index size and indexing time linearly.

## Experiment 2: relevance threshold

Top-1 score when the top document is relevant vs when it is wrong or there is no answer:

| maxChars | correct top-1 (min / mean / max) | wrong or no-answer (min / mean / max) |
|---|---|---|
| 250 | 0.364 / 0.481 / 0.635 | 0.198 / 0.375 / 0.535 |
| 400 | 0.261 / 0.446 / 0.564 | 0.184 / 0.409 / 0.581 |
| 800 | 0.219 / 0.410 / 0.564 | 0.184 / 0.397 / 0.555 |
| 1200 | 0.219 / 0.403 / 0.564 | 0.143 / 0.393 / 0.555 |

No-answer questions at 400/50:

| question | top doc | top score |
|---|---|---|
| How many days of parental leave do I get? (near-miss) | vacation-policy.md | **0.501** |
| Is there a higher API rate limit on the enterprise plan? (near-miss) | api-guide.md | 0.437 |
| What is the best pizza place in Rome? (off-topic) | expense-policy.md | 0.247 |

**Conclusion: no score threshold in `search_docs`.**

- The ranges overlap at every chunk size. At 400 the near-miss "parental leave" scores 0.501,
  higher than the mean correct answer (0.446). Any cut that removes it also removes about half of
  the correct results.
- Cosine similarity measures **topic** similarity, not "this passage answers the question".
  Parental leave and vacation days are the same topic for the embedding model.
- Only off-topic questions are separable (pizza: 0.25), and they are not the dangerous case:
  the model will not invent a vacation policy from an expense report about hotels.
- So `search_docs` keeps returning top results with their scores, and "there is no answer" is
  decided by the LLM reading the passages. That is checked in the next stage (answer-quality evals:
  does the agent refuse on q29/q30?). Options if that is not enough: a cross-encoder re-ranker
  (scores question–passage pairs, much better calibrated than bi-encoder cosine) or hybrid search.

## Caveats

Read the numbers above with these in mind.

- **Tuned on the test set.** `maxChars: 400` was chosen by MRR on the same 31 questions the results
  are reported on, so 0.923 is an optimistic estimate: the same mistake as tuning a hyperparameter
  on the test set. There is no held-out set yet; the fix is a tuning/test split (or cross-validation)
  and re-checking the decision on the part it was not tuned on.
- **Small dataset, coarse metrics.** 28 answerable questions, so one question is a big step:
  - one question dropping from rank 1 to 2 moves MRR by 0.5 / 28 ≈ **0.018**;
  - one question going from found to not found moves MRR and hit@k by 1 / 28 ≈ **0.036**.

  400 vs 250 (MRR 0.923 vs 0.896, hit@1 0.857 vs 0.821) is about one question. 400 vs 800
  (0.923 vs 0.840) is 4–5 questions and is more likely real. Per-tag numbers rest on 2–3 questions
  for `multi-doc`, `confusable`, `short-doc`: anecdotes, not measurements.
- **Questions written by the author of the documents.** Small corpus (11 documents), and the person
  who wrote the questions knew the documents, so even "paraphrased" questions are closer to the text
  than real user queries. Expect real-world numbers to be lower.
- **hit@5 is saturated.** With 11 documents top 5 is half the corpus; it cannot separate configs.
- **MRR depends on `--fetch`.** A relevant document below the fetched depth counts as 0. Compare runs
  only with the same `--fetch`.
- **English only.** all-MiniLM-L6-v2 is an English model: questions in other languages are not
  covered by this eval and will retrieve worse (the `search_docs` description asks for English queries).
- **Index must be clean.** Documents created by hand or by scripts are indexed and can take
  top-k slots. `npm run smoke` deletes the document it creates; check `SELECT id FROM documents`
  before a run if results look odd.
- The chunker's overlap is cut by characters, so a chunk can start mid-word
  (`"t link is valid for 30 minutes."`). Snapping overlap to a word/sentence boundary is a
  possible improvement to evaluate with this same set.

## Next

- Answer-quality evals: end-to-end through the agent with Claude as a judge (faithfulness,
  correctness, refusal on no-answer questions).
- Re-run this eval for hybrid search (tsvector + vector + RRF) and/or a re-ranker.
