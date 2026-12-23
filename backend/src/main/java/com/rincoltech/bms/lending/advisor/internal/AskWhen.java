package com.rincoltech.bms.lending.advisor.internal;

import com.rincoltech.bms.core.help.FigureQuestions.Period;
import java.time.DayOfWeek;
import java.time.LocalDate;
import java.time.format.DateTimeFormatter;
import java.time.temporal.TemporalAdjusters;
import java.util.List;
import java.util.Locale;

/**
 * The days a lookup covers and how a sentence says them (ADR-220). Every sentence names its days, so a lookup of the wrong days
 * shows itself instead of passing for the days that were asked about.
 *
 * @param words for example {@code this month so far, 1 to 23 December}
 */
record AskWhen(LocalDate from, LocalDate to, String words) {

    /** The days without their dates, for a line after one that gave them: {@code this month so far}, {@code in October 2026}. */
    String brief() {
        int comma = words.indexOf(',');
        return comma < 0 ? words : words.substring(0, comma);
    }

    /** The days in as few words as tell them apart from others: {@code 2025}, {@code 2026 up to 23 December}, {@code November 2026}. */
    String label(LocalDate today) {
        boolean begins = from.getDayOfYear() == 1 && from.getYear() == to.getYear();
        if (begins && to.getDayOfYear() == to.lengthOfYear()) {
            return String.valueOf(from.getYear());
        }
        if (begins && to.getMonthValue() > 1) {
            return from.getYear() + " up to " + DAY.format(to);
        }
        return from.getDayOfMonth() == 1 && to.equals(from.with(TemporalAdjusters.lastDayOfMonth()))
                ? month(from)
                : span(from, to, today);
    }

    /** The past periods a lookup may name, besides two dates. */
    static final List<String> PAST = List.of(
            "today",
            "yesterday",
            "this_week",
            "last_week",
            "this_month",
            "last_month",
            "last_7_days",
            "last_30_days",
            "last_90_days",
            "this_year",
            "last_year");

    /** The days ahead a lookup may name, besides two dates. */
    static final List<String> AHEAD = List.of(
            "today",
            "tomorrow",
            "this_week",
            "next_week",
            "next_7_days",
            "next_14_days",
            "next_30_days",
            "rest_of_month",
            "next_month");

    private static final DateTimeFormatter DAY = DateTimeFormatter.ofPattern("d MMMM", Locale.UK);
    private static final DateTimeFormatter FULL = DateTimeFormatter.ofPattern("d MMMM yyyy", Locale.UK);
    private static final DateTimeFormatter MONTH = DateTimeFormatter.ofPattern("MMMM yyyy", Locale.UK);

    /** A day in words, with its year unless it is the nearest day of that name: on 23 December, 3 January is the coming one. */
    static String day(LocalDate d, LocalDate today) {
        return (Math.abs(java.time.temporal.ChronoUnit.DAYS.between(d, today)) <= 180 ? DAY : FULL).format(d);
    }

    static String month(LocalDate d) {
        return MONTH.format(d);
    }

    /** {@code 1 to 23 December}, {@code 28 November to 3 December}. */
    static String span(LocalDate from, LocalDate to, LocalDate today) {
        if (from.equals(to)) {
            return day(from, today);
        }
        boolean oneMonth = from.getMonth() == to.getMonth() && from.getYear() == to.getYear();
        String last = day(to, today);
        String first = oneMonth
                ? String.valueOf(from.getDayOfMonth())
                : from.getYear() == to.getYear() ? DAY.format(from) : day(from, today);
        return first + " to " + last;
    }

    private static AskWhen dates(LocalDate from, LocalDate to, LocalDate today) {
        if (from.equals(to)) {
            return new AskWhen(from, to, from.equals(today) ? "today, " + day(from, today) : "on " + day(from, today));
        }
        boolean whole = from.getDayOfMonth() == 1 && to.equals(from.with(TemporalAdjusters.lastDayOfMonth()));
        return new AskWhen(from, to, whole ? "in " + month(from) : "from " + span(from, to, today));
    }

    /**
     * A period that has begun, up to today; null when it cannot be read or has not begun.
     *
     * @param code one of {@link #PAST}, or null when two dates are given
     */
    static AskWhen past(String code, LocalDate from, LocalDate to, LocalDate today) {
        if (from != null) {
            LocalDate end = to == null || to.isAfter(today) ? today : to;
            return from.isAfter(end)
                    ? null
                    : from.equals(today) ? past("today", null, null, today) : dates(from, end, today);
        }
        if (code == null || !PAST.contains(code)) {
            return null;
        }
        if (code.equals("last_90_days")) {
            return named("in the last 90 days, ", today.minusDays(89), today, today);
        }
        if (code.equals("last_year")) {
            LocalDate start = today.withDayOfYear(1).minusYears(1);
            return new AskWhen(
                    start, start.with(TemporalAdjusters.lastDayOfYear()), "in the whole of " + start.getYear());
        }
        Period p = Period.resolve(code, today).orElseThrow();
        return switch (code) {
            case "today" -> named("so far today, ", today, today, today);
            case "last_month" -> dates(p.from(), p.to(), today);
            case "yesterday" -> named("yesterday, ", p.from(), p.to(), today);
            case "last_week" -> named("last week, ", p.from(), p.to(), today);
            case "last_7_days", "last_30_days" -> named(p.words() + ", ", p.from(), p.to(), today);
            default -> named(p.words() + " so far, ", p.from(), p.to(), today);
        };
    }

    private static AskWhen named(String before, LocalDate from, LocalDate to, LocalDate today) {
        return new AskWhen(from, to, before + span(from, to, today));
    }

    /** Days from today on; null when they cannot be read or are over. */
    static AskWhen ahead(String code, LocalDate from, LocalDate to, LocalDate today) {
        if (from != null) {
            LocalDate start = from.isBefore(today) ? today : from;
            LocalDate end = to == null ? start : to;
            return end.isBefore(start) || end.isAfter(today.plusDays(400)) ? null : dates(start, end, today);
        }
        if (code == null || !AHEAD.contains(code)) {
            return null;
        }
        LocalDate sunday = today.with(TemporalAdjusters.nextOrSame(DayOfWeek.SUNDAY));
        LocalDate monthEnd = today.with(TemporalAdjusters.lastDayOfMonth());
        return switch (code) {
            case "today" -> dates(today, today, today);
            case "tomorrow" -> named("tomorrow, ", today.plusDays(1), today.plusDays(1), today);
            case "this_week" -> named("from today to Sunday, ", today, sunday, today);
            case "next_week" -> named("next week, ", sunday.plusDays(1), sunday.plusDays(7), today);
            case "rest_of_month" -> named("from today to the end of the month, ", today, monthEnd, today);
            case "next_month" ->
                dates(monthEnd.plusDays(1), monthEnd.plusDays(1).with(TemporalAdjusters.lastDayOfMonth()), today);
            default -> {
                int days = Integer.parseInt(code.replaceAll("\\D", ""));
                yield named("in the next " + days + " days, ", today, today.plusDays(days - 1L), today);
            }
        };
    }
}
