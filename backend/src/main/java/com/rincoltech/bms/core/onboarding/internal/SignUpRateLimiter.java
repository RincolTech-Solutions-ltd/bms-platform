package com.rincoltech.bms.core.onboarding.internal;

import com.rincoltech.bms.kernel.BusinessClock;
import com.rincoltech.bms.kernel.RateBuckets;
import java.time.Duration;
import org.springframework.stereotype.Component;

/**
 * Per-address token buckets for the public sign-up endpoints (spec sections 10 and 12, chapter 7
 * section 7.10), in memory and bounded ({@link RateBuckets}). An IPv6 client is keyed by its /64, which
 * one line or server holds whole, and an IPv4 client by its address (review B2). These buckets are
 * the first, cheap line only: a flood can evict them, so the bounds that must hold (per mailbox and
 * global) are counted in the database by {@link ApplicationService}, behind the Cloudflare edge rule
 * of docs/runbooks/onboard-tenant.md. Per instance and lost on restart.
 */
@Component
class SignUpRateLimiter extends RateBuckets {

    /** New applications: 5 an hour from one address. */
    static final Limit CREATE_PER_IP = new Limit("create-ip", 5, Duration.ofHours(1));
    /** Link reads (verify, status, reply): 30 in 10 minutes from one address. */
    static final Limit LINK_PER_IP = new Limit("link-ip", 30, Duration.ofMinutes(10));

    /** Asks for a staff sign-in page by email (issue #383): 10 an hour from one address. */
    static final Limit FIND_PER_IP = new Limit("find-sign-in-ip", 10, Duration.ofHours(1));

    /** Short name checks as the applicant types (ADR-108): 120 in 10 minutes from one address. */
    static final Limit SHORT_NAME_PER_IP = new Limit("short-name-ip", 120, Duration.ofMinutes(10));

    /** Short links no shop has, such as receipt links (issue #760, ADR-116): 60 in 10 minutes from one address. */
    static final Limit MODULE_LINK_PER_IP = new Limit("module-link-ip", 60, Duration.ofMinutes(10));

    SignUpRateLimiter(BusinessClock clock) {
        super(clock);
    }
}
