-- V187: the import purge's hash becomes a standard HMAC, and a note V186 could not take (issue #1344, review of #1343,
-- ADR-205, ADR-027 decision 8, SDD chapter 13 section 13.14). Directly after V186. Expand only, safe on a populated database:
-- one new function and one function replaced by its own body with its hash changed (below). No table, column or index
-- changes; the new function's default EXECUTE for PUBLIC is revoked at the end.
--
-- The purge's hash. `import_purge_run(run)` (V147, V150) replaces the run's typed text with `sha256:` and the hex of
-- sha256(salt || value), the salt 32 random bytes made for the purge and kept nowhere. That was already a keyed hash, with a
-- key nobody holds (not even the server), so a staged phone number (the loan import groups its rows by phone) cannot be found
-- again by hashing every number. A secret prefix before SHA-256 is not the standard construction, though: from this release
-- the value is HMAC-SHA-256 under the same per-purge key (`bms_hmac_sha256`, RFC 2104, built here on the built-in sha256()
-- since pgcrypto is not installed), so "every number hash is keyed" (ADR-205) holds in its standard form too. The stored
-- form keeps its `sha256:` prefix and 64 hex digits, so the guards, the certificate and ImportPurgeIT read it as before;
-- runs purged before this release keep their hashes, which nobody can reverse either. Every other statement of the function is
-- V150's, unchanged.
--
-- The deploy overlap of V186, written down (V186 itself is applied, so its comment cannot change). For the few seconds a
-- deploy runs the previous build and this one together, an instance of the previous build can still read a reply row this
-- build keyed, find no number on the list with its old unkeyed key, and close the waiting reply as `dropped`
-- `number_not_listed`. The owner gets no file for that one reply and simply replies again. The same instance can still write
-- a reply row unkeyed (V186's default), which the next reader re-keys. Nothing else is lost.
--
-- Personal data, the one rule restated for the reviewer (Lead on #886, review of #886 nice-to-haves); ImportPurgeIT reads
-- this header and fails when a column it keeps readable is not named here with its reason.
-- Hashed or cleared by the purge: every free-text column of the run's tables, as V147 lists them, and of every approval
--   request whose subject is the run (decision_note, execution_error, and payload unless it is import_commit's).
-- Kept readable, each for one reason:
--   import_runs.pre_import_dump_file, import_batches.source_filename: the certificate names the files and the dump it deletes
--     (spec section 6.4); their sizes and SHA-256 (import_batches.source_sha256, import_runs.pre_import_dump_sha256) are
--     hashes, so codes, not kept text.
--   import_batches.source_headers: the sheet's column names, which the business's mapping document also holds.
--   import_refs.source_key, import_refs.source_ref: the file, tab and reference code a later run matches its rows on.
--   import_reconciliations.report: the signed document, codes, counts and amounts only.
--   import_runs.dry_run_report, import_batches.report, import_rehearsals.report, import_rehearsals.reconciliation: made by
--     the application and the restore script, codes, counts and amounts only.
--   import_deletion_certificates.body, import_deletion_certificates.document: the certificate itself, which names the
--     platform operator, the witness and the files, never a customer's person.
--   approval_requests.payload: of the run's import_commit request only, the run's id, its file count and the
--     application's fixed notice; every other request's payload whose subject is the run is hashed.
-- The audit rows hold the length of a trading override's reason (reason_length) and of a policy's confirmation
-- (confirmation_length), never the text: a length says nothing of a person (ADR-027 decision 8).
--
-- Locks, said plainly: CREATE OR REPLACE FUNCTION takes no table lock, and keeps the function's owner and grants (EXECUTE to
-- bms_app only, V147). Nothing is built CONCURRENTLY. The lock_timeout below bounds any wait on the catalogue.

SET LOCAL lock_timeout = '5s';

-- HMAC-SHA-256 (RFC 2104) on the built-in sha256(): the key padded or hashed to the 64-byte block, then
-- sha256((key xor opad) || sha256((key xor ipad) || data)). Immutable and strict; it reads no table. Owned by the migration
-- role like every function. EXECUTE is revoked from PUBLIC at the end of this file, so no application role calls it: only
-- import_purge_run, which runs as its owner (SECURITY DEFINER), uses it.
CREATE OR REPLACE FUNCTION bms_hmac_sha256(p_key bytea, p_data bytea) RETURNS bytea
LANGUAGE plpgsql IMMUTABLE STRICT SET search_path = pg_catalog, pg_temp AS $$
DECLARE
    v_key  bytea := p_key;
    v_ipad bytea;
    v_opad bytea;
BEGIN
    IF length(v_key) > 64 THEN
        v_key := sha256(v_key);
    END IF;
    v_key := v_key || decode(repeat('00', 64 - length(v_key)), 'hex');
    v_ipad := v_key;
    v_opad := v_key;
    FOR i IN 0..63 LOOP
        v_ipad := set_byte(v_ipad, i, get_byte(v_key, i) # 54);
        v_opad := set_byte(v_opad, i, get_byte(v_key, i) # 92);
    END LOOP;
    RETURN sha256(v_opad || sha256(v_ipad || p_data));
END
$$;

CREATE OR REPLACE FUNCTION import_purge_run(p_run uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
    v_tenant      uuid := nullif(current_setting('app.tenant_id', true), '')::uuid;
    v_status      text;
    v_salt        bytea := decode(replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''), 'hex');
    v_rows        integer;
    v_issues      integer;
    v_resolutions integer;
    v_cancelled   integer;
BEGIN
    IF v_tenant IS NULL THEN
        RAISE EXCEPTION 'an import run is purged inside its own business' USING ERRCODE = 'insufficient_privilege';
    END IF;
    SELECT status INTO v_status FROM import_runs WHERE tenant_id = v_tenant AND id = p_run FOR UPDATE;
    IF v_status IS NULL THEN
        RAISE EXCEPTION 'no import run % in this business', p_run USING ERRCODE = 'no_data_found';
    END IF;
    IF v_status IN ('purged', 'committing') THEN
        RAISE EXCEPTION 'an import run that is % is not purged', v_status
            USING ERRCODE = 'check_violation', CONSTRAINT = 'import_purge_run_state';
    END IF;
    -- The application deletes the files first and clears their keys; a run still naming one is not purged here.
    IF EXISTS (SELECT 1 FROM import_batches WHERE tenant_id = v_tenant AND run_id = p_run AND object_key IS NOT NULL) THEN
        RAISE EXCEPTION 'import_purge_run: a file of the run is still in storage; delete it first'
            USING ERRCODE = 'check_violation';
    END IF;
    PERFORM set_config('bms.purging_import_run', p_run::text, true);
    -- The run's own operator free text goes too (review of #886, round 3): the trading override's reason and each policy
    -- decision's confirmation reference become their hash, as a resolution's note does.
    UPDATE import_runs
       SET status = 'purged', purged_at = now(), data_key_wrapped = NULL, version = version + 1, updated_at = now(),
           allow_trading_reason = CASE WHEN allow_trading_reason IS NULL THEN NULL
                                       ELSE 'sha256:' || encode(bms_hmac_sha256(v_salt, convert_to(allow_trading_reason, 'UTF8')),
                                                                'hex') END,
           policy = coalesce((SELECT jsonb_object_agg(
                                         e.key,
                                         CASE WHEN jsonb_typeof(e.value -> 'confirmation') = 'string'
                                              THEN jsonb_set(e.value, '{confirmation}', to_jsonb('sha256:' || encode(
                                                       bms_hmac_sha256(v_salt, convert_to(e.value ->> 'confirmation', 'UTF8')),
                                                       'hex')))
                                              ELSE e.value END)
                                FROM jsonb_each(policy) AS e), '{}'::jsonb)
     WHERE tenant_id = v_tenant AND id = p_run;

    UPDATE import_rows w
       SET raw = '{}'::jsonb,
           normalised = NULL,
           source_ref = CASE WHEN w.source_ref IS NULL THEN NULL
                             ELSE 'sha256:' || encode(bms_hmac_sha256(v_salt, convert_to(w.source_ref, 'UTF8')), 'hex') END
      FROM import_batches b
     WHERE w.tenant_id = v_tenant AND b.tenant_id = v_tenant AND b.id = w.batch_id AND b.run_id = p_run;
    GET DIAGNOSTICS v_rows = ROW_COUNT;

    -- An issue keeps its code, severity, field, line and status; its original cell, its suggestion and its message go.
    UPDATE import_issues i
       SET original_value = NULL,
           suggested_value = NULL,
           message = 'sha256:' || encode(bms_hmac_sha256(v_salt, convert_to(i.message, 'UTF8')), 'hex')
      FROM import_batches b
     WHERE i.tenant_id = v_tenant AND b.tenant_id = v_tenant AND b.id = i.batch_id AND b.run_id = p_run;
    GET DIAGNOSTICS v_issues = ROW_COUNT;

    -- A batch keeps the file's name, size and SHA-256 for the certificate; the tab's name and the failure's words go.
    UPDATE import_batches
       SET sheet_name = CASE WHEN sheet_name IS NULL THEN NULL
                             ELSE 'sha256:' || encode(bms_hmac_sha256(v_salt, convert_to(sheet_name, 'UTF8')), 'hex') END,
           failure_reason = CASE WHEN failure_reason IS NULL THEN NULL
                                 ELSE 'sha256:' || encode(bms_hmac_sha256(v_salt, convert_to(failure_reason, 'UTF8')), 'hex') END
     WHERE tenant_id = v_tenant AND run_id = p_run;

    -- The name the tenant administrator typed on the sign-off (Lead on #886: every typed text of the run).
    UPDATE import_signoffs
       SET signed_name = 'sha256:' || encode(bms_hmac_sha256(v_salt, convert_to(signed_name, 'UTF8')), 'hex')
     WHERE tenant_id = v_tenant AND run_id = p_run;

    UPDATE import_issue_resolutions x
       SET before_value = CASE WHEN x.before_value IS NULL THEN NULL
                               ELSE jsonb_build_object('sha256', encode(bms_hmac_sha256(v_salt, convert_to(x.before_value::text, 'UTF8')), 'hex')) END,
           after_value = CASE WHEN x.after_value IS NULL THEN NULL
                              ELSE jsonb_build_object('sha256', encode(bms_hmac_sha256(v_salt, convert_to(x.after_value::text, 'UTF8')), 'hex')) END,
           row_key = 'sha256:' || encode(bms_hmac_sha256(v_salt, convert_to(x.row_key, 'UTF8')), 'hex'),
           -- The operator's free text can name a person or hold a phone number (review of #886, MF1).
           note = CASE WHEN x.note IS NULL THEN NULL
                       ELSE 'sha256:' || encode(bms_hmac_sha256(v_salt, convert_to(x.note, 'UTF8')), 'hex') END
     WHERE x.tenant_id = v_tenant AND x.run_id = p_run;
    GET DIAGNOSTICS v_resolutions = ROW_COUNT;

    -- A request of the run still pending is cancelled first (review of #907, MF2): a note or an execution error is
    -- written only on a pending request (ApprovalService), so none can be typed on a purged run afterwards.
    UPDATE approval_requests
       SET status = 'cancelled', decided_at = now(), updated_at = now(), version = version + 1
     WHERE tenant_id = v_tenant AND subject_id = p_run AND status = 'pending';
    GET DIAGNOSTICS v_cancelled = ROW_COUNT;

    -- The checker's note and the words of a failed execution of every approval request whose subject is the run, whatever
    -- its action type (review of #886, MF2; issue #887), and the payload of every one but import_commit, whose payload the
    -- application writes from ids, a count and a fixed notice (review of #907, MF1). approval_requests is not append-only,
    -- so no guard needs a way through; its status, people and times stay.
    UPDATE approval_requests
       SET decision_note = CASE WHEN decision_note IS NULL THEN NULL
                                ELSE 'sha256:' || encode(bms_hmac_sha256(v_salt, convert_to(decision_note, 'UTF8')), 'hex') END,
           execution_error = CASE WHEN execution_error IS NULL THEN NULL
                                  ELSE 'sha256:' || encode(bms_hmac_sha256(v_salt, convert_to(execution_error, 'UTF8')), 'hex')
                                  END,
           payload = CASE WHEN action_type = 'import_commit' THEN payload
                          ELSE jsonb_build_object('sha256', encode(bms_hmac_sha256(v_salt, convert_to(payload::text, 'UTF8')),
                                                                   'hex')) END
     WHERE tenant_id = v_tenant AND subject_id = p_run;

    PERFORM set_config('bms.purging_import_run', '', true);
    RETURN jsonb_build_object('rows', v_rows, 'issues', v_issues, 'resolutions', v_resolutions,
                              'approvals_cancelled', v_cancelled);
END
$$;

REVOKE ALL ON FUNCTION bms_hmac_sha256(bytea, bytea) FROM PUBLIC;
