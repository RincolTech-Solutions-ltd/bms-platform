-- V176: the reason kept with a quotation line priced away from the price list (issue #1216, review of #1225).
--
-- New quotation now prices its lines from the customer's price list while it is drafted, as Record a sale does, and a price the
-- person types that differs from the list is a changed price with its reason, as on a sale. The sale keeps that reason on its
-- line (retail_sale_lines.price_override_reason); a quotation line had nowhere to keep it, so the reason was checked and then
-- lost. price_override_reason holds it, at most 300 characters as the request allows; null on a line priced as the list says
-- and on every line made before this migration.
--
-- Expand only, safe on a populated database. ADD COLUMN with no default is a catalogue change in PostgreSQL 16, with no table
-- rewrite. The check is added NOT VALID and validated in the same file: the column is null on every existing row, so validation
-- cannot fail. retail_quotation_lines stays append-only (V46) and keeps its grants and forced row-level security; lock_timeout is
-- five seconds as in V171, so the migration fails and is retried rather than queueing readers behind it.
--
-- V175 is the data export weekly email error (#1227); this takes the next number.

SET LOCAL lock_timeout = '5s';

ALTER TABLE retail_quotation_lines ADD COLUMN price_override_reason text;

ALTER TABLE retail_quotation_lines ADD CONSTRAINT retail_quotation_lines_reason_chk
    CHECK (price_override_reason IS NULL OR char_length(price_override_reason) BETWEEN 1 AND 300) NOT VALID;
ALTER TABLE retail_quotation_lines VALIDATE CONSTRAINT retail_quotation_lines_reason_chk;

COMMENT ON COLUMN retail_quotation_lines.price_override_reason IS
    'Why the price was changed from the one the price list resolved, as on a sale line; null otherwise (issue #1216).';
