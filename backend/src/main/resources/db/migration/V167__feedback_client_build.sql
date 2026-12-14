-- V167: a feedback item names the app it was sent from (issue #1097, ADR-161). The next free number after V166 on main; no
-- open pull request claims a migration.
--
-- app_version (V80) is the server's build. The phone may run an older or newer web app than the server for a while (ADR-088),
-- so a report also carries the web app's own version, build number and sha tag, which the sender's app sends with the form.
-- client_build holds them as one line, for example "Version 0.1.0 (build 412), sha-abc1234", made by the service from the
-- checked fields; NULL for every item sent before this, and for an app too old to send them.
--
-- Expand only, safe on a populated database: one nullable column, no row rewritten, no default. platform_feedback_list returns
-- one more column, so it is dropped and created again in this transaction (a return type cannot be changed in place) with the
-- same grants. The running API reads its rows by column name, so an API still on the previous build keeps working against it.
--
-- Locks, said plainly. ALTER TABLE ADD COLUMN without a default takes ACCESS EXCLUSIVE on feedback_items for a moment (no
-- rewrite); DROP and CREATE FUNCTION lock only the function. lock_timeout is five seconds as in V80.

SET LOCAL lock_timeout = '5s';

ALTER TABLE feedback_items ADD COLUMN client_build varchar(100);

DROP FUNCTION platform_feedback_list(text, uuid, timestamptz, integer, integer);

-- As in V80, with client_build after app_version.
CREATE FUNCTION platform_feedback_list(
    p_status text, p_id uuid, p_since timestamptz, p_limit integer, p_offset integer) RETURNS TABLE (
    id uuid, tenant_id uuid, tenant_slug text, tenant_name text, sender_name text, kind text, message text,
    page_path text, app_version text, client_build text, user_agent text, has_screenshot boolean, status text,
    reply_note text, status_changed_at timestamptz, linked_issue_number integer, created_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
    IF nullif(current_setting('app.tenant_id', true), '') IS NOT NULL THEN
        RAISE EXCEPTION 'feedback is read across businesses by the platform operator only' USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN QUERY
    SELECT f.id, f.tenant_id, t.slug::text, t.name::text, u.full_name::text, f.kind, f.message, f.page_path::text,
           f.app_version::text, f.client_build::text, f.user_agent::text, f.screenshot_document_id IS NOT NULL, f.status,
           f.reply_note, f.status_changed_at, f.linked_issue_number, f.created_at
      FROM feedback_items f
      JOIN tenants t ON t.id = f.tenant_id
      JOIN users u ON u.tenant_id = f.tenant_id AND u.id = f.sender_user_id
     WHERE (p_status IS NULL OR f.status = p_status) AND (p_id IS NULL OR f.id = p_id)
       AND (p_since IS NULL OR f.created_at > p_since)
     ORDER BY f.created_at DESC, f.id
     LIMIT least(greatest(p_limit, 1), 200) OFFSET greatest(p_offset, 0);
END
$$;

REVOKE ALL ON FUNCTION platform_feedback_list(text, uuid, timestamptz, integer, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform_feedback_list(text, uuid, timestamptz, integer, integer) TO bms_app;
