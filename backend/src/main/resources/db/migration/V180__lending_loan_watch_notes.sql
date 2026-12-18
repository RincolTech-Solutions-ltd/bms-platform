-- V180: the stored weekly note of Loans to watch (issue #1154, ADR-193; FR-INS-11). Flyway runs with outOfOrder off: V177 is
-- the help gaps (#1242, pull request #1251) and V178 the weekly export costs (pull request #1250), both open; V179 is left to
-- the shop leakage watch (#1152), built at the same time, and this file takes V180. The number is checked again at merge.
--
-- Expand only, safe on a populated database: one new empty tenant table with the standard row-level security. No existing
-- object is touched, no permission is added (Loans to watch is read with lending.reports.portfolio, seeded by V2) and no
-- business is switched on: the note is written only while the business's AI assistant is on (settings group `ai`, V51).
--
-- WHAT IS STORED, said once. One row per business and week (the Monday of the Africa/Kampala week), over every branch, made
-- once by the job `lending.loan-watch-weekly-note`: the lines our code kept from the AI assistant's write-up of the week's
-- top three findings, with people, loans, members, products and branches written only as codes (Officer A, Loan L1,
-- Member M1, Product A, Branch 1), and `codes`, what each code stands for as a token (`o:<uuid>` a staff user, `l:` a loan,
-- `m:` a member, `p:` a product, `b:` a branch). Names are read when the note is shown, so no name, phone, ID number or loan
-- number is stored here and removing a business's personal data (ADR-090) has nothing to do in this table. A row with
-- source `facts` has no lines: the answer was refused by our checks (reason `validation`), the call failed or hit a cap
-- (the gateway's reason), or the week had nothing to say (`nothing_found`); the week is then not paid for again. There is
-- no column for a prompt, the model's raw answer or a provider error. Append-only: the job inserts a week once (ON CONFLICT
-- DO NOTHING) and nothing updates or deletes a row through the application role.

CREATE TABLE lending_watch_notes (
    tenant_id     uuid         NOT NULL REFERENCES tenants (id),
    -- The Monday of the week, on the Africa/Kampala calendar.
    week_of       date         NOT NULL CHECK (extract(isodow FROM week_of) = 1),
    source        text         NOT NULL CHECK (source IN ('model', 'facts')),
    reason        varchar(40)  CHECK (reason ~ '^[a-z][a-z_]{1,39}$'),
    -- [{"text": "Loan L1 missed ...", "linkKind": "loan", "linkId": "<uuid>"}], at most three lines.
    lines         jsonb        NOT NULL CHECK (jsonb_typeof(lines) = 'array' AND jsonb_array_length(lines) <= 3),
    -- {"Officer A": "o:<uuid>", "Loan L1": "l:<uuid>"}
    codes         jsonb        NOT NULL CHECK (jsonb_typeof(codes) = 'object'),
    generated_at  timestamptz  NOT NULL,
    -- The ai_calls row of the write-up, for the cost trail; null when no call was made.
    call_id       uuid,
    PRIMARY KEY (tenant_id, week_of),
    CHECK ((source = 'model') = (reason IS NULL)),
    CHECK (source = 'model' OR jsonb_array_length(lines) = 0)
);

SELECT bms_apply_tenant_rls('lending_watch_notes');
SELECT bms_grant_app('lending_watch_notes', 'SELECT, INSERT');
