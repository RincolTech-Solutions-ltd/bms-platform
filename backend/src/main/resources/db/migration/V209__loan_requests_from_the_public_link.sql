-- V209: a customer asks for a loan online (issue #1823, ADR-256). V208 is the highest version on main and no open pull request holds a
-- migration (1 January 2027); the number is checked again at merge (ADR-206).
--
-- Expand only, safe on a populated database: four new tenant tables with row-level security, and the lending eraser replaced by itself
-- plus the deletion of three of them, and one new function for the nightly deletion. No existing table or column is touched and no permission is added. The release before this one
-- never reads the tables. The lock cost is SHARE ROW EXCLUSIVE on `tenants` and `lending_loans` (the foreign keys) for the milliseconds the
-- file runs, given up after 5 seconds.
--
-- PRIVACY: a request holds the name and phone number of a person who may be nobody's customer. It is deleted 90 days after it was
-- answered, or after it was last sent when nobody answered (lending.loan-request-retention), and with the business. The page says "within
-- 6 months": what somebody sent is gone 181 days after that sending at the latest, the nightly run included. A blocked number is kept until
-- staff unblock it, and the page says that too.

SET LOCAL lock_timeout = '5s';

-- Whether the business's link is open. No row means it never was.
CREATE TABLE lending_loan_request_settings (
    tenant_id  uuid        NOT NULL PRIMARY KEY REFERENCES tenants (id),
    is_open    boolean     NOT NULL,
    changed_by uuid        NOT NULL,
    changed_at timestamptz NOT NULL
);
SELECT bms_apply_tenant_rls('lending_loan_request_settings');
SELECT bms_grant_app('lending_loan_request_settings', 'SELECT, INSERT, UPDATE');

-- What somebody sent from the public page. Not a loan: nothing that counts loans reads it.
CREATE TABLE lending_loan_requests (
    id               uuid         NOT NULL PRIMARY KEY,
    tenant_id        uuid         NOT NULL REFERENCES tenants (id),
    status           text         NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'taken', 'refused')),
    full_name        varchar(120) NOT NULL,
    phone_e164       varchar(16)  NOT NULL CHECK (phone_e164 ~ '^\+[1-9][0-9]{7,14}$'),
    amount_minor     bigint       NOT NULL CHECK (amount_minor > 0 AND amount_minor <= 1000000000000000),
    currency         char(3)      NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
    purpose_category text         NOT NULL CHECK (purpose_category IN ('business', 'school_fees', 'medical', 'agriculture',
                                                                       'household', 'construction', 'other')),
    purpose_text     varchar(200),
    term_count       smallint     NOT NULL CHECK (term_count BETWEEN 1 AND 520),
    term_unit        text         NOT NULL CHECK (term_unit IN ('week', 'month')),
    -- The key the page made for what it sent last: the same key again changes nothing.
    last_key         uuid         NOT NULL,
    times_sent       integer      NOT NULL DEFAULT 1 CHECK (times_sent > 0),
    first_sent_at    timestamptz  NOT NULL,
    last_sent_at     timestamptz  NOT NULL,
    decided_by       uuid,
    decided_at       timestamptz,
    loan_id          uuid,
    UNIQUE (tenant_id, id),
    FOREIGN KEY (tenant_id, loan_id) REFERENCES lending_loans (tenant_id, id),
    CHECK ((status = 'new') = (decided_at IS NULL)),
    CHECK ((status = 'new') = (decided_by IS NULL)),
    CHECK ((status = 'taken') = (loan_id IS NOT NULL))
);
-- One open request for one phone number, whatever is sent at the same moment.
CREATE UNIQUE INDEX lending_loan_requests_one_open ON lending_loan_requests (tenant_id, phone_e164) WHERE status = 'new';
CREATE INDEX lending_loan_requests_by_status ON lending_loan_requests (tenant_id, status, last_sent_at DESC, id DESC);
CREATE INDEX lending_loan_requests_by_phone ON lending_loan_requests (tenant_id, phone_e164);
CREATE INDEX lending_loan_requests_by_day ON lending_loan_requests (tenant_id, first_sent_at);
CREATE INDEX lending_loan_requests_by_loan ON lending_loan_requests (tenant_id, loan_id) WHERE loan_id IS NOT NULL;
SELECT bms_apply_tenant_rls('lending_loan_requests');
SELECT bms_grant_app('lending_loan_requests', 'SELECT, INSERT, UPDATE, DELETE');

-- What an open request said before a later sending changed it: whoever knows a number can change its request, so staff see both. The first
-- version and the last four are kept. Each goes 90 days after it was sent, and all go with their request.
CREATE TABLE lending_loan_request_versions (
    tenant_id        uuid         NOT NULL REFERENCES tenants (id),
    request_id       uuid         NOT NULL,
    -- Which sending it was: the times_sent of the request while it said this.
    version_no       integer      NOT NULL CHECK (version_no > 0),
    request_key      uuid         NOT NULL,
    sent_at          timestamptz  NOT NULL,
    full_name        varchar(120) NOT NULL,
    amount_minor     bigint       NOT NULL CHECK (amount_minor > 0 AND amount_minor <= 1000000000000000),
    currency         char(3)      NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
    purpose_category text         NOT NULL,
    purpose_text     varchar(200),
    term_count       smallint     NOT NULL CHECK (term_count BETWEEN 1 AND 520),
    term_unit        text         NOT NULL CHECK (term_unit IN ('week', 'month')),
    PRIMARY KEY (tenant_id, request_id, version_no),
    FOREIGN KEY (tenant_id, request_id) REFERENCES lending_loan_requests (tenant_id, id) ON DELETE CASCADE
);
SELECT bms_apply_tenant_rls('lending_loan_request_versions');
SELECT bms_grant_app('lending_loan_request_versions', 'SELECT, INSERT, DELETE');

-- Phone numbers staff do not want to hear from again. What they send is dropped and they get the usual answer.
CREATE TABLE lending_loan_request_blocks (
    id         uuid        NOT NULL PRIMARY KEY,
    tenant_id  uuid        NOT NULL REFERENCES tenants (id),
    phone_e164 varchar(16) NOT NULL CHECK (phone_e164 ~ '^\+[1-9][0-9]{7,14}$'),
    blocked_by uuid        NOT NULL,
    blocked_at timestamptz NOT NULL,
    UNIQUE (tenant_id, phone_e164)
);
SELECT bms_apply_tenant_rls('lending_loan_request_blocks');
SELECT bms_grant_app('lending_loan_request_blocks', 'SELECT, INSERT, DELETE');

-- The lending part of removing a closed business (V102), the same but for the three deletions before RETURN. CREATE OR REPLACE keeps its
-- owner and its grants.
CREATE OR REPLACE FUNCTION lending_erase_personal_data() RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
    v_tenant uuid := bms_removing_tenant();
    v_rows   integer := 0;
    v_n      integer;
BEGIN
    DELETE FROM lending_next_of_kin WHERE tenant_id = v_tenant;  GET DIAGNOSTICS v_n = ROW_COUNT; v_rows := v_rows + v_n;
    UPDATE lending_members
       SET full_name = 'Member ' || member_no, first_name = NULL, last_name = NULL, phone_e164 = '+100000000',
           alt_phone_e164 = NULL, id_type = 'none', national_id = NULL, other_id_number = NULL, date_of_birth = NULL,
           gender = 'unspecified', marital_status = 'unknown', district = NULL, sub_county = NULL, village = NULL,
           location = NULL, occupation = NULL, other_income_source = NULL, monthly_income_minor = NULL,
           blacklist_reason = NULL, updated_at = now()
     WHERE tenant_id = v_tenant;
    GET DIAGNOSTICS v_n = ROW_COUNT; v_rows := v_rows + v_n;
    UPDATE lending_collateral_items
       SET description = 'Removed', owner_name = NULL,
           reference_no = CASE WHEN reference_no IS NULL THEN NULL ELSE 'REMOVED-' || id::text END,
           reference_no_normalised = CASE WHEN reference_no_normalised IS NULL THEN NULL ELSE 'REMOVED-' || id::text END,
           storage_location = CASE WHEN storage_location IS NULL THEN NULL ELSE 'Removed' END
     WHERE tenant_id = v_tenant;
    GET DIAGNOSTICS v_n = ROW_COUNT; v_rows := v_rows + v_n;
    UPDATE lending_collateral_valuations SET valuer_name = NULL, note = NULL WHERE tenant_id = v_tenant;
    GET DIAGNOSTICS v_n = ROW_COUNT; v_rows := v_rows + v_n;
    UPDATE lending_collateral_events SET counterparty_name = NULL, note = NULL, location = NULL WHERE tenant_id = v_tenant;
    GET DIAGNOSTICS v_n = ROW_COUNT; v_rows := v_rows + v_n;
    UPDATE lending_collection_actions SET note = NULL WHERE tenant_id = v_tenant AND note IS NOT NULL;
    GET DIAGNOSTICS v_n = ROW_COUNT; v_rows := v_rows + v_n;
    UPDATE lending_loan_appraisals SET visit_notes = NULL WHERE tenant_id = v_tenant AND visit_notes IS NOT NULL;
    GET DIAGNOSTICS v_n = ROW_COUNT; v_rows := v_rows + v_n;
    UPDATE lending_insights_digest_settings SET email_recipients = '{}', telegram_chat_id = NULL WHERE tenant_id = v_tenant;
    GET DIAGNOSTICS v_n = ROW_COUNT; v_rows := v_rows + v_n;
    DELETE FROM lending_loan_request_versions WHERE tenant_id = v_tenant;
    GET DIAGNOSTICS v_n = ROW_COUNT; v_rows := v_rows + v_n;
    DELETE FROM lending_loan_requests WHERE tenant_id = v_tenant; GET DIAGNOSTICS v_n = ROW_COUNT; v_rows := v_rows + v_n;
    DELETE FROM lending_loan_request_blocks WHERE tenant_id = v_tenant;
    GET DIAGNOSTICS v_n = ROW_COUNT; v_rows := v_rows + v_n;
    RETURN v_rows;
END
$$;

-- Nightly, for every business, also one that is suspended or has switched lending off: 90 days after the answer, or after the last sending when
-- nobody answered, and never later than 180 days after the last sending, whenever it was answered. An earlier version goes 90 days after it
-- was sent itself, since each later sending keeps its request, and with its request (ON DELETE CASCADE). Returns the requests deleted.
CREATE FUNCTION lending_loan_requests_housekeeping() RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
    deleted integer;
BEGIN
    DELETE FROM lending_loan_requests
     WHERE coalesce(decided_at, last_sent_at) < now() - interval '90 days'
        OR last_sent_at < now() - interval '180 days';
    GET DIAGNOSTICS deleted = ROW_COUNT;
    DELETE FROM lending_loan_request_versions WHERE sent_at < now() - interval '90 days';
    RETURN deleted;
END
$$;
REVOKE ALL ON FUNCTION lending_loan_requests_housekeeping() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION lending_loan_requests_housekeeping() TO bms_app;
