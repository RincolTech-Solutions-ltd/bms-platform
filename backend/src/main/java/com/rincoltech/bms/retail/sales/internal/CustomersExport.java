package com.rincoltech.bms.retail.sales.internal;

import com.rincoltech.bms.core.reporting.ReportDefinition.Param;
import com.rincoltech.bms.core.reporting.ReportOutput;
import com.rincoltech.bms.core.reporting.ReportOutput.Column;
import com.rincoltech.bms.core.reporting.ReportOutput.Kind;
import com.rincoltech.bms.core.reporting.ReportParams;
import com.rincoltech.bms.core.reporting.ScreenExport;
import com.rincoltech.bms.core.reporting.ScreenExports;
import com.rincoltech.bms.core.tenancy.CurrentTenant;
import com.rincoltech.bms.kernel.ApiException;
import com.rincoltech.bms.kernel.BusinessClock;
import com.rincoltech.bms.kernel.CurrentPrincipal;
import com.rincoltech.bms.kernel.Cursor;
import com.rincoltech.bms.kernel.Masking;
import com.rincoltech.bms.kernel.Principal;
import com.rincoltech.bms.kernel.Search;
import com.rincoltech.bms.retail.sales.internal.SalesApi.Customer;
import java.time.LocalDate;
import java.time.ZoneId;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Component;

/**
 * Export on the customers list (issue #1317, slice 3e-2 of #1243, ADR-196): every customer, or those the search on screen
 * finds, by name as the list, with what each owes on credit sales at the caller's shops, and, while customer accounts are
 * on, the credit limit and the terms (issue #196). The shops are frozen at the request; a search is run once there, the
 * customers it found are frozen and the text is kept masked.
 */
@Component
class CustomersExport implements ScreenExport {

    static final String KEY = "retail.export.customers";
    static final String PERMISSION = "retail.sale.read";
    static final String SEARCH = "q";
    static final String ACCOUNTS = "accounts";

    /** Customers read per statement. */
    static final int PAGE = 500;

    private final SalesRepository repo;
    private final SalesSummaryRepository summaries;
    private final AccountsService accounts;
    private final BusinessClock clock;
    private final CurrentTenant tenant;
    private final int matchesHeld;

    CustomersExport(
            SalesRepository repo,
            SalesSummaryRepository summaries,
            AccountsService accounts,
            BusinessClock clock,
            CurrentTenant tenant,
            @Value(ScreenExports.SEARCH_MATCHES_SETTING) int matchesHeld) {
        this.repo = repo;
        this.summaries = summaries;
        this.accounts = accounts;
        this.clock = clock;
        this.tenant = tenant;
        this.matchesHeld = matchesHeld;
    }

    @Override
    public String key() {
        return KEY;
    }

    @Override
    public String fileReport() {
        return "Customers";
    }

    @Override
    public String screenPath() {
        return "/staff/retail/catalogue/buyers";
    }

    @Override
    public String module() {
        return "retail";
    }

    @Override
    public String permission() {
        return PERMISSION;
    }

    @Override
    public List<Param> params() {
        return ScreenExports.common(
                List.of(), false, List.of(new Param(SEARCH, "text", false, "The search on screen.")));
    }

    @Override
    public Prepared prepare(Map<String, Object> params) {
        Principal principal = CurrentPrincipal.require();
        List<UUID> asked = ReportParams.uuids(params, ScreenExports.BRANCHES);
        List<UUID> filter = principal.branchFilter(PERMISSION, asked.isEmpty() ? null : asked);
        ZoneId zone = tenant.profile().timezone();
        LocalDate today = clock.today(zone);
        Map<String, Object> normal = new LinkedHashMap<>();
        if (!asked.isEmpty()) {
            normal.put(
                    ScreenExports.BRANCHES, asked.stream().map(UUID::toString).toList());
        }
        String q = search(params);
        // Never the raw text: a search by phone is kept with all but its last four digits masked.
        if (q != null) {
            normal.put(SEARCH, Masking.search(q));
        }
        List<String> names = filter == null ? List.of() : summaries.branchNames(filter);
        ScreenExports.stamp(normal, ScreenExports.shopWords(names, asked.isEmpty()), null, today);

        Map<String, Object> scope = new LinkedHashMap<>();
        scope.put(
                "branches",
                filter == null ? null : filter.stream().map(UUID::toString).toList());
        scope.put(ACCOUNTS, accounts.on());
        if (q != null) {
            List<SalesRepository.CustomerRow> found = repo.customers(Search.parse(q), matchesHeld + 1, filter, 0, null);
            if (found.size() > matchesHeld) {
                throw new ApiException(
                        HttpStatus.UNPROCESSABLE_ENTITY,
                        "search_too_wide",
                        "The search finds too many customers",
                        "Narrow the search and try again.");
            }
            scope.put(
                    "matches",
                    found.stream().map(r -> r.customer().id().toString()).toList());
        }
        return new Prepared(normal, scope, today);
    }

    /** The search on screen, trimmed and cut as the search box would send it, or null. */
    private static String search(Map<String, Object> params) {
        Object q = params.get(SEARCH);
        if (q == null || String.valueOf(q).isBlank()) {
            return null;
        }
        String text = String.valueOf(q).strip();
        return text.length() > SalesExport.SEARCH_LENGTH ? text.substring(0, SalesExport.SEARCH_LENGTH) : text;
    }

    @Override
    public Map<String, Object> dedupeScope(Prepared run) {
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("branches", run.scope().get("branches"));
        out.put(ACCOUNTS, run.scope().get(ACCOUNTS));
        out.put("matches", run.scope().get("matches"));
        return out;
    }

    @Override
    public String describeScope(Prepared run) {
        Object shop = run.params().get(ScreenExports.SHOP);
        return shop == null ? "All shops" : String.valueOf(shop);
    }

    /**
     * A file made for more shops than the downloader may now read is theirs no longer; nor is a file with credit limits and
     * terms once customer accounts are off, as the screen no longer shows them (review of #1328).
     */
    @Override
    public boolean stillAllowed(Prepared run) {
        if (Boolean.TRUE.equals(run.scope().get(ACCOUNTS)) && !accounts.on()) {
            return false;
        }
        List<UUID> branches = uuids(run, "branches");
        List<UUID> now = CurrentPrincipal.require().branchFilter(PERMISSION, branches);
        return branches == null ? now == null : now.containsAll(branches);
    }

    @Override
    public void query(Prepared run, ReportOutput out) {
        List<UUID> branches = uuids(run, "branches");
        List<UUID> matches = uuids(run, "matches");
        Set<UUID> wanted = matches == null ? null : new HashSet<>(matches);
        boolean terms = Boolean.TRUE.equals(run.scope().get(ACCOUNTS));
        List<Column> columns = new ArrayList<>(List.of(
                new Column("customer", "Customer", Kind.TEXT),
                new Column("phone", "Phone", Kind.TEXT),
                new Column("owed_minor", "Owed", Kind.MONEY)));
        if (terms) {
            columns.add(new Column("credit_limit_minor", "Credit limit", Kind.MONEY));
            columns.add(new Column("terms_days", "Days to pay", Kind.COUNT));
        }
        columns.add(new Column("added_on", "Added on", Kind.DATE));
        ReportOutput.Table table = out.table("customers", "Customers", columns);
        ZoneId zone = tenant.profile().timezone();
        long owed = 0;
        long count = 0;
        Cursor.Key after = null;
        while (true) {
            out.checkpoint();
            List<SalesRepository.CustomerRow> page = repo.customers(null, PAGE, branches, 0, after);
            for (SalesRepository.CustomerRow row : page) {
                Customer c = row.customer();
                if (wanted != null && !wanted.contains(c.id())) {
                    continue;
                }
                long balance = c.balanceMinor() == null ? 0 : c.balanceMinor();
                List<Object> cells = new ArrayList<>(List.of(nonNull(c.name()), nonNull(c.contact()), balance));
                if (terms) {
                    cells.add(c.creditLimitMinor());
                    cells.add(c.termsDays() == null ? null : (long) c.termsDays());
                }
                cells.add(c.createdAt() == null ? null : LocalDate.ofInstant(c.createdAt(), zone));
                table.row(cells.toArray());
                owed += balance;
                count++;
            }
            if (page.size() < PAGE) {
                break;
            }
            SalesRepository.CustomerRow last = page.getLast();
            after = new Cursor.Key(last.sortKey(), last.customer().id());
        }
        Object[] total = new Object[columns.size()];
        total[0] = count == 1 ? "1 customer" : count + " customers";
        total[2] = owed;
        table.total(total);
        out.note("Owed is what each customer owes on credit sales at the shops of the file, today.");
    }

    private static String nonNull(String s) {
        return s == null ? "" : s;
    }

    @SuppressWarnings("unchecked")
    private static List<UUID> uuids(Prepared run, String key) {
        Object b = run.scope().get(key);
        return b == null
                ? null
                : ((List<Object>) b)
                        .stream().map(x -> UUID.fromString(String.valueOf(x))).toList();
    }
}
