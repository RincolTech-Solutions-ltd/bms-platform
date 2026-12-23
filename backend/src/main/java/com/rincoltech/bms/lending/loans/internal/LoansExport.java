package com.rincoltech.bms.lending.loans.internal;

import com.rincoltech.bms.core.reporting.ReportDefinition.Param;
import com.rincoltech.bms.core.reporting.ReportOutput;
import com.rincoltech.bms.core.reporting.ReportOutput.Column;
import com.rincoltech.bms.core.reporting.ReportOutput.Kind;
import com.rincoltech.bms.core.reporting.ReportParams;
import com.rincoltech.bms.core.reporting.ScreenExport;
import com.rincoltech.bms.core.reporting.ScreenExports;
import com.rincoltech.bms.core.reporting.ShopColumns;
import com.rincoltech.bms.core.tenancy.Branches;
import com.rincoltech.bms.core.tenancy.CurrentTenant;
import com.rincoltech.bms.kernel.ApiException;
import com.rincoltech.bms.kernel.BusinessClock;
import com.rincoltech.bms.kernel.CurrentPrincipal;
import com.rincoltech.bms.kernel.Masking;
import com.rincoltech.bms.kernel.Principal;
import com.rincoltech.bms.kernel.Search;
import com.rincoltech.bms.lending.loans.internal.LoanApi.LoanListItem;
import java.time.Instant;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Component;

/**
 * Export on the Loans register (issue #1243 slice 3, ADR-196): every loan the list on screen would page through, under the
 * shop, status and search on screen, in the list's own order, read a page at a time; then, with more than one shop, what is
 * outstanding by status with each shop in its own column and a Total last. The branches the caller may read loans in, and
 * those where a search may match a member's phone or ID, are frozen at the request and checked again at download. A search
 * is run once, at the request, under the caller's own access: the loans it found are frozen in order, and the search text is
 * stored masked (a phone or a national ID never reaches the audit log, the run, or the file).
 */
@Component
class LoansExport implements ScreenExport {

    static final String KEY = "lending.export.loans";
    static final String READ = "lending.loans.read";
    static final String MEMBERS_READ = "lending.members.read";
    static final String STATUS = "status";
    static final String SEARCH = "q";
    /** The statuses of the list's filter, in its order. */
    static final List<String> STATUSES = List.of(
            "approved", "active", "closed", "written_off", "submitted", "appraised", "draft", "rejected", "cancelled");

    /** Issue #1404: the groups the screen shows, as its own filter names them; a single status goes in {@link #STATUS}. */
    static final String SHOW = "show";

    static final Map<String, List<String>> SHOWS = Map.of(
            "live", List.of("active", "approved", "appraised", "submitted", "draft", "brought_in"),
            "late", List.of("active"),
            "applications", List.of("approved", "appraised", "submitted", "draft", "brought_in"),
            "ended", List.of("closed", "written_off", "rejected", "cancelled", "restructured"));

    static final int PAGE = 500;

    /** The most records one search may freeze (bms.exports.search-matches); a wider search is refused. */
    private final int matchesHeld;

    private final LoanRepository repo;
    private final Branches branches;
    private final CurrentTenant tenant;
    private final BusinessClock clock;
    private final int page;

    LoansExport(
            LoanRepository repo,
            Branches branches,
            CurrentTenant tenant,
            BusinessClock clock,
            @Value("${bms.exports.register-page:" + PAGE + "}") int page,
            @Value(ScreenExports.SEARCH_MATCHES_SETTING) int matchesHeld) {
        this.repo = repo;
        this.branches = branches;
        this.tenant = tenant;
        this.clock = clock;
        this.page = page;
        this.matchesHeld = matchesHeld;
    }

    @Override
    public String key() {
        return KEY;
    }

    @Override
    public String fileReport() {
        return "Loans";
    }

    @Override
    public String screenPath() {
        return "/staff/lending/";
    }

    @Override
    public String module() {
        return "lending";
    }

    @Override
    public String permission() {
        return READ;
    }

    @Override
    public List<Param> params() {
        return ScreenExports.common(
                List.of(),
                false,
                List.of(
                        new Param(STATUS, "enum", false, "The status chosen on screen.", STATUSES),
                        new Param(
                                SHOW,
                                "enum",
                                false,
                                "The group of loans on screen, when no one status is chosen.",
                                List.of("live", "late", "applications", "ended")),
                        new Param(SEARCH, "text", false, "The search on screen.")));
    }

    @Override
    public Prepared prepare(Map<String, Object> params) {
        Principal principal = CurrentPrincipal.require();
        List<UUID> asked = ReportParams.uuids(params, ScreenExports.BRANCHES);
        List<UUID> filter = principal.branchFilter(READ, asked.isEmpty() ? null : asked);
        LocalDate today = clock.today(tenant.profile().timezone());
        Map<String, Object> shops = new LinkedHashMap<>();
        Map<String, Object> closed = new LinkedHashMap<>();
        for (Branches.Branch b : branches.all()) {
            if ((asked.isEmpty() || asked.contains(b.id())) && (filter == null || filter.contains(b.id()))) {
                shops.put(b.id().toString(), b.name());
                if (!b.active()) {
                    closed.put(b.id().toString(), true);
                }
            }
        }
        Map<String, Object> normal = new LinkedHashMap<>();
        if (!asked.isEmpty()) {
            normal.put(
                    ScreenExports.BRANCHES, asked.stream().map(UUID::toString).toList());
        }
        String status = ReportParams.choice(params, STATUS, STATUSES, null);
        if (status != null) {
            normal.put(STATUS, status);
        }
        String show = status != null ? null : ReportParams.choice(params, SHOW, List.copyOf(SHOWS.keySet()), null);
        if (show != null) {
            normal.put(SHOW, show);
        }
        String q = search(params);
        if (q != null) {
            // Never the raw text: a search by phone or national ID is stored with all but its last four masked.
            normal.put(SEARCH, Masking.search(q));
        }
        List<String> names = shops.values().stream().map(String::valueOf).toList();
        ScreenExports.stamp(normal, ScreenExports.shopWords(names, asked.isEmpty()), null, today);
        Map<String, Object> scope = new LinkedHashMap<>();
        scope.put("branches", ids(filter));
        // ADR-039: a search matches a member's phone and ID only in the branches where the caller may read members.
        List<UUID> memberBranches = principal.branchFilter(MEMBERS_READ, null);
        scope.put("member_branches", ids(memberBranches));
        scope.put("shops", shops);
        scope.put("closed", List.copyOf(closed.keySet()));
        if (q != null) {
            scope.put(
                    "matches",
                    ids(matches(filter, statuses(status, show), "late".equals(show), Search.parse(q), memberBranches)));
        }
        return new Prepared(normal, scope, today);
    }

    @Override
    public String describeScope(Prepared run) {
        return String.valueOf(run.params().get(ScreenExports.SHOP));
    }

    /** Two files of the same search made under different member access may differ. */
    @Override
    public Map<String, Object> dedupeScope(Prepared run) {
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("member_branches", run.scope().get("member_branches"));
        // Two searches that mask alike (two phones ending the same) are still two files.
        out.put("matches", run.scope().get("matches"));
        return out;
    }

    /** The loans a search finds, in the list's order, as the caller would page through them now. */
    private List<UUID> matches(
            List<UUID> filter, List<String> statuses, boolean late, Search.Query search, List<UUID> memberBranches) {
        List<UUID> found = new ArrayList<>();
        int rank = 0;
        Instant afterCreated = null;
        UUID afterId = null;
        while (true) {
            List<Search.Ranked<LoanListItem>> rows = repo.page(
                    filter,
                    statuses,
                    null,
                    null,
                    null,
                    search,
                    memberBranches,
                    rank,
                    afterCreated,
                    afterId,
                    page,
                    null,
                    late,
                    null);
            for (Search.Ranked<LoanListItem> ranked : rows) {
                found.add(ranked.row().id());
            }
            if (found.size() > matchesHeld) {
                throw new ApiException(
                        HttpStatus.UNPROCESSABLE_ENTITY,
                        "search_too_wide",
                        "The search finds too many loans",
                        "Narrow the search, the status or the shop and try again.");
            }
            if (rows.size() < page) {
                return found;
            }
            Search.Ranked<LoanListItem> last = rows.getLast();
            rank = last.rank();
            afterCreated = last.row().createdAt();
            afterId = last.row().id();
        }
    }

    private static List<String> statuses(String status, String show) {
        return status != null ? List.of(status) : show != null ? SHOWS.get(show) : List.of();
    }

    @Override
    public boolean stillAllowed(Prepared run) {
        Principal principal = CurrentPrincipal.require();
        return covers(principal, READ, uuids(run, "branches"))
                && (run.params().get(SEARCH) == null || covers(principal, MEMBERS_READ, uuids(run, "member_branches")));
    }

    @Override
    public void query(Prepared run, ReportOutput out) {
        Map<UUID, String> shops = names(run);
        List<UUID> filter = uuids(run, "branches");
        List<UUID> memberBranches = uuids(run, "member_branches");
        String status = (String) run.params().get(STATUS);
        String show = (String) run.params().get(SHOW);
        List<String> statuses = statuses(status, show);
        // A search was run at the request; here the frozen loans are read without it and kept in the order it found
        // them.
        List<UUID> matches = uuids(run, "matches");
        Set<UUID> wanted = matches == null ? Set.of() : new HashSet<>(matches);
        Map<UUID, LoanListItem> found = new HashMap<>();

        ReportOutput.Table table = out.table(
                "loans",
                "Loans",
                List.of(
                        new Column("loan_no", "Loan", Kind.TEXT),
                        new Column("shop", "Shop", Kind.TEXT),
                        new Column("member_no", "Member number", Kind.TEXT),
                        new Column("member", "Member", Kind.TEXT),
                        new Column("status", "Status", Kind.TEXT),
                        new Column("purpose", "Purpose", Kind.TEXT),
                        new Column("requested_minor", "Asked for", Kind.MONEY),
                        new Column("term", "Term", Kind.COUNT),
                        new Column("approved_minor", "Approved", Kind.MONEY),
                        new Column("disbursed_on", "Paid out on", Kind.DATE),
                        new Column("outstanding_minor", "Outstanding", Kind.MONEY),
                        new Column("days_past_due", "Days past due", Kind.COUNT),
                        new Column("next_due", "Next due", Kind.DATE)));
        Map<String, Map<UUID, Long>> byStatus = new LinkedHashMap<>();
        Set<UUID> withFigures = new HashSet<>();
        long[] count = {0};
        long[] outstanding = {0};
        java.util.function.Consumer<LoanListItem> emit = l -> {
            table.row(
                    l.loanNo(),
                    shops.getOrDefault(l.branchId(), "Closed shop"),
                    l.memberNo(),
                    l.memberName(),
                    words(l.status()),
                    words(l.purposeCategory()),
                    l.requestedPrincipalMinor(),
                    (long) l.requestedTermCount(),
                    l.approvedPrincipalMinor(),
                    l.disbursedOn(),
                    l.totalOutstandingMinor(),
                    (long) l.daysPastDue(),
                    l.nextDueDate());
            count[0]++;
            outstanding[0] += l.totalOutstandingMinor();
            byStatus.computeIfAbsent(l.status(), k -> new LinkedHashMap<>())
                    .merge(l.branchId(), l.totalOutstandingMinor(), Long::sum);
            withFigures.add(l.branchId());
        };
        int rank = 0;
        Instant afterCreated = null;
        UUID afterId = null;
        // A frozen search reads only the rows it found, by id, not the whole register (issue #1310).
        while (matches == null || !wanted.isEmpty() && found.size() < wanted.size()) {
            out.checkpoint();
            List<Search.Ranked<LoanListItem>> rows = repo.page(
                    filter,
                    statuses,
                    null,
                    null,
                    null,
                    null,
                    memberBranches,
                    rank,
                    afterCreated,
                    afterId,
                    page,
                    matches,
                    "late".equals(show),
                    null);
            for (Search.Ranked<LoanListItem> ranked : rows) {
                if (matches == null) {
                    emit.accept(ranked.row());
                } else if (wanted.contains(ranked.row().id())) {
                    found.put(ranked.row().id(), ranked.row());
                }
            }
            if (rows.size() < page) {
                break;
            }
            Search.Ranked<LoanListItem> last = rows.getLast();
            rank = last.rank();
            afterCreated = last.row().createdAt();
            afterId = last.row().id();
        }
        if (matches != null) {
            for (UUID id : matches) {
                LoanListItem l = found.get(id);
                if (l != null) {
                    emit.accept(l);
                }
            }
        }
        table.total(
                "Total",
                null,
                null,
                ScreenExports.counted(count[0], "loan", "loans"),
                null,
                null,
                null,
                null,
                null,
                null,
                outstanding[0],
                null,
                null);

        // ADR-196 decision 4: more than one shop, what is outstanding by status with each shop in its own column.
        List<String> closed = closed(run);
        List<ShopColumns.Shop> columns = shops.entrySet().stream()
                .filter(e -> !closed.contains(e.getKey().toString()) || withFigures.contains(e.getKey()))
                .map(e -> new ShopColumns.Shop(e.getKey(), e.getValue()))
                .toList();
        if (columns.size() > 1) {
            ShopColumns byShop = new ShopColumns(
                    columns,
                    List.of(new Column("status", "Status", Kind.TEXT)),
                    "Outstanding",
                    Kind.MONEY,
                    ShopColumns.HELD_ROWS);
            byStatus.forEach((s, amounts) -> {
                byShop.add(
                        s,
                        Collections.singletonList(words(s)),
                        columns.getFirst().id(),
                        null);
                amounts.forEach((shop, amount) -> byShop.add(s, Collections.singletonList(words(s)), shop, amount));
            });
            byShop.write(out, "by_shop", "Outstanding by status and shop", "Total");
        }
        out.note("Outstanding is principal, interest, fees and penalties still owed.");
    }

    /** A status or purpose in words: {@code written_off} is "Written off". */
    static String words(String code) {
        if (code == null || code.isBlank()) {
            return "";
        }
        String w = code.replace('_', ' ').toLowerCase(Locale.ENGLISH);
        return Character.toUpperCase(w.charAt(0)) + w.substring(1);
    }

    static String search(Map<String, Object> params) {
        Object q = params.get(SEARCH);
        if (q == null || String.valueOf(q).isBlank()) {
            return null;
        }
        String text = String.valueOf(q).strip();
        return text.length() > 100 ? text.substring(0, 100) : text;
    }

    static boolean covers(Principal principal, String permission, List<UUID> frozen) {
        List<UUID> now = principal.branchFilter(permission, frozen);
        return frozen == null ? now == null : now.containsAll(frozen);
    }

    private static List<String> ids(List<UUID> ids) {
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

    @SuppressWarnings("unchecked")
    static Map<UUID, String> names(Prepared run) {
        Map<UUID, String> out = new LinkedHashMap<>();
        Object s = run.scope().get("shops");
        if (s != null) {
            ((Map<String, Object>) s).forEach((id, name) -> out.put(UUID.fromString(id), String.valueOf(name)));
        }
        return out;
    }

    @SuppressWarnings("unchecked")
    static List<String> closed(Prepared run) {
        Object c = run.scope().get("closed");
        return c == null
                ? List.of()
                : ((List<Object>) c).stream().map(String::valueOf).toList();
    }
}
