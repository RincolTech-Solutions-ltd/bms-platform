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
import com.rincoltech.bms.kernel.BusinessClock;
import com.rincoltech.bms.kernel.CurrentPrincipal;
import com.rincoltech.bms.kernel.Principal;
import com.rincoltech.bms.kernel.Search;
import com.rincoltech.bms.lending.loans.internal.LoanApi.LoanListItem;
import java.time.Instant;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import org.springframework.stereotype.Component;

/**
 * Export on the Loans register (issue #1243 slice 3, ADR-196): every loan the list on screen would page through, under the
 * shop, status and search on screen, in the list's own order, read a page at a time; then, with more than one shop, what is
 * outstanding by status with each shop in its own column and a Total last. The branches the caller may read loans in, and
 * those where a search may match a member's phone or ID, are frozen at the request and checked again at download.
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

    static final int PAGE = 500;

    private final LoanRepository repo;
    private final Branches branches;
    private final CurrentTenant tenant;
    private final BusinessClock clock;

    LoansExport(LoanRepository repo, Branches branches, CurrentTenant tenant, BusinessClock clock) {
        this.repo = repo;
        this.branches = branches;
        this.tenant = tenant;
        this.clock = clock;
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
        String q = search(params);
        if (q != null) {
            normal.put(SEARCH, q);
        }
        List<String> names = shops.values().stream().map(String::valueOf).toList();
        ScreenExports.stamp(normal, ScreenExports.shopWords(names, asked.isEmpty()), null, today);
        Map<String, Object> scope = new LinkedHashMap<>();
        scope.put("branches", ids(filter));
        // ADR-039: a search matches a member's phone and ID only in the branches where the caller may read members.
        scope.put("member_branches", ids(principal.branchFilter(MEMBERS_READ, null)));
        scope.put("shops", shops);
        scope.put("closed", List.copyOf(closed.keySet()));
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
        return out;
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
        List<String> statuses = status == null ? List.of() : List.of(status);
        Search.Query search = Search.parse((String) run.params().get(SEARCH));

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
        long count = 0;
        long outstanding = 0;
        int rank = 0;
        Instant afterCreated = null;
        UUID afterId = null;
        while (true) {
            out.checkpoint();
            List<Search.Ranked<LoanListItem>> page = repo.page(
                    filter, statuses, null, null, null, search, memberBranches, rank, afterCreated, afterId, PAGE);
            for (Search.Ranked<LoanListItem> ranked : page) {
                LoanListItem l = ranked.row();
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
                count++;
                outstanding += l.totalOutstandingMinor();
                byStatus.computeIfAbsent(l.status(), k -> new LinkedHashMap<>())
                        .merge(l.branchId(), l.totalOutstandingMinor(), Long::sum);
                withFigures.add(l.branchId());
            }
            if (page.size() < PAGE) {
                break;
            }
            Search.Ranked<LoanListItem> last = page.getLast();
            rank = last.rank();
            afterCreated = last.row().createdAt();
            afterId = last.row().id();
        }
        table.total("Total", null, null, count + " loans", null, null, null, null, null, null, outstanding, null, null);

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
