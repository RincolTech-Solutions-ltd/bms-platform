-- V202: a person can see buying prices without profit (issue #1652, ADR-247). One permission, retail.cost.read, and one role
-- given on top of another, retail_costs ("Can see buying prices"). The number is the next one after V201 on main; if another
-- migration lands on main first, this file is renamed to the next free number at merge (Flyway runs with outOfOrder off).
--
-- Additive only, safe on a populated database. Roles and their permissions are global rows (chapter 8 section 8.3), so every
-- tenant gets the role from this migration; nobody holds it until an administrator gives it, per shop, and nobody loses or
-- gains anything here: retail.profit.read keeps showing what it shows, cost included.
--
--   retail.cost.read   tenant_admin and demo_shop (who hold retail.profit.read already), retail_costs
--
-- The role holds that one permission and no other: no adding of items, no price, no purchase and no profit. The places that
-- ask for retail.cost.read are listed in ADR-247; every other cost and every profit still asks for retail.profit.read.
-- PermissionMatrixIT compares the rows with the matrix in chapter 8 section 8.3.2.

INSERT INTO permissions (key, module, description, is_money_moving) VALUES
    ('retail.cost.read', 'retail', 'Buying prices and stock value at cost, without profit: read', false);

INSERT INTO roles (key, name, kind, mfa_required) VALUES
    ('retail_costs', 'Buying prices', 'staff', false);

INSERT INTO role_permissions (role_key, permission_key) VALUES
    ('tenant_admin', 'retail.cost.read'),
    ('demo_shop', 'retail.cost.read'),
    ('retail_costs', 'retail.cost.read');
