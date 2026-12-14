package com.rincoltech.bms.core.identity.internal;

import com.rincoltech.bms.core.tenancy.CurrentTenant;
import com.rincoltech.bms.kernel.ApiException;
import com.rincoltech.bms.kernel.RequiresPermission;
import com.rincoltech.bms.kernel.TenantContext;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.time.Duration;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import org.springframework.http.HttpStatus;
import org.springframework.web.method.HandlerMethod;
import org.springframework.web.servlet.HandlerInterceptor;

/**
 * The restrictions of the demo business (issue #1106, ADR-163 decision 3), on top of its role: on the demo business's host
 * nobody manages staff, changes a setting, the plan or billing, closes the business, changes or resets a password, turns
 * two-step sign-in on (which would lock every other visitor out of the one shared login) or signs the shared login out
 * everywhere. Reads (GET) stay open. The demo role (V168) holds none of these permissions already; this guard refuses them by
 * route as well, so a permission later given to the role by mistake still does not open them. Every other business is
 * untouched: the guard asks only whether the bound business is the demo one.
 */
class DemoGuard implements HandlerInterceptor {

    /** The permissions no request on the demo business may use, whatever the role holds. */
    static final Set<String> DENIED_PERMISSIONS = Set.of(
            "core.users.manage",
            "core.settings.manage",
            "core.branches.manage",
            "core.payment_account.manage",
            "core.payment_methods.manage",
            "core.notification_templates.manage",
            "core.data_export.run",
            "core.imports.manage",
            "core.imports.approve_commit",
            "core.imports.sign_off",
            "core.ledger_accounts.manage",
            "retail.branch_role.manage",
            "retail.advisor.configure");

    /** The writes refused on the demo business by path: a prefix of the request path, for any method but GET and HEAD. */
    static final List<String> DENIED_WRITES = List.of(
            "/api/v1/users",
            "/api/v1/settings",
            "/api/v1/retail/settings",
            "/api/v1/plan",
            "/api/v1/billing",
            "/api/v1/closure",
            "/api/v1/payments/merchant-account",
            "/api/v1/payments/settings",
            "/api/v1/auth/staff/password/",
            "/api/v1/auth/staff/mfa/enrol",
            "/api/v1/auth/staff/mfa/confirm",
            "/api/v1/auth/staff/mfa/recovery-codes",
            "/api/v1/auth/logout-everywhere");

    private static final Duration CACHE = Duration.ofMinutes(1);

    private record Seen(boolean demo, long until) {}

    private final CurrentTenant tenant;
    private final Map<UUID, Seen> seen = new ConcurrentHashMap<>();

    DemoGuard(CurrentTenant tenant) {
        this.tenant = tenant;
    }

    @Override
    public boolean preHandle(HttpServletRequest request, HttpServletResponse response, Object handler) {
        if (!(handler instanceof HandlerMethod method)
                || !method.getBeanType().getPackageName().startsWith("com.rincoltech.bms")) {
            return true;
        }
        UUID bound = TenantContext.current().orElse(null);
        if (bound == null || !demo(bound)) {
            return true;
        }
        RequiresPermission required = method.getMethodAnnotation(RequiresPermission.class);
        if (required != null && DENIED_PERMISSIONS.contains(required.value())) {
            throw restricted();
        }
        String verb = request.getMethod();
        if (!"GET".equals(verb) && !"HEAD".equals(verb)) {
            String path = request.getRequestURI();
            if (DENIED_WRITES.stream().anyMatch(path::startsWith)) {
                throw restricted();
            }
        }
        return true;
    }

    /** Whether the bound business is the demo one, read again at most once a minute per business. */
    private boolean demo(UUID tenantId) {
        long now = System.nanoTime();
        Seen known = seen.get(tenantId);
        if (known != null && known.until() - now > 0) {
            return known.demo();
        }
        boolean demo = tenant.profile().demo();
        seen.put(tenantId, new Seen(demo, now + CACHE.toNanos()));
        return demo;
    }

    static ApiException restricted() {
        return new ApiException(
                HttpStatus.FORBIDDEN,
                "demo_restricted",
                "Not in the demo",
                "The demo shop cannot do this. Everything else works, and it is all cleared every night.");
    }
}
