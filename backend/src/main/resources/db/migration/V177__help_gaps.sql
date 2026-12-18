-- V177: Ask BMS answers from the app itself, and the help gaps (issue #1242, slice B of #1240, ADR-189, FR-HLP-24 to FR-HLP-26).
--
-- Two changes:
--   1. help_gaps: one row per Ask BMS question that no help article matched, so the team sees which articles to write. It
--      holds no person and nothing the person typed that the app itself does not say: `words` keeps only the words of the
--      question that are words of the help articles, of the app map (src/words/app-map.json: screen names, hints, search
--      words, help tips) or of a short list of question words, in order; every other word (a name typed in lower case, a
--      product, a place) is `_`, and the scrubbed placeholders ([phone], [number], [name]) are kept as they are. No user id,
--      no branch, no question hash, and `asked_at` is the UTC day only, so a gap cannot be joined back to its row of
--      `help_ask_questions` (which holds the user id, the hash and the exact time). `answered` says whether the app map
--      answered it (a screen was suggested) or nothing did (Ask us). Inserted and read only by the application (no UPDATE or
--      DELETE grant), like the question log; the removal of a closed business deletes its rows (`help_erase_personal_data`
--      below).
--   2. help_ask_questions.outcome gains `app_map`: no article answered and the app map suggested a screen. Such a row may keep
--      the provider and the fallback reason of the article attempt before it (the model found nothing in the articles), so
--      V108's checks that allowed those for `articles` only allow them for `app_map` too.
--
-- help_gaps_top(from, to, limit) is the operator's weekly list: the most asked gap texts across every business in the
-- window, with how often, in how many businesses and how often the app map answered, read with no tenant bound by a definer
-- function as platform_feedback_list (V80) is. It returns no tenant id, and it refuses to run while a business is bound
-- (app.tenant_id set), as platform_mark_subscription_overdue does since V105.
--
-- help_erase_personal_data (V108, replaced in V112) is replaced with the same body plus help_gaps.
--
-- Expand only, safe on a populated database: one new empty table and widened CHECKs, added NOT VALID (every existing row
-- passes the narrower ones; no scan). lock_timeout is five seconds, as in V172.
--
-- V176 is the quotation line price reason (merged); this takes the next number.

SET LOCAL lock_timeout = '5s';

CREATE TABLE help_gaps (
    id            uuid        NOT NULL PRIMARY KEY,
    tenant_id     uuid        NOT NULL REFERENCES tenants (id),
    -- The UTC day the question was asked (midnight UTC), never the moment.
    asked_at      timestamptz NOT NULL,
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
-- Exactly those two are dropped, or the migration fails; and V108's provider allow-list (gemini, groq, deepseek: never Claude)
-- must still be there afterwards.
DO $$
DECLARE
    r       record;
    dropped integer := 0;
BEGIN
    FOR r IN
        SELECT conname FROM pg_constraint
         WHERE conrelid = 'help_ask_questions'::regclass AND contype = 'c'
           AND pg_get_constraintdef(oid) LIKE '%outcome%'
           AND (pg_get_constraintdef(oid) LIKE '%OR (provider IS NULL)%'
                OR pg_get_constraintdef(oid) LIKE '%= (fallback_reason IS NOT NULL)%')
    LOOP
        EXECUTE format('ALTER TABLE help_ask_questions DROP CONSTRAINT %I', r.conname);
        dropped := dropped + 1;
    END LOOP;
    IF dropped <> 2 THEN
        RAISE EXCEPTION 'V177 expected to drop 2 checks of help_ask_questions, dropped %', dropped;
    END IF;
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
         WHERE conrelid = 'help_ask_questions'::regclass AND contype = 'c'
           AND pg_get_constraintdef(oid) LIKE '%provider%'
           AND pg_get_constraintdef(oid) LIKE '%gemini%'
           AND pg_get_constraintdef(oid) LIKE '%groq%'
           AND pg_get_constraintdef(oid) LIKE '%deepseek%') THEN
        RAISE EXCEPTION 'V177 lost the provider allow-list of help_ask_questions';
    END IF;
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
-- Refused while a business is bound: only the operator's route, with no tenant, reads every business's gaps.
CREATE FUNCTION help_gaps_top(p_from timestamptz, p_to timestamptz, p_limit integer)
RETURNS TABLE (words text, asked bigint, businesses bigint, app_map bigint)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
    IF nullif(current_setting('app.tenant_id', true), '') IS NOT NULL THEN
        RAISE EXCEPTION 'the help gaps are read by the platform operator only' USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN QUERY
    SELECT g.words, count(*)::bigint, count(DISTINCT g.tenant_id)::bigint,
           count(*) FILTER (WHERE g.answered = 'app_map')::bigint
      FROM help_gaps g
     WHERE g.asked_at >= p_from AND g.asked_at < p_to
     GROUP BY g.words
     ORDER BY count(*) DESC, count(DISTINCT g.tenant_id) DESC, g.words
     LIMIT least(greatest(p_limit, 1), 200);
END
$$;
REVOKE ALL ON FUNCTION help_gaps_top(timestamptz, timestamptz, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION help_gaps_top(timestamptz, timestamptz, integer) TO bms_app;

-- The help module's part of removing a closed business (ADR-090), as in V112 with the help gaps added. Same signature, owner
-- and grants, so the module's PersonalDataEraser calls it unchanged.
CREATE OR REPLACE FUNCTION help_erase_personal_data() RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
    v_tenant uuid := bms_removing_tenant();
    v_rows   integer := 0;
    v_n      integer;
BEGIN
    DELETE FROM help_ask_answers WHERE tenant_id = v_tenant; GET DIAGNOSTICS v_n = ROW_COUNT; v_rows := v_rows + v_n;
    DELETE FROM help_ask_tickets WHERE tenant_id = v_tenant; GET DIAGNOSTICS v_n = ROW_COUNT; v_rows := v_rows + v_n;
    DELETE FROM help_setup_drafts WHERE tenant_id = v_tenant; GET DIAGNOSTICS v_n = ROW_COUNT; v_rows := v_rows + v_n;
    DELETE FROM help_gaps WHERE tenant_id = v_tenant; GET DIAGNOSTICS v_n = ROW_COUNT; v_rows := v_rows + v_n;
    RETURN v_rows;
END
$$;
REVOKE ALL ON FUNCTION help_erase_personal_data() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION help_erase_personal_data() TO bms_app;
