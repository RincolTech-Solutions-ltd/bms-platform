# A customer asks for a loan online

Issue #1823, ADR-256, FR-ORG-10 to FR-ORG-13. A lending business shares one link. Whoever opens it can ask for a loan without signing in. What
they send is a **request**: something for staff to answer, and nothing else in the books.

## 1. Who does what

| Person | Does |
|---|---|
| Owner (`core.settings.manage`) | Switches the link on or off, copies it, shares it on WhatsApp |
| Customer, a member or not | Opens the link, fills in five fields, sends |
| Staff who take applications (`lending.loans.create`) | See the list, call, start the normal application or refuse |

No new permission. The link is off until the owner switches it on.

## 2. The customer's page

`/ask-for-a-loan` on the business's own address. No sign-in. The name and logo of the business are on top, as on its sign-in page.

- Fields: your name, phone number, how much you need, what it is for (the purposes of the loan application, and a line of text for "Something
  else"), for how long (a number, and weeks or months). All are needed.
- Above the button, the consent line: "When you tap Send, *Business* gets these details so that they can call you about a loan. If no loan is started, your
  request is deleted within 6 months. If they block your number, they keep the number until they unblock it."
- After sending: "*Business* has your request and will call you." Nothing on the page says or suggests that a loan is granted.
- The page works only while the link is on, the lending module is on and the business is active. Otherwise it says "This page is not open" and
  nothing about why. The API gives the same 404 `not_open` for a link that is off and for a business that is suspended, has ended or is closing.
- What was typed stays on the phone's screen when the connection fails, and Send can be pressed again: the same request is kept once.

## 3. What the page never says

The answer to a request that was sent in good form is always the same 202 with the same words after about the same time (at least 400 ms). It is so when the number is a member's,
is new, has an open request, is blocked, or has sent too often. The server does not look the number up among the members when a request comes in.
Text the database cannot hold (control characters, half a surrogate pair), a blank name and every number outside its range are refused with 422 before
the number is looked at, since a blocked number never reaches the database and would get another answer than the rest.
The other answers do not look at the number that was sent: a field is wrong (422), the page is not open (404), too many from this internet
address or for this business today (429).

**One costly way to tell numbers apart is left.** Only a request that is kept as new counts towards the 200 of a day. So somebody who has filled the
day can wait until one place opens, send the number they are curious about, and then one of their own. If their own is refused with 429, the first took the
place. If it is taken, the first number is blocked or has an open request already. It never tells whether the number is a member's. It needs at least five
addresses and most of a day's requests, all of them in front of staff, for one answer for each place that opens. We accept this.

## 4. Rules against misuse

| Rule | Where |
|---|---|
| 30 requests an hour from one internet address (many phones share one address on a mobile network), then 429 | memory, `RateBuckets` |
| 5 an hour from one phone number, then dropped without a word | memory, `RateBuckets` |
| 40 sendings in 24 hours from one address to one business, then 429; every one counts, whatever became of it | memory, `AddressDays` |
| 200 new requests in 24 hours for one business, then 429 for everyone | counted in the database |
| A notice to staff for each of the first 20 new requests of a day (the business's own day), then one last notice that more are waiting; the list shows them all | counted in the database |
| One open request for one phone number: a second one replaces the details of the first, which are kept as an earlier version, and counts up "sent n times" | unique index |
| A page's request carries a key: the same key again changes nothing, also after staff answered the request | `last_key` |
| A blocked number: the usual answer, nothing kept | `lending_loan_request_blocks` |

Name 120 characters, text 200, money up to the limit of a loan application. No files, no text messages, no outside service.

## 5. Staff

`/staff/lending/requests`, reached from Loans (with the number waiting) and the menu.

- **List**: New, Taken, Refused. A row shows the name, the amount, what for and for how long, and when it was last sent, which is also the order.
- **One request**: the details, the phone number as a call link, and whether the number is a member's. A member at a branch the person may not
  read is said without the name. When a later sending changed it, "Changed since it was first sent" shows the earlier details (the first version and
  the last four). Then one main action:
  - the number is a member's: **Start the application**, the normal form with the member, amount, purpose and length filled in;
  - it is not: **Add as a member**, the normal member form with the name and phone filled in, which goes on to the application;
  - members share the number: staff choose who is asking among the active ones; when none is active, the page says to make the right one active first, and
    opens each of them;
  - or **Refuse**, with a choice to block the number.
- Saving the application marks the request taken, in the same transaction, with the loan's id. A request that is already answered refuses a
  second application (409 `loan_request_answered`).
- **Blocked numbers** are listed on the same page and can be unblocked.
- A new request sends the existing kind of notification to the phones of those who may take applications. It holds no name, number or amount. A request sent
  again sends none; after the first 20 of a day
  the next one brings a single "More loan requests are waiting", which opens the list. Then the phones stay quiet until the next day.

The product decides the length: the form fills it in only when the product counts in the same unit, and says what the customer asked for.

## 6. What a request never does

It creates no member, loan application, balance or report figure. Approval, appraisal and every check of an application are as they were.

## 7. Data

Migration `V209`: `lending_loan_request_settings`, `lending_loan_requests`, `lending_loan_request_versions`, `lending_loan_request_blocks`, each with forced row-level security. The public
write is bound to the business by its address, like every public route, so the same policies hold.

- Refused and taken requests are deleted 90 days after the answer, unanswered ones 90 days after they were last sent
  (`lending.loan-request-retention`, nightly), and none is kept more than 180 days after it was last sent. An earlier version goes 90 days after it
  was sent itself, also when its request is sent again and stays. With the nightly run, what somebody sent is gone 181 days after that sending at
  the latest, which the page calls 6 months. A request that is sent again and again stays open, with its number and what was sent last: every
  sending starts its own time. A blocked number stays until staff take it away, and the page says so.
- Closing the business deletes requests, earlier versions and blocks (`lending_erase_personal_data`).
- "Download my data" has the sheets Loan requests, Earlier loan requests and Blocked numbers; the phone numbers are left out of the weekly email copy.
- The audit log records that a request came, was changed, taken or refused, and that a number was blocked, by id only. The rows for what a customer
  sent hold no internet address.

## 8. API

| Method and path | Permission |
|---|---|
| `GET /lending/public/loan-requests` | public |
| `POST /lending/public/loan-requests` | public |
| `GET /lending/loan-requests?status=&limit=&cursor=` | `lending.loans.create` |
| `GET /lending/loan-requests/summary` | `lending.loans.create` |
| `PUT /lending/loan-requests/settings` | `core.settings.manage` |
| `GET /lending/loan-requests/{request_id}` | `lending.loans.create` |
| `POST /lending/loan-requests/{request_id}/refuse` | `lending.loans.create` |
| `GET /lending/loan-requests/blocked` | `lending.loans.create` |
| `DELETE /lending/loan-requests/blocked/{block_id}` | `lending.loans.create` |
| `POST /lending/loans` with `loan_request_id` | `lending.loans.create` |

## 9. Known limits

- A request belongs to the business, not to a branch: everyone who takes applications sees all of them.
- The match is on a member's main phone number, not the second one.
- Someone who knows a person's number can send a request in their name, or change the details of an open one. Staff see how often it was sent and what it said before,
  and call the number before anything is written. A code by text message would close this; it is a later step.
- One person can still use up a day's 200 requests. An IPv6 line is often given many networks, and each counts as an address of its own (256 with a /56,
  65,536 with a /48), so the 40 a day for an address do not stop them. Real customers then wait until places open again. The owner can switch the
  link off.
- The last notice of a day comes with the 21st request. A flood that begins with 21 at once uses up that day's notices, so staff open the list themselves.
- The three counts in memory (an address in an hour, an address in a day, a number in an hour) start again when the server restarts. The rules that must
  hold are in the database.
