package com.rincoltech.bms.core.tenancy;

import com.rincoltech.bms.kernel.ApiException;
import com.rincoltech.bms.kernel.ApiException.FieldProblem;
import java.time.Instant;
import java.util.List;

/**
 * ADR-148 (issue #1042, FR-RET-106): whether this business asks for a typed reason when something changes. The Owner's
 * setting {@code require_change_reasons}, off by default for every business (as amended: the pilot shop is the baseline). Off, a
 * reason that was only a reason is no longer asked for: the service keeps what was typed, if anything, else a fixed reason of {@link Fixed}, so the audit, the Controls page and the
 * exports still group the change. Rules are never relaxed by it: permissions, the minimum profit, closed days, the
 * 7-day and first-live-day date rules and approvals stay as they are.
 */
public interface ChangeReasons {

    /** True only while the Owner has turned {@code require_change_reasons} on. */
    boolean required();

    /** When the Owner last turned reasons on, or {@code null} when that moment is not known. */
    default Instant requiredSince() {
        return null;
    }

    /**
     * Whether a reason was asked for at {@code at}, the moment an entry was made on a phone: only while reasons are on, and
     * only for an entry made after the Owner turned them on (any entry, when that moment is not known).
     */
    default boolean requiredAt(Instant at) {
        if (!required()) {
            return false;
        }
        Instant since = requiredSince();
        return since == null || !at.isBefore(since);
    }

    /**
     * The reason to keep: what was typed, trimmed, when it has at least {@code min} characters; when reasons are not
     * required, what was typed however short, else the fixed reason; {@code null} when reasons are required and the
     * typed words are too short, so the caller refuses as it always did.
     */
    default String keep(String typed, int min, Fixed fixed) {
        String words = typed == null ? "" : typed.trim();
        if (words.length() >= min) {
            return words;
        }
        if (required()) {
            return null;
        }
        return words.isEmpty() ? fixed.words() : words;
    }

    /**
     * As {@link #keep(String, int, Fixed)}, refusing a missing reason as Bean Validation did before (422
     * {@code validation_failed}, the problem {@code invalid} on {@code field}) while reasons are asked for.
     */
    default String need(String typed, int min, Fixed fixed, String field) {
        String kept = keep(typed, min, fixed);
        if (kept == null) {
            throw ApiException.validation(List.of(new FieldProblem(
                    field,
                    "invalid",
                    min <= 1 ? "Give a reason." : "Give a reason of at least " + min + " characters.")));
        }
        return kept;
    }

    /**
     * A reason checked once already: an approval being executed (its request was checked when it was asked for) or an entry
     * kept on a phone and sent later (ADR-067 decision 13, judged by the setting as it was when the entry was made). What
     * was typed, else the fixed reason, whatever the setting is now, so turning the setting on never strands either.
     */
    default String kept(String typed, Fixed fixed) {
        String words = typed == null ? "" : typed.trim();
        return words.isEmpty() ? fixed.words() : words;
    }

    /** The fixed reasons written when nothing was typed; their words are what the Controls page groups by. */
    enum Fixed {
        PRICE_CHANGED("Price changed"),
        QUANTITY_CHANGED("Quantity changed"),
        SOLD_AT_ANOTHER_PRICE("Sold at another price"),
        SOLD_OVER_LIMIT("Sold over the credit limit"),
        EDITED("Edited"),
        VOIDED("Voided"),
        CANCELLED("Cancelled"),
        REVERSED("Reversed"),
        UNDONE("Undone"),
        RELEASED("Released"),
        CREDIT_GIVEN("Credit given"),
        INVOICE_DIFFERS("Invoice differs"),
        USED("Used"),
        DAMAGED("Damaged"),
        EARLIER_DATE("Earlier date"),
        SAVINGS_CHANGED("Savings amount changed"),
        WRITTEN_OFF("Written off"),
        SAME_NAME("Same name, different item");

        private final String words;

        Fixed(String words) {
            this.words = words;
        }

        public String words() {
            return words;
        }
    }
}
