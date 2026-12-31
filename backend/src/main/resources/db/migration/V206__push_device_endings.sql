-- Issue #1792 (ADR-050 decision 12c): the server remembers where notifications ended. Until now the end of a device was only its row
-- deleted from push_subscriptions, so the phone, whose browser still holds the subscription, was registered again when BMS opened there.
--
-- Expand only, safe on a populated database. One new table and one function replaced with the same signature. No existing row changes.
-- The release before this one runs on it unchanged: it does not know the table and goes on deleting rows of push_subscriptions. A row it
-- adds for a device that must stay off is passed over by the sender and the list of this release, which both read this table.
--
-- Locks: CREATE TABLE with foreign keys takes SHARE ROW EXCLUSIVE on tenants and users until the commit (reads go on; the new
-- table is empty, so the cost is the wait for the lock). With lock_timeout the migration fails and is retried, rather than every writer
-- queueing behind it.

SET LOCAL lock_timeout = '5s';

-- ---------------------------------------------------------------------------------------------
-- push_device_endings (ADR-050 decision 12c). At most one row for each device of a business where notifications ended; it goes when the
-- device is registered again. endpoint_hash is the SHA-256 of the push service's address, as in push_subscriptions; the address
-- itself and the keys are not kept here, so nothing can be sent from this table. user_id is whose device it was. stays_off false: ended by a
-- sign-out on the device, and the next sign-in there turns it on again (decision 5). stays_off true: removed from the list of devices,
-- or everything of the person was signed out; then only a person's tap on that device turns it on.
-- ---------------------------------------------------------------------------------------------

CREATE TABLE push_device_endings (
    tenant_id     uuid        NOT NULL REFERENCES tenants (id),
    endpoint_hash char(64)    NOT NULL CHECK (endpoint_hash ~ '^[0-9a-f]{64}$'),
    user_id       uuid        NOT NULL,
    stays_off     boolean     NOT NULL,
    ended_at      timestamptz NOT NULL,
    PRIMARY KEY (tenant_id, endpoint_hash),
    FOREIGN KEY (tenant_id, user_id) REFERENCES users (tenant_id, id)
);
CREATE INDEX push_device_endings_by_user ON push_device_endings (tenant_id, user_id);
SELECT bms_apply_tenant_rls('push_device_endings');
SELECT bms_grant_app('push_device_endings', 'SELECT, INSERT, UPDATE, DELETE');

-- The removal of a business (V102, ADR-090) deletes these rows with its devices. The function is the one of V102 with that line added.
CREATE OR REPLACE FUNCTION app_erase_core_personal_data() RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
    v_tenant uuid := bms_removing_tenant();
    v_rows   integer := 0;
    v_n      integer;
    v_col    record;
BEGIN
    DELETE FROM auth_sessions WHERE tenant_id = v_tenant;              GET DIAGNOSTICS v_n = ROW_COUNT; v_rows := v_rows + v_n;
    DELETE FROM user_credentials WHERE tenant_id = v_tenant;           GET DIAGNOSTICS v_n = ROW_COUNT; v_rows := v_rows + v_n;
    DELETE FROM user_recovery_codes WHERE tenant_id = v_tenant;        GET DIAGNOSTICS v_n = ROW_COUNT; v_rows := v_rows + v_n;
    DELETE FROM user_invitations WHERE tenant_id = v_tenant;           GET DIAGNOSTICS v_n = ROW_COUNT; v_rows := v_rows + v_n;
    DELETE FROM user_password_resets WHERE tenant_id = v_tenant;       GET DIAGNOSTICS v_n = ROW_COUNT; v_rows := v_rows + v_n;
    DELETE FROM push_subscriptions WHERE tenant_id = v_tenant;         GET DIAGNOSTICS v_n = ROW_COUNT; v_rows := v_rows + v_n;
    DELETE FROM push_device_endings WHERE tenant_id = v_tenant;        GET DIAGNOSTICS v_n = ROW_COUNT; v_rows := v_rows + v_n;
    DELETE FROM billing_contacts WHERE tenant_id = v_tenant;           GET DIAGNOSTICS v_n = ROW_COUNT; v_rows := v_rows + v_n;
    DELETE FROM sms_opt_outs WHERE tenant_id = v_tenant;               GET DIAGNOSTICS v_n = ROW_COUNT; v_rows := v_rows + v_n;
    -- The Owner flag first: an Owner is never deactivated (users_owner_is_staff).
    UPDATE users SET is_owner = false WHERE tenant_id = v_tenant AND is_owner;
    UPDATE users
       SET full_name = CASE WHEN kind = 'staff' THEN 'Removed staff' ELSE 'Removed member' END,
           email = 'removed-' || id::text || '@removed.invalid', phone_e164 = NULL, status = 'deactivated',
           preferences = '{}'::jsonb, last_login_at = NULL, updated_at = now()
     WHERE tenant_id = v_tenant;
    GET DIAGNOSTICS v_n = ROW_COUNT; v_rows := v_rows + v_n;
    UPDATE notification_outbox
       SET recipient = 'removed', params = '{}'::jsonb, last_error = NULL,
           status = CASE WHEN status = 'pending' THEN 'failed' ELSE status END,
           failed_at = CASE WHEN status = 'pending' THEN now() ELSE failed_at END
     WHERE tenant_id = v_tenant;
    GET DIAGNOSTICS v_n = ROW_COUNT; v_rows := v_rows + v_n;
    UPDATE sms_deliveries SET recipient_masked = 'removed', recipient_hash = repeat('0', char_length(recipient_hash))
     WHERE tenant_id = v_tenant;
    GET DIAGNOSTICS v_n = ROW_COUNT; v_rows := v_rows + v_n;
    UPDATE feedback_items SET message = 'Removed', user_agent = NULL, reply_note = NULL WHERE tenant_id = v_tenant;
    GET DIAGNOSTICS v_n = ROW_COUNT; v_rows := v_rows + v_n;
    -- A placeholder number of the right shape: the column is required and checked.
    UPDATE payment_intents SET payer_phone_e164 = '+100000000' WHERE tenant_id = v_tenant;
    GET DIAGNOSTICS v_n = ROW_COUNT; v_rows := v_rows + v_n;
    -- The audit trail keeps who did what and when and every amount and date of a money change; the keys and values that name
    -- or reach a person go (bms_strip_personal), and so do the addresses. The platform's own log of this business the same.
    UPDATE audit_log SET data = bms_strip_personal(data), ip = NULL WHERE tenant_id = v_tenant;
    GET DIAGNOSTICS v_n = ROW_COUNT; v_rows := v_rows + v_n;
    UPDATE platform_audit_log SET data = bms_strip_personal(data), ip = NULL WHERE tenant_id = v_tenant;
    GET DIAGNOSTICS v_n = ROW_COUNT; v_rows := v_rows + v_n;
    -- Free text people typed on any record of the business, money records included (owner decision D46): a note, a memo, a
    -- reason, an explanation, a purpose or a message becomes 'Removed', which every non-blank and minimum-length check
    -- accepts. Columns are read from the catalogue; one whose check lists codes or patterns holds a code, not text, and
    -- stays. A table added later is covered without a change here.
    FOR v_col IN
        SELECT c.relname AS tbl, a.attname AS col
          FROM pg_class c JOIN pg_namespace ns ON ns.oid = c.relnamespace
          JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
         WHERE ns.nspname = 'public' AND c.relkind = 'r'
           AND a.atttypid IN ('text'::regtype, 'varchar'::regtype)
           AND EXISTS (SELECT 1 FROM pg_attribute t WHERE t.attrelid = c.oid AND t.attname = 'tenant_id' AND NOT t.attisdropped)
           AND c.relname NOT IN ('tenant_closures', 'users', 'tenants')
           AND a.attname ~ '^(note|notes|memo|explanation|message|reason|purpose|purpose_text|visit_notes)$|_(note|notes|reason)$'
           AND a.attname NOT IN ('failure_reason', 'revoked_reason')
           AND NOT EXISTS (SELECT 1 FROM pg_constraint k
                            WHERE k.conrelid = c.oid AND k.contype = 'c' AND a.attnum = ANY (k.conkey)
                              AND (pg_get_constraintdef(k.oid) ~ 'ANY \(ARRAY\[' OR pg_get_constraintdef(k.oid) ~ ' ~ '))
         ORDER BY 1, 2
    LOOP
        EXECUTE format('UPDATE %I SET %I = ''Removed'' WHERE tenant_id = $1 AND %I IS NOT NULL AND %I <> ''Removed''',
                       v_col.tbl, v_col.col, v_col.col, v_col.col) USING v_tenant;
        GET DIAGNOSTICS v_n = ROW_COUNT; v_rows := v_rows + v_n;
    END LOOP;
    RETURN v_rows;
END
$$;
