-- V204: an open report of a refused offline sale takes the newest words from the phone (issue #1763, ADR-067 decision 8).
--
-- A phone reports a refused sale, sends it again later, gets no answer and reports it again as one that may already be
-- recorded. The trigger of V86 let an open report go to retry, discarded or recorded only, so its code and message could not
-- change while it stayed open, and a manager kept reading "Not recorded". Now an open report may stay open with a new code
-- and message; who decided, when, the reason and the sale stay as they are. Every other step is as in V86.
--
-- Safe on a populated database: one function is replaced, no table, row, index or grant changes, and no table is locked. The
-- release before this one runs unchanged on it, since it never writes to a report that stays open.

CREATE OR REPLACE FUNCTION retail_offline_failures_guard_update() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF OLD.status IN ('discarded', 'recorded') THEN
        RAISE EXCEPTION 'retail_offline_failures: a % failure does not change', OLD.status
            USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF OLD.status = 'open' AND NEW.status = 'open' THEN
        IF (NEW.decided_by, NEW.decided_at, NEW.discard_reason, NEW.sale_id)
           IS DISTINCT FROM (OLD.decided_by, OLD.decided_at, OLD.discard_reason, OLD.sale_id) THEN
            RAISE EXCEPTION 'retail_offline_failures: only the words of an open failure change'
                USING ERRCODE = 'insufficient_privilege';
        END IF;
        RETURN NEW;
    END IF;
    IF NOT ((OLD.status = 'open' AND NEW.status IN ('retry', 'discarded', 'recorded'))
            OR (OLD.status = 'retry' AND NEW.status IN ('open', 'discarded', 'recorded'))) THEN
        RAISE EXCEPTION 'retail_offline_failures: % to % is not a step', OLD.status, NEW.status
            USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN NEW;
END
$$;
