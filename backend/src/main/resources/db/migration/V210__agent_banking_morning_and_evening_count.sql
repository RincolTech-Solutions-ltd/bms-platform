-- V210: agent banking and mobile money, counted every morning and evening (issue #1878, ADR-257). V209 is the highest version on main
-- (1 January 2027); the open pull requests could not be listed from the builder's machine, so the number is checked again at merge
-- (ADR-206).
--
-- Expand only, safe on a populated database: five new tenant tables with row-level security and two new permissions. No existing table
-- or column is touched. The release before this one never reads the tables. The lock cost is SHARE ROW EXCLUSIVE on `tenants` and
-- `branches` (the foreign keys) for the milliseconds the file runs, given up after 5 seconds. UPDATE on `agency_movements` is only for
-- the removal of a closed business, which clears the notes.
--
-- A line is a bank or a mobile money network the counter holds a float on. A day is one branch's counter on one business day: the
-- morning count, the money put in or taken out during the day, and the evening count. Counted less expected is short or over. Nothing
-- here touches the books, the cash book, savings or loan money (ADR-257 decision 6).
--
--   core.agency.count      tenant_admin, demo_shop, cashier, retail_till: count today at a branch, see one's own days
--   core.agency.read_all   tenant_admin, demo_shop: see every day of every person, and set up the lines
--
-- Roles and their permissions are global rows (chapter 8 section 8.3), so every business's owner and administrators hold both from this
-- migration. PermissionMatrixIT compares the rows with the matrix in chapter 8 section 8.3.2.

SET LOCAL lock_timeout = '5s';

INSERT INTO permissions (key, module, description, is_money_moving) VALUES
    ('core.agency.count', 'core', 'Agent banking: count the cash and floats of a branch today, see one''s own days', true),
    ('core.agency.read_all', 'core', 'Agent banking: see every day and every person''s count, and set up the lines', false);

INSERT INTO role_permissions (role_key, permission_key) VALUES
    ('tenant_admin', 'core.agency.count'),
    ('tenant_admin', 'core.agency.read_all'),
    ('demo_shop', 'core.agency.count'),
    ('demo_shop', 'core.agency.read_all'),
    ('cashier', 'core.agency.count'),
    ('retail_till', 'core.agency.count');

-- The banks and networks of the business. One list for every branch; a stopped line keeps its counts.
CREATE TABLE agency_lines (
    id         uuid        NOT NULL PRIMARY KEY,
    tenant_id  uuid        NOT NULL REFERENCES tenants (id),
    name       varchar(60) NOT NULL CHECK (length(btrim(name)) > 0),
    position   integer     NOT NULL,
    active     boolean     NOT NULL DEFAULT true,
    created_by uuid        NOT NULL,
    created_at timestamptz NOT NULL,
    stopped_by uuid,
    stopped_at timestamptz,
    version    integer     NOT NULL DEFAULT 0,
    UNIQUE (tenant_id, id),
    CHECK (active = (stopped_at IS NULL))
);
CREATE UNIQUE INDEX agency_lines_one_name ON agency_lines (tenant_id, lower(btrim(name))) WHERE active;
SELECT bms_apply_tenant_rls('agency_lines');
SELECT bms_grant_app('agency_lines', 'SELECT, INSERT, UPDATE');

-- One branch's counter on one business day. Made by the morning count, or by the first money put in or taken out.
CREATE TABLE agency_days (
    id            uuid        NOT NULL PRIMARY KEY,
    tenant_id     uuid        NOT NULL REFERENCES tenants (id),
    branch_id     uuid        NOT NULL,
    business_date date        NOT NULL,
    currency      char(3)     NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
    opened_by     uuid        NOT NULL,
    opened_at     timestamptz NOT NULL,
    closed_by     uuid,
    closed_at     timestamptz,
    UNIQUE (tenant_id, id),
    UNIQUE (tenant_id, branch_id, business_date),
    FOREIGN KEY (tenant_id, branch_id) REFERENCES branches (tenant_id, id),
    CHECK ((closed_by IS NULL) = (closed_at IS NULL))
);
CREATE INDEX agency_days_by_date ON agency_days (tenant_id, business_date DESC, branch_id);
SELECT bms_apply_tenant_rls('agency_days');
SELECT bms_grant_app('agency_days', 'SELECT, INSERT, UPDATE');

-- A morning or evening count. Append only: a count put right is a new revision, and what it said before is kept.
CREATE TABLE agency_counts (
    id           uuid        NOT NULL PRIMARY KEY,
    tenant_id    uuid        NOT NULL REFERENCES tenants (id),
    day_id       uuid        NOT NULL,
    kind         text        NOT NULL CHECK (kind IN ('morning', 'evening')),
    revision     integer     NOT NULL CHECK (revision > 0),
    cash_minor   bigint      NOT NULL CHECK (cash_minor >= 0 AND cash_minor <= 1000000000000000),
    counted_by   uuid        NOT NULL,
    counted_at   timestamptz NOT NULL,
    UNIQUE (tenant_id, id),
    UNIQUE (tenant_id, day_id, kind, revision),
    FOREIGN KEY (tenant_id, day_id) REFERENCES agency_days (tenant_id, id)
);
SELECT bms_apply_tenant_rls('agency_counts');
SELECT bms_grant_app('agency_counts', 'SELECT, INSERT');

-- The float of each line in a count.
CREATE TABLE agency_count_floats (
    tenant_id    uuid   NOT NULL REFERENCES tenants (id),
    count_id     uuid   NOT NULL,
    line_id      uuid   NOT NULL,
    amount_minor bigint NOT NULL CHECK (amount_minor >= 0 AND amount_minor <= 1000000000000000),
    PRIMARY KEY (tenant_id, count_id, line_id),
    FOREIGN KEY (tenant_id, count_id) REFERENCES agency_counts (tenant_id, id),
    FOREIGN KEY (tenant_id, line_id) REFERENCES agency_lines (tenant_id, id)
);
SELECT bms_apply_tenant_rls('agency_count_floats');
SELECT bms_grant_app('agency_count_floats', 'SELECT, INSERT');

-- Money put into the counter or taken out of it during the day. A float top-up from the counter's own cash is not one.
CREATE TABLE agency_movements (
    id           uuid         NOT NULL PRIMARY KEY,
    tenant_id    uuid         NOT NULL REFERENCES tenants (id),
    day_id       uuid         NOT NULL,
    direction    text         NOT NULL CHECK (direction IN ('in', 'out')),
    amount_minor bigint       NOT NULL CHECK (amount_minor > 0 AND amount_minor <= 1000000000000000),
    purpose      text         NOT NULL CHECK (purpose IN ('own_money', 'from_bank', 'commission', 'to_owner', 'to_bank',
                                                          'expense', 'other')),
    note         varchar(120),
    made_by      uuid         NOT NULL,
    made_at      timestamptz  NOT NULL,
    UNIQUE (tenant_id, id),
    FOREIGN KEY (tenant_id, day_id) REFERENCES agency_days (tenant_id, id),
    CHECK ((direction = 'in') = (purpose IN ('own_money', 'from_bank', 'commission'))
        OR purpose = 'other')
);
CREATE INDEX agency_movements_by_day ON agency_movements (tenant_id, day_id, made_at);
SELECT bms_apply_tenant_rls('agency_movements');
SELECT bms_grant_app('agency_movements', 'SELECT, INSERT, UPDATE');
