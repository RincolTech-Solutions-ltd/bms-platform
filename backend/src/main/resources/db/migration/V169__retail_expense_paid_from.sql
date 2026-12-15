-- V169: an expense says where its money came from (issue #1134, ADR-167).
--
-- An owner pays some costs (the month's rent, salaries) from the shop's savings or from the bank, not from the drawer. Until
-- now every expense credited cash on hand and lowered the drawer cash book. paid_from names the source: cash (the drawer,
-- what every expense was before this), savings (the savings reserve) or bank. The posting credits that account; the cash
-- book counts only cash expenses; profit still counts every expense, since the debit side is unchanged.
--
-- Expand only, safe on a populated database: one column with a constant default (no table rewrite on PostgreSQL 11 and
-- later) and a check. Every existing row, imported ones included, reads as cash, which is what it posted. The update guard
-- (retail_cashbook_guard_update) keeps the column fixed after insert like every other column but the void ones.
--
-- V168 is the demo business (#1106, merged); no open pull request claims a number; this takes the next one.

SET LOCAL lock_timeout = '5s';

ALTER TABLE retail_expenses
    ADD COLUMN paid_from text NOT NULL DEFAULT 'cash';

ALTER TABLE retail_expenses
    ADD CONSTRAINT retail_expenses_paid_from_chk CHECK (paid_from IN ('cash', 'savings', 'bank'));
