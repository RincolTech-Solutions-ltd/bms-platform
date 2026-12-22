# ADR-208: Staging sends real SMS for named businesses only

## Status

Accepted (2026-12-22, issue #1359; the product owner approved the exception the same day). Amends ADR-036 decision 4 and ADR-207
decision 6 (the staging guard), which stay in force for every other mode and every business that is not named. Production is
unchanged.

## Context

Every business on the platform runs on the staging host today, and the staging guard makes a real SMS from there impossible.
A paying business there therefore cannot text its customers. The same host holds the demo business, rehearsals and other
clients' data, so the guard cannot simply go: a mistake must leave a business unable to text, never the reverse.

What reading the send path showed:

- Four things send: the first attempt, the retries, the operator's "send again" and the scheduled notices all go through
  `SmsOutboxChannel.send` with the outbox row, whose tenant the database stamped when the row was written. The test message
  (`SmsTestService`) goes to the provider directly, from the request's bound tenant.
- The `SmsProvider` port knows no tenant, and both places held the same provider object. A check in one would not cover the other,
  or a third added later.
- The queued rows are dropped only when the mode goes from a non-sending one to a sending one (ADR-036 decision 14). From
  `allowlist` to another sending mode nothing is dropped, although rows that were on their way to the sink are among them. A
  failed row is never dropped, and "send again" revives it while it has not expired.
- `tenants.is_demo` (V168) marks the demo business. Nothing marks a rehearsal or a test business.

## Decision

1. **A mode of its own: `BMS_SMS_MODE=named` with `BMS_SMS_LIVE_TENANTS`**, the full ids of the businesses, comma separated. It
   exists only where `BMS_ENVIRONMENT` is exactly `staging` and with a real provider chosen: the fake would record a customer's
   message as `sent` and send nothing. `sink` stays the staging default.
2. **The list never means everybody.** An empty list, a slug, a shortened id, `*` or one bad entry among good ones stops the
   start; a malformed entry does so in every mode. Ids and not slugs, because a slug can be reused or mistyped into another
   business's. Production refuses any list: there it would read as a limit that is not there. The settings object itself cannot
   be built in this mode without a business.
3. **The live host is accepted in this mode only, and only for the chosen provider**: exactly its live host, https, default port.
   Unset means that host, so that switching off EgoSMS is one variable. The sandbox host is refused in this mode (messages
   would be lost while reading `sent`), and the other provider is still held to its sandbox.
4. **The tenant check sits where the provider is handed out.** `SmsProviderRef` is the only holder of the provider and has one way
   to it, `forTenant(id)`; for a business that is not listed, or no business, it returns the sink, which holds no client, address
   or key. We chose this over a tenant argument on the port because the adapters have no use for it and a check inside an
   adapter would be written twice; here a caller that says nothing about the tenant does not compile. The channel asks on every
   attempt with the tenant stored on the row, the test message with the bound tenant.
5. **Who may be texted is said in so many words: `BMS_SMS_NAMED_AUDIENCE`**, `allowlist` or `customers`, with no default. `allowlist`
   reaches only the numbers in `BMS_SMS_ALLOWLIST` and sinks the rest: the first test, our own number on the live provider before any
   customer. `customers` opens the mode to the listed businesses' customers. The start is refused when the variable is unset or
   unknown, when `allowlist` has no number, and when `customers` stands beside a list. So one lost, empty or mistyped line in
   `.env`, which the next automatic deploy would apply with nobody watching, stops the start (at the
   price under "Worse") and never turns a test into texts to customers. An empty allow-list meaning
   "everybody", our first version, was rejected in review for that reason. The start also logs which of the two it is, and
   production refuses the variable as it does the list.
6. **Every change is a new start.** The database keeps one keyed hash of what the mode covers (provider and host, whether it has
   keys, the businesses, the audience, the numbers). Moving into `named`, from it to another sending mode, or any change of that hash drops
   every queued SMS row (`backlog_dropped`), of every business: simple, and wrong only by a message not sent. A plain restart
   drops nothing. Moving to `sink` sinks what is queued; moving to `off` keeps it until it expires or sending starts again.
7. **A second check in the database before each real message.** In the business's own transaction the channel and the test message
   ask `sms_named_live_since(hash)`. No answer (another configuration has started since, the list was refused, the business is
   the demo) means hold the row, and the test message says `channel_off`. An answer is the moment sending began: a row queued
   before it is refused, which covers a row that was being sent during the drop and "send again" on an old one.
8. **The demo business and unknown ids are refused by the database**, when the mode is recorded. Then nothing is sent for anyone and
   an error is logged and the operator gets a Telegram alert. It is written when an API starts and finds the list refused, at most once a
   day for the same configuration, and is not a daily reminder: a refusal that lasts a week without a start is announced once. The API still starts, because a business flagged or removed later must not keep the host that everybody
   works on from starting. **A rehearsal or a test business cannot be recognised**, so listing one works: the runbook has the
   operator read the names behind the ids before the switch.
9. **The limits stay on top.** Listing switches nothing on. A message still needs the operator's switch for the business, whose row
   always carries a daily cap (`platform_sms_controls.daily_cap`, not null), the business's own switch, the opt-out, the window and
   the platform's daily ceiling. So a cap is in force for every listed business that can send. A receipt may go to twice the
   cap, as before.
10. **Each business is told what holds for it.** The SMS settings, the operator's controls and the test message give the
    business's own mode, `sink`, `allowlist` or `live`, never `named`: no new word on a screen, and the operator can read from the
    API whether a business is listed.
11. **Migration `V190`**, expand only: the column `sms_channel_state.scope`, `sms_channel_mode_started` and `sms_named_live_since`; the
    function the older release calls stays and goes through the new one, so a rollback and back is seen as a change.

## Consequences

**Better:** a paying business on staging can text its customers; for every other business the real provider is not merely
refused but absent; the first real message goes to our own phone.

**Worse:** the live key of a provider now sits on the staging host. Changing the list loses the queued messages of all businesses,
including those listed before. A release before this one does not start with `named` (nor with a live host on staging), so
the mode is changed before going back to one. With Africa's Talking, switching off needs the live account name taken out too.
**A refused `.env` takes the staging API down for every business**, not only for SMS. A half-finished edit saved in `/opt/bms/.env` is
read by the next automatic deploy: the new container is refused and removed, and the rollback does not help, because it reads the same
file. Compose sees that the old container's settings changed and recreates it (`roll()` in `deploy.sh`), and it is refused too. The API
then stays down until the file is corrected, and the release is marked failed and not retried. Nobody is texted, so it fails on the safe side,
but nobody can work either.

**Watch for:** an edited `.env` is applied by the next automatic deploy, not only by the operator's own command. So the runbook never edits
the file in place: the operator edits a copy, checks it, and moves it into place and applies it under the deploy lock. Dropping only the rows of the businesses whose coverage changed would be kinder than dropping all, and can
come later. A failed deploy that changed the configuration: the old instance holds its messages until it is restarted (decision 7). The mode is a bridge: when
the businesses move to production, take the mode and the live key off staging.
