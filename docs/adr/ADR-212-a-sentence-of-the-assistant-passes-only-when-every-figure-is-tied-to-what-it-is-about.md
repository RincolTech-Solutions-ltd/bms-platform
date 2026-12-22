# ADR-212: A sentence of the assistant passes only when every figure is tied to what it is about

## Status

Accepted (2026-12-23, issue #1375). Amends ADR-193 (decision 4), ADR-195 (the check of a line), ADR-199 (Explain this) and ADR-211
(how refusals are counted, a remake a cap refuses). All stay in force otherwise.

## Context

The checks asked whether a number was sent, not what it was said of. So "Net income rose by UGX 500,000 to UGX 400,000" passed for a
fall, two percentages could be swapped between a named officer and the business, and a loss could lose its sign.

Reading the 20 saved answers of lending's Explain this against their facts found 7 that the old check accepted with a
claim that was untrue or had nothing behind it. For example: "Officer B holding UGX 14,000,000 across 43 loans" (43 is every loan of
that officer, not those in arrears), "Expenses rose, so net income rose", "the biggest change was in expenses" (lending changed
more), "collected for the first time".

A refusal costs little, because our own sentences are shown. A wrong claim about money or a named officer costs a lot.

## Decision

1. **A line that rewrites one of our sentences makes the same claims** (`core.ai.SameClaims`: the weekly note, Where money is leaking,
   the profit's Explain this). It has the same numbers in the same order, none left out. The words about each number, before it and
   after it, are the same but for a short list that claims nothing. The codes are the same. A word our sentence did not use is
   refused. The leakage rules' own exception stays: the finding's first period may be told first.
2. **Lending's Explain this is read against the figures** (`ExplainClaims`). Every amount is tied to one figure, one period and, for a
   change, its true direction. A loss must be told as one. A count of loans belongs only to its own figure. A word the reader does not
   know refuses the sentence.
3. **Our code works out reasons and ranks, the model chooses among them.** The facts now end with lines such as "Why: net income fell
   mainly because expenses rose" and "Worth a look: Officer B holds the most arrears". "Because", "the most" and "worth a look" pass
   only where our code found the same, and the main reason comes first. "Biggest", "first time", "always" and "never" never pass.
   Nothing new is sent: these lines come from figures already in the request, so the notice (ADR-210) stays true.
4. **The operators' notice counts requests.** A request refused twice is one refusal.
5. **A remake that a cap refuses leaves the old summary** and is tried again after two hours, not at every run.

## Consequences

**Measured on `claude-haiku-5-5`, made-up businesses, every accepted answer read against its facts:**

| Use | Accepted | Accepted but untrue |
|---|---|---|
| Lending's Explain this, new prompt, 20 fresh answers | 18 of 20 | 0 |
| Weekly note, saved answers | 18 of 20 | 0 |
| Where money is leaking, saved answers, every line kept | 17 of 20 | 0 |
| The profit's Explain this, saved answers | 20 of 20 | 0 |

With the old prompt, Explain this fell to 7 of 20 under the new check. The wording of the shared check was fitted to the saved answers
it is scored on, so its three rates are likely, not proven; the 18 of 20 of Explain this is on answers the check had not seen. In
Where money is leaking only the refused line falls back, not the whole answer.

**Worse:** true sentences in words the checks do not know are refused. The 2 refused fresh answers of Explain this were both true.

**Watch for:** a new sentence of the loan checks or the leakage rules needs a true rewording in its test. `figure_not_tied` or
`unknown_word` again and again in `ai_calls.refused_by` means the model has taken to a wording the check cannot follow: change the
prompt, or teach the check the wording with an attack test beside it. Never add a direction, a comparison, a cause or a judgement
to the neutral words. A true pair of reasons can still give a small one more weight than it has; our code offers a second reason only
when it is at least a tenth of the first.
