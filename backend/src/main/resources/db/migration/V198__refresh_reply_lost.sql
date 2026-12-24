-- V198: a refresh whose reply was lost can be sent again (issue #1489, ADR-014 amendment of 2026-12-24).
--
-- Expand only (chapter 6 section 6.9), the same on `auth_sessions` and `platform_sessions`:
--  1. `first_used_at`: when the first request came with this session's access token. The refresh needs it to know that the reply
--     of a rotation arrived; nothing stored says so today.
--  2. `replaced_by`: the session a rotation gave out in place of this one, so only the direct predecessor can be sent again. Not
--     a foreign key: both rows are written in one transaction and never deleted one by one, and the key would need an index.
--  3. `revoked_reason` also takes 'reply_lost', the successor whose reply was lost.
--
-- A row from before this migration has neither column set. A token already rotated then names no successor and stays a reuse.
-- The release before this one writes none of the three and runs unchanged on this schema.
--
-- Lock: ADD COLUMN with no default and the swap of the check (a superset, NOT VALID, so no row is scanned) take ACCESS EXCLUSIVE
-- for a moment; `lock_timeout` makes the migration fail rather than queue every request behind it.

SET LOCAL lock_timeout = '5s';

ALTER TABLE auth_sessions
    ADD COLUMN first_used_at timestamptz,
    ADD COLUMN replaced_by   uuid,
    DROP CONSTRAINT auth_sessions_revoked_reason_check,
    ADD CONSTRAINT auth_sessions_revoked_reason_check
        CHECK (revoked_reason IN ('sign_out', 'rotation_reuse', 'user_deactivated', 'admin', 'mfa_reset', 'password_reset',
                                  'two_step_required', 'reply_lost')) NOT VALID;

ALTER TABLE platform_sessions
    ADD COLUMN first_used_at timestamptz,
    ADD COLUMN replaced_by   uuid,
    DROP CONSTRAINT platform_sessions_revoked_reason_check,
    ADD CONSTRAINT platform_sessions_revoked_reason_check
        CHECK (revoked_reason IN ('sign_out', 'rotation_reuse', 'user_deactivated', 'admin', 'mfa_reset', 'two_step_required',
                                  'reply_lost')) NOT VALID;
