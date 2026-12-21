package com.rincoltech.bms.lending.savings.internal;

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
import com.rincoltech.bms.lending.savings.internal.SavingsRepository.AccountRow;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.function.Consumer;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Component;

/**
 * Export on Savings accounts (issue #1317, slice 3e-3 of #1243, ADR-196): every account the list on screen would page
 * through, under the shop, status and search on screen, by account number; then, with more than one shop, the balances by
 * status with each shop in its own column and a Total last. As the Loans register's Export, the branches the caller may read
 * savings in, and those where a search may match a member's phone or ID (ADR-039), are frozen at the request and checked
 * again at download; a search is run once there, the accounts it found are frozen in order and the text is kept masked.
 * With one shop, the balances by status follow as a short table of their own.
 *
 * <p>Not named {@code SavingsExport}: the retail cashbook already has a {@code SavingsExport} component, and Spring names a
 * bean by its simple class name, so two components of that name stop the application at start (review of #1330).
 */
@Component
class SavingsAccountsExport implements ScreenExport {

    static final String KEY = "lending.export.savings";
    static final String READ = "lending.savings.read";
    static final String MEMBERS_READ = "lending.members.read";
    static final String STATUS = "status";
    static final String SEARCH = "q";
    /** The statuses of the list's filter, in its order. */
    static final List<String> STATUSES = List.of("active", "dormant", "frozen", "closed");

    static final int PAGE = 500;

    private final SavingsRepository repo;
    private final Branches branches;
    private final CurrentTenant tenant;
    private final BusinessClock clock;
    private final int page;
    private final int matchesHeld;

    SavingsAccountsExport(
            SavingsRepository repo,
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
        return "Savings accounts";
    }

    @Override
    public String screenPath() {
        return "/staff/lending/savings";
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
        List<String> closed = new ArrayList<>();
        for (Branches.Branch b : branches.all()) {
            if ((asked.isEmpty() || asked.contains(b.id())) && (filter == null || filter.contains(b.id()))) {
                shops.put(b.id().toString(), b.name());
                if (!b.active()) {
                    closed.add(b.id().toString());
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
            // Never the raw text: a search by phone or national ID is stored with all but its last four masked.
            normal.put(SEARCH, Masking.search(q));
        }
        List<String> names = shops.values().stream().map(String::valueOf).toList();
        ScreenExports.stamp(normal, ScreenExports.shopWords(names, asked.isEmpty()), null, today);
        Map<String, Object> scope = new LinkedHashMap<>();
        scope.put("branches", ids(filter));
        List<UUID> memberBranches = principal.branchFilter(MEMBERS_READ, null);
        scope.put("member_branches", ids(memberBranches));
        scope.put("shops", shops);
        scope.put("closed", closed);
        if (q != null) {
            scope.put("matches", ids(matches(filter, statuses(status), Search.parse(q), memberBranches)));
        }
        return new Prepared(normal, scope, today);
    }

    @Override
    public String describeScope(Prepared run) {
        return String.valueOf(run.params().get(ScreenExports.SHOP));
    }

    /** Two files of the same search made under different member access, or two searches that mask alike, are two files. */
    @Override
    public Map<String, Object> dedupeScope(Prepared run) {
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("branches", run.scope().get("branches"));
        out.put("member_branches", run.scope().get("member_branches"));
        out.put("matches", run.scope().get("matches"));
        return out;
    }

    /** The accounts a search finds, in the list's order, as the caller would page through them now. */
    private List<UUID> matches(
            List<UUID> filter, List<String> statuses, Search.Query search, List<UUID> memberBranches) {
        List<UUID> found = new ArrayList<>();
        int rank = 0;
        String after = null;
        while (true) {
            List<Search.Ranked<AccountRow>> rows =
                    repo.page(filter, null, statuses, null, search, memberBranches, rank, after, page);
            rows.forEach(r -> found.add(r.row().id()));
            if (found.size() > matchesHeld) {
                throw new ApiException(
                        HttpStatus.UNPROCESSABLE_ENTITY,
                        "search_too_wide",
                        "The search finds too many savings accounts",
                        "Narrow the search, the status or the shop and try again.");
            }
            if (rows.size() < page) {
                return found;
            }
            rank = rows.getLast().rank();
            after = rows.getLast().row().accountNo();
        }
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
        List<String> statuses = statuses((String) run.params().get(STATUS));
        List<UUID> matches = uuids(run, "matches");
        Set<UUID> wanted = matches == null ? Set.of() : new HashSet<>(matches);
        Map<UUID, AccountRow> found = new HashMap<>();

        ReportOutput.Table table = out.table(
                "accounts",
                "Savings accounts",
                List.of(
                        new Column("account_no", "Account", Kind.TEXT),
                        new Column("shop", "Shop", Kind.TEXT),
                        new Column("member_no", "Member number", Kind.TEXT),
                        new Column("member", "Member", Kind.TEXT),
                        new Column("product", "Product", Kind.TEXT),
                        new Column("status", "Status", Kind.TEXT),
                        new Column("balance_minor", "Balance", Kind.MONEY),
                        new Column("hold_minor", "On hold", Kind.MONEY),
                        new Column("available_minor", "Can be withdrawn", Kind.MONEY),
                        new Column("interest_rate_bp", "Interest rate", Kind.BASIS_POINTS),
                        new Column("opened_on", "Opened on", Kind.DATE),
                        new Column("last_member_txn_on", "Last paid in or out", Kind.DATE)));
        Map<String, Map<UUID, Long>> byStatus = new LinkedHashMap<>();
        Map<String, Long> countByStatus = new LinkedHashMap<>();
        Set<UUID> withFigures = new HashSet<>();
        long[] count = {0};
        long[] balance = {0};
        Consumer<AccountRow> emit = a -> {
            table.row(
                    a.accountNo(),
                    shops.getOrDefault(a.branchId(), "Closed shop"),
                    a.memberNo(),
                    a.memberName(),
                    a.productName(),
                    words(a.status()),
                    a.balanceMinor(),
                    a.holdMinor(),
                    "active".equals(a.status()) ? SavingsServicer.available(a) : 0L,
                    (long) a.interestRateBp(),
                    a.openedOn(),
                    a.lastMemberTxnOn());
            count[0]++;
            balance[0] += a.balanceMinor();
            countByStatus.merge(a.status(), 1L, Long::sum);
            byStatus.computeIfAbsent(a.status(), k -> new LinkedHashMap<>())
                    .merge(a.branchId(), a.balanceMinor(), Long::sum);
            withFigures.add(a.branchId());
        };
        int rank = 0;
        String after = null;
        // A frozen search reads only the rows it found, by id, not the whole register (issue #1310).
        while (matches == null || !wanted.isEmpty() && found.size() < wanted.size()) {
            out.checkpoint();
            List<Search.Ranked<AccountRow>> rows =
                    repo.page(filter, null, statuses, null, null, memberBranches, rank, after, page, matches);
            for (Search.Ranked<AccountRow> r : rows) {
                if (matches == null) {
                    emit.accept(r.row());
                } else if (wanted.contains(r.row().id())) {
                    found.put(r.row().id(), r.row());
                }
            }
            if (rows.size() < page) {
                break;
            }
            rank = rows.getLast().rank();
            after = rows.getLast().row().accountNo();
        }
        if (matches != null) {
            for (UUID id : matches) {
                AccountRow a = found.get(id);
                if (a != null) {
                    emit.accept(a);
                }
            }
        }
        table.total(
                "Total",
                null,
                null,
                ScreenExports.counted(count[0], "account", "accounts"),
                null,
                null,
                balance[0],
                null,
                null,
                null,
                null,
                null);

        // ADR-196 decision 4: more than one shop, the balances by status with each shop in its own column; a closed
        // shop
        // only with figures.
        List<String> closed = closed(run);
        List<ShopColumns.Shop> columns = shops.entrySet().stream()
                .filter(e -> !closed.contains(e.getKey().toString()) || withFigures.contains(e.getKey()))
                .map(e -> new ShopColumns.Shop(e.getKey(), e.getValue()))
                .toList();
        if (columns.size() > 1) {
            ShopColumns byShop = new ShopColumns(
                    columns,
                    List.of(new Column("status", "Status", Kind.TEXT)),
                    "Balance",
                    Kind.MONEY,
                    ShopColumns.HELD_ROWS);
            byStatus.forEach((s, amounts) -> amounts.forEach((shop, amount) -> {
                if (shops.containsKey(shop)) {
                    byShop.add(s, List.of(words(s)), shop, amount);
                }
            }));
            byShop.write(out, "by_shop", "Balances by status and shop", "Total");
        } else {
            // One shop: the same totals by status, without shop columns (review of #1330).
            ReportOutput.Table totals = out.table(
                    "by_status",
                    "Balances by status",
                    List.of(
                            new Column("status", "Status", Kind.TEXT),
                            new Column("count", "Accounts", Kind.COUNT),
                            new Column("amount_minor", "Balance", Kind.MONEY)));
            long allCount = 0;
            long allAmount = 0;
            for (Map.Entry<String, Map<UUID, Long>> e : byStatus.entrySet()) {
                long amount = e.getValue().values().stream()
                        .mapToLong(Long::longValue)
                        .sum();
                long n = countByStatus.getOrDefault(e.getKey(), 0L);
                totals.row(words(e.getKey()), n, amount);
                allCount += n;
                allAmount += amount;
            }
            totals.total("Total", allCount, allAmount);
        }
        out.note("Can be withdrawn is the balance less what is on hold, the minimum balance and the withdrawal fee.");
    }

    private static List<String> statuses(String status) {
        return status == null ? List.of() : List.of(status);
    }

    /** A status in words: {@code dormant} is "Dormant". */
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
