-- V195: the questions asked of the assistant that looks things up (issue #1393, ADR-219). V194 is the highest version on main and
-- no open pull request holds a migration (23 December 2026); the number is checked again at merge (ADR-206).
--
-- Expand only, safe on a populated database: one new tenant table with its index and row-level security, and two SECURITY DEFINER
-- functions; and one column on `tenants` with a constant default, which rewrites nothing. No existing column or function is touched
-- and no permission is added. The release before this one never reads
-- it. The lock cost is ACCESS EXCLUSIVE on `tenants` (the column) and SHARE ROW EXCLUSIVE on `users` (the foreign key) for the
-- milliseconds the file runs, given up after 5 seconds.
--
-- One row a question, written before the first call with the most the question can use, and settled at its end. It is the daily
-- allowance of the assistant, kept apart from `ai_calls`, so neither can use up the other's.
--
-- PRIVACY: no text of a question or an answer, no name and no code of a person is stored here. `lookups` and `said` hold closed
-- words of the application (which lookups ran, which kinds of line were shown), so an answer that somebody marks as wrong can be
-- looked into without keeping what it said.

SET LOCAL lock_timeout = '5s';

-- Marks a business whose records are all made up, such as the demo lender. Until the notice that describes the assistant is in force,
-- only such a business may use it (ADR-219 decision 9). Only bms_owner sets it, by hand (docs/runbooks/ai-assistant.md section 16):
-- the application has no grant to write to `tenants`. Unlike is_demo it changes nothing else: no nightly reset, no quiet outbox.
ALTER TABLE tenants ADD COLUMN made_up boolean NOT NULL DEFAULT false;

CREATE TABLE ai_questions (
    id                 uuid         NOT NULL PRIMARY KEY,
    tenant_id          uuid         NOT NULL REFERENCES tenants (id),
    user_id            uuid         NOT NULL,
    asked_at           timestamptz  NOT NULL,
    finished_at        timestamptz,
    model              varchar(100) NOT NULL,
    -- pending: being answered, holding its reservation. answered: the model chose the lines. cannot: it said the records do not
    -- answer, with or without lines. plain: our own choice of what the lookups found. failed: nothing to show. stopped: the
    -- person left.
    outcome            text         NOT NULL DEFAULT 'pending'
                                    CHECK (outcome IN ('pending', 'answered', 'cannot', 'plain', 'failed', 'stopped')),
    reason             varchar(40)  CHECK (reason ~ '^[a-z][a-z0-9_]{1,39}$'),
    turns              smallint     NOT NULL DEFAULT 0 CHECK (turns >= 0),
    lookups            varchar(40)[] NOT NULL DEFAULT '{}',
    said               varchar(60)[] NOT NULL DEFAULT '{}',
    -- What the row holds against the day: the reservation while pending, then what was used.
    tokens             integer      NOT NULL CHECK (tokens >= 0),
    cost_micro         bigint       NOT NULL CHECK (cost_micro >= 0),
    cost_currency      char(3)      NOT NULL CHECK (cost_currency ~ '^[A-Z]{3}$'),
    latency_ms         integer      CHECK (latency_ms >= 0),
    -- The person said the answer is wrong.
    wrong_at           timestamptz,
    FOREIGN KEY (tenant_id, user_id) REFERENCES users (tenant_id, id),
    CHECK ((outcome = 'pending') = (finished_at IS NULL))
);
CREATE INDEX ai_questions_by_tenant_day ON ai_questions (tenant_id, asked_at);
CREATE INDEX ai_questions_by_day ON ai_questions (asked_at);

SELECT bms_apply_tenant_rls('ai_questions');
SELECT bms_grant_app('ai_questions', 'SELECT, INSERT');
GRANT UPDATE (finished_at, outcome, reason, turns, lookups, said, tokens, cost_micro, latency_ms, wrong_at)
    ON ai_questions TO bms_app;

-- What every business together used in a window, two numbers and no row, as `ai_platform_usage` does for `ai_calls` (ADR-016).
CREATE FUNCTION ai_questions_platform_usage(p_from timestamptz, p_to timestamptz)
RETURNS TABLE (tokens bigint, cost_micro bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
    SELECT coalesce(sum(q.tokens), 0)::bigint, coalesce(sum(q.cost_micro), 0)::bigint
      FROM ai_questions q
     WHERE q.asked_at >= p_from AND q.asked_at < p_to
$$;
REVOKE ALL ON FUNCTION ai_questions_platform_usage(timestamptz, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ai_questions_platform_usage(timestamptz, timestamptz) TO bms_app;

-- Nightly, for every business: rows are kept 90 days, as the call log, and a question left pending for an hour, whose process
-- ended, is closed keeping what it held.
CREATE FUNCTION ai_questions_housekeeping() RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
    deleted integer;
BEGIN
    UPDATE ai_questions SET outcome = 'failed', reason = 'abandoned', finished_at = now()
     WHERE outcome = 'pending' AND asked_at < now() - interval '1 hour';
    DELETE FROM ai_questions WHERE asked_at < now() - interval '90 days';
    GET DIAGNOSTICS deleted = ROW_COUNT;
    RETURN deleted;
END
$$;
REVOKE ALL ON FUNCTION ai_questions_housekeeping() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ai_questions_housekeeping() TO bms_app;
