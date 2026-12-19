package com.rincoltech.bms.core.reporting.internal;

import com.rincoltech.bms.kernel.ApiException;
import java.time.LocalDate;
import java.util.Arrays;
import java.util.Map;
import org.springframework.http.HttpStatus;

// JUSTIFICATION-A3: issue #1272 adds the period of Download all my data; no other report offers these four words.
/**
 * The period of a copy of the business's data (issue #1272, ADR-202): the dated sheets hold the rows of these days, in the
 * business's time zone, while the lists and the stock sheets are as they are today. Stored with the run as its code, and
 * worked out again from the run's own date, so a run queued before midnight keeps its days.
 */
enum DataExportPeriod {
    THIS_MONTH("this_month", "This month"),
    LAST_MONTH("last_month", "Last month"),
    THIS_YEAR("this_year", "This year"),
    ALL_TIME("all_time", "All time");

    /** The stored parameter. */
    static final String PARAM = "period";

    final String code;
    final String words;

    DataExportPeriod(String code, String words) {
        this.code = code;
        this.words = words;
    }

    /** The first day, or null for all time. */
    LocalDate from(LocalDate today) {
        return switch (this) {
            case THIS_MONTH -> today.withDayOfMonth(1);
            case LAST_MONTH -> today.withDayOfMonth(1).minusMonths(1);
            case THIS_YEAR -> today.withDayOfYear(1);
            case ALL_TIME -> null;
        };
    }

    /** The last day: today, or the last day of last month. */
    LocalDate to(LocalDate today) {
        return this == LAST_MONTH ? today.withDayOfMonth(1).minusDays(1) : today;
    }

    /**
     * The first day of the weekly emailed copy (ADR-202 decision 9): the first of this month, or the first of last month when
     * the Monday of the week before fell in it. The copy before this one was made in that week, from its Monday on, so the
     * days after it to its month's end would otherwise be in no copy. For a copy made on time, on Monday, that is any copy
     * made in a month's first 7 days.
     */
    static LocalDate weeklyFrom(LocalDate today) {
        LocalDate weekBefore = today.with(
                        java.time.temporal.TemporalAdjusters.previousOrSame(java.time.DayOfWeek.MONDAY))
                .minusWeeks(1);
        LocalDate thisMonth = today.withDayOfMonth(1);
        LocalDate thatMonth = weekBefore.withDayOfMonth(1);
        return thatMonth.isBefore(thisMonth) ? thatMonth : thisMonth;
    }

    /** The period asked for; this month when none was. An unknown word is refused. */
    static DataExportPeriod asked(String code) {
        if (code == null || code.isBlank()) {
            return THIS_MONTH;
        }
        return Arrays.stream(values())
                .filter(p -> p.code.equals(code))
                .findFirst()
                .orElseThrow(() -> new ApiException(
                        HttpStatus.UNPROCESSABLE_CONTENT,
                        "unknown_period",
                        "Unknown period",
                        "Choose this_month, last_month, this_year or all_time."));
    }

    /** The period of a stored run; a run from before the periods held everything. */
    static DataExportPeriod of(Map<String, Object> params) {
        Object code = params.get(PARAM);
        return Arrays.stream(values())
                .filter(p -> p.code.equals(code))
                .findFirst()
                .orElse(ALL_TIME);
    }
}
