-- V192: an answer our own check refused leaves the rule that refused it, and a brief or weekly note refused by an earlier
-- edition of the prompt and check is made again once (issue #1371, ADR-211). V191 is the highest version on main and in every
-- open pull request; the number is checked again at merge (ADR-206).
--
-- Expand only, safe on a populated database: a nullable column on ai_calls, and on each of the three stored summaries a
-- column with a constant default, which PostgreSQL adds without rewriting the table. Every row stored before this file gets
-- edition 1. The two guard functions of V51 and V191 are replaced by ones that allow everything the old ones did, the removal
-- and purge of a closed business (bms_erasing, which V102 wrote into every guard) included. The release
-- before this one names its columns and never reads these, so it runs unchanged on this schema.

-- The rule of the caller's own check that refused an answered call, or a part of its answer: a closed lower case word such as
-- invented_number, never text of an answer.
ALTER TABLE ai_calls ADD COLUMN refused_by varchar(40) CHECK (refused_by ~ '^[a-z][a-z_]{1,39}$');
GRANT UPDATE (refused_by) ON ai_calls TO bms_app;

CREATE OR REPLACE FUNCTION ai_calls_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF (session_user = 'bms_owner' AND coalesce(current_setting('bms.allow_mutation', true), '') = 'on')
       OR bms_erasing(to_jsonb(OLD)) THEN
        RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
    END IF;
    IF TG_OP = 'DELETE' THEN
        -- Retention is 90 days (spec 5.10): the purge job deletes older rows, nothing deletes a younger one.
        IF OLD.created_at > now() - interval '90 days' THEN
            RAISE EXCEPTION 'ai_calls: a row is kept 90 days' USING ERRCODE = 'insufficient_privilege';
        END IF;
        RETURN OLD;
    END IF;
    -- An answered call takes the rule that refused its answer once, and nothing else of it changes.
    IF OLD.outcome = 'ok' AND OLD.refused_by IS NULL AND NEW.refused_by IS NOT NULL
       AND to_jsonb(NEW) - 'refused_by' = to_jsonb(OLD) - 'refused_by' THEN
        RETURN NEW;
    END IF;
    IF OLD.outcome <> 'pending' OR NEW.outcome = 'pending'
       OR (NEW.id, NEW.tenant_id, NEW.created_at, NEW.purpose, NEW.user_id, NEW.model, NEW.request_hash,
           NEW.reserved_tokens, NEW.cost_currency)
          IS DISTINCT FROM
          (OLD.id, OLD.tenant_id, OLD.created_at, OLD.purpose, OLD.user_id, OLD.model, OLD.request_hash,
           OLD.reserved_tokens, OLD.cost_currency)
    THEN
        RAISE EXCEPTION 'ai_calls: a call is finished once and its request columns never change'
            USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN NEW;
END
$$;

-- The edition of the prompt, the answer's schema and the check a summary was made with (a constant of the application).
ALTER TABLE lending_ai_briefs ADD COLUMN edition integer NOT NULL DEFAULT 1 CHECK (edition >= 1);
ALTER TABLE retail_ai_briefs ADD COLUMN edition integer NOT NULL DEFAULT 1 CHECK (edition >= 1);
ALTER TABLE lending_watch_notes ADD COLUMN edition integer NOT NULL DEFAULT 1 CHECK (edition >= 1);
GRANT UPDATE (edition) ON lending_ai_briefs TO bms_app;
GRANT UPDATE (edition) ON retail_ai_briefs TO bms_app;
GRANT UPDATE (edition) ON lending_watch_notes TO bms_app;

CREATE OR REPLACE FUNCTION ai_summary_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF (session_user = 'bms_owner' AND coalesce(current_setting('bms.allow_mutation', true), '') = 'on')
       OR bms_erasing(to_jsonb(OLD)) THEN
        RETURN NEW;
    END IF;
    IF coalesce(OLD.reason, '') IN ('bad_request', 'auth_error') THEN
        RETURN NEW;
    END IF;
    -- Refused by our own check: a later edition replaces it, so the same edition never can twice.
    IF coalesce(OLD.reason, '') = 'validation' AND NEW.edition > OLD.edition THEN
        RETURN NEW;
    END IF;
    RAISE EXCEPTION '%: a stored summary is replaced only when its call was turned down or an earlier edition refused its answer', TG_TABLE_NAME
        USING ERRCODE = 'insufficient_privilege';
END
$$;
