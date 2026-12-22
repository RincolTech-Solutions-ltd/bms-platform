-- V189: EgoSMS as a second SMS provider (issue #1357, ADR-207).
--
-- Expand only (chapter 6 section 6.9). One thing: `sms_deliveries.provider` accepts `egosms`. The old check is replaced
-- by a superset, so every existing row satisfies it and the release before this one keeps working on it. The delivery
-- report function (V130) already matches a row by provider and message id and needs no change.
--
-- Lock, said plainly: the swap takes ACCESS EXCLUSIVE on `sms_deliveries` and scans it once. The table holds at most 13
-- months of messages (the nightly purge), so the scan is short; `lock_timeout` makes the migration fail rather than queue
-- every writer behind it. NOT VALID followed by VALIDATE in the same transaction would gain no lock relief.

SET LOCAL lock_timeout = '5s';

ALTER TABLE sms_deliveries DROP CONSTRAINT sms_deliveries_provider_check;
ALTER TABLE sms_deliveries ADD CONSTRAINT sms_deliveries_provider_check
    CHECK (provider IN ('africastalking', 'egosms', 'sink', 'fake'));
