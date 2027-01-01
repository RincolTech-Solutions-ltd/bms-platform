package com.rincoltech.bms.core.agency.internal;

/**
 * How one counter's day adds up (ADR-257 decision 3): start is the morning's cash and floats, expected is start plus what was put in
 * less what was taken out, and counted less expected is short (below zero) or over. A deposit or a withdrawal for a customer, and a float
 * topped up from the counter's own cash, only move money between cash and a float, so they change none of these. Whole amounts in the
 * business's currency; null where a count is missing.
 */
record DaySums(Long start, long putIn, long takenOut, Long expected, Long counted, Long difference) {

    static DaySums of(Long morningTotal, long putIn, long takenOut, Long eveningTotal) {
        Long expected = morningTotal == null ? null : Math.addExact(morningTotal, Math.subtractExact(putIn, takenOut));
        Long difference = expected == null || eveningTotal == null ? null : Math.subtractExact(eveningTotal, expected);
        return new DaySums(morningTotal, putIn, takenOut, expected, eveningTotal, difference);
    }

    /** {@code correct}, {@code short} or {@code over}; null until both counts are in. */
    String result() {
        if (difference == null) {
            return null;
        }
        return difference == 0 ? "correct" : difference < 0 ? "short" : "over";
    }
}
