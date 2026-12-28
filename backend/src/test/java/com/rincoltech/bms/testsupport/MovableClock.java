package com.rincoltech.bms.testsupport;

import java.time.Clock;
import java.time.Instant;
import java.time.ZoneId;
import java.time.ZoneOffset;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * A {@link Clock} the test moves. One instance is shared by every test class that imports {@link MovableClockConfig}, so a
 * test sets the time it needs in its {@code @BeforeEach} and never reads the wall clock.
 */
public final class MovableClock extends Clock {

    private volatile Instant now;
    private volatile Turn turn;

    public MovableClock(Instant now) {
        this.now = now;
    }

    public void set(Instant instant) {
        this.turn = null;
        this.now = instant;
    }

    /**
     * Time that passes while a request runs (issue #1637): the next {@code readings} still see the time set before, every one
     * after them sees {@code then}. A test that tries 0, 1, 2 and so on, until {@link #turned()} says the request read
     * the clock no more, has put the turn between every two readings of it.
     */
    public void turnAfter(int readings, Instant then) {
        this.turn = new Turn(new AtomicInteger(readings), then);
    }

    /** Whether a reading saw the time given to {@link #turnAfter}. */
    public boolean turned() {
        Turn t = turn;
        return t != null && t.left.get() < 0;
    }

    private record Turn(AtomicInteger left, Instant then) {}

    @Override
    public ZoneId getZone() {
        return ZoneOffset.UTC;
    }

    @Override
    public Clock withZone(ZoneId zone) {
        return this;
    }

    @Override
    public Instant instant() {
        Turn t = turn;
        return t != null && t.left.decrementAndGet() < 0 ? t.then : now;
    }
}
