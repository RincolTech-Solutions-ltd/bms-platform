package com.rincoltech.bms.retail.catalogue;

import com.rincoltech.bms.kernel.ApiException;
import com.rincoltech.bms.kernel.BusinessClock;
import com.rincoltech.bms.kernel.CurrentPrincipal;
import java.util.HashMap;
import java.util.Map;
import java.util.UUID;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Component;

/**
 * The live price floor check (issue #1022) is called about every 300ms while a selling price is typed: a fixed
 * window of one minute, per signed-in user, generous enough for that debounce but not for a flood. Over the limit
 * the caller gets 429 and the Sell screen falls back to its unreachable-check behaviour (no message, spec step 3).
 * The check of wholesale prices while they are typed (issue #1628) takes from the same budget, so the two together are
 * no faster way to feel out a cost than one. The clock is the kernel's, so a test moves the window by hand.
 */
@Component
public class PriceFloorCheckLimiter {

    public static final int PER_USER_PER_MINUTE = 180;

    private final BusinessClock clock;
    private final Map<UUID, Integer> counts = new HashMap<>();
    private long window = Long.MIN_VALUE;

    PriceFloorCheckLimiter(BusinessClock clock) {
        this.clock = clock;
    }

    /** Counts one check of the signed-in user, or refuses it with 429 {@code rate_limited}. */
    public void require() {
        if (!tryAcquire(CurrentPrincipal.require().userId())) {
            throw new ApiException(
                    HttpStatus.TOO_MANY_REQUESTS,
                    "rate_limited",
                    "Rate limited",
                    "Too many checks in a short time; wait a moment and try again.");
        }
    }

    /** True while the caller may still go on this minute; false once it has used its budget. */
    public synchronized boolean tryAcquire(UUID userId) {
        long minute = clock.now().getEpochSecond() / 60;
        if (minute != window) {
            window = minute;
            counts.clear();
        }
        int n = counts.merge(userId, 1, Integer::sum);
        return n <= PER_USER_PER_MINUTE;
    }
}
