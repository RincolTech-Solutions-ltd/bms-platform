-- V163: who sees the app's stock beside each item while counting (issue #1069, ADR-156). Directly after V162.
--
-- retail.stocktake.see_expected: on Count stock, each item shows "In the app: N" (what the app holds at the branch) and a
-- typed count that differs shows the difference at once, with "Use my count" or "Keep the app number". Without it the count
-- stays blind, as it was: the app's number is shown only on Review the difference, the usual practice for a staff count.
-- Read through GET /retail/stocktakes/expected, scoped by branch like every retail permission. Not money moving: it reads a
-- quantity and writes nothing. Held by the tenant administrator (the owner) by default; system roles are global rows, so
-- every business has it from this migration. A business gives it to a manager's role on purpose. PermissionMatrixIT
-- compares the row with the matrix of chapter 8 section 8.3.2.
--
-- Expand only, safe on a populated database: one permission and one grant, row locks only. Nothing existing is changed.

SET LOCAL lock_timeout = '5s';

INSERT INTO permissions (key, module, description, is_money_moving) VALUES
    ('retail.stocktake.see_expected', 'retail', 'Count stock: see what the app holds beside each item while counting', false);

INSERT INTO role_permissions (role_key, permission_key) VALUES
    ('tenant_admin', 'retail.stocktake.see_expected')
ON CONFLICT DO NOTHING;
