-- V190: real SMS from staging for named businesses only (issue #1359, ADR-208).
--
-- Expand only (chapter 6 section 6.9):
--   1. sms_channel_state.scope: what the mode named covered when it started, as one keyed hash (the provider, the listed
--      businesses, the allow-list). Null in every other mode. No list, id or number is stored.
--   2. sms_channel_mode_started(mode, scope, tenants, now): as sms_channel_mode_changed of V50, and it knows the mode named.
--      The queued rows are dropped when sending starts (as before), and also on every move into named, out of named to
--      another sending mode, and on any change of what named covers: a row queued while its business was not listed, or
--      while an allow-list kept it off a phone, never goes to a real phone later. A list with a business that is unknown
--      or is the demo business (tenants.is_demo, V168) is refused whole: the state is recorded as off and the application
--      sends nothing.
--   3. sms_named_live_since(scope): for the bound business, the moment real sending began with exactly this scope, or null.
--      The application asks it in the business's own transaction before every real message and every real test message.
--   4. sms_channel_mode_changed(mode, now) stays for the release before this one and calls the new function, so a rollback
--      from named and back again is seen as a change of mode.
--
-- Locks, said plainly: ADD COLUMN without a default takes ACCESS EXCLUSIVE on sms_channel_state (one row) for a moment.
-- The functions take no table lock.

SET LOCAL lock_timeout = '5s';

ALTER TABLE sms_channel_state ADD COLUMN scope text;

CREATE FUNCTION sms_channel_mode_started(p_mode text, p_scope text, p_tenants uuid[], p_now timestamptz)
RETURNS TABLE (dropped integer, refused integer)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
    v_was   sms_channel_state%ROWTYPE;
    v_mode  text := p_mode;
    v_scope text;
    v_is    boolean;
BEGIN
    dropped := 0;
    refused := 0;
    IF p_mode IS NULL OR p_mode NOT IN ('off', 'sink', 'allowlist', 'live', 'named') THEN
        RAISE EXCEPTION 'not an SMS mode: %', p_mode USING ERRCODE = 'check_violation';
    END IF;
    IF p_mode = 'named' THEN
        IF coalesce(cardinality(p_tenants), 0) = 0 OR coalesce(p_scope, '') = '' THEN
            RAISE EXCEPTION 'the SMS mode named needs its businesses' USING ERRCODE = 'check_violation';
        END IF;
        SELECT count(*) INTO refused
          FROM unnest(p_tenants) AS l(tenant)
         WHERE NOT EXISTS (SELECT 1 FROM tenants t WHERE t.id = l.tenant AND NOT t.is_demo);
        IF refused > 0 THEN
            v_mode := 'off';
        ELSE
            v_scope := p_scope;
        END IF;
    END IF;
    v_is := v_mode IN ('allowlist', 'live', 'named');

    INSERT INTO sms_channel_state (id, mode, sending, changed_at) VALUES (true, 'off', false, p_now)
    ON CONFLICT (id) DO NOTHING;
    SELECT s.* INTO v_was FROM sms_channel_state s WHERE s.id FOR UPDATE;
    IF v_is AND (NOT v_was.sending
                 OR ('named' IN (v_was.mode, v_mode)
                     AND (v_was.mode <> v_mode OR v_was.scope IS DISTINCT FROM v_scope))) THEN
        UPDATE notification_outbox o
           SET status = 'failed', failed_at = p_now, last_error = 'backlog_dropped', params = '{}'::jsonb,
               updated_at = p_now
         WHERE o.channel = 'sms' AND o.status = 'pending' AND o.created_at <= p_now;
        GET DIAGNOSTICS dropped = ROW_COUNT;
    END IF;
    UPDATE sms_channel_state s
       SET mode = v_mode, sending = v_is, scope = v_scope,
           changed_at = CASE WHEN s.mode = v_mode AND s.scope IS NOT DISTINCT FROM v_scope
                             THEN s.changed_at ELSE p_now END
     WHERE s.id;
    RETURN NEXT;
END
$$;

CREATE FUNCTION sms_named_live_since(p_scope text)
RETURNS timestamptz
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
    SELECT s.changed_at
      FROM sms_channel_state s
      JOIN tenants t ON t.id = nullif(current_setting('app.tenant_id', true), '')::uuid
     WHERE s.mode = 'named' AND s.sending AND s.scope = p_scope AND NOT t.is_demo
$$;

CREATE OR REPLACE FUNCTION sms_channel_mode_changed(p_mode text, p_now timestamptz)
RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
    RETURN (SELECT s.dropped FROM sms_channel_mode_started(p_mode, NULL, NULL, p_now) s);
END
$$;

REVOKE ALL ON FUNCTION sms_channel_mode_started(text, text, uuid[], timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION sms_named_live_since(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION sms_channel_mode_started(text, text, uuid[], timestamptz) TO bms_app;
GRANT EXECUTE ON FUNCTION sms_named_live_since(text) TO bms_app;
