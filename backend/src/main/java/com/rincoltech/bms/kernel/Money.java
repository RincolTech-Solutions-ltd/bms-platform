package com.rincoltech.bms.kernel;

import java.util.Map;
import java.util.Set;
import java.util.regex.Pattern;

/**
 * An amount in integer minor units with its ISO 4217 currency (ADR-004). There is no floating
 * point anywhere on this type; UGX has exponent 0, so {@code Money.of(150000, "UGX")} is 150,000
 * shillings.
 */
public record Money(long minor, String currency) {

    private static final Pattern CURRENCY = Pattern.compile("^[A-Z]{3}$");

    /** Currency exponents, as the currencies table seeds them (chapter 6 section 6.4). */
    private static final Map<String, Integer> EXPONENTS = Map.of("UGX", 0, "KES", 2, "TZS", 2, "USD", 2);

    /** The codes of the currencies an amount can be in. */
    public static Set<String> currencies() {
        return EXPONENTS.keySet();
    }

    public Money {
        if (currency == null || !CURRENCY.matcher(currency).matches()) {
            throw new IllegalArgumentException("currency must be three upper case letters");
        }
    }

    public static Money of(long minor, String currency) {
        return new Money(minor, currency);
    }

    public Money plus(Money other) {
        requireSameCurrency(other);
        return new Money(Math.addExact(minor, other.minor), currency);
    }

    public Money minus(Money other) {
        requireSameCurrency(other);
        return new Money(Math.subtractExact(minor, other.minor), currency);
    }

    public boolean isPositive() {
        return minor > 0;
    }

    // JUSTIFICATION-A3: the shared display form the #1148 review asked for; FactDisplay now delegates here.

    /**
     * The digits after the decimal point of an amount in this currency, as the currencies table seeds them: 0 for UGX. A
     * currency the table does not hold throws rather than guessing 0, which would show a two-decimal amount 100 times too
     * large.
     */
    public static int exponent(String currency) {
        Integer exponent = currency == null ? null : EXPONENTS.get(currency);
        if (exponent == null) {
            throw new IllegalArgumentException("unknown currency: " + currency);
        }
        return exponent;
    }

    /**
     * The one display form of an amount (issue #1148): {@code UGX 1,250,000} or {@code KES 1,250.50}, grouped in threes,
     * the currency's exponent applied to the integer minor units, no floating point; a negative is {@code -UGX 5,000}.
     */
    public static String display(long minor, String currency) {
        int exponent = exponent(currency);
        String digits = minor == Long.MIN_VALUE ? "9223372036854775808" : String.valueOf(Math.abs(minor));
        while (digits.length() < exponent + 1) {
            digits = "0" + digits;
        }
        String whole = digits.substring(0, digits.length() - exponent);
        StringBuilder grouped = new StringBuilder();
        for (int i = 0; i < whole.length(); i++) {
            if (i > 0 && (whole.length() - i) % 3 == 0) {
                grouped.append(',');
            }
            grouped.append(whole.charAt(i));
        }
        String fraction = exponent > 0 ? "." + digits.substring(digits.length() - exponent) : "";
        return (minor < 0 ? "-" : "") + currency + " " + grouped + fraction;
    }

    private void requireSameCurrency(Money other) {
        if (!currency.equals(other.currency)) {
            throw new IllegalArgumentException("currency mismatch: " + currency + " and " + other.currency);
        }
    }
}
