package com.rincoltech.bms.kernel;

import java.time.Duration;
import java.time.Instant;
import java.util.LinkedHashMap;
import java.util.Map;
import org.springframework.http.HttpStatus;

/**
 * Token buckets for the endpoints anyone may call without signing in (chapter 7 section 7.10), in memory and bounded: at most
 * {@link #MAX_KEYS} keys, the least recently used dropped first, so a flood of keys cannot grow it. An address is keyed by
 * {@link ClientAddresses#key}. The first, cheap line only: a flood can evict them, they are per instance and lost on restart, so a bound
 * that must hold is counted in the database as well.
 */
public class RateBuckets {

    /** {@code capacity} requests, refilled evenly over {@code per}. */
    public record Limit(String name, int capacity, Duration per) {}

    public static final int MAX_KEYS = 10_000;

    private final BusinessClock clock;
    private final Map<String, Bucket> buckets = new LinkedHashMap<>(256, 0.75f, true) {
        @Override
        protected boolean removeEldestEntry(Map.Entry<String, Bucket> eldest) {
            return size() > MAX_KEYS;
        }
    };

    public RateBuckets(BusinessClock clock) {
        this.clock = clock;
    }

    /** Takes one token or answers 429 {@code rate_limited}. */
    public void acquire(Limit limit, String key) {
        if (!tryAcquire(limit, key)) {
            throw new ApiException(
                    HttpStatus.TOO_MANY_REQUESTS,
                    "rate_limited",
                    "Too many requests",
                    "Too many attempts. Wait a few minutes and try again.");
        }
    }

    public synchronized boolean tryAcquire(Limit limit, String key) {
        Instant now = clock.now();
        String id = limit.name() + ":" + ClientAddresses.key(key);
        Bucket bucket = buckets.computeIfAbsent(id, k -> new Bucket(limit.capacity(), now));
        double perToken = (double) limit.per().toMillis() / limit.capacity();
        double refill = Math.max(0, Duration.between(bucket.at, now).toMillis()) / perToken;
        bucket.tokens = Math.min(limit.capacity(), bucket.tokens + refill);
        bucket.at = now;
        if (bucket.tokens < 1) {
            return false;
        }
        bucket.tokens -= 1;
        return true;
    }

    public synchronized int size() {
        return buckets.size();
    }

    private static final class Bucket {
        double tokens;
        Instant at;

        Bucket(double tokens, Instant at) {
            this.tokens = tokens;
            this.at = at;
        }
    }
}
