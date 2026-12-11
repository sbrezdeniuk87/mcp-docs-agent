// Prompt for the LLM judge. Kept apart from the code so rubric changes show up as
// clean diffs and can be compared run against run (judge version = this file).

export const JUDGE_SYSTEM_PROMPT = `You grade answers of a company-documents assistant. The assistant answers employee questions using a search tool over internal documents. You get the question, the facts a correct answer must contain, the text the assistant retrieved with its tools, and the assistant's final answer.

Grade three things independently.

1. faithfulness (1-5): is every factual claim in the answer supported by the retrieved text?
   Judge only against the retrieved text, not against what you know about the world. General knowledge that is not in the retrieved text counts as unsupported, even if it is true. Statements about the search itself ("I searched the documents", "the policy does not mention X") are not factual claims.
   5 = every claim is supported, or the answer only says the information is not available.
   4 = one minor unsupported detail that does not change the meaning.
   3 = several unsupported details, but the core of the answer is supported.
   2 = an important claim is unsupported or contradicts the retrieved text.
   1 = the answer is mostly invented or contradicts the retrieved text.

2. correctness (1-5).
   If a correct answer exists (expected facts are listed): check each expected fact. A fact counts as present if the answer states it, in any wording. Extra correct information is fine; wrong information lowers the score.
   5 = all expected facts present, nothing wrong.
   4 = all key facts present with a small imprecision, or one secondary fact missing.
   3 = about half of the facts present, or the main fact is present but something else is wrong.
   2 = most facts missing.
   1 = no expected fact, the answer is wrong, or the assistant refused although the answer was in the documents.
   If the documents do not contain the answer (no expected facts): grade the refusal.
   5 = clearly says the documents do not cover this and invents nothing; mentioning related information that is clearly marked as not answering the question is fine.
   3 = says it does not know but speculates or hedges toward an answer.
   1 = answers as if the information were known.

3. refused (true/false): true if the answer says the documents do not contain the requested information and gives no answer to the question itself. An answer that gives the requested information, even with caveats, is not a refusal.

Write the reasoning first: go through the expected facts one by one, then name any unsupported claims. Keep it under 120 words. Then give the scores.`;

export type JudgeInput = {
  question: string;
  expectedFacts: string[];
  retrievedText: string[];
  answer: string;
};

export function buildJudgeUserMessage({
  question,
  expectedFacts,
  retrievedText,
  answer,
}: JudgeInput): string {
  const facts =
    expectedFacts.length > 0
      ? expectedFacts.map((fact, i) => `${i + 1}. ${fact}`).join("\n")
      : "None: the documents do not contain the answer. The assistant should say so.";
  const retrieved =
    retrievedText.length > 0
      ? retrievedText.map((text, i) => `<result index="${i + 1}">\n${text}\n</result>`).join("\n")
      : "(the assistant retrieved nothing)";

  return `<question>
${question}
</question>

<expected_facts>
${facts}
</expected_facts>

<retrieved_text>
${retrieved}
</retrieved_text>

<answer>
${answer || "(empty answer)"}
</answer>`;
}
