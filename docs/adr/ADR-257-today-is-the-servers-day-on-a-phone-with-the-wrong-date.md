# ADR-257: Today is the server's day, also on a phone with the wrong date

## Status

Accepted (issue #1842, from the review of #1830). Builds on ADR-067 (offline entries), ADR-152 (payments kept offline), ADR-231 (the day in a form) and ADR-253 decision 15.

## Context

The web app took "today" from the phone's clock, in the business's time zone. A cheap phone often has the wrong date. With a phone a day behind and online, a payment of a sale went out with the
phone's day as `paid_on` and was saved one day early, and a payment of a sale that counts when it is paid was refused. The form called that day "Today", so nobody could see it. With a phone
a day ahead the same payment was refused as one in the future. The server's time was already known: every answer carries it (`api/server-time.ts`, issue #1734).

## Decision

1. **One source of now.** `businessNow()` in `api/server-time.ts` is the server's time while it is known, and the phone's clock otherwise. `businessToday()` and `useBusinessToday()` read it, so every
   form, list and report means the same day by "today". Nothing that the business dates reads the phone's clock itself.
2. **The time of a new entry comes from the same source**, online and offline: a sale, a payment, every other entry that the outbox can hold, and a stock count. So the day in the form and the day the server takes from
   `occurred_at` are one day. An entry that is on the phone already keeps the time it has, and a request that may have arrived is sent again as it was.
3. **Known** means heard while this page is open, with the phone's clock and the page's own clock in step since. When the phone's date was moved, or the phone slept for more than an hour, the phone's clock counts until the server
   answers again. The page asks when it is looked at again, and the ping of every half minute is heard too. An open form is drawn again when the time turns out to be another.
4. **Offline with a clock that is wrong for certain**, the note of the form adds: "The date or time on this phone is wrong. Set it right in the settings of the phone before you save." Certain is: more than 2
   minutes behind the server's time now or at the last contact (what the server refuses as `offline_clock_behind`), or more than an hour ahead of the server's time. The words go when the clock is put right.
5. **The outbox still waits by the phone's clock**, so the time of an entry never holds back its first try.

## Consequences

- The day that is saved is the day the form shows, with a phone that is a day behind or a day ahead, online and offline after the page has heard the server.
- Reports, lists and the day windows open on the business's day too, not only the forms.
- How old an answer is (`dataUpdatedAt`) is still measured by the phone. Where such a moment is compared with a day of the business, it goes through `businessNow(moment)`.

## To watch

- **An app opened with no network** knows only when it last heard the server. A clock behind that is found, and its entries are refused as before, now with the words above while the form is open. A clock that is ahead cannot be
  found: a payment dated tomorrow is refused when it is sent, and an entry without a day of its own is taken as made when it arrives (ADR-067 decision 13).
- The time a price was read (`prices_as_of`) is still the phone's, but never later than the sale itself.
