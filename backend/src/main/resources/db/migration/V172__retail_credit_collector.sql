-- V172: the credit collector, first slice (issue #1151, ADR-179, FR-RET-126).
--
-- The owner reminds credit buyers from the owner's own phone (the Call, Text and WhatsApp buttons of #817): the app writes the
-- reminder from the buyer's real balance, the owner edits it and sends it. The platform sends nothing itself. Three tables:
--   1. retail_reminder_consents: one row per buyer who said yes to reminders, or said stop. The number they agreed for is kept
--      only as a hash, so a changed number needs a new yes. Changed in place (agreed, then stopped, then agreed again); each
--      change is audited without the number. Deleted with the business (CollectorErasure).
--   2. retail_credit_reminders: one row per reminder the owner sent, append-only: who sent it, when, on which channel and the
--      balance it named. No message text and no number is stored. It is what keeps a buyer to one reminder in three days.
--   3. retail_credit_promises: "I'll pay Friday": the day and the amount a buyer promised, and made_on, the business day it was
--      made, and the credit sales owed then. Kept or broken is worked out when read, from the payments recorded after the
--      promise and dated from made_on to its day, on those sales or their edited replacements, so it is never stale. Only the status may change,
--      from open to cancelled or replaced, once.
--
-- Expand only, safe on a populated database: three new tables, nothing on an existing table changes. Creating them with
-- foreign keys takes SHARE ROW EXCLUSIVE on tenants, retail_customers and currencies for a moment (writes wait, reads do not); the
-- tables are new and empty, so there is no scan. lock_timeout is five seconds, as in V170: a lock not had at once fails the
-- migration, which is retried.
--
-- V171 is the reorder brain (#1150, merged); this takes the next number.

SET LOCAL lock_timeout = '5s';

-- ---------------------------------------------------------------------------------------------
-- retail_reminder_consents (ADR-179 decision 2). status agreed means the buyer said yes to reminders on the number whose hash is
-- contact_hash (SHA-256 hex of the number's digits, the application's normalisation); stopped means they said stop, and no
-- reminder may be drafted or recorded until they say yes again. how says how the yes was given.
-- ---------------------------------------------------------------------------------------------

CREATE TABLE retail_reminder_consents (
    id           uuid        NOT NULL PRIMARY KEY,
    tenant_id    uuid        NOT NULL REFERENCES tenants (id),
    customer_id  uuid        NOT NULL,
    status       text        NOT NULL CHECK (status IN ('agreed', 'stopped')),
    how          text        CHECK (how IN ('in_person', 'on_the_phone', 'in_writing')),
    contact_hash char(64)    CHECK (contact_hash ~ '^[0-9a-f]{64}$'),
    changed_by   uuid        NOT NULL,
    changed_at   timestamptz NOT NULL DEFAULT now(),
    created_at   timestamptz NOT NULL DEFAULT now(),
    version      integer     NOT NULL DEFAULT 1,
    UNIQUE (tenant_id, id),
    UNIQUE (tenant_id, customer_id),
    FOREIGN KEY (tenant_id, customer_id) REFERENCES retail_customers (tenant_id, id),
    CHECK ((status = 'agreed') = (contact_hash IS NOT NULL AND how IS NOT NULL))
);
SELECT bms_apply_tenant_rls('retail_reminder_consents');
SELECT bms_grant_app('retail_reminder_consents', 'SELECT, INSERT, UPDATE, DELETE');

-- ---------------------------------------------------------------------------------------------
-- retail_credit_reminders (ADR-179 decisions 3 and 4). One row per reminder sent from the owner's phone; owed_minor is the
-- balance the reminder named. Append-only.
-- ---------------------------------------------------------------------------------------------

CREATE TABLE retail_credit_reminders (
    id          uuid        NOT NULL PRIMARY KEY,
    tenant_id   uuid        NOT NULL REFERENCES tenants (id),
    customer_id uuid        NOT NULL,
    channel     text        NOT NULL CHECK (channel IN ('whatsapp', 'sms')),
    owed_minor  bigint      NOT NULL CHECK (owed_minor > 0 AND owed_minor <= 10000000000000),
    currency    char(3)     NOT NULL REFERENCES currencies (code),
    sent_by     uuid        NOT NULL,
    sent_at     timestamptz NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, id),
    FOREIGN KEY (tenant_id, customer_id) REFERENCES retail_customers (tenant_id, id)
);
CREATE INDEX retail_credit_reminders_customer ON retail_credit_reminders (tenant_id, customer_id, sent_at DESC);
SELECT bms_apply_tenant_rls('retail_credit_reminders');
SELECT bms_grant_app('retail_credit_reminders', 'SELECT, INSERT');
SELECT bms_make_append_only('retail_credit_reminders');

-- ---------------------------------------------------------------------------------------------
-- retail_credit_promises (ADR-179 decision 5). A promise to pay amount_minor on promised_on, made on the business day made_on
-- (CHECK made_on <= promised_on), and owed_sale_ids, the buyer's credit sales still owing when it was made. Only payments
-- recorded from created_at on and dated from made_on to promised_on, on one of those sales or a sale that replaced one by Edit
-- a sale (the replaces_sale_id chain, V157), count toward it, so no sale's own time stamp is compared. created_at is stamped
-- by the application's clock, as sale payments are. status open is the buyer's live promise (at most one open per buyer); a new promise replaces the open
-- one, and the owner may cancel it. Only status, closed_at and closed_by change, together, once.
-- ---------------------------------------------------------------------------------------------

CREATE TABLE retail_credit_promises (
    id           uuid        NOT NULL PRIMARY KEY,
    tenant_id    uuid        NOT NULL REFERENCES tenants (id),
    customer_id  uuid        NOT NULL,
    made_on      date        NOT NULL,
    owed_sale_ids uuid[]     NOT NULL DEFAULT '{}',
    promised_on  date        NOT NULL,
    amount_minor bigint      NOT NULL CHECK (amount_minor > 0 AND amount_minor <= 10000000000000),
    currency     char(3)     NOT NULL REFERENCES currencies (code),
    status       text        NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'cancelled', 'replaced')),
    created_by   uuid        NOT NULL,
    created_at   timestamptz NOT NULL DEFAULT now(),
    closed_by    uuid,
    closed_at    timestamptz,
    UNIQUE (tenant_id, id),
    FOREIGN KEY (tenant_id, customer_id) REFERENCES retail_customers (tenant_id, id),
    CHECK (made_on <= promised_on),
    CHECK ((status = 'open') = (closed_at IS NULL)),
    CHECK ((status = 'open') = (closed_by IS NULL))
);
CREATE UNIQUE INDEX retail_credit_promises_one_open ON retail_credit_promises (tenant_id, customer_id)
    WHERE status = 'open';
CREATE INDEX retail_credit_promises_customer ON retail_credit_promises (tenant_id, customer_id, created_at DESC);
SELECT bms_apply_tenant_rls('retail_credit_promises');
SELECT bms_grant_app('retail_credit_promises', 'SELECT, INSERT');
GRANT UPDATE (status, closed_by, closed_at) ON retail_credit_promises TO bms_app;

CREATE FUNCTION retail_credit_promises_guard_update() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF session_user = 'bms_owner' AND coalesce(current_setting('bms.allow_mutation', true), '') = 'on' THEN
        RETURN NEW;
    END IF;
    IF OLD.status <> 'open' OR NEW.status = 'open'
       OR (NEW.id, NEW.tenant_id, NEW.customer_id, NEW.made_on, NEW.owed_sale_ids, NEW.promised_on, NEW.amount_minor,
           NEW.currency, NEW.created_by, NEW.created_at)
          IS DISTINCT FROM
          (OLD.id, OLD.tenant_id, OLD.customer_id, OLD.made_on, OLD.owed_sale_ids, OLD.promised_on, OLD.amount_minor,
           OLD.currency, OLD.created_by, OLD.created_at)
    THEN
        RAISE EXCEPTION 'retail_credit_promises: a promise can only be closed, once'
            USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN NEW;
END
$$;
CREATE TRIGGER retail_credit_promises_guard_update BEFORE UPDATE ON retail_credit_promises
    FOR EACH ROW EXECUTE FUNCTION retail_credit_promises_guard_update();
CREATE TRIGGER retail_credit_promises_reject_delete BEFORE DELETE ON retail_credit_promises
    FOR EACH ROW EXECUTE FUNCTION reject_mutation();
