-- V185: the owner replies "excel" or "pdf" to the evening WhatsApp message and gets that day's file (issue #1331, slice 3e-4
-- of #1317, ADR-205; the message is ADR-170, its link ADR-204).
--
-- Our business line's sender forwards a reply to the relay (/api/v1/channels/whatsapp/replies). The reply names no business:
-- the number it came from is matched to the businesses whose evening settings list it, and to the last evening message one
-- of them queued, through the definer function below. The file is a run of the Evening report's Export, made by the report
-- engine, and goes back on WhatsApp when it is ready.
--
-- Expand only, safe on a populated database: one new table and two new functions, nothing altered, dropped or renamed. A
-- running instance of the previous build neither reads nor writes them; the relay route it lacks answers 404, and the sender
-- then sends nothing back.
--
--   1. retail_evening_reply_days(phone, since): for a number, the businesses whose evening report is on with the number on
--      its list, each with the day of its last evening message queued since `since`, the newest first. It answers only a
--      business and a day, never a number or a figure, and only for a number already on a list.
--   2. retail_evening_replies: one row per file asked for. number_key is the first 16 hex digits of the SHA-256 of the number
--      (the evening outbox key's own hash, ADR-170), never the number: the number is found again on the settings list when
--      the file is ready, so a number taken off the list in between gets nothing. run_id is the Export's run. status is
--      waiting (the file is being made), queued (its WhatsApp row is written), failed (the run failed or took too long; a
--      short line says so) or dropped (the number or the business left the evening report meanwhile). Rows are deleted with
--      the business (EveningErasure).
--   3. retail_evening_replies_waiting(): the businesses with a file still being made, so the relay's poll looks only there.
--
-- V184 is the evening link (#1307, merged); no open pull request claims a number; this takes the next one. Renumbered at merge
-- time if another migration merges first.

CREATE TABLE retail_evening_replies (
    id            uuid        NOT NULL PRIMARY KEY,
    tenant_id     uuid        NOT NULL REFERENCES tenants (id),
    business_date date        NOT NULL,
    format        text        NOT NULL CHECK (format IN ('xlsx', 'pdf')),
    number_key    text        NOT NULL CHECK (number_key ~ '^[0-9a-f]{16}$'),
    run_id        uuid        NOT NULL,
    status        text        NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting', 'queued', 'failed', 'dropped')),
    reason        text        CHECK (reason ~ '^[a-z_]{1,40}$'),
    created_at    timestamptz NOT NULL DEFAULT now(),
    finished_at   timestamptz,
    UNIQUE (tenant_id, id)
);
CREATE INDEX retail_evening_replies_number ON retail_evening_replies (tenant_id, number_key, created_at);
CREATE INDEX retail_evening_replies_open ON retail_evening_replies (tenant_id) WHERE status = 'waiting';
SELECT bms_apply_tenant_rls('retail_evening_replies');
SELECT bms_grant_app('retail_evening_replies', 'SELECT, INSERT, UPDATE, DELETE');

CREATE FUNCTION retail_evening_reply_days(p_phone text, p_since timestamptz)
RETURNS TABLE (tenant_id uuid, business_date date)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
    SELECT s.tenant_id, d.business_date
      FROM retail_evening_settings s
      JOIN tenants t ON t.id = s.tenant_id AND t.status = 'active'
      JOIN LATERAL (
            SELECT r.business_date, r.queued_at
              FROM retail_evening_reports r
             WHERE r.tenant_id = s.tenant_id AND r.queued_at IS NOT NULL AND r.queued_at >= p_since
             ORDER BY r.queued_at DESC
             LIMIT 1) d ON true
     WHERE s.enabled AND p_phone = ANY (s.phones)
     ORDER BY d.queued_at DESC
     LIMIT 5
$$;
REVOKE ALL ON FUNCTION retail_evening_reply_days(text, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION retail_evening_reply_days(text, timestamptz) TO bms_app;

CREATE FUNCTION retail_evening_replies_waiting() RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
    SELECT DISTINCT r.tenant_id FROM retail_evening_replies r WHERE r.status = 'waiting' LIMIT 100
$$;
REVOKE ALL ON FUNCTION retail_evening_replies_waiting() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION retail_evening_replies_waiting() TO bms_app;
