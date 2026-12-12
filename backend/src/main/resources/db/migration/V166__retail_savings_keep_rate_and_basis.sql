-- V166: each savings record keeps the share and the basis it was saved under (issue #1065, ADR-080 decision 7, review of
-- #1066).
--
-- The Owner now sets the share of profit to save (retail.cashbook.savings_rate_bp) and whether it is taken after or before
-- the day's expenses (retail.cashbook.savings_basis). A day already saved must not change when those settings change later:
-- its explanation and its cap are read with the share and basis it was saved under, so the note "Saved UGX X; profit less
-- expenses is now UGX Y" appears only for a real later expense or void.
--
-- Expand only, safe on a populated database: two nullable columns and a check that holds for NULL; no row is rewritten.
-- NULL (every record made before this, imported ones included) reads as 5000 and after, the only rule there was. The share
-- is not bounded here: a tenant rate stored before the screen existed may be above 10000 (ADR-080, Watch for).
--
-- V163 is the profit band sets (#1067, merged); V164 and V165 are claimed by the open pull request #1071; this takes the
-- next free number after them.

SET LOCAL lock_timeout = '5s';

ALTER TABLE retail_daily_savings
    ADD COLUMN savings_rate_bp integer,
    ADD COLUMN savings_basis text;

ALTER TABLE retail_daily_savings
    ADD CONSTRAINT retail_daily_savings_basis_chk CHECK (savings_basis IN ('after', 'before')),
    ADD CONSTRAINT retail_daily_savings_rate_chk CHECK (savings_rate_bp >= 0);
