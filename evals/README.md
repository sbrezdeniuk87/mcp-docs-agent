# Evals

Two suites, both run against the real server and data:

- [Retrieval evals](#retrieval-evals) (`npm run eval:retrieval`): does `search_docs` find the right
  document? No LLM calls.
- [Answer-quality evals](#answer-quality-evals) (`npm run eval:answers`): does the agent the user
  talks to give a correct answer, grounded in the documents, and refuse when they don't have one?

## Retrieval evals

Measures how well `search_docs` finds the right document, so chunk size and a relevance
threshold are chosen from numbers instead of guesses. No LLM calls: only the embedding
model and Postgres/pgvector.

### How to run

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

### Dataset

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

### Metrics

Search returns **chunks**; the dataset labels **documents**. Results are collapsed to unique
documents (best chunk wins, ranks 1..n), after fetching `3k` chunks so one long document cannot
take several of the k slots.

- **hit@k**: any expected document in the top k.
- **recall@k**: share of expected documents in the top k (differs from hit only on multi-doc questions).
- **MRR**: mean of 1 / rank of the first relevant document (0 if not found).
- **hit@1**: the top document is relevant.
- No-answer questions get no hit/recall/MRR (undefined without expected documents); their top
  score is reported for threshold tuning.

### Experiment 1: chunk size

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

### Experiment 2: relevance threshold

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

### Caveats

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

## Answer-quality evals

End to end: every question of [`answers.json`](answers.json) goes through the same agent loop as
the chat (`runAgent`, real MCP server, Claude Haiku 5.5), then the answer is graded.

### How to run

```bash
docker compose up -d
npm run eval:answers                      # no system prompt; generate, then grade
npm run eval:answers -- --system          # with src/prompts/system.ts
npm run eval:answers -- --only q07,q31    # a few questions
npm run eval:answers -- --no-judge        # code graders only (no judge cost)
npm run eval:grade -- evals/results/<ts>_answers_<label>.json            # re-grade saved answers
npm run eval:judge-check -- evals/results/<ts>_graded_<label>.json      # judge vs human labels
```

A run writes two files to `evals/results/`: `<ts>_answers_<label>.json` (answers, tool calls with
their outputs, usage) and `<ts>_graded_<label>.json` (grades + report). Generation and grading are
separate on purpose: generation is the paid, non-deterministic part, so saved answers can be
re-graded with a changed rubric or another judge for the judge's cost only, and judge versions are
compared on identical answers. The graded file records the judge model and a hash of the judge prompt.

### Dataset

[`answers.json`](answers.json): the 31 questions of `retrieval.json` (a test keeps both files in
sync) plus, per question, `expectedFacts` (51 atomic facts in total; only facts a correct answer
must contain, not nice-to-have details) and `shouldRefuse` (true for the 3 no-answer questions).
Some facts need a small inference: "three weeks" vs the 10-working-day rule (q02), "Asia" vs
"flights longer than six hours" (q21), "billing" vs "payments" (q24).

### Graders

**Code-based** (`src/evals/graders.ts`, deterministic, free): run completed (`end_turn`), agent
called `search_docs`, share of expected documents that appeared in tool results, share of expected
documents the answer names by id (citation), tool errors, model calls.

**LLM judge** (`src/evals/judge.ts`, prompt in `src/evals/prompts/judge-prompt.ts`): Claude Opus 5.5,
stronger than the agent, structured output validated with zod
(`{ reasoning, faithfulness 1-5, correctness 1-5, refused }`, reasoning first).

- **faithfulness**: every factual claim is supported by the text the agent retrieved. Judged against
  the retrieved text only, so true general knowledge that is not in the documents counts as
  unsupported. This is the hallucination metric.
- **correctness**: expected facts present (answerable) or quality of the refusal (no-answer).
- **refused**: the answer says the documents don't cover it and gives no answer.

Reported: correctness and faithfulness means, share of answers scored 4+ ("correct", "faithful"),
**false refusals** (refused although the answer was in the documents), **refusal rate** on no-answer
questions, per-tag scores, tokens and cost of agent and judge.

### Judge sanity check

Before trusting the judge, 6 baseline answers (q09, q15, q21, q24, q27, q30: chosen to include
hedged, partly unsupported and refusal answers) were labelled by hand with the same rubric in
[`human-labels.json`](human-labels.json), before looking at the judge's scores for them.

| | exact | within 1 | bias (judge - human) |
|---|---|---|---|
| faithfulness | 6/6 | 6/6 | 0.00 |
| correctness | 4/6 | 6/6 | 0.00 |
| refused | 6/6 | | |

Both disagreements are about **hedged answers**, in opposite directions: q15 ("revenue grew 12%, but
revenue is not income") human 5 / judge 4; q24 ("two approvals, if billing counts as payments")
human 4 / judge 5. The rubric doesn't say how to score a correct fact wrapped in a caveat; a rule
for that would make both graders more consistent. No systematic leniency was found.

**Caveat:** the labels are a draft made by Claude (the assistant that built this eval), not by an
independent human, so this checks rubric consistency more than human agreement. `labeler` in the
file says so; a human review of the labels is still to do.

### Experiment 3: system prompt

Same questions, Haiku 5.5, judge Opus 5.5 (prompt `0ecbe6b1`), **two runs per config** because one
run turned out to be noisy. [`src/prompts/system.ts`](../src/prompts/system.ts): always search first,
answer only from the documents, no general knowledge, cite document ids, say so plainly when the
documents don't answer.

| | baseline run 1 | baseline run 2 | system prompt run 1 | system prompt run 2 |
|---|---|---|---|---|
| correctness (answerable) | 4.93 | 4.75 | 5.00 | 4.96 |
| **faithfulness (answerable)** | 4.61 | 4.29 | **4.93** | **4.93** |
| faithful (F >= 4) | 89% | 82% | 100% | 100% |
| called `search_docs` | 100% | 96% | 100% | 100% |
| **cites expected doc id** | 11% | 36% | **100%** | **100%** |
| false refusals | 0 | 0 | 0 | 0 |
| **refusal rate (no-answer, 3 q)** | 3/3 | **2/3** | 3/3 | 3/3 |
| faithfulness (no-answer) | 5.00 | 3.67 | 5.00 | 5.00 |
| agent tokens in / out | 120k / 11k | 121k / 11k | 148k / 10k | 148k / 10k |
| agent cost per run | $0.018 | $0.018 | $0.020 | $0.020 |
| judge cost per run | $0.41 | $0.43 | $0.42 | $0.42 |

**Conclusion: keep the system prompt** (now used by `npm run chat`).

- **Faithfulness is where the prompt helps.** Without it, Haiku pads correct answers with true but
  unsupported general knowledge: q16 explains MCP from its own knowledge (F3 → F2 across runs),
  q09 adds a "confirm recovery" step and a migration warning, q21 "most flights to Asia are longer
  than six hours". With the prompt these disappear (F 4.93 in both runs, every answer 4+).
- **The baseline's worst failures only showed up in the second run**: q07 misread "what response
  do I get when I request something that does not exist" as a question about its own tool, called
  `read_doc_contents` with a made-up id and never searched (C1, F1); q31 said the documents don't
  cover pizza and then recommended named restaurants from memory (not counted as a refusal, F2).
  "Always search first" and "answer only from the documents" remove both failure modes.
- **Citations**: 11–36% → 100%. Users can check the source; it also makes faithfulness auditable.
- **Refusal without a system prompt was already good in run 1** (3/3), which confirms the retrieval
  stage's decision to leave "no answer" to the LLM instead of a score threshold, but run 2 shows it
  is not reliable (2/3). With the prompt it held in both runs, with no false refusals.
- **Correctness is at the ceiling** (4.75–5.00): the questions are easy for the model once the
  right chunk is retrieved, so this dataset can't separate configs on correctness. Harder questions
  (multi-step inference, conflicting documents) are needed for that.
- Cost: the prompt adds ~380 input tokens per model call (+23% input tokens), $0.002 per run on
  Haiku. The judge costs ~20× the agent per run.

### Caveats

- **Run-to-run noise is large.** Two identical baseline runs differ by 0.32 faithfulness and one
  refusal. Single-run comparisons would be misleading; two runs per config is still little.
  Next: `--repeat N` and report mean ± spread.
- **3 no-answer questions**: the refusal rate moves in steps of 33%. It is a signal, not a rate.
- **Ceiling effects**: correctness and refusal are near 100% for the system-prompt config; the
  dataset can show regressions there but not further improvements.
- **One judge model, judge prompt tuned by the same author** as the dataset and the system prompt.
  The judge could share blind spots with the agent (both Claude). Hand labels are a draft (above).
- Same small corpus and author-written questions as the retrieval evals (see their caveats).

## Next

- `--repeat N` for answer evals, harder questions (multi-step, conflicting documents), more
  no-answer questions, human review of `human-labels.json`.
- Re-run both suites for hybrid search (tsvector + vector + RRF) and/or a re-ranker.
