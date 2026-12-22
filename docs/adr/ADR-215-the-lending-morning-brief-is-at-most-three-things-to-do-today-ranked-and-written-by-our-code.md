# ADR-215: The lending morning brief is at most three things to do today, ranked and written by our code

## Status

Accepted (2026-12-22, issue #1377). Amends ADR-037 (decisions 3, 5 and 6 for lending's daily brief: the facts port, the catalogue, the
stored brief and its job end), ADR-193 and ADR-199 (whom a note about loan officers leaves out), and ADR-209 and ADR-211 (a refused
brief made again: the shop's only). ADR-212 stays: Explain this still lets the model choose. The shop's brief is unchanged until #1386.

Amended 2026-12-23 (issue #1401): the brief covers the branch chosen at the top; see the amendment at the end.

## Context

The brief was true, and read like a form: up to seven lines such as "High priority. Arrears (UGX ...); PAR 1 (19.0 percent). Suggested
action: Review the oldest arrears cases this week." It sat on the Insights page, not on Home. A lending owner reads it first thing in
the morning, on a phone, and needs to know what to do.

## Decision

1. **At most three points, the most important first.** Each says what is happening, why it matters today, and one thing to do, which is
   the link to the screen where it is done. A day that needs nothing is one line. No "PAR", "arrears" or "priority". The advisory
   line is small, under the points.
2. **Seven kinds of point** (`MorningBrief`): what is due today and not paid, what is late, investments that have ended and are not paid
   back, approved loans not paid out and investments that end soon beside what is due in, applications waiting, a large loan that ends within 14 days, and a week in which a quarter or more
   of everything owed falls due. A fall in payments against last month is said with what is late, as its reason.
3. **The rank is the money at stake times how soon something must be done.** Due today counts four times, newly late money twice, money
   late for over 90 days once. Money going out counts half, or a quarter when enough is due in, and applications half after three
   days, else a quarter. Money already owed to investors counts twice and always comes before money going out. Late money of a
   hundredth or more of what is owed is always told, and before any application. A point of under a five-hundredth of what is owed is left out when there is another.
   - **Old debts are told in full on Mondays**, and the day after a loan passes 90 days. On other days they are left out of what is late.
     When they are a tenth or more of what is owed and no point mentions them, a plain line does: "Another UGX 4,000,000 is on 2 loans
     more than 90 days late." The brief never says that nothing changed on them: payments, waivers, reversals and reschedules are kept
     in different places, and a check that misses one makes the sentence untrue.
   - **Deciding is asked of who may.** "Decide" opens the first application the person may approve: the right in its branch, and neither
     sent in nor appraised by them. Otherwise it says to ask for a decision.
4. **No AI is asked.** We compared the model's choice of points with ours on 20 made-up businesses, corrected our rank by what it
   did better, and compared again on 20 new ones (`claude-haiku-5-5`, 40 calls).
   - First trial: it was right that a fall in payments beside what is late adds little, and that a loan promised comes after money
     that is late. Both are now in our rules.
   - Second trial: 18 of its 20 choices held only points from our own three. The order differed mostly because it puts anything due
     today first, even UGX 180,000 beside UGX 11,632,573 late. Once it left out a loan of UGX 40,600,000 ending that week for an
     investment of UGX 750,000. In no case did it tell the owner something ours missed.
5. **Written each time it is opened**, from the live book, in the scope the Insights page gives the person (`MorningFigures`). So it is
   always there. The card shows its day, by the server's clock; a page left open or without a network past midnight says "Yesterday's brief", shows none of its
   points and asks again. Nothing is stored: `lending_ai_briefs` is neither read nor written, and a brief stored in the
   old words cannot show. V194 deletes the ended job's row.
6. **A member's name** is shown only for a loan in a branch where the person holds `lending.members.read`; otherwise the loan's number.
   A link the person may not open is not offered. Nothing about anybody is sent anywhere.
7. **Like is compared with like.** A month is set against the same full days of last month, never today, never before the eighth, and
   only when BMS held the whole book for all of both: the day a paper register was brought in must not read as a rise.
8. **The brief stays part of the assistant's add-on**: a business with the assistant off gets none. It is on Home, first, and on Insights.
9. **The platform's own staff are no loan officers.** A staff account whose email is a platform operator's (`StaffDirectory.platformStaff`)
   is left out of the officer facts of Loans to watch and of the officers of Explain this. Its loans still count for the business, and
   the checks on cash receipts still name it. The brief itself speaks of no officer.

## Consequences

**Better:** the owner sees what to do, on Home, with the screen one tap away. The brief costs nothing, sends nothing, and cannot fail
because of a provider. The prompt, the catalogue, the validators, the aliases, the facts port and their tests are gone.

**Checked:** `MorningBriefTest` reads every sentence back against the instalments and payments of 20,000 made-up businesses.
`MorningBriefIT` builds ten businesses through the staff routes and reads the same words, and the rows behind each link add up to the
amount told.

**Worse:** the book is read each time Home opens (kept a minute on the phone). The notice (ADR-210) still lists lending's morning brief
as sending figures, until the product owner approves new words. Staff of ours who sign in with an email that is no operator's are not
recognised.

**Watch for:** a new sentence goes with its shape and its truth in `MorningBriefTest`. A new point needs a weight, a link and a business
in the samples. Penalties are not in the amounts, as on the Insights page, and the small line says so.

## Amendment (2026-12-23, issue #1401): the brief covers the branch chosen at the top

Decision 5 gave the brief every branch the person may see, while the Lending card under it on Home counted only the branch chosen, so
one page told two late totals and nothing said why. The brief now takes `branch_id`, as Home's card and the Insights page do: one branch
chosen, and it speaks of that branch; All branches, and it speaks of all of them. The card names what it covers beside its day, the small
line says "It covers only the branch chosen.", and the rows behind a point open for the same branches.

**Better:** the two late totals of Home are of the same loans. **Worse:** an owner who keeps one branch chosen is not told of another
branch's late loan until All branches is chosen; the name beside the day is what tells them.
**Watch for:** the two can still differ in two said ways: the card counts penalties and the brief does not, and on most days the brief
tells loans more than 90 days late apart ("besides 4 more than 90 days late"). What each counts has not changed.
