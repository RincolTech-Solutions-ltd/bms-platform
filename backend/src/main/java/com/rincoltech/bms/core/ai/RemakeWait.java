package com.rincoltech.bms.core.ai;

import com.rincoltech.bms.kernel.TenantContext;
import java.time.Duration;
import java.time.Instant;
import java.time.LocalDate;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;

/**
 * Remembers that a stored summary could not be made again just now (issue #1375): a cap refused the call, or there was nothing
 * to ask about, so the old row stays. The job would otherwise read every figure and log one more refused call at each run. It
 * tries again after {@link #PAUSE}, so a raised cap still brings the summary the same day. In memory: a restart only asks once
 * more. One instance belongs to one job.
 */
public final class RemakeWait {

    static final Duration PAUSE = Duration.ofHours(2);

    private record Summary(UUID tenant, LocalDate day) {}

    private final Map<Summary, Instant> until = new ConcurrentHashMap<>();

    /** Whether the bound business's summary of {@code day} is still waiting at {@code now}. */
    public boolean waiting(LocalDate day, Instant now) {
        until.values().removeIf(u -> !now.isBefore(u));
        return until.containsKey(new Summary(TenantContext.require(), day));
    }

    public void start(LocalDate day, Instant now) {
        until.put(new Summary(TenantContext.require(), day), now.plus(PAUSE));
    }
}
