package com.rincoltech.bms.core.reporting;

import com.rincoltech.bms.core.reporting.ReportDefinition.Param;
import java.text.Normalizer;
import java.time.Instant;
import java.time.LocalDate;
import java.time.YearMonth;
import java.time.ZoneId;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;

/**
 * What every {@link ScreenExport} shares (issue #1243, ADR-196): its common parameters, the words for its shop and period, and
 * the file name people see. Pure functions, so the names are proved by a unit test.
 */
public final class ScreenExports {

    /**
     * The most records one search of an Export may freeze at the request (setting {@code bms.exports.search-matches}); a wider
     * search is refused with 422 {@code search_too_wide} and a request to narrow it (review of #1322).
     */
    public static final int SEARCH_MATCHES = 20_000;

    /** The setting that overrides {@link #SEARCH_MATCHES}, as a placeholder with its default. */
    public static final String SEARCH_MATCHES_SETTING = "${bms.exports.search-matches:20000}";

    private ScreenExports() {}

    /** A count with its noun, singular for one: "1 member", "3 members" (review of #1309, issue #1310). */
    public static String counted(long n, String one, String many) {
        return n + " " + (n == 1 ? one : many);
    }

    /** The level on screen whose rows are exported; absent at the end of the chain, where the records themselves are shown. */
    public static final String LEVEL = "level";

    public static final String BRANCHES = "branch_id";
    public static final String FROM = "from";
    public static final String TO = "to";

    /** Filled in by {@code prepare} from what the caller may see, never taken from the request. */
    public static final String SHOP = "shop";

    public static final String PERIOD = "period";
    public static final String EXPORTED_ON = "exported_on";

    // JUSTIFICATION-A3: issue #1881 adds one shared parameter to the common ones of every Export; this is its one home.
    /** Issue #1881: "true" makes the file as for a person who may see no buying price, cost or profit. */
    public static final String FOR_STAFF = "for_staff";

    public static Param forStaffParam() {
        return new Param(FOR_STAFF, "enum", false, "true for a file to send to staff.", List.of("true", "false"));
    }

    /** Whether the request, or a run's normalised parameters, asks for a file for staff. */
    public static boolean forStaff(Map<String, Object> params) {
        return "true".equals(ReportParams.choice(params, FOR_STAFF, List.of("true", "false"), "false"));
    }

    /**
     * The report's name as the file name says it: {@code Sales for staff} for a file for staff, so the owner does not mix the
     * two files up. The page itself never says it (issue #1886): the owner sends it to the staff.
     */
    public static String reportWords(String report, Map<String, Object> params) {
        return params != null && forStaff(params) ? report + " for staff" : report;
    }

    // JUSTIFICATION-A3: issue #1886's one head of every screen export (line, filters left, made); this class is its
    // home.
    /**
     * The one line under the title of a screen export (issue #1886): the shops, then the days, {@code Head Office, 3 Dec 2026
     * to 1 Jan 2027}; only the shops for a screen without days.
     */
    public static String headLine(String shops, Map<String, Object> params) {
        String shop = shops == null || shops.isBlank() || shops.equals("null") ? "All shops" : shops;
        Object period = params.get(PERIOD);
        return period == null || String.valueOf(period).isBlank() ? shop : shop + ", " + period;
    }

    /**
     * The parameters a screen export already says in its head line or its file name, or that only the server sets: never a
     * filter line of their own (issue #1886).
     */
    public static final Set<String> HEAD_PARAMS =
            Set.of(LEVEL, BRANCHES, FROM, TO, SHOP, PERIOD, EXPORTED_ON, FOR_STAFF);

    private static final DateTimeFormatter MADE = DateTimeFormatter.ofPattern("d MMM yyyy, HH:mm", Locale.ENGLISH);

    /** The small line of when a screen export was made, in the business's own time: {@code Made 1 Jan 2027, 23:19}. */
    public static String madeWords(Instant made, ZoneId zone) {
        return "Made " + made.atZone(zone).format(MADE);
    }

    private static final DateTimeFormatter DAY = DateTimeFormatter.ofPattern("d MMM yyyy", Locale.ENGLISH);
    private static final DateTimeFormatter MONTH = DateTimeFormatter.ofPattern("MMM yyyy", Locale.ENGLISH);

    /** The longest file name, extension excluded: well inside what Windows, iOS and Android accept. */
    static final int MAX_NAME = 150;

    /**
     * The parameters every screen export takes, then the screen's own filters. {@code levels} are the levels the screen draws;
     * {@code dated} false leaves out the period (the stock list has none).
     */
    public static List<Param> common(List<String> levels, boolean dated, List<Param> own) {
        List<Param> out = new ArrayList<>();
        out.add(new Param(
                LEVEL, "enum", false, "The level on screen; absent for the records at the end of the chain.", levels));
        out.add(new Param(
                BRANCHES, "uuid_list", false, "The shops on screen; absent for every shop the caller may see."));
        if (dated) {
            out.add(new Param(FROM, "date", false, "The first day on screen."));
            out.add(new Param(TO, "date", false, "The last day on screen."));
        }
        out.addAll(own);
        out.add(new Param(SHOP, "text", false, "Set by the server: the shops the figures cover, in words."));
        if (dated) {
            out.add(new Param(PERIOD, "text", false, "Set by the server: the days the figures cover, in words."));
        }
        out.add(new Param(EXPORTED_ON, "date", false, "Set by the server: the business day of the export."));
        return out;
    }

    /** The level asked for, one of {@code levels}, or null for the records at the end of the chain. */
    public static String level(Map<String, Object> params, List<String> levels) {
        return ReportParams.choice(params, LEVEL, levels, null);
    }

    /** Puts the words the file name and the page print into the normalised parameters (ADR-196 decision 3). */
    public static void stamp(Map<String, Object> normalised, String shop, String period, LocalDate today) {
        normalised.put(SHOP, shop);
        if (period != null) {
            normalised.put(PERIOD, period);
        }
        normalised.put(EXPORTED_ON, today.toString());
    }

    /** "All shops" for every shop the caller may see, a shop's own name for one, else how many. */
    public static String shopWords(List<String> names, boolean everyShop) {
        if (everyShop || names.isEmpty()) {
            return "All shops";
        }
        return names.size() == 1 ? names.getFirst() : names.size() + " shops";
    }

    /**
     * The days in words: a whole year as {@code 2026}, a whole month as {@code Dec 2026}, one day as {@code 14 Dec 2026}, else
     * the two ends. A year or month that runs to today counts as whole, as the screen's own group does.
     */
    public static String periodWords(LocalDate from, LocalDate to, LocalDate today) {
        if (from == null && to == null) {
            return "All days";
        }
        if (from == null) {
            return "up to " + day(to);
        }
        if (to == null) {
            return "from " + day(from);
        }
        if (from.equals(to)) {
            return day(from);
        }
        boolean toEnd = to.equals(today);
        if (from.getDayOfYear() == 1
                && to.getYear() == from.getYear()
                && (to.getDayOfYear() == to.lengthOfYear() || toEnd)) {
            return String.valueOf(from.getYear());
        }
        YearMonth month = YearMonth.from(from);
        if (from.getDayOfMonth() == 1
                && YearMonth.from(to).equals(month)
                && (to.equals(month.atEndOfMonth()) || toEnd)) {
            return from.format(MONTH);
        }
        return day(from) + " to " + day(to);
    }

    /** A group of a time level in words: {@code 2026}, {@code Dec 2026}, {@code 14 Dec 2026}; any other key as it is. */
    public static String periodKey(String level, String key) {
        if (key == null) {
            return "";
        }
        try {
            return switch (level) {
                case "month" ->
                    YearMonth.parse(key.length() > 7 ? key.substring(0, 7) : key)
                            .format(MONTH);
                case "day" -> day(LocalDate.parse(key));
                case "year" -> key.length() > 4 ? key.substring(0, 4) : key;
                default -> key;
            };
        } catch (java.time.format.DateTimeParseException e) {
            return key;
        }
    }

    /** The word for a level, as the screens' Group by says it. */
    public static String levelWord(String level) {
        return switch (level == null ? "" : level) {
            case "branch" -> "Shop";
            case "year" -> "Year";
            case "month" -> "Month";
            case "day" -> "Day";
            case "seller" -> "Salesperson";
            case "method" -> "Paid by";
            case "sold_as" -> "Sold as";
            case "category" -> "Category";
            case "item" -> "Item";
            case "variant" -> "Size and colour";
            default -> "Record";
        };
    }

    /**
     * Says in the file that a list was cut (review of #1309): {@code shown} of its {@code total} rows are in it. Nothing when
     * every row is. An export never stops short without saying so.
     */
    public static void cutNote(ReportOutput out, String list, long shown, long total) {
        if (total > shown) {
            out.note(cutWords(list, shown, total));
        }
    }

    static String cutWords(String list, long shown, long total) {
        return String.format(
                Locale.ENGLISH,
                "%s: the first %,d of %,d rows are in this file. Narrow the shop or the filters for the rest.",
                list,
                shown,
                total);
    }

    public static String day(LocalDate date) {
        return date.format(DAY);
    }

    /**
     * The file name people see (ADR-196 decision 3): {@code Mango Tree Shop Sales Shop A 2026 (exported 18 Dec 2026).xlsx}. Only
     * characters every phone and computer accepts in a file name are kept.
     */
    public static String fileName(
            String business, String report, String shop, String period, LocalDate exportedOn, String extension) {
        StringBuilder stem = new StringBuilder();
        for (String part : new String[] {business, report, shop, period}) {
            if (part != null && !part.isBlank()) {
                stem.append(stem.isEmpty() ? "" : " ").append(part.trim());
            }
        }
        String exported = " (exported " + day(exportedOn) + ")";
        String safeStem = safe(stem.toString());
        int room = MAX_NAME - exported.length();
        if (safeStem.length() > room) {
            safeStem = safe(safeStem.substring(0, room));
        }
        if (safeStem.isEmpty()) {
            safeStem = "Export";
        }
        return safeStem + exported + "." + extension;
    }

    /**
     * Letters and digits (accents dropped), spaces and {@code ( ) & , . ' + - _}; anything else, the characters Windows
     * forbids ({@code < > : " / \ | ? *}) and every control character included, becomes a space. Runs of spaces become one,
     * and no name starts or ends with a dot or a space.
     */
    public static String safe(String text) {
        String plain = Normalizer.normalize(text == null ? "" : text, Normalizer.Form.NFKD)
                .replaceAll("\\p{M}+", "");
        StringBuilder out = new StringBuilder();
        for (char c : plain.toCharArray()) {
            boolean keep = (c >= 'A' && c <= 'Z')
                    || (c >= 'a' && c <= 'z')
                    || (c >= '0' && c <= '9')
                    || " ()&,.'+-_".indexOf(c) >= 0;
            out.append(keep ? c : ' ');
        }
        return out.toString().replaceAll(" +", " ").replaceAll("^[ .]+|[ .]+$", "");
    }
}
