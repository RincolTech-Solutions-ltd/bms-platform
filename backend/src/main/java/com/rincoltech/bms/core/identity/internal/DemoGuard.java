package com.rincoltech.bms.core.identity.internal;

import com.rincoltech.bms.core.tenancy.CurrentTenant;
import com.rincoltech.bms.kernel.ApiException;
import com.rincoltech.bms.kernel.RequiresPermission;
import com.rincoltech.bms.kernel.TenantContext;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.time.Duration;
import java.util.Arrays;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import org.springframework.core.annotation.AnnotatedElementUtils;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.method.HandlerMethod;
import org.springframework.web.servlet.HandlerInterceptor;
import org.springframework.web.servlet.HandlerMapping;

/**
 * The restrictions of the demo business (issue #1106, ADR-163 decision 3), on top of its role: on the demo business's host
 * nobody manages staff, changes a setting, the plan or billing, closes the business, changes or resets a password, turns
 * two-step sign-in on (which would lock every other visitor out of the one shared login) or signs the shared login out
 * everywhere. Reads (GET) stay open. The demo role (V168) holds none of these permissions already; this guard refuses them by
 * route as well, so a permission later given to the role by mistake still does not open them. It also refuses every upload
 * (a handler that takes a multipart or octet-stream body: photos, screenshots, files), so the public login never makes the
 * company's bucket a file store, and feedback, which nobody would read before the reset. Every other business is untouched:
 * the guard asks only whether the bound business is the demo one.
 *
 * <p>The rules are decided on the handler Spring matched, never on the raw request URI: the route pattern of the matched
 * mapping ({@link HandlerMapping#BEST_MATCHING_PATTERN_ATTRIBUTE}), its declared permission and what it consumes. A path
 * with an encoded character or a {@code ;param} segment reaches the same handler, so it meets the same rule (review of
 * #1109).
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

    /**
     * The writes refused on the demo business by route: a prefix of the matched route pattern (the mapping as declared), for
     * any method but GET and HEAD.
     */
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
            "/api/v1/auth/logout-everywhere",
            "/api/v1/feedback");

    /** The request bodies of an upload: a handler that consumes one is refused on the demo business. */
    static final Set<String> UPLOAD_TYPES =
            Set.of(MediaType.MULTIPART_FORM_DATA_VALUE, MediaType.APPLICATION_OCTET_STREAM_VALUE);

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
            Object matched = request.getAttribute(HandlerMapping.BEST_MATCHING_PATTERN_ATTRIBUTE);
            String route = matched == null ? null : matched.toString();
            // No pattern means a handler this guard cannot place: refused, so nothing passes by being unknown.
            if (route == null || DENIED_WRITES.stream().anyMatch(route::startsWith)) {
                throw restricted();
            }
            if (uploads(method)) {
                throw restricted();
            }
        }
        return true;
    }

    /** Whether the handler takes an upload: its mapping consumes a multipart or octet-stream body. */
    static boolean uploads(HandlerMethod method) {
        RequestMapping mapping = AnnotatedElementUtils.findMergedAnnotation(method.getMethod(), RequestMapping.class);
        return mapping != null && Arrays.stream(mapping.consumes()).anyMatch(UPLOAD_TYPES::contains);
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
