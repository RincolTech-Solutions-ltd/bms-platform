# ADR-220: Ask your business: a model looks up the records and chooses sentences our code wrote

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
   - **What it costs in warmth** is won back by better sentences: a line is a whole thought ("30 of your 70 running loans are late: UGX
     4,710,490, or 14% of what is owed on the 70."), a lookup offers the same fact in the words of different questions ("Not everyone
     has paid: ..." for "so everyone paid?"), and lines that follow each other drop what was just said.
2. **Every sentence is true by itself** (`AskLookups`, 18 lookups). It names its days, branch and person, so a lookup of the wrong days
   shows itself. Counting, ranking, comparing, ties and shares are ours. Equal periods only, and only when BMS held the whole book for
   both. Officers and branches are compared by the part of their money that is late, with at least 5 running loans, and an answer about
   officers can carry the line that late loans do not prove poor work. Income and its reasons are `ExplainMenu`'s.
   - **A short form leans only on what is there.** "That is UGX 2,644,723 more than on 23 November" is shown only straight after the
     total it speaks of; after "Oskri owes the most" it would be false. The order is the model's, so `AskEngine.told` decides, and a
     test tries 35,000 random orders.
   - **How it is held.** `AskLookupsTest` reads every sentence back against raw instalments and payments of over 150 made-up
     businesses with sums of its own; a sentence of a shape it does not know fails. While it was written it found two faults: a day
     without its year that could be last January or next, and words for a phone call that put one loan's day beside another's amount.
3. **A sentence says how far the records go.** The first build said "The branch manager's colleague is not the officer of any loan" and
   "No borrower paid anything in October" of a business that joined BMS in November: true of what was read, false of the business. The
   independent review of PR #1415 found it. So each lookup begins with its `Cover`, and `AskFound.Builder` puts it into every line; no
   template can forget it.
   - **What the person may not see**: "At Lakeside, ...", "In the branches you can see, ..." or "Among the loans you can see, ...". A
     branch they may not see cannot be asked about.
   - **Days before the business came to BMS**, or before older loans were last brought in: "As far as BMS knows, ... Your full records
     start only on 20 November."
   - A line that follows another of the same lookup may leave the cover out, but never one with no, none, nothing, nobody, never, not,
     first or only in it.
   - **A payment on another loan** is told as that, in the list of who has not paid and in the call list, so that the two never seem to deny
     each other (issue #1430).
   - **Today is not over.** What is due today is told with what was paid of it already. Who has not paid is worked out for the days that are
     over, from what is still owed now, and a person who paid a part today is told as such. A payment that is not entered is "not
     recorded", never "not made". Today is not compared with a whole day.
   - An input a lookup does not take (an officer, for applications) is refused, never ignored.
   - **How it is held.** The made-up businesses of `AskLookupsTest` also have loans that were left on paper, and people who see one branch or
     only their own loans. A sentence without a cover is read against the whole truth, so one that forgets its cover fails.
   - **A past day is worked out, never read from what was recorded then** (issue #1435). On the live demo lender the late money "is UGX
     23,286,254 less than on 23 November", and it had risen: payments made by that day had been typed in a month later, and the nightly
     snapshot still held those loans as late. A real lender records payments days late all the time. `Positions.lateOn` takes the schedules
     and the payments by the day they were made, leaves out a payment that was reversed and a loan whose bring-in was undone, and answers nothing for a day on which BMS did not
     hold the whole book. The morning brief and Explain this use it too.
   - **A payment is told of its loan** (issue #1457). "All recorded payments come to ..." stood right after a running loan on which nothing
     was paid: the money was that of two closed ones. `LoanRecords.Story` gives payments and habits loan by loan, and `AskLookups` tells
     the running loan first, each by itself where there are several, and other loans only as such.
4. **Lookups are thin and run as the person.** `LoanRecords` (`lending.insights`), `LendingPerformance` and `LoanWatchFindings`
   resolve the caller's own scope on every call, as the screens do, in short read-only transactions under row-level security. An input
   is checked: a code must be one this conversation gave, a day a day. Savings and investments also need `lending.savings.read` and
   `lending.investments.read`, as the morning brief asks. Nothing can write.
5. **Nothing personal leaves.** A question is rebuilt from our own list of 4,600 everyday words, codes and amounts (`AskQuestion`). Names of
   members, staff and branches and loan numbers are matched here first, also a little misspelt, and go as M1, O1, B1. A full name with a
   number in it ("Mukasa John 2", issue #1430) is matched before anything is done to numbers, and wins
   outright; where a number stands after a name that others have with a number, who is meant is asked. A number nobody has is asked about
   too, also when one person alone has the rest of the name: "what should I say to Okot 45" gave a message with the debt of Okot 77. Now it
   asks "Do you mean Okot 77?" first, and the answer says that "Okot 45" was read as "Okot 77". A date, a sum, a share or a count after
   a name ("5 december", "3 worst loans") is no part of it. The figures of the whole question
   count together, on whichever side of a name they stand, and in doubt a number is left out and the person told. Round sums, up to
   three whole years, dates, percentages and counts of days or people stay together ("compare 2025 with 2026", "between 100000 and 500000"):
   a question made of nothing else is no phone number. A name that fits
   several is chosen by the person before anything is sent; where two names do, each is asked about once, and the picks are kept in the
   conversation until the question is understood. "Veska Kranz" is not taken for the Veska we have. A misspelt word
   of lending ("borowers") goes as that word and the person is told how it was read; any other word is left out and the person is told
   which, and asked for the name when the question is about it. Words were first put right against the whole list, and "juma" went as
   "jump" without a word to anybody. Phone, ID and account numbers are found however they are split or spelled, with the check of issue
   #1364, now shared in `TypedNumbers`; a round sum of money stays. Lines go to the model with codes, and what a
   business typed (a kind of expense) as E1. Names come back when the answer is drawn (`AskShown`), last, so a name that looks like a
   token or an order stays a name. The gateway's input screen reads everything once more.
   - **Prompt injection.** Names, notes, purposes and typed words never reach the model, so they can say nothing to it. What a person types
     reaches it as everyday words, and the worst it can do is choose true lines badly.
6. **Conversation.** A follow-up sends the last four questions and answers again, in codes. They live in the memory of the API for 30
   minutes (looked at every minute), 500 conversations at most, and are never written to the database or a log. A restart ends them, and a follow-up is then read
   as a new question. `ai_questions` (V195) keeps, for 90 days, who asked and when, which lookups ran and which kinds of line were shown, as
   closed words, tokens, cost, time, and whether the person marked the answer wrong. That is enough to find a bad choice without
   keeping what was said.
7. **Speed and cost.** Events on the request itself: what is being looked at, then the answer. The fixed instructions and lookups come
   first and are cached by the provider. A question may use 60,000 tokens, 45 seconds, 6 turns and 8 lookups; the same lookup asked twice is
   answered from what is held. The allowance is its own, 40 questions a business a day by default, with token and cost ceilings for the
   business and the platform, so this and the other uses cannot use up each other's. What a question
   holds while it runs is priced as the dearest way to use it, at most 12,000 of its tokens written. A write that fails means the person
   has left: nothing more is read or asked, and what was held is given back.
   - **One answer after the check, not word by word.** The answer is a list of line numbers and means nothing until it is whole.
8. **When it cannot answer it says so plainly**: off, used up, not reachable, not allowed, or English only. Luganda waits until a Luganda speaker
   has approved it; a question that is mostly words we do not know is not sent.
9. **The switch.** `BMS_ASK_TENANTS` names the businesses that may use it, besides the add-on, the business's own switch and the kill
   switch. Being named is an offer and no more (issue #1465): a business may ask once **its own administrator has accepted the notice that
   tells of this use**, edition 3, word for word (`AiNotice.tellsOfAsking` compares the stored digest). An acceptance of an earlier
   edition, or of the text for a shop alone, does not count.
   - **What keeps a wrong id from sending a client's records.** Before the notice was in force only one id was honoured, and its business
     had to be marked in the database as made up. Now three people have to act for one business, each on their own screen: the operator
     names it on the host, the operator switches its add-on on, and its administrator reads the text and accepts it. A wrong id shows
     that administrator a line on Home and sends nothing. The column `tenants.made_up` stays, for the record, and is no longer read.
   - **Between the offer and the acceptance** the administrator sees one line on Home that leads to the notice; the box is not drawn, and
     Help keeps the question box of ADR-176. One who switched the assistant off after reading a notice has decided, and sees nothing.
   - **A business on the earlier edition** keeps every use it has (ADR-210 decision 3), and nothing new is sent for it.
   - Edition 3 also leaves out the uses that ask no AI since ADR-212 to ADR-215. The product owner approves its words before it merges.
10. **The model is `claude-haiku-5-5` at low effort.** `claude-sonnet-5-5` on the same 60 questions cost 35 times as much and took twice as
   long. Its choices were no better, and in 7 it asked for the same lookup again until its turns ran out (before decision 7 answered
   that from what is held).

11. **The screen says what an answer is about.** A question goes with the branch chosen at the top; a lookup that takes a branch is of that
   one unless the question names another or all, and what is told of every branch then begins "In all your branches, ...". The amount that
   stands large over an answer is set by our code beside the first sentence and must be one of that sentence; the branch named beside it is
   the one that line counted, never the one on the screen. The two questions offered under an answer are ours (`AskNext`), and only where
   something is known to answer them, as each uses one of the day's. A lookup gets its tick when it has returned, once. A message ready to
   copy tells a borrower all they are late with, or no sum at all to a person who may not see all their loans, and always has the
   borrower's name in it, but for a person who may not read the name.
   - **Short, for a phone in the street.** A general question gets four lines at most, each one fact of about 20 words or fewer, with the
     rest behind its arrow. Two periods are told in rows, earned, spent and left over, both amounts in each; when the model looks up two
     periods one by one, `AskEngine` sets them side by side. A month or year that still runs stands beside the same days of the earlier
     one, "1 to 23 November" beside "1 to 23 December"; when whole ones are asked for, a last row says which is not over. Over two
     branches side by side stand both their names. On the screen the rows are a small table (`AskFound.Table`), the sides named once at the
     top; the model and the conversation keep them in words (issue #1457). What figures leave out (costs of no branch) is said once, in the small print.
   - **Calling.** A person in the call list has a Call button when the one who asks holds `lending.members.contact` in the loan's branch
     (ADR-064, as the late loans do since ADR-218). The number is read after the model is done, for the screen alone: it is in no prompt, no
     conversation and no log.
   - **The help article** is shown only where the phone has seen the box offered, and Ask BMS leaves it out, so no business reads of it before
     it may use it.
   - **What stays, and for whom.** Answers live in the app's memory, with the time, so that Back from a loan finds them (ADR-159): of the
     person who asked, until the end of the business day or Clear. Nothing is written to the phone but whether the box was offered
     before, so that being offline can be said.
   - **A shared phone.** Only a sign-out on purpose emptied that memory. When a session ended by itself, everything the last person had read,
     on every screen, was still there for the next one who signed in without the app loading again. It is now emptied in one place
     (`onPersonLeft` in `auth/session.ts`) when a session ends in any way and before another person's token is used.

## Measured

89 questions (`OwnerQuestions`) on made-up businesses. The first 60 were written before the build; the last 29 after the independent review of
PR #1415, on what those had left out: a business that came to BMS last month, a manager of one branch, a loan officer, money paid today,
phone numbers, and a new question after one about an officer. Every answer of the last run was read against its records by the author and by an independent reviewer. All 89 with their answers are in `backend/src/test/resources/ask/owner-answers.json`.

| | Haiku 5.5, low effort, 89 questions | Sonnet 5.5, low effort, first 60 | Free wording, Haiku (40 questions) |
|---|---|---|---|
| False | 0 of 89 | 0 of the 28 read | at least 6 of the 32 not refused |
| Gives what was wanted | 74 | not counted | not counted |
| Rightly says it cannot, asks who is meant, or asks for English | 15 | | |
| Our own choice shown (`plain`) | 0 | 7 | |
| Time, median and 9 in 10 | 2.1 s, 3.2 s | 5.5 s, 9.3 s | |
| Cost a question, mean and highest | $0.0003, $0.0010 | $0.0110, $0.0305 | |
| Tokens a question, mean and highest | 13,100, 21,900 | 26,000, 47,600 | |

**The author's count has been wrong twice, so read it with care.** On 60 questions he found none false, and the review found faults of
decision 3 that no question had asked about. On 85 he again found none, and an independent reading of the same answers found 3 false, 6
misleading and 3 of little use: "No loan is late" of a place where only the officer asked about had no loan; "no payment recorded yet"
of a borrower who had paid on another loan; an amount told with the age of its oldest part alone; and a branch's net income without the
costs recorded for no branch. Each is put right with a reader or a test of its own. The 22 answers those faults could touch were asked
again, the others were replayed from the model's saved choices, and a third independent reading accepted all 85. It also found that a
call list of one officer did not name them, which no question had shown; the heading does now, and question 86 asks it. Questions 87 to
89 came from trying the live demo lender (issue #1430); the author alone has read those three.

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
