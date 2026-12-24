-- AuthenticationFilter.staffPrincipal (every request), as it was before issue #1489; queries-after/ has it as it is now
-- tenant: tenant
SELECT count(*) FROM auth_sessions s JOIN users u ON u.id = s.user_id
 WHERE s.id = :'session' AND s.user_id = :'user' AND s.revoked_at IS NULL AND u.status = 'active'
