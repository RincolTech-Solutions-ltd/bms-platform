-- V177: Ask BMS answers from the app itself, and the help gaps (issue #1242, slice B of #1240, ADR-189, FR-HLP-24 to FR-HLP-26).
--
-- Two changes:
--   1. help_gaps: one row per Ask BMS question that no help article matched, so the team sees which articles to write. It
--      holds no person and nothing the person typed that the app itself does not say: `words` keeps only the words of the
--      question that are words of the help articles, of the app map (src/words/app-map.json: screen names, hints, search
--      words, help tips) or of a short list of question words, in order; every other word (a name typed in lower case, a
--      product, a place) is `_`, and the scrubbed placeholders ([phone], [number], [name]) are kept as they are. No user id,
--      no branch. `answered` says whether the app map answered it (a screen was suggested) or nothing did (Ask us).
--      Inserted and read only by the application (no UPDATE or DELETE grant), like the question log; a removed business's rows go
--      with its other rows.
--   2. help_ask_questions.outcome gains `app_map`: no article answered and the app map suggested a screen. Such a row may keep
--      the provider and the fallback reason of the article attempt before it (the model found nothing in the articles), so
--      V108's checks that allowed those for `articles` only allow them for `app_map` too.
--
-- help_gaps_top(from, to, limit) is the operator's weekly list: the most asked gap texts across every business in the
-- window, with how often, in how many businesses and how often the app map answered, read with no tenant bound by a definer
-- function as platform_feedback_list (V80) is. It returns no tenant id.
--
-- Expand only, safe on a populated database: one new empty table and widened CHECKs, added NOT VALID (every existing row
-- passes the narrower ones; no scan). lock_timeout is five seconds, as in V172.
--
-- V176 is the quotation line price reason (merged); this takes the next number.

SET LOCAL lock_timeout = '5s';

CREATE TABLE help_gaps (
    id            uuid        NOT NULL PRIMARY KEY,
    tenant_id     uuid        NOT NULL REFERENCES tenants (id),
    asked_at      timestamptz NOT NULL,
    question_hash char(64)    NOT NULL CHECK (question_hash ~ '^[0-9a-f]{64}$'),
    locale        varchar(10) NOT NULL,
    words         text        NOT NULL CHECK (length(words) BETWEEN 1 AND 300),
    answered      text        NOT NULL CHECK (answered IN ('app_map', 'nothing'))
);
CREATE INDEX help_gaps_by_time ON help_gaps (tenant_id, asked_at DESC);
CREATE INDEX help_gaps_week ON help_gaps (asked_at);
SELECT bms_apply_tenant_rls('help_gaps');
SELECT bms_grant_app('help_gaps', 'SELECT, INSERT');

ALTER TABLE help_ask_questions DROP CONSTRAINT help_ask_questions_outcome_check;
ALTER TABLE help_ask_questions
    ADD CONSTRAINT help_ask_questions_outcome_check
        CHECK (outcome IN ('model', 'cache', 'articles', 'other_role', 'no_match', 'app_map')) NOT VALID;

-- V108's two unnamed table checks that tie a provider and a fallback reason to `articles` take `app_map` too: an app map answer
-- after the model found nothing in the articles keeps that model's provider and the reason. Found by their definition, since
-- PostgreSQL named them.
DO $$
DECLARE
    r record;
BEGIN
    FOR r IN
        SELECT conname FROM pg_constraint
         WHERE conrelid = 'help_ask_questions'::regclass AND contype = 'c'
           AND (pg_get_constraintdef(oid) LIKE '%(provider IS NULL)%'
                OR pg_get_constraintdef(oid) LIKE '%= (fallback_reason IS NOT NULL)%')
    LOOP
        EXECUTE format('ALTER TABLE help_ask_questions DROP CONSTRAINT %I', r.conname);
    END LOOP;
END
$$;
ALTER TABLE help_ask_questions
    ADD CONSTRAINT help_ask_questions_provider_outcome
        CHECK (outcome IN ('model', 'articles', 'app_map') OR provider IS NULL) NOT VALID,
    ADD CONSTRAINT help_ask_questions_fallback_outcome
        CHECK (outcome IN ('articles', 'app_map') OR fallback_reason IS NULL) NOT VALID,
    ADD CONSTRAINT help_ask_questions_articles_reason
        CHECK (outcome <> 'articles' OR fallback_reason IS NOT NULL) NOT VALID;

-- The operator's weekly list of the questions the help could not answer, every business together, most asked first.
CREATE FUNCTION help_gaps_top(p_from timestamptz, p_to timestamptz, p_limit integer)
RETURNS TABLE (words text, asked bigint, businesses bigint, app_map bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
    SELECT g.words, count(*)::bigint, count(DISTINCT g.tenant_id)::bigint,
           count(*) FILTER (WHERE g.answered = 'app_map')::bigint
      FROM help_gaps g
     WHERE g.asked_at >= p_from AND g.asked_at < p_to
     GROUP BY g.words
     ORDER BY count(*) DESC, count(DISTINCT g.tenant_id) DESC, g.words
     LIMIT least(greatest(p_limit, 1), 200)
$$;
REVOKE ALL ON FUNCTION help_gaps_top(timestamptz, timestamptz, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION help_gaps_top(timestamptz, timestamptz, integer) TO bms_app;
