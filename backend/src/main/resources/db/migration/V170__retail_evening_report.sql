-- V170: the evening close report on the owner's WhatsApp (issue #1144, ADR-170).
--
-- Every evening at the owner's time, one picture of every shop's day (and its PDF) goes to the owner's own WhatsApp number.
-- The platform holds no WhatsApp sender: the message is an outbox row of the new channel 'whatsapp', which waits pending until
-- our business line's sender polls the relay (/api/v1/channels/whatsapp), sends it and marks it.
--
-- Expand only, safe on a populated database:
--   1. The outbox's channel CHECK widened to accept 'whatsapp' (as V50 and V68 did). No existing row changes.
--   2. notification_outbox_whatsapp_row(id): the relay's one read of a row it holds, its tenant and parameters, only for a
--      pending WhatsApp row, so the relay can name the row's files and nothing else.
--   3. retail_evening_settings: one row per business, the owner's choices (on or off, the time, up to three numbers, which
--      shops, whether to add the AI lines, off by default: ADR-173). No row means off. The operator's switch is
--      BMS_EVENING_REPORT_TENANTS.
--   4. retail_evening_reports: the report of a day made for sending, one per business and day, with the picture and the PDF
--      drawn once, so the AI lines and the drawing are never done twice (the relay's download, a failed queue, a resend).
--
-- Locks, said plainly: the CHECK swap holds ACCESS EXCLUSIVE on notification_outbox to the commit while the new CHECK scans
-- the table once (it is purged nightly, so small); CREATE TABLE with foreign keys takes SHARE ROW EXCLUSIVE on tenants and
-- users for a moment. lock_timeout is five seconds, as in V68: a lock not had at once fails the migration, which is retried.
--
-- V169 is the expense paid-from change (#1134, merged); no open pull request claims a number; this takes the next one.

SET LOCAL lock_timeout = '5s';

ALTER TABLE notification_outbox DROP CONSTRAINT notification_outbox_channel_check;
ALTER TABLE notification_outbox
    ADD CONSTRAINT notification_outbox_channel_check
        CHECK (channel IN ('email', 'telegram', 'sms', 'push', 'whatsapp'));

-- The relay's read of one pending WhatsApp row: its tenant and parameters (the file references), nothing of any other channel.
CREATE FUNCTION notification_outbox_whatsapp_row(p_id uuid)
RETURNS TABLE (tenant_id uuid, params jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
    SELECT o.tenant_id, o.params
      FROM notification_outbox o
     WHERE o.id = p_id AND o.channel = 'whatsapp' AND o.status = 'pending'
$$;
REVOKE ALL ON FUNCTION notification_outbox_whatsapp_row(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION notification_outbox_whatsapp_row(uuid) TO bms_app;

-- ---------------------------------------------------------------------------------------------
-- retail_evening_settings (ADR-170). phones are E.164 numbers the owner typed for themselves, at most three, normalised by
-- the application (ADR-061 rules); branch_ids NULL means every shop. last_sent_on is the business date last queued, so a
-- second tick of the same day queues nothing (the outbox key also names the day).
-- ---------------------------------------------------------------------------------------------

CREATE TABLE retail_evening_settings (
    id           uuid        NOT NULL PRIMARY KEY,
    tenant_id    uuid        NOT NULL REFERENCES tenants (id),
    enabled      boolean     NOT NULL DEFAULT false,
    send_at      time        NOT NULL DEFAULT '21:30',
    phones       text[]      NOT NULL DEFAULT '{}'
                     CHECK (cardinality(phones) <= 3 AND array_to_string(phones, ',') ~ '^(\+[1-9][0-9]{7,14}(,|$))*$'),
    branch_ids   uuid[],
    ai_lines     boolean     NOT NULL DEFAULT false,
    last_sent_on date,
    version      integer     NOT NULL DEFAULT 0,
    updated_by   uuid,
    updated_at   timestamptz NOT NULL DEFAULT now(),
    UNIQUE (tenant_id),
    UNIQUE (tenant_id, id),
    FOREIGN KEY (tenant_id, updated_by) REFERENCES users (tenant_id, id)
);
SELECT bms_apply_tenant_rls('retail_evening_settings');
SELECT bms_grant_app('retail_evening_settings', 'SELECT, INSERT, UPDATE, DELETE');

-- ---------------------------------------------------------------------------------------------
-- retail_evening_reports (ADR-170). report is the day's figures and AI lines exactly as the picture shows them (JSON of the
-- application's model); ai_provider is the provider that wrote the lines, or NULL when there are none; png is the phone
-- picture (at most 1600 pixels tall) and pdf that picture and every shop's detail; queued_at is when its WhatsApp rows were
-- queued, NULL while the day is made but not yet queued (a failed queue is retried from it). Written once per day and
-- queued once; deleted with the business (EveningErasure), or by the operator to rebuild a day (the runbook).
-- ---------------------------------------------------------------------------------------------

CREATE TABLE retail_evening_reports (
    id            uuid        NOT NULL PRIMARY KEY,
    tenant_id     uuid        NOT NULL REFERENCES tenants (id),
    business_date date        NOT NULL,
    report        jsonb       NOT NULL,
    ai_provider   text        CHECK (ai_provider IN ('gemini', 'groq', 'deepseek')),
    png           bytea       NOT NULL,
    pdf           bytea       NOT NULL,
    queued_at     timestamptz,
    created_at    timestamptz NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, business_date),
    UNIQUE (tenant_id, id)
);
SELECT bms_apply_tenant_rls('retail_evening_reports');
SELECT bms_grant_app('retail_evening_reports', 'SELECT, INSERT, UPDATE, DELETE');
