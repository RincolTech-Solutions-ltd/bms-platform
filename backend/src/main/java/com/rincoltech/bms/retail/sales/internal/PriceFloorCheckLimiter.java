package com.rincoltech.bms.retail.sales.internal;

import com.rincoltech.bms.kernel.BusinessClock;
import java.util.HashMap;
import java.util.Map;
import java.util.UUID;
import org.springframework.stereotype.Component;

/**
 * The live price floor check (issue #1022) is called about every 300ms while a selling price is typed: a fixed
 * window of one minute, per signed-in user, generous enough for that debounce but not for a flood. Over the limit
 * the caller gets 429 and the Sell screen falls back to its unreachable-check behaviour (no message, spec step 3).
 * The clock is the kernel's, so a test moves the window by hand.
 */
@Component
class PriceFloorCheckLimiter {

    static final int PER_USER_PER_MINUTE = 180;

    private final BusinessClock clock;
    private final Map<UUID, Integer> counts = new HashMap<>();
    private long window = Long.MIN_VALUE;

    PriceFloorCheckLimiter(BusinessClock clock) {
        this.clock = clock;
    }

    /** True while the caller may still go on this minute; false once it has used its budget. */
    synchronized boolean tryAcquire(UUID userId) {
        long minute = clock.now().getEpochSecond() / 60;
        if (minute != window) {
            window = minute;
            counts.clear();
        }
        int n = counts.merge(userId, 1, Integer::sum);
        return n <= PER_USER_PER_MINUTE;
    }
}
