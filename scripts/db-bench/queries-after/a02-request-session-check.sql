-- AuthenticationFilter.staffPrincipal (every request, issue #1489)
-- tenant: tenant
SELECT s.first_used_at IS NOT NULL FROM auth_sessions s JOIN users u ON u.id = s.user_id
 WHERE s.id = :'session' AND s.user_id = :'user' AND s.revoked_at IS NULL AND u.status = 'active'
