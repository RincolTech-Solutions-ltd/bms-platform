package com.rincoltech.bms.testsupport;

import com.rincoltech.bms.kernel.BusinessClock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZonedDateTime;
import org.junit.jupiter.api.extension.BeforeEachCallback;
import org.junit.jupiter.api.extension.ExtensionContext;

/**
 * A test on the wall clock that starts just before midnight in Africa/Kampala waits until it is past (issue #1627). Such a test
 * takes "today" once and the application takes it again: with the day turning in between, a sale five days overdue is six.
 * It runs before the test's own {@code @BeforeEach}, so its data and its requests are of one day. Midnight comes once, so a run
 * waits at most once, for two minutes. A test of midnight itself pins the clock and moves it ({@link MovableClockConfig}).
 *
 * <p>The exception (issue #1638): {@code RetailImportPropertiesIT} runs on jqwik, which knows no Jupiter extension, so it calls
 * {@link #pause} itself before each property.
 */
public final class AwayFromMidnight implements BeforeEachCallback {

    /** Far longer than one test takes with its {@code @BeforeEach}. */
    static final Duration NEAR = Duration.ofMinutes(2);

    @Override
    public void beforeEach(ExtensionContext context) throws InterruptedException {
        pause(context.getDisplayName());
    }

    /** Waits until midnight is past when it is near. */
    public static void pause(String what) throws InterruptedException {
        Duration wait = waitAt(Instant.now());
        if (wait.isPositive()) {
            System.out.printf(
                    "Midnight in Kampala is near: %s starts in %d s (issue #1627).%n", what, wait.toSeconds());
            Thread.sleep(wait);
        }
    }

    /** How long a test that would start at {@code now} waits: nothing, or until one second past midnight in Kampala. */
    static Duration waitAt(Instant now) {
        ZonedDateTime local = now.atZone(BusinessClock.DEFAULT_ZONE);
        Duration left =
                Duration.between(local, local.toLocalDate().plusDays(1).atStartOfDay(BusinessClock.DEFAULT_ZONE));
        return left.compareTo(NEAR) <= 0 ? left.plusSeconds(1) : Duration.ZERO;
    }
}
