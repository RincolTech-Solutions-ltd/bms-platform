package com.rincoltech.bms.retail.cashbook.internal;

import com.rincoltech.bms.core.reporting.ReportDefinition.Param;
import com.rincoltech.bms.core.reporting.ReportOutput;
import com.rincoltech.bms.core.reporting.ReportOutput.Column;
import com.rincoltech.bms.core.reporting.ReportOutput.Kind;
import com.rincoltech.bms.core.reporting.ReportParams;
import com.rincoltech.bms.core.reporting.ScreenExport;
import com.rincoltech.bms.core.reporting.ScreenExports;
import com.rincoltech.bms.core.reporting.ShopColumns;
import com.rincoltech.bms.kernel.CurrentPrincipal;
import com.rincoltech.bms.kernel.Principal;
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
import java.util.function.Consumer;

/**
 * What the Exports of the cash book's record lists share (issue #1243 slice 2, ADR-196 addendum): Banking, Savings,
 * Withdrawals and Advances, each the records of its list under the shop, days and person on screen, voided ones left out as the
 * totals leave them out. Two tables, or three: the rows of the level on screen with their count and amount; with more than one
 * shop, the same rows with each shop's amount in its own column and a Total column last; then every record, one row each.
 *
 * <p>The caller's branches, and the shops where they may see a figure that carries profit ({@link #sensitiveIn}), are frozen
 * at the request (ADR-055, ADR-115); the job reads the records through the repository with that scope alone, a page at a
 * time, never every record at once. A file made with figures the downloader may no longer see is refused at download.
 */
abstract class CashRecordsExport<R> implements ScreenExport {

    /** The levels of the record lists' Group by: the person is the one who entered the record (repaid, for an advance). */
    static final List<String> LEVELS = List.of("branch", "person", "year", "month", "day");

    static final String PERSON = "person_id";
    static final int PAGE = 500;

    /** One record as the level tables read it. */
    record Rec(UUID id, UUID branchId, LocalDate day, UUID personId, String personName, long amount) {}

    final CashReportsService reports;
    final CashbookSupport support;

    CashRecordsExport(CashReportsService reports, CashbookSupport support) {
        this.reports = reports;
        this.support = support;
    }

    /** The heading of the amount, for example "Banked". */
    abstract String amountWord();

    /** The records' own parameters, after the common ones. */
    List<Param> ownParams() {
        return List.of();
    }

    /** True when the list's own filter makes the days not apply (Advances' Still owing): the file says so in its name. */
    boolean anyDay(Map<String, Object> normal) {
        return false;
    }

    /** Copies the records' own parameters, validated, into the normalised ones. */
    void normaliseOwn(Map<String, Object> params, Map<String, Object> normal) {}

    /**
     * The shops of {@code shops} whose sensitive figures (profit, the expected banking, a saved amount) the caller may see,
     * at the request; empty for a list with none.
     */
    Set<UUID> sensitiveIn(Map<UUID, String> shops) {
        return Set.of();
    }

    /**
     * True when the amount itself is sensitive (a saved amount, ADR-115): the level tables then sum only the shops in
     * {@link #sensitiveIn}, leave a group of hidden shops' records blank, give a hidden shop no column, and have no amount
     * column at all when no shop's amount may be seen.
     */
    boolean amountSensitive() {
        return false;
    }

    /** True while the caller may still see the sensitive figures of {@code shop}. */
    boolean maySeeSensitive(UUID shop) {
        return true;
    }

    /** A page of live records under the frozen branches and days, newest entered first, after the cursor. */
    abstract List<R> page(Prepared run, List<UUID> branches, LocalDate from, LocalDate to, Instant after, UUID afterId);

    abstract Instant createdAt(R row);

    abstract Rec rec(R row);

    abstract boolean voided(R row);

    /** The record table's headings; {@code sensitive} is true when some shop's sensitive figures are in the file. */
    abstract List<Column> columns(boolean sensitive);

    /**
     * A record's cells. {@code column} is true when the file has the sensitive columns ({@link #columns}); their cells are blank
     * unless {@code sensitive} holds for the record's shop.
     */
    abstract Object[] cells(R row, String shop, boolean column, boolean sensitive);

    /** The record table's title, for example "Bankings". */
    abstract String recordsTitle();

    @Override
    public String module() {
        return "retail";
    }

    @Override
    public String permission() {
        return CashbookSupport.READ;
    }

    @Override
    public List<Param> params() {
        List<Param> own = new ArrayList<>();
        own.add(new Param(PERSON, "text", false, "The person opened above."));
        own.addAll(ownParams());
        return ScreenExports.common(LEVELS, true, own);
    }

    @Override
    public Prepared prepare(Map<String, Object> params) {
        // ADR-055: the cash book is the till's, as on the screen.
        CashbookSupport.requireTill();
        Principal principal = CurrentPrincipal.require();
        String level = ScreenExports.level(params, LEVELS);
        List<UUID> asked = ReportParams.uuids(params, ScreenExports.BRANCHES);
        List<UUID> filter = principal.branchFilter(CashbookSupport.READ, asked.isEmpty() ? null : asked);
        LocalDate[] range = support.range(
                ReportParams.date(params, ScreenExports.FROM, null), ReportParams.date(params, ScreenExports.TO, null));
        CashReportsService.DailyScope names = reports.scope(asked);
        LocalDate today = support.today();
        Map<String, Object> normal = new LinkedHashMap<>();
        if (level != null) {
            normal.put(ScreenExports.LEVEL, level);
        }
        if (!asked.isEmpty()) {
            normal.put(
                    ScreenExports.BRANCHES, asked.stream().map(UUID::toString).toList());
        }
        normal.put(ScreenExports.FROM, range[0].toString());
        normal.put(ScreenExports.TO, range[1].toString());
        putId(normal, params, PERSON);
        normaliseOwn(params, normal);
        if (anyDay(normal)) {
            // The days do not apply (Advances' Still owing): the run carries none, so its file and its dedupe say so.
            normal.remove(ScreenExports.FROM);
            normal.remove(ScreenExports.TO);
        }
        ScreenExports.stamp(
                normal,
                ScreenExports.shopWords(List.copyOf(names.names().values()), asked.isEmpty()),
                anyDay(normal) ? "Still owing, any day" : ScreenExports.periodWords(range[0], range[1], today),
                today);
        Map<String, Object> scope = new LinkedHashMap<>();
        scope.put(
                "branches",
                filter == null ? null : filter.stream().map(UUID::toString).toList());
        Map<String, Object> shops = new LinkedHashMap<>();
        names.names().forEach((id, name) -> shops.put(id.toString(), name));
        scope.put("shops", shops);
        scope.put(
                "sensitive_in",
                sensitiveIn(names.names()).stream().map(UUID::toString).sorted().toList());
        return new Prepared(normal, scope, today);
    }

    @Override
    public String describeScope(Prepared run) {
        return String.valueOf(run.params().get(ScreenExports.SHOP));
    }

    /** Narrowed shops, the till taken away, or a sensitive figure no longer theirs: the file is theirs no longer. */
    @Override
    public boolean stillAllowed(Prepared run) {
        Principal principal = CurrentPrincipal.require();
        List<UUID> branches = branches(run);
        List<UUID> now = principal.branchFilter(CashbookSupport.READ, branches);
        return principal.hasPermission(CashbookSupport.TILL)
                && (branches == null ? now == null : now.containsAll(branches))
                && sensitive(run).stream().allMatch(this::maySeeSensitive);
    }

    /** Two files of equal parameters made under different sensitive access are different files. */
    @Override
    public Map<String, Object> dedupeScope(Prepared run) {
        return Map.of("sensitive_in", run.scope().get("sensitive_in"));
    }

    @Override
    public void query(Prepared run, ReportOutput out) {
        Map<UUID, String> shops = shops(run);
        Set<UUID> sensitive = sensitive(run);
        String level = (String) run.params().get(ScreenExports.LEVEL);
        if (level != null) {
            writeLevel(run, out, level, shops);
        }
        boolean column = !sensitive.isEmpty();
        ReportOutput.Table rows = out.table("records", recordsTitle(), columns(column));
        each(
                run,
                out,
                r -> rows.row(cells(
                        r,
                        shops.getOrDefault(rec(r).branchId(), "Closed shop"),
                        column,
                        sensitive.contains(rec(r).branchId()))));
        out.note("Voided records are left out.");
        if (!sensitive.isEmpty() && sensitive.size() < shops.size()) {
            out.note("Some figures are blank for the shops whose profit you may not see.");
        }
    }

    private void writeLevel(Prepared run, ReportOutput out, String level, Map<UUID, String> shops) {
        String word = level.equals("person") ? "Person" : ScreenExports.levelWord(level);
        Set<UUID> shown = amountSensitive() ? sensitive(run) : null;
        boolean withAmount = shown == null || !shown.isEmpty();
        Map<String, String> titles = new LinkedHashMap<>();
        // Per group: the amount of the records whose amount may be seen, the records, and how many of them may be seen.
        Map<String, long[]> sums = new LinkedHashMap<>();
        Map<UUID, String> seen = new LinkedHashMap<>();
        Map<String, Map<UUID, Long>> perShop = new LinkedHashMap<>();
        boolean pivot = !level.equals("branch");
        each(run, out, r -> {
            Rec x = rec(r);
            boolean visible = shown == null || shown.contains(x.branchId());
            String key = key(level, x);
            titles.putIfAbsent(key, title(level, x, shops));
            long[] s = sums.computeIfAbsent(key, k -> new long[3]);
            s[1]++;
            if (visible) {
                s[0] += x.amount();
                s[2]++;
                seen.putIfAbsent(x.branchId(), shops.getOrDefault(x.branchId(), "Closed shop"));
                if (pivot) {
                    perShop.computeIfAbsent(key, k -> new LinkedHashMap<>()).merge(x.branchId(), x.amount(), Long::sum);
                }
            }
        });
        List<Column> columns = new ArrayList<>(
                List.of(new Column("group", word, Kind.TEXT), new Column("count", "Records", Kind.COUNT)));
        if (withAmount) {
            columns.add(new Column("amount_minor", amountWord(), Kind.MONEY));
        }
        ReportOutput.Table table =
                out.table("groups", recordsTitle() + " by " + word.toLowerCase(Locale.ENGLISH), columns);
        long total = 0;
        long count = 0;
        long counted = 0;
        for (Map.Entry<String, long[]> e : sums.entrySet()) {
            out.checkpoint();
            long[] s = e.getValue();
            if (withAmount) {
                // A group whose every record is of a shop whose amounts the caller may not see is blank, never 0.
                table.row(titles.get(e.getKey()), s[1], s[2] > 0 ? (Object) s[0] : null);
            } else {
                table.row(titles.get(e.getKey()), s[1]);
            }
            total += s[0];
            count += s[1];
            counted += s[2];
        }
        if (withAmount) {
            table.total("Total", count, counted > 0 ? (Object) total : null);
        } else {
            table.total("Total", count);
        }
        // ADR-196 decision 4: more than one shop, each its own column, the Total last; only shops whose amounts may be
        // seen.
        if (pivot && seen.size() > 1) {
            List<ShopColumns.Shop> shopColumns = seen.entrySet().stream()
                    .map(x -> new ShopColumns.Shop(x.getKey(), x.getValue()))
                    .toList();
            ShopColumns byShop = new ShopColumns(
                    shopColumns,
                    List.of(new Column("group", word, Kind.TEXT)),
                    amountWord(),
                    Kind.MONEY,
                    ShopColumns.HELD_ROWS);
            perShop.forEach((key, amounts) -> amounts.forEach(
                    (shop, amount) -> byShop.add(key, Collections.singletonList(titles.get(key)), shop, amount)));
            byShop.write(out, "by_shop", recordsTitle() + " by shop", "Total");
        }
        if (shown != null && withAmount && shown.size() < shops.size()) {
            out.note("The amounts cover only the shops whose " + amountWord().toLowerCase(Locale.ENGLISH)
                    + " amounts you may see; the other shops' are blank.");
        }
    }

    /** Every live record under the screen's filters, newest entered first, a page at a time. */
    private void each(Prepared run, ReportOutput out, Consumer<R> each) {
        Map<String, Object> p = run.params();
        LocalDate from =
                p.get(ScreenExports.FROM) == null ? null : LocalDate.parse(String.valueOf(p.get(ScreenExports.FROM)));
        LocalDate to =
                p.get(ScreenExports.TO) == null ? null : LocalDate.parse(String.valueOf(p.get(ScreenExports.TO)));
        UUID person = p.get(PERSON) == null ? null : UUID.fromString(String.valueOf(p.get(PERSON)));
        Instant after = null;
        UUID afterId = null;
        while (true) {
            out.checkpoint();
            List<R> page = page(run, branches(run), from, to, after, afterId);
            for (R row : page) {
                if (!voided(row) && (person == null || person.equals(rec(row).personId()))) {
                    each.accept(row);
                }
            }
            if (page.size() < PAGE) {
                return;
            }
            after = createdAt(page.getLast());
            afterId = rec(page.getLast()).id();
        }
    }

    private static String key(String level, Rec x) {
        return switch (level) {
            case "branch" -> String.valueOf(x.branchId());
            case "person" -> String.valueOf(x.personId());
            case "year" -> String.valueOf(x.day().getYear());
            case "month" -> x.day().toString().substring(0, 7);
            default -> x.day().toString();
        };
    }

    private static String title(String level, Rec x, Map<UUID, String> shops) {
        return switch (level) {
            case "branch" -> shops.getOrDefault(x.branchId(), "Closed shop");
            case "person" -> x.personName() == null ? "" : x.personName();
            default -> ScreenExports.periodKey(level, key(level, x));
        };
    }

    static void putId(Map<String, Object> normal, Map<String, Object> params, String name) {
        Object v = params.get(name);
        if (v == null || String.valueOf(v).isBlank()) {
            return;
        }
        try {
            normal.put(name, UUID.fromString(String.valueOf(v).trim()).toString());
        } catch (IllegalArgumentException e) {
            throw ReportParams.invalid(name, "Give an id.");
        }
    }

    @SuppressWarnings("unchecked")
    static List<UUID> branches(Prepared run) {
        Object b = run.scope().get("branches");
        return b == null
                ? null
                : ((List<Object>) b)
                        .stream().map(x -> UUID.fromString(String.valueOf(x))).toList();
    }

    @SuppressWarnings("unchecked")
    static Map<UUID, String> shops(Prepared run) {
        Map<UUID, String> out = new LinkedHashMap<>();
        ((Map<String, Object>) run.scope().get("shops"))
                .forEach((id, name) -> out.put(UUID.fromString(id), String.valueOf(name)));
        return out;
    }

    @SuppressWarnings("unchecked")
    static Set<UUID> sensitive(Prepared run) {
        Set<UUID> out = new HashSet<>();
        Object s = run.scope().get("sensitive_in");
        if (s != null) {
            ((List<Object>) s).forEach(id -> out.add(UUID.fromString(String.valueOf(id))));
        }
        return out;
    }
}
