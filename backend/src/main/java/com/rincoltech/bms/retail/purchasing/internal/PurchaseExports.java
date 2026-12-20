package com.rincoltech.bms.retail.purchasing.internal;

import com.rincoltech.bms.core.reporting.ReportDefinition.Prepared;
import com.rincoltech.bms.core.reporting.ReportParams;
import com.rincoltech.bms.core.reporting.ScreenExports;
import com.rincoltech.bms.core.tenancy.Branches;
import com.rincoltech.bms.kernel.ApiException;
import com.rincoltech.bms.kernel.Masking;
import com.rincoltech.bms.kernel.Principal;
import com.rincoltech.bms.retail.stock.RetailBranchContext;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import org.springframework.http.HttpStatus;

/**
 * What the Exports of the purchasing lists share (issue #1321, slice 3g of #1243, ADR-196): Restocks, Goods received and
 * Purchase orders. The job has no principal, so the request freezes the shops (open and closed in the caller's scope), whose
 * records the caller reads (ADR-055: without {@code retail.profit.read} only their own, buying prices included), and, for a
 * search, the records it found; the text itself is kept only masked.
 */
final class PurchaseExports {

    static final String PERMISSION = PurchasingService.PERMISSION;
    static final String PROFIT_READ = "retail.profit.read";
    static final String BRANCHES = "branches";
    static final String SHOPS = "shops";
    static final String CLOSED = "closed";
    static final String OWN = "own_records";
    static final String MATCHES = "matches";
    static final String SEARCH = "q";
    static final int SEARCH_LENGTH = 100;

    /** Records read per statement. */
    static final int PAGE = 500;

    private PurchaseExports() {}

    /** The search on screen, trimmed and cut to {@link #SEARCH_LENGTH}, or null. */
    static String search(Map<String, Object> params) {
        Object q = params.get(SEARCH);
        if (q == null || String.valueOf(q).isBlank()) {
            return null;
        }
        String text = String.valueOf(q).strip();
        return text.length() > SEARCH_LENGTH ? text.substring(0, SEARCH_LENGTH) : text;
    }

    /**
     * Freezes the caller's shops, closed ones in scope included, and whose records they read, into {@code scope}; stamps the
     * shop words into {@code normal}. Returns the branch filter (null for every branch).
     */
    static List<UUID> freeze(
            Principal principal,
            RetailBranchContext branches,
            List<UUID> asked,
            Map<String, Object> normal,
            Map<String, Object> scope,
            LocalDate from,
            LocalDate to,
            LocalDate today) {
        List<UUID> filter = freeze(PERMISSION, principal, branches, asked, normal, scope, from, to, today);
        UUID own = PurchasingService.ownRecordsOnly();
        scope.put(OWN, own == null ? null : own.toString());
        return filter;
    }

    /**
     * As {@link #freeze(Principal, RetailBranchContext, List, Map, Map, LocalDate, LocalDate, LocalDate)} under {@code
     * permission}, without the own-records rule: the payables screens (slice 3e-2) are every record of the shops, for the
     * holders of {@code retail.payable.manage} alone.
     */
    static List<UUID> freeze(
            String permission,
            Principal principal,
            RetailBranchContext branches,
            List<UUID> asked,
            Map<String, Object> normal,
            Map<String, Object> scope,
            LocalDate from,
            LocalDate to,
            LocalDate today) {
        List<UUID> filter = principal.branchFilter(permission, asked.isEmpty() ? null : asked);
        Set<UUID> closed = Set.copyOf(branches.inactiveInScope(permission));
        Map<String, Object> shops = new LinkedHashMap<>();
        for (Branches.Branch b : branches.visible(permission, closed)) {
            if ((asked.isEmpty() || asked.contains(b.id())) && (filter == null || filter.contains(b.id()))) {
                shops.put(b.id().toString(), b.name());
            }
        }
        if (!asked.isEmpty()) {
            normal.put(
                    ScreenExports.BRANCHES, asked.stream().map(UUID::toString).toList());
        }
        List<String> names = shops.values().stream().map(String::valueOf).toList();
        ScreenExports.stamp(
                normal,
                ScreenExports.shopWords(names, asked.isEmpty()),
                from == null && to == null ? null : ScreenExports.periodWords(from, to, today),
                today);
        scope.put(BRANCHES, ids(filter));
        scope.put(SHOPS, shops);
        scope.put(
                CLOSED,
                closed.stream()
                        .map(UUID::toString)
                        .filter(shops::containsKey)
                        .sorted()
                        .toList());
        return filter;
    }

    /** Keeps the masked search in the parameters, never the text (the #1309 lesson). */
    static void putSearch(Map<String, Object> normal, String q) {
        if (q != null) {
            normal.put(SEARCH, Masking.search(q));
        }
    }

    /** The part of the scope that makes two equal requests two files. */
    static Map<String, Object> dedupe(Prepared run) {
        Map<String, Object> out = new LinkedHashMap<>();
        out.put(BRANCHES, run.scope().get(BRANCHES));
        out.put(OWN, run.scope().get(OWN));
        out.put(MATCHES, run.scope().get(MATCHES));
        return out;
    }

    /**
     * Still the downloader's: their shops still cover the file's, and a file of everyone's records (and buying prices) still
     * needs profit read (ADR-055).
     */
    static boolean stillAllowed(Principal principal, Prepared run) {
        if (!covers(PERMISSION, principal, run)) {
            return false;
        }
        Object own = run.scope().get(OWN);
        return own == null ? principal.hasPermission(PROFIT_READ) : own.equals(String.valueOf(principal.userId()));
    }

    /** The downloader's shops under {@code permission} still cover the file's. */
    static boolean covers(String permission, Principal principal, Prepared run) {
        List<UUID> frozen = uuids(run, BRANCHES);
        List<UUID> now = principal.branchFilter(permission, frozen);
        return frozen == null ? now == null : now.containsAll(frozen);
    }

    /** A refusal for a search that finds more than the limit, as the lending lists refuse it. */
    static ApiException tooWide(String what) {
        return new ApiException(
                HttpStatus.UNPROCESSABLE_ENTITY,
                "search_too_wide",
                "The search finds too many " + what,
                "Narrow the search or the status and try again.");
    }

    static String choice(Map<String, Object> params, String name, List<String> choices) {
        return ReportParams.choice(params, name, choices, null);
    }

    static UUID own(Prepared run) {
        Object o = run.scope().get(OWN);
        return o == null ? null : UUID.fromString(String.valueOf(o));
    }

    /** The frozen shops by id, in the order they were frozen. */
    @SuppressWarnings("unchecked")
    static Map<UUID, String> shops(Prepared run) {
        Map<UUID, String> out = new LinkedHashMap<>();
        Object s = run.scope().get(SHOPS);
        if (s instanceof Map<?, ?> m) {
            ((Map<Object, Object>) m).forEach((k, v) -> out.put(UUID.fromString(String.valueOf(k)), String.valueOf(v)));
        }
        return out;
    }

    /** The closed shops of the file, which keep a column only when they have figures. */
    static Set<UUID> closed(Prepared run) {
        List<UUID> c = uuids(run, CLOSED);
        return c == null ? Set.of() : Set.copyOf(c);
    }

    static List<String> ids(List<UUID> ids) {
        return ids == null ? null : ids.stream().map(UUID::toString).toList();
    }

    @SuppressWarnings("unchecked")
    static List<UUID> uuids(Prepared run, String key) {
        Object b = run.scope().get(key);
        return b == null
                ? null
                : new ArrayList<>(((List<Object>) b)
                        .stream().map(x -> UUID.fromString(String.valueOf(x))).toList());
    }

    static String nonNull(String s) {
        return s == null ? "" : s;
    }

    /** A code in words: {@code partly_received} is "Partly received". */
    static String words(String code) {
        if (code == null || code.isEmpty()) {
            return "";
        }
        String w = code.replace('_', ' ');
        return Character.toUpperCase(w.charAt(0)) + w.substring(1);
    }
}
