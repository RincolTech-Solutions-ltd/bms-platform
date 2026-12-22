# ADR-207: EgoSMS is a second SMS provider, chosen by configuration

## Status

Accepted (2026-12-22, issue #1357). Extends ADR-036 (the SMS channel, its modes, its delivery log and its delivery reports),
which stays in force for both providers. Decision 6 has one exception, named businesses on staging, in ADR-208 (issue #1359).

## Context

ADR-036 put SMS behind the `SmsProvider` port with Africa's Talking as the only adapter. Its sign-up is blocked, and EgoSMS
(Pahappa, Uganda) is available now. We want both, and to move between them without a code change.

EgoSMS differs from Africa's Talking in ways that matter here (its public reference, read 22 December 2026):

- One JSON endpoint; the account and the API key travel in the body. The number has no leading plus.
- A refusal is HTTP 200 with `Status` `Failed` and free text. There are no error codes; the only sending text it documents is
  `Wrong Username or Password.`, and it says the text is for people, not for code. It also advises against repeating the
  same request after a `Failed`, because it will fail the same way, and says a needless retry can waste credit.
- The cost is a bare number, whole or fractional. Nothing says how many segments a message used.
- No idempotency key: a retry after a timeout can text twice.
- A delivery report is a JSON POST to an address set in its dashboard. `Success` is the only status word documented, and no
  signature or retry is.

## Decision

1. **`BMS_SMS_PROVIDER=egosms` chooses the adapter** (`EgoSmsProvider`). It reads `BMS_SMS_EGOSMS_USERNAME`,
   `BMS_SMS_EGOSMS_API_KEY` and `BMS_SMS_EGOSMS_BASE_URL` (the host only; the default is the sandbox outside production and the
   live host in production). Both providers' values may be set together: only the chosen one's are required and used, so
   switching is that one variable and a restart. Missing credentials keep the channel off and its rows pending, and an unknown
   name stops the start, as before.
2. **One line between "certainly not sent" and "maybe sent".** The HTTP call, its 15 second total time (under a quarter of the
   outbox lease) and the transport and common HTTP errors moved from the Africa's Talking adapter to `SmsHttp`, unchanged, and
   both adapters use it. For EgoSMS any other 5xx, and a 408 (a proxy may have passed the request on), is ambiguous too. Any other
   non-2xx answer (a redirect, a 400, a 404) is a clean failure, `provider_endpoint_error`: this provider answers 200 even for
   a refusal, so such a status is about the address or a proxy, never the message. The row is kept for a retry and "send
   again", and the operator is alerted. A 2xx answer that cannot be read, or whose `Status` is neither `OK` nor `Failed`, is
   ambiguous: recorded `unknown`, never retried by the machine.
3. **`Failed` is always a clean, retried failure (`Transient`), whatever the text.** The provider did not take the message, so a
   retry cannot text twice. The text is matched against a few words only to pick a code of ours: `provider_auth_failed`,
   `provider_insufficient_balance`, or `provider_refused` for anything else. We chose `Transient` over `REJECTED` for a text we
   do not know because:
   - the outbox bounds it: three attempts, at once, after 1 and after 5 minutes, then the row is `failed`, so a bad number
     costs two useless requests. This goes against the provider's advice above, knowingly. We expect a refused request not to
     be charged, but that is not confirmed: compare the balance before and after one;
   - a `failed` row can be sent again by the operator once the cause is fixed, a `rejected` one never can, and the unknown
     text may well be an empty balance or a disabled account rather than a bad number.
   A top-up or a fixed key therefore lets a row go by itself only within those minutes; after that the operator's "send again"
   does it, until the message expires. `provider_auth_failed`, `provider_insufficient_balance` and `provider_endpoint_error` alert the
   operator once a day; `provider_refused` at most once an hour, so that one bad number in the morning does not hide an empty
   account in the afternoon. The provider's text is never stored, logged or put into an exception, because it could quote a
   number or the message.
4. **Delivery reports have an address per provider**: `POST /api/v1/channels/sms/egosms/delivery-reports/{token}` beside the
   Africa's Talking one, which is unchanged. The address, not the configured provider, picks the adapter that reads the report
   and is part of the match (`provider` and message id, `sms_delivery_report_apply` of V130), so after a switch the reports of
   the messages sent before it still land, and one provider's report never moves the other's row. Both share the token
   `BMS_SMS_CALLBACK_TOKEN`, the rate limits, the 16 KB limit and the counters. The JSON body is read with that limit whether or
   not it states its length, so the 411 of issue #808 stays with the form. Only `Success` is mapped (`delivered`); any other
   word is answered 200 and counted `unknown_status_egosms`, apart from the other provider's `unknown_status`, until we have
   seen it. The number in the report is never read.
5. **Cost and segments.** The cost is stored as `UGX <amount>` in `cost_raw`, the form `SmsCost` already parses, assuming the
   account is billed in Uganda shillings; an amount that is not plain is dropped, never the message. The provider's segments
   stay null, and the usage report uses our own count, as it already does when a provider gives none.
6. **The staging guard covers both.** Outside production the application refuses to start, in every mode and whichever provider
   is chosen, when `BMS_SMS_EGOSMS_BASE_URL` is not exactly the EgoSMS sandbox host. Its sandbox has accounts of its own, so
   there is no single account name to hold the username to, as there is for Africa's Talking. Production refuses to send through
   the sandbox of the chosen provider.
7. **Migration `V189`** lets `sms_deliveries.provider` hold `egosms`: the check is replaced by a superset, expand only.

## Consequences

**Better:** SMS can go live with a provider we can sign up to; a provider outage or price change is answered by one variable
and a restart; the retry rules are written once.

**Worse:** a permanent refusal from EgoSMS (a number it does not serve) is tried three times and reads `provider_refused`
rather than the reason, which is only in the provider's dashboard. A tenant's approved sender id has to be registered with the
provider in use, and nothing here checks that. A release before this one does not start with `BMS_SMS_PROVIDER=egosms`, so that
value has to be changed before going back to one. One token opens both report addresses, so a leak at one provider means
changing it at both.

**Watch for:** `unknown_status_egosms` in `sms_report_counters` after the first real messages: the words for a failed delivery have to
be learned and mapped, and until then an undelivered message stays `sent`. `unknown_id` with no `moved`: the reference shows a
follow-up code of 40 characters in a send answer and of 32 in a report, so confirm on the first message that they are the same
code. `provider_refused` alerts: look the text up in the dashboard and add its words here if they mean no credit. Whether the
sandbox reaches real phones, the rate limits and Unicode pricing are not documented.
