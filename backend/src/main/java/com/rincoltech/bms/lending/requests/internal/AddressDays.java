package com.rincoltech.bms.lending.requests.internal;

import com.rincoltech.bms.kernel.RateBuckets;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayDeque;
import java.util.Deque;
import java.util.LinkedHashMap;
import java.util.Map;

/**
 * How often an internet address sent to a business in the last 24 hours (ADR-256). Not a {@link RateBuckets}: a bucket that refills through
 * the day would let nearly twice its size through. In memory, so that no address is stored: a restart starts the count again, and what
 * must hold is the business's own count in the database. Bounded as the buckets are, the least recently used address dropped first.
 */
class AddressDays {

    private static final Duration DAY = Duration.ofDays(1);

    private final int limit;
    private final Map<String, Deque<Instant>> sent = new LinkedHashMap<>(256, 0.75f, true) {
        @Override
        protected boolean removeEldestEntry(Map.Entry<String, Deque<Instant>> eldest) {
            return size() > RateBuckets.MAX_KEYS;
        }
    };

    AddressDays(int limit) {
        this.limit = limit;
    }

    /** Counts one more sending; false, and nothing counted, when the limit is reached. */
    synchronized boolean take(String key, Instant now) {
        Deque<Instant> times = sent.computeIfAbsent(key, k -> new ArrayDeque<>());
        while (!times.isEmpty() && !times.peekFirst().isAfter(now.minus(DAY))) {
            times.removeFirst();
        }
        if (times.size() >= limit) {
            return false;
        }
        times.addLast(now);
        return true;
    }
}
