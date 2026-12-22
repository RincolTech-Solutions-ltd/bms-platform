# ADR-216: Ask your business: a model looks up the records and chooses sentences our code wrote

## Status

Accepted (2026-12-23, issue #1393). Amends ADR-037 (decisions 2 and 8: this use has tools, a port and an allowance of its own) and
ADR-209 (the native Messages adapter it left open is built, for this use alone). Replaces ADR-176 for lending on the screen; the
shop's question box stays as ADR-176 wrote it. ADR-212 is the ground it stands on. The notice it needs is proposed and not in force.

## Context

Owners were told they could ask the assistant anything about their business. The question box of ADR-176 maps a question to one of
four figures and gave no proper answer to five ordinary questions ("Who owes me the most money?"). A prototype with a model that
calls read-only lookups answered them well, and showed what must not go live: it counted 3 late loans when there were 4, sent
borrowers' names and phone numbers abroad, and read up to 32,000 tokens for one question.

ADR-212 had already shown that a checker of words a model wrote keeps leaking: each review found new sentences that were untrue and
passed. The issue asked how strict the wording can be while an answer still reads naturally, and to measure it.

## Decision

1. **The model chooses, our code writes.** It decides which lookups run, with which days, branch, person or order; then which of the
   lines they returned are shown, in what order, one next step, and, when the records cannot answer, one of 17 fixed reasons. Its
   final answer is `{"lines": ["a1", "a4"], "step": "do_a1", "cannot": "none"}`. No word it writes is shown.
   - **Why not free words round filled-in values.** We tried it on 40 of the questions: the model wrote the answer, every amount,
     count, date and code was a reference our code filled in, and any digit, number word or name it typed was refused. The answers read
     warmly. 8 were refused. Of the 32 that passed, at least 6 were false: "Most of that late money sits with M1" (25%), "16 of the
     52 loans due next week were already paid late" (they are late now), "things are moving the right way" (late money had risen),
     and an income said not to cover expenses it covered. A rule about figures cannot see any of these.
   - **What it costs in warmth** is won back by better sentences: a line is a whole thought ("30 of the 67 running loans are late: UGX
     6,350,490, or 18% of what is owed."), a lookup offers the same fact in the words of different questions ("Not everyone is up to
     date: ..." for "so everyone paid?"), and lines that follow each other drop what was just said.
2. **Every sentence is true by itself** (`AskLookups`, 18 lookups). It names its days, branch and person, so a lookup of the wrong days
   shows itself. Counting, ranking, comparing, ties and shares are ours. Equal periods only, and only when BMS held the whole book for
   both. Officers and branches are compared by the part of their money that is late, with at least 5 running loans, and an answer about
   officers can carry the line that late loans are a reason to ask, not proof of poor work. Income and its reasons are `ExplainMenu`'s.
   - **A short form leans only on what is there.** "That is UGX 2,644,723 more than on 23 November" is shown only straight after the
     total it speaks of; after "Oskri owes the most" it would be false. The order is the model's, so `AskEngine.told` decides, and a
     test tries 35,000 random orders.
   - **How it is held.** `AskLookupsTest` reads every sentence back against raw instalments and payments of over 150 made-up
     businesses with sums of its own; a sentence of a shape it does not know fails. While it was written it found two faults: a day
     without its year that could be last January or next, and words for a phone call that put one loan's day beside another's amount.
3. **Lookups are thin and run as the person.** `LoanRecords` (`lending.insights`), `LendingPerformance` and `LoanWatchFindings`
   resolve the caller's own scope on every call, as the screens do, in short read-only transactions under row-level security. An input
   is checked: a code must be one this conversation gave, a day a day. Nothing can write.
4. **Nothing personal leaves.** A question is rebuilt from our own list of 4,600 everyday words, codes and amounts (`AskQuestion`). Names of
   members, staff and branches and loan numbers are matched here first, also a little misspelt, and go as M1, O1, B1. A name that fits
   several is chosen by the person before anything is sent. "Veska Kranz" is not taken for the Veska we have. A misspelt word goes as
   the word it is nearest to; any other word is left out, and the person is told which. Lines go to the model with codes, and what a
   business typed (a kind of expense) as E1. Names come back when the answer is drawn (`AskShown`), last, so a name that looks like a
   token or an order stays a name. The gateway's input screen reads everything once more.
   - **Prompt injection.** Names, notes, purposes and typed words never reach the model, so they can say nothing to it. What a person types
     reaches it as everyday words, and the worst it can do is choose true lines badly.
5. **Conversation.** A follow-up sends the last four questions and answers again, in codes. They live in the memory of the API for 30
   minutes, 500 conversations at most, and are never written to the database or a log. A restart ends them, and a follow-up is then read
   as a new question. `ai_questions` (V195) keeps, for 90 days, who asked and when, which lookups ran and which kinds of line were shown, as
   closed words, tokens, cost, time, and whether the person marked the answer wrong. That is enough to find a bad choice without
   keeping what was said.
6. **Speed and cost.** Events on the request itself: what is being looked at, then the answer. The fixed instructions and lookups come
   first and are cached by the provider. A question may use 60,000 tokens, 45 seconds, 6 turns and 8 lookups; the same lookup asked twice is
   answered from what is held. The allowance is its own, 40 questions a business a day by default, with token and cost ceilings for the
   business and the platform, so this and the other uses cannot use up each other's. A write that fails means the person has left:
   nothing more is read or asked.
   - **One answer after the check, not word by word.** The answer is a list of line numbers and means nothing until it is whole.
7. **When it cannot answer it says so plainly**: off, used up, not reachable, not allowed, or English only. Luganda waits until a Luganda speaker
   has approved it; a question that is mostly words we do not know is not sent.
8. **The switch.** `BMS_ASK_TENANTS` names who may use it, besides the add-on, the business's own switch and the kill switch. While
   `AiNotice.ASK_IN_FORCE` is false, one id at most is honoured, the demo lender's; two are taken for a mistake and let nobody in. The
   proposed notice is `AiNoticeNext`, edition 3; it also drops the uses that send nothing since ADR-212 to ADR-215. Putting it in
   force is one constant, the digests in its test, and the product owner's word.
9. **The model is `claude-haiku-5-5` at low effort.** `claude-sonnet-5-5` on the same 60 questions cost 35 times as much and took twice as
   long. Its choices were no better, and in 7 it asked for the same lookup again until its turns ran out (before decision 6 answered
   that from what is held).

## Measured

60 questions written first (`OwnerQuestions`), on five made-up businesses. Every answer of the last run on Haiku was read against its
records by the author; an independent reading is worth having before real use.

| | Haiku 5.5, low effort | Sonnet 5.5, low effort | Free wording, Haiku (40 questions) |
|---|---|---|---|
| False | 0 of 60 | 0 of the 28 read | at least 6 of the 32 not refused |
| Gives what was wanted | 52 | not counted | not counted |
| Gives part of it | 1 (whether promises were kept: only open ones are known) | | |
| Rightly says it cannot, or asks for English | 7 | | |
| Our own choice shown (`plain`) | 0 | 7 | |
| Time, median and 9 in 10 | 2.9 s, 4.1 s | 5.5 s, 9.3 s | |
| Cost a question, mean and highest | $0.0003, $0.0010 | $0.0110, $0.0305 | |
| Tokens a question, mean and highest | 13,000, 19,700 | 26,000, 47,600 | |

Times are from the developer's machine to the provider, with the records in memory; the database adds its reads.

## Consequences

**Better:** an owner asks in their own words and gets a true answer with names, amounts and the loan one tap away, in about three seconds and for
under a tenth of a US cent. New questions are often answered by lines that are already there.

**Worse:** the assistant can say only what a lookup has a sentence for, and a new kind of answer is a new sentence with its reader in the
test. It can still choose a true line that is beside the question, which is what "This answer is wrong" and `ai_questions` are for. The
figures of single borrowers go abroad as codes. A provider that is not Anthropic cannot serve it.

**Watch for:** a name that is also an everyday word and not one of the business's own ("May") goes as that word. Amounts and dates of a
borrower could still point to them for somebody who knows the business. `cannot` answers that grow show which lookups are missing. The
API must run as one process, or a follow-up may land where its conversation is not known, and be read as a new question.
