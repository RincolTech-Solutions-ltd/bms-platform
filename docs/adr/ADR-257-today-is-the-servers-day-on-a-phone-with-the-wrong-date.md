# ADR-257: Today is the server's day, also on a phone with the wrong date

## Status

Accepted (issue #1842, from the review of #1830). Builds on ADR-067 (offline entries), ADR-152 (payments kept offline), ADR-231 (the day in a form) and ADR-253 decision 15.

## Context

The web app took "today" from the phone's clock, in the business's time zone. A cheap phone often has the wrong date. With a phone a day behind and online, a payment of a sale went out with the
phone's day as `paid_on` and was saved one day early, and a payment of a sale that counts when it is paid was refused. The form called that day "Today", so nobody could see it. With a phone
a day ahead the same payment was refused as one in the future. The server's time was already known: every answer carries it (`api/server-time.ts`, issue #1734).

## Decision

1. **One source of now.** `businessNow()` in `api/server-time.ts` is the server's time while it is known, and the phone's clock otherwise. `businessToday()` and `useBusinessToday()` read it, so
   whatever works out "today" means the same day by it at that moment. Nothing that the business dates reads the phone's clock itself. A period that a page keeps from when it was opened (insights, evaluation,
   damage share, profit) stays on those days until it is chosen again or the page is opened again, as before.
2. **The time of a new entry comes from the same source**, online and offline: a sale, a payment, every other entry that the outbox can hold, and a stock count. So the day in the form and the day the server takes from
   `occurred_at` are one day. An entry that is on the phone already keeps the time it has, and a request that may have arrived is sent again as it was.
3. **Known** means heard while this page is open, with the phone's clock and the page's own clock in step since. When the phone's date was moved, or the phone slept for more than an hour, the phone's clock counts until the server
   answers again. The page asks when it is looked at again, and the ping of every half minute is heard too. An open form is drawn again when the time turns out to be another.
4. **Offline with a clock that is wrong for certain**, the note of the form adds: "The date or time on this phone is wrong. Set it right in the settings of the phone before you save." Certain is: more than 2
   minutes behind the server's time now or at the last contact (what the server refuses as `offline_clock_behind`), or more than an hour ahead of the server's time. The words go when the clock is put right.
5. **The outbox still waits by the phone's clock**, so the time of an entry never holds back its first try.
6. **A form is for the business day it was opened on, and only a correction of the clock moves that day.** A day nobody chose is empty in the draft. Beside the draft stands the moment the form was opened, and the
   day is worked out from that: by the time of the server if it was known then, else by the phone until the server is heard, and then put right by as much as the phone is wrong. So a form opened at 23:55 on a phone that is a
   day behind is for that evening, also when the server is heard at 00:05. From then on nothing moves the day, neither a normal midnight nor a sleep: what was opened in the evening shows "Yesterday" after midnight, as
   before this record, and Savings keep the figures and the token of their evening (ADR-130). A day somebody chose never moves. One hook has the rule, `useDayDraft`: expenses, savings, banking, withdrawals,
   advances and their repayments, Buy stock, Move stock, supplier invoice, supplier credit note, goods received and landed cost; the day to pay off a loan follows it (`useOpeningDay`). A form with something typed in it that
   is opened again is the same form and keeps its day. One that was only looked at is opened anew. Once sent, and for as long as it may be recorded, an untouched day is the day it went for: one key is one entry.
   **The moment of opening goes wherever the draft goes:** to the form of another advance or invoice chosen after midnight (`handTo`), to a new key, to another tab, and back from a shop that was left. **A settled day is never
   later than today by the server:** where the phone's clock ran ahead as the form was opened, the next answer puts it right. **A draft that an older version left** does not say who chose its day. A day that is today on the
   phone nobody chose, since no cash form takes a later one, so the form counts as opened now. Any other day stays, and the form says "It will be dated 24 Dec. Check the date before you save it." The payments of a sale, of an account and of a supplier are for today unless a day was chosen,
   also past midnight, as before (ADR-231 decision 6).
7. **Save waits for the server when the time is in doubt.** After a long sleep and with the internet on, a tap on Save asks the server for its time and waits up to 4 seconds (`useOnTime`), then saves with what is known, without a second
   tap. When the answer changed an amount that the form fills in by itself (savings, banking), or the form now asks for more (why an earlier date), nothing is sent and every form says why where it shows its errors: "It is another
   day now." only when that is the reason. **A page that is left while Save waits** still saves once the answer is there, or after the 4 seconds with what is known. When the answer says that it is another day than the form showed,
   nothing is sent: the app says which entry was not saved and that it is another day now, and what was typed is still in the form. An app that is closed in those seconds has sent nothing, and the form keeps what was typed.
8. **Only our own server tells the time.** The answer to that question is believed when it came from our server (`notOurServer`, ADR-222), never the sign-in page of a shop's wifi.
9. **An entry kept on the phone remembers whether somebody chose its day** (`dayChosen` beside its draft). When the server refuses it for its time, Fix opens the form with a day nobody chose empty, so it is for today, as the
   server's words ask; a chosen day stays. An entry refused for another reason keeps the day it has. An entry kept by an older version does not say whether its day was chosen: one that was
   today on the phone as it was made nobody chose, and any other day stays with the same words, "It will be dated 24 Dec. Check the date before you save it."
   One more day stays, with those words: of an entry refused because the phone's clock was behind, made on the same business day on which the phone was last online before it, and **less than an hour before that by its
   own clock**. Such a clock is most likely off by minutes, so the day it was made is a better guess than today. Made today it is for today, with nothing to check. The clock is behind by at least the time between the two, so with an hour
   or more between them it is for today: a phone that is a day behind, online yesterday at 20:00 and used today at noon, writes yesterday 12:00. Such a phone used at nearly the same hour as it was last online cannot be told
   from one that is minutes behind, and there the words to check the date are what helps.
10. **The lending forms, a new order and a quotation follow decision 6 too** (issue #1846): a repayment, a disbursement, the funding of an investment, a renewal, the delivery day of an order, and the last day of a quotation,
   which is counted from the day the form was opened on (30 days later). Save waits as in decision 7, with the name of its own button in the words ("tap Record repayment again"). A renewal whose day turns out to be another is
   looked at first, since its interest and what is left are those of the day. A renewal fee handed back shows no date and is of today, so it waits too.
   - **What the server does with these dates:** it refuses one after today (`value_date_in_future`) and takes an earlier one as it comes, with no reason asked. The disbursement date sets every due date, and the date of a
     repayment decides the interest, the penalties and the nights in arrears, so a phone a day behind moved them by a day without a word. The server cannot tell that from a date that was meant, so the form has to be right.
   - **A lending draft opened again on a later day still starts on today and says so** (issue #670), chosen or not. Only the same day by the server counts as the same day. A draft that was sent keeps what it went with.
   - **An order left open past midnight** keeps its delivery day, which is over: the form says "The delivery day cannot be before today." and the person chooses, as before. A delivery day that was taken out stays out.
   - An order or a quotation that an older version left is read as in decision 6, with "The delivery is on 24 Dec." or "The prices are offered until 24 Dec." before "Check the date before you save it."

## Consequences

- The day that is saved is the day the form shows, with a phone that is a day behind or a day ahead, online and offline after the page has heard the server.
- Reports, lists and the day windows open on the business's day too. One that is open already keeps the period it was opened with (decision 1).
- How old an answer is (`dataUpdatedAt`) is still measured by the phone. Where such a moment is compared with a day of the business, it goes through `businessNow(moment)`.

## To watch

- **The shop in use** is still kept by some supplier forms as if it had been chosen: issue #1552.
- **An app opened with no network** knows only when it last heard the server. A clock behind that is found, and its entries are refused as before, now with the words above while the form is open. A clock that is ahead cannot be
  found: a payment dated tomorrow is refused when it is sent, and an entry without a day of its own is taken as made when it arrives (ADR-067 decision 13).
- **A phone that was asleep and a phone whose date was moved look the same** to a page that had not heard its server when the form was opened. It is taken for a sleep, since that is common. So a form opened with no network on a
  phone a day behind, whose date is put right before the server is heard, keeps the earlier day. The form shows that day.
- The time a price was read (`prices_as_of`) is still the phone's, but never later than the sale itself.
