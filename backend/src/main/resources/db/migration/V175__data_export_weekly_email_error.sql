-- V175: the weekly copy's email says why it failed (issue #334 follow-up, ADR-187). An ordered claim (AGENTS.md): directly
-- after V174 (#1211); if this file merges first it is renumbered to V174 at merge time.
--
-- Expand only, safe on a populated database. One new definer function; no table, column, constraint, existing function or
-- row changes. V91's app_data_export_weekly_email_status stays as it is, for a running instance of the previous build.
--
-- Locks, said plainly: CREATE FUNCTION only changes catalogue rows. lock_timeout is five seconds as in V26 and V80.

SET LOCAL lock_timeout = '5s';

-- What the outbox made of a week's email, for the bound tenant only: its status (pending, sent or failed) and, for a row not
-- sent, the outbox's own short error (a refusal code such as not_on_staging_allowlist, or "SendFailure: smtp_timeout"). The
-- error is written by the dispatcher to carry no address, text or secret (V23, OutboxDispatcher.safeError and safeReason).
-- No row when the outbox has none (a sent row is purged after its days). The outbox is reached only through functions (V23).
CREATE FUNCTION app_data_export_weekly_email_outcome(p_week_id uuid)
RETURNS TABLE (status text, last_error text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
    SELECT o.status, o.last_error FROM notification_outbox o
     WHERE o.idempotency_key = 'core.data_export_weekly:' || p_week_id::text
       AND o.tenant_id = current_setting('app.tenant_id')::uuid
$$;
REVOKE ALL ON FUNCTION app_data_export_weekly_email_outcome(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_data_export_weekly_email_outcome(uuid) TO bms_app;
