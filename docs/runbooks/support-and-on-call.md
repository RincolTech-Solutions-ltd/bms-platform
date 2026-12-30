# Runbook: support and on-call

**Applies to:** production, and staging during a pilot · **Requirements:** NFR-AVL-01, NFR-DP-05 · **Decision:** ADR-058 ·
**Issue:** #425 · **Related:** `monitoring-and-alerts.md`, `security-incident.md`, `rollback.md`, `restore-from-backup.md`

Every value in angle brackets is a placeholder for Hillary to fill before launch. Until a row is filled, its owner is Hillary.

## 1. Contacts and owners

| What | Owner | Where |
|---|---|---|
| Support channels and hours (this runbook) | `<SUPPORT_OWNER, default Hillary Arinda>` | |
| On-call rota (section 4) | `<ON_CALL_OWNER, default Hillary Arinda>` | |
| Support WhatsApp number | `<SUPPORT_OWNER>` | `<+256 7XX XXX XXX, a company phone, not a personal one>` |
| Support email (a shared inbox) | `<SUPPORT_OWNER>` | `<support@...>` |
| `BMS_SUPPORT_CONTACT` in `/opt/bms/.env` (the footer of every email, ADR-054) | `<SUPPORT_OWNER>` | the same number and address |
| Ticket log (section 3) | `<SUPPORT_OWNER>` | `<shared inbox labels, or a private tracker>` |
| Telegram operator chat (alerts) | `<ON_CALL_OWNER>` | members: `<names>` |
| External uptime monitor account (`monitoring-and-alerts.md` section 1) | `<ON_CALL_OWNER>` | `<provider, account email>` |
| Cloud provider console for the VM | `<ON_CALL_OWNER>` | `<provider>`, two-step sign-in on |
| Cloudflare account (DNS, R2, bucket locks) | Hillary | two-step sign-in on |
| Security notices for packages (the issue labelled `security-notice`, `PROCESS.md` section 7.1) | whoever takes the issue | while the issue is open |
| Pilot tenant's named contacts | `<TENANT_LIAISON>` | `<name, role, phone>` of the owner and one backup |

## 2. Support hours and what the tenant is told

- Support hours: `<SUPPORT_HOURS, proposed Monday to Saturday 08:00 to 18:00 Kampala time>`. Publish the same hours in the terms
  of service (audit item M5) and on the Help link of the app (a separate Task).
- First answer: within `<FIRST_RESPONSE, proposed 2 working hours>` in support hours; a P1 at any time (section 3).
- Outside support hours, the tenant is told to message the WhatsApp number; only a P1 wakes someone.

## 3. Taking a request

Every request gets one line in the ticket log the same day, also one solved on the phone:

```
<date> <time> <tenant> <who asked> <channel> <P1 to P4> <one line> <owner> <status> <link to issue, if any>
```

Write no national ID numbers, phone numbers, loan figures or passwords in the log or in a GitHub issue; refer to records by the
app's own reference (a receipt or loan number). Never ask a user for a password or a sign-in code.

| Priority | Meaning | Answer | Examples |
|---|---|---|---|
| P1 | Nobody at a tenant can work, or data may be exposed | At once, any hour; start `security-incident.md` if data may be exposed | Site down, sign-in broken for everyone, a cross-tenant view |
| P2 | One important task is blocked for a tenant, no workaround | Same working day | Repayments cannot be recorded, a report the cash office needs fails |
| P3 | A problem with a workaround | Within `<P3_DAYS, proposed 3>` working days | A screen error with another path, a wrong label |
| P4 | A question or a request | When planned | How do I, can you add |

A bug becomes a GitHub issue (a Bug under its Story, `PROCESS.md`) in neutral words; tell the tenant the outcome, not the issue
number.

Common requests and where the answer is:

| Request | Runbook |
|---|---|
| A staff user forgot the password | the business's admin issues a link, or the user uses Forgot password (ADR-042) |
| A tenant admin lost the authenticator | operator reset (`docs/sdd/07-api-design.md`, `/platform/tenants/{id}/users/{id}/reset-sign-in`) after checking who is asking by a call back to the number on record |
| A new branch, user or setting | the tenant's admin does it; `onboard-tenant.md` for operator steps |
| Typed reasons when something changes (issue #1042, ADR-148): off for every business from the deploy of `V159`, the pilot shop included, so nothing is switched for the pilot shop | a business that wants its staff to type why: only the Owner switches it, Business set-up, Reasons for changes, tick "Ask for a reason when something changes" (`require_change_reasons`, audited as `core.settings.updated`). Ask the Owner to do it, or walk them through it on a call; it can be unticked at any time. Check it took: the Sell screen asks "Why is the price changed?" in place of "Add a note". To see a business's value: `SELECT settings -> 'require_change_reasons' FROM tenant_settings` as the tenant (absent or false is off) |
| The app does not open with the data off, or shows the phone's own "You're offline" page (issue #1053, ADR-150) | with the data ON, open the app and go to More: the You card says "Ready for offline: yes, saved today at 14:05." once the app is saved on the phone (usually within a minute; after each new version it says no until the new files are saved). Leave it open until it says yes, then turn the data off and open the app again: it must open on the saved profile with the grey "You are offline" banner. If it shows our plain "No internet" page instead, the phone cleared the app's files: turn the data on, tap Try again, wait for "yes" on More. If Chrome's own offline page still shows, record the phone, Chrome version and how the app was opened (home screen icon or a tab) in a Bug |
| A sale or delivery made offline "waits for the new item" or is refused with `new_item_not_recorded` (issue #1055, ADR-151) | an item added with no network on Sell or Buy stock goes to the server first; what uses it waits for it and never holds up the rest. On the phone, tap the warning sign in the bar: a refused new item shows the server's words (usually a name already in the list) with Fix; fix the name or price there and tap Send it again, and the waiting sales and deliveries go after it on their own. Never ask the shop to type them again: each goes once under its own key. If the item was discarded, its sales are refused too and show as refused sales for a manager. To see which items came from a phone: `SELECT client_ref, product_id, created_at FROM retail_new_item_refs ORDER BY created_at DESC` as the tenant |
| A payment, price change, advance or repayment made offline shows "Not recorded" on the phone (issue #1055, ADR-152) | it was kept on the phone and refused once sent: read the server's words on the entry (tap the warning sign in the bar). A payment refused with `payment_exceeds_balance` or `sale_not_payable` means the sale was paid or voided meanwhile: Discard it, after checking the sale. A price change refused because "the price of this item was changed after this change was made on the phone" (409 `version_conflict`) is set again with Fix on the price there now. Never ask the shop to type an entry again while it is waiting: each goes once under its own key, and `retail.entry.recorded_offline` in the audit shows the day the phone kept. |
| A supplier, category, unit, beneficiary or customer added offline, or an item added on Items or Quick add offline, shows "Not recorded" on the phone, and the entries after it say "Waits for the new supplier ..." (issue #1055, ADR-153) | the record was kept on the phone and refused once sent, usually because its name is already in the list (`duplicate_supplier`, `duplicate_category`, `duplicate_party`). Ask the shop to tap the warning sign in the bar, then Fix on the record and give it another name (or Discard it and choose the existing one in each entry that waits, which then shows Fix). The entries that name it go by themselves once it is recorded, each once. Rows of `retail_new_record_refs` show which record a temporary id became; never ask the shop to type an entry again. |
| A stock count made offline shows "Not recorded" with "someone else recorded stock of ... (2 out)" (`stock_changed_since_count`), or a repayment made offline "waits for the new advance" (issue #1055, ADR-154) | the count was kept on the phone and refused once sent because another person sold, bought or moved a counted item after the phone was last online, or the counter's own sale made after the count reached the server first ("your own sale of ..."); nothing was counted, so those entries stand. Ask the shop to tap the warning sign in the bar, then Fix: the counts come back on Count stock; check the items named and save the count again. A repayment waits until its advance (also kept on the phone) is recorded; if the advance shows "Not recorded", Fix it in New advance and the repayment goes after it. Never ask the shop to type an entry again. |
| An entry on the phone says "It was recorded before and has been voided since" (or undone, reversed, not approved; issue #1740, ADR-249) | the phone sent the entry earlier, the answer was lost, and somebody voided the record before the phone sent it again. Nothing was saved now. If the shop still wants the entry, it is typed again as a new one. `SELECT path, record_id, recorded_at FROM recorded_entries WHERE key = '<the entry's id>'` as the tenant shows which record it became |
| SMS not arriving | `sms-incident.md` |
| A payment not showing | `payments.md` |
| A data import | `import-retail.md`, `customer-data-cutover.md` |

Before acting for a caller on anything that changes access (a reset, a new admin, an export), confirm who they are by calling back
the tenant contact on record, never the number that called.

## 4. On call

| Week starting | Primary | Secondary |
|---|---|---|
| `<date>` | `<name>` | `<name>` |
| `<date>` | `<name>` | `<name>` |

- The primary keeps the phone loud for the operator chat and the uptime monitor's alerts, and can reach a laptop with the host
  SSH key within `<ON_CALL_REACH, proposed 30 minutes>`.
- Out of hours, the primary answers a `site` alert, an external monitor alert and any P1. `disk`, `tls`, `backup`, `drill` and
  `jobs` alerts wait until the next morning unless the message shows a backup missing for more than 48 hours or disk above
  90 percent.
- If the primary has not acknowledged a P1 in the operator chat within 15 minutes, the secondary takes it; if neither has within
  30, the incident lead (`security-incident.md`) is called.
- The person who answers says so in the chat ("on it"), then posts what they found and when it cleared.
- A handover at the start of each week: open alerts, open P1 and P2 tickets, planned work.

Until the team has two people on call, Hillary is primary and `<SECONDARY_DEFAULT>` secondary, and the pilot tenant is told that
out-of-hours answers are best effort.

## 5. When the site is down

1. Acknowledge in the operator chat.
2. `monitoring-and-alerts.md` section 3, row `site`; a bad release is `rollback.md`; a lost host is `restore-from-backup.md`.
3. If it lasts more than `<TENANT_UPDATE_MINUTES, proposed 30>` minutes, message the pilot tenant's contact: what is affected,
   that we are working on it, and when the next update comes. Repeat at that time.
4. Afterwards, one line in the ticket log and, for anything over an hour, a short review like section 5 of `security-incident.md`.
