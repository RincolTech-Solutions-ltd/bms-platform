-- V191: a brief or weekly note stored because the AI provider turned the call down is made again (issue #1363, ADR-209).
-- V190 is real SMS for named businesses (#1359, pull request #1362), so this file takes V191; the number is checked again at
-- merge (ADR-206).
--
-- Expand only, safe on a populated database: no table, column or row changes. The application role gains UPDATE on the
-- content columns of the three stored summaries, never on their keys, and a trigger lets an UPDATE through only while the
-- stored row's reason is bad_request (the provider refused our request) or auth_error (it refused the key): no answer was made
-- and nothing was paid for, so the row says nothing about its day or week. Every other row stays as it was stored, and
-- nothing may be deleted. The release before this one never updates these tables, so it runs unchanged on this schema.

GRANT UPDATE (source, reason, summary, points, chips, facts_as_of, generated_at, model, call_id)
    ON lending_ai_briefs TO bms_app;
GRANT UPDATE (source, reason, summary, points, chips, facts_as_of, generated_at, model, call_id)
    ON retail_ai_briefs TO bms_app;
GRANT UPDATE (source, reason, lines, codes, generated_at, call_id)
    ON lending_watch_notes TO bms_app;

CREATE FUNCTION ai_summary_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF session_user = 'bms_owner' AND coalesce(current_setting('bms.allow_mutation', true), '') = 'on' THEN
        RETURN NEW;
    END IF;
    IF coalesce(OLD.reason, '') NOT IN ('bad_request', 'auth_error') THEN
        RAISE EXCEPTION '%: a stored summary is replaced only when the provider turned its call down', TG_TABLE_NAME
            USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN NEW;
END
$$;

CREATE TRIGGER lending_ai_briefs_guard BEFORE UPDATE ON lending_ai_briefs
    FOR EACH ROW EXECUTE FUNCTION ai_summary_guard();
CREATE TRIGGER retail_ai_briefs_guard BEFORE UPDATE ON retail_ai_briefs
    FOR EACH ROW EXECUTE FUNCTION ai_summary_guard();
CREATE TRIGGER lending_watch_notes_guard BEFORE UPDATE ON lending_watch_notes
    FOR EACH ROW EXECUTE FUNCTION ai_summary_guard();
