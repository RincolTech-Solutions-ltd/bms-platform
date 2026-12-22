# ADR-211: An answer our check refuses names its rule, is asked for once more, and is measured on real answers

## Status

Accepted (2026-12-22, issue #1371). Amends ADR-037 (the brief's prompt), ADR-193 (decision 4, the length of a line), ADR-195 (the
order of a line's figures) and ADR-209 (what the operators are told, which stored summaries are made again). All stay in force
otherwise.

Amended by ADR-215 (issue #1377): lending's morning brief makes no call, so only the shop's is made again.

## Context

With ADR-209 the provider answered, and our own check refused the first four real answers: two morning briefs and two weekly
notes. Nothing recorded which rule refused them, and the prompts and rules had only ever met answers we wrote ourselves.

213 real answers of `claude-haiku-5-5`, for made-up businesses only, through the application's own adapter, prompts and checks,
gave these causes:

| Use | Rule | Cause |
|---|---|---|
| Lending brief (0 of 4) | `fact_topic_mismatch` | Prompt unclear. A finding may cite only the facts of its topic, and nothing told the model which those are. It put "principal going bad" under write-off review, for example |
| Weekly note | `too_long` | Rule wrongly strict. A line could hold 240 characters; our own sentence on a loan officer holds up to 330. The higher the money at risk the higher the finding ranks, so an officer is usually among the three |
| Where money is leaking, the profit's Explain this | `direction_mismatch` | Answer wrong, or not provable: "against UGX 320,000" told as "well above", and sales that fell told as "up from" |
| The same two | `number_order` | Rule wrongly strict in one case: the finding's own period told first ("In the last 4 weeks, ...") |
| Lending's Explain this | `too_long` | Answer too long, 2 of 20 |

A prompt that gave a limit in words and characters made the model count them: 3 of 20 weekly notes then ran out of tokens.

## Decision

1. **Each fact's line names the topics that may cite it.** The line also carries the fact's changes, and a change of nothing is left
   out. The check is unchanged. A schema that lists the facts of each topic also works (20 of 20), but a brief then costs about
   14,500 tokens instead of 6,200, more than half of a business's default day, so it is not used.
2. **A line of the weekly note may hold 400 characters**, as one of Where money is leaking. The length keeps the card readable and
   guards no fact. Every other rule is as it was.
3. **A leakage or profit line may tell its finding's first period first**, word for word. Any other number out of order, another
   period told first, or a period told twice is refused as before.
4. **Every refusal names its rule.** Each check returns a closed word. `CheckedCall` hands it to `AiGateway.checked`, which keeps it
   in `ai_calls.refused_by` (V192), logs it, and counts it. A word of any other shape is stored as `unknown_rule`, so no text of an
   answer can get there.
5. **The operators are told** when three requests in a row of one use end refused (counted by request since ADR-212), over every business: `ai.refused_alert`, once a
   day for each use. An answer that is used clears the count; an answer that merely arrives does not.
6. **One more try.** A refused answer is asked for once more, with the rule's name added to the request and nothing of the answer.
   It is an ordinary call, held against every cap; when a cap refuses it, the first refusal stands. There is never a third.
7. **A refused brief or note is made again after a fix, once.** Each stored summary carries the edition of the prompt, schema and
   check (`EDITION` in its store). A row refused by an earlier edition does not settle its day or week. The next run replaces it,
   whatever comes of it, and a trigger holds the same edition to one replacement. Whoever mends a prompt, a schema or a rule raises
   the edition.
8. **A change to a prompt or a check is measured on real answers** before it merges: the `*RealAnswersTest` beside each writer, 20
   made-up businesses each, at least 18 accepted. They cost money and run only with a key, never in CI (runbook, section 6).

## Consequences

**Better:** accepted of 20: lending brief 20, weekly note 20, lending's Explain this 18, shop brief 20, Where money is leaking 19,
the profit's Explain this 20. The next fault says its own name.

**Worse:** a refused answer costs a second call. Tokens a call, thinking included (mean, highest): lending brief 6,160 and 6,905,
shop brief 4,293 and 4,759, lending's Explain this 2,404, the profit's 1,989, Where money is leaking 1,446, weekly note 1,276.

**When a business's daily cap is reached:** the jobs run first (the brief from 06:00, the note on Monday from 07:00), so what a
person asks for later in the day loses first, and the card then says that the assistant has used its allowance for today and shows
the app's own words. At the default 20,000 tokens a lending business has room for the brief, the note and about four Explain this,
or about two when the brief needed its second try. A brief refused by the cap keeps the automatic summary for that day; a weekly
note keeps the plain sentences for that week.

**Watch for:** what each figure is said of was not checked here; ADR-212 ends the uses it mattered for. The naming suggestions and the evening notes do not report
their refusals here yet.
