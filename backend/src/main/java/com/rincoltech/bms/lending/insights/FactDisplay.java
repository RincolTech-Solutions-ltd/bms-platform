package com.rincoltech.bms.lending.insights;

import com.rincoltech.bms.kernel.Money;

/**
 * How the insights sentences write a figure, from integer minor units, counts and basis points with no floating point
 * (ADR-004).
 */
public final class FactDisplay {

    private FactDisplay() {}

    /** {@code UGX 1,250,000} or {@code KES 1,250.50}: the kernel's one display form (issue #1148). */
    public static String money(long minor, String currency) {
        return Money.display(minor, currency);
    }

    /** {@code 12.5 percent} from basis points, rounded half up (away from zero) to one decimal, with its minus sign (chapter 14 section 14.1). */
    public static String percent(long bp) {
        long tenths = (Math.abs(bp) + 5) / 10;
        return (bp < 0 && tenths != 0 ? "-" : "") + (tenths / 10) + "." + (tenths % 10) + " percent";
    }

    /** A count with thousands separators. */
    public static String count(long n) {
        return (n < 0 ? "-" : "") + grouped(String.valueOf(Math.abs(n)));
    }

    private static String grouped(String whole) {
        StringBuilder grouped = new StringBuilder();
        for (int i = 0; i < whole.length(); i++) {
            if (i > 0 && (whole.length() - i) % 3 == 0) {
                grouped.append(',');
            }
            grouped.append(whole.charAt(i));
        }
        return grouped.toString();
    }
}
