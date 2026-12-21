package com.rincoltech.bms.lending.members.internal;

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
import com.rincoltech.bms.lending.members.internal.MemberApi.MemberListItem;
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
 * Export on Members (issue #1243 slice 3, ADR-196): every member the list on screen would page through, under the shop,
 * status and search on screen, in the list's own order, read a page at a time, with the phone and national ID masked as the
 * list shows them; then, with more than one shop, the members by status with each shop in its own column and a Total last.
 * The branches the caller may read members in are frozen at the request and checked again at download. A search is run
 * once, at the request, under the caller's own access: the members it found are frozen in order, and the search text is
 * stored masked (a phone or a national ID never reaches the audit log, the run, or the file).
 */
@Component
class MembersExport implements ScreenExport {

    static final String KEY = "lending.export.members";
    static final String READ = "lending.members.read";
    static final String STATUS = "status";
    static final String SEARCH = "q";
    /** The statuses of the list's filter, in its order. */
    static final List<String> STATUSES = List.of("active", "inactive", "exited");

    static final int PAGE = 500;

    /** The most records one search may freeze (bms.exports.search-matches); a wider search is refused. */
    private final int matchesHeld;

    private final MemberRepository repo;
    private final Branches branches;
    private final CurrentTenant tenant;
    private final BusinessClock clock;
    private final int page;

    MembersExport(
            MemberRepository repo,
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
        return "Members";
    }

    @Override
    public String screenPath() {
        return "/staff/lending/members";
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
        Object q = params.get(SEARCH);
        String text = null;
        if (q != null && !String.valueOf(q).isBlank()) {
            text = String.valueOf(q).strip();
            text = text.length() > 100 ? text.substring(0, 100) : text;
            // Never the raw text: a search by phone or national ID is stored with all but its last four masked.
            normal.put(SEARCH, Masking.search(text));
        }
        List<String> names = shops.values().stream().map(String::valueOf).toList();
        ScreenExports.stamp(normal, ScreenExports.shopWords(names, asked.isEmpty()), null, today);
        Map<String, Object> scope = new LinkedHashMap<>();
        scope.put(
                "branches",
                filter == null ? null : filter.stream().map(UUID::toString).toList());
        scope.put("shops", shops);
        scope.put("closed", closed);
        if (text != null) {
            scope.put(
                    "matches",
                    matches(filter, status == null ? List.of() : List.of(status), Search.parse(text)).stream()
                            .map(UUID::toString)
                            .toList());
        }
        return new Prepared(normal, scope, today);
    }

    /** Two searches that mask alike (two phones ending the same) are still two files. */
    @Override
    public Map<String, Object> dedupeScope(Prepared run) {
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("matches", run.scope().get("matches"));
        return out;
    }

    /** The members a search finds, in the list's order, as the caller would page through them now. */
    private List<UUID> matches(List<UUID> filter, List<String> statuses, Search.Query search) {
        List<UUID> found = new ArrayList<>();
        Search.After after = new Search.After(0, null);
        while (true) {
            List<Search.Ranked<MemberListItem>> rows = repo.page(filter, statuses, search, after, page);
            for (Search.Ranked<MemberListItem> ranked : rows) {
                found.add(ranked.row().id());
            }
            if (found.size() > matchesHeld) {
                throw new ApiException(
                        HttpStatus.UNPROCESSABLE_ENTITY,
                        "search_too_wide",
                        "The search finds too many members",
                        "Narrow the search, the status or the shop and try again.");
            }
            if (rows.size() < page) {
                return found;
            }
            Search.Ranked<MemberListItem> last = rows.getLast();
            after = new Search.After(last.rank(), last.row().memberNo());
        }
    }

    @Override
    public String describeScope(Prepared run) {
        return String.valueOf(run.params().get(ScreenExports.SHOP));
    }

    @Override
    public boolean stillAllowed(Prepared run) {
        List<UUID> frozen = branches(run);
        List<UUID> now = CurrentPrincipal.require().branchFilter(READ, frozen);
        return frozen == null ? now == null : now.containsAll(frozen);
    }

    @Override
    public void query(Prepared run, ReportOutput out) {
        Map<UUID, String> shops = shops(run);
        List<UUID> filter = branches(run);
        String status = (String) run.params().get(STATUS);
        List<String> statuses = status == null ? List.of() : List.of(status);
        // A search was run at the request; here the frozen members are read without it and kept in the order it found
        // them.
        List<UUID> matches = matches(run);
        Set<UUID> wanted = matches == null ? Set.of() : new HashSet<>(matches);
        Map<UUID, MemberListItem> found = new HashMap<>();

        ReportOutput.Table table = out.table(
                "members",
                "Members",
                List.of(
                        new Column("member_no", "Member number", Kind.TEXT),
                        new Column("name", "Name", Kind.TEXT),
                        new Column("shop", "Shop", Kind.TEXT),
                        new Column("phone", "Phone", Kind.TEXT),
                        new Column("national_id", "National ID", Kind.TEXT),
                        new Column("kyc", "Identity check", Kind.TEXT),
                        new Column("status", "Status", Kind.TEXT),
                        new Column("blacklisted", "Blacklisted", Kind.TEXT)));
        Map<String, Map<UUID, Long>> byStatus = new LinkedHashMap<>();
        Set<UUID> withFigures = new HashSet<>();
        long[] count = {0};
        java.util.function.Consumer<MemberListItem> emit = m -> {
            table.row(
                    m.memberNo(),
                    m.fullName(),
                    shops.getOrDefault(m.branchId(), "Closed shop"),
                    m.phoneE164Masked(),
                    m.nationalIdMasked(),
                    words(m.kycStatus()),
                    words(m.status()),
                    m.isBlacklisted() ? "Yes" : "");
            count[0]++;
            byStatus.computeIfAbsent(m.status(), k -> new LinkedHashMap<>()).merge(m.branchId(), 1L, Long::sum);
            withFigures.add(m.branchId());
        };
        Search.After after = new Search.After(0, null);
        // A frozen search reads only the rows it found, by id, not the whole register (issue #1310).
        while (matches == null || !wanted.isEmpty() && found.size() < wanted.size()) {
            out.checkpoint();
            List<Search.Ranked<MemberListItem>> rows = repo.page(filter, statuses, null, after, page, matches);
            for (Search.Ranked<MemberListItem> ranked : rows) {
                if (matches == null) {
                    emit.accept(ranked.row());
                } else if (wanted.contains(ranked.row().id())) {
                    found.put(ranked.row().id(), ranked.row());
                }
            }
            if (rows.size() < page) {
                break;
            }
            Search.Ranked<MemberListItem> last = rows.getLast();
            after = new Search.After(last.rank(), last.row().memberNo());
        }
        if (matches != null) {
            for (UUID id : matches) {
                MemberListItem m = found.get(id);
                if (m != null) {
                    emit.accept(m);
                }
            }
        }
        table.total("Total", ScreenExports.counted(count[0], "member", "members"), null, null, null, null, null, null);

        // ADR-196 decision 4: more than one shop, the members by status with each shop in its own column.
        List<?> closed = (List<?>) run.scope().get("closed");
        List<ShopColumns.Shop> columns = shops.entrySet().stream()
                .filter(e ->
                        closed == null || !closed.contains(e.getKey().toString()) || withFigures.contains(e.getKey()))
                .map(e -> new ShopColumns.Shop(e.getKey(), e.getValue()))
                .toList();
        if (columns.size() > 1) {
            ShopColumns byShop = new ShopColumns(
                    columns,
                    List.of(new Column("status", "Status", Kind.TEXT)),
                    "Members",
                    Kind.COUNT,
                    ShopColumns.HELD_ROWS);
            byStatus.forEach((s, counts) -> {
                byShop.add(
                        s,
                        Collections.singletonList(words(s)),
                        columns.getFirst().id(),
                        null);
                counts.forEach((shop, n) -> byShop.add(s, Collections.singletonList(words(s)), shop, n));
            });
            byShop.write(out, "by_shop", "Members by status and shop", "Total");
        }
        out.note("Phone numbers and national IDs are masked, as the list shows them.");
    }

    /** A status in words: {@code pending_verification} is "Pending verification". */
    static String words(String code) {
        if (code == null || code.isBlank()) {
            return "";
        }
        String w = code.replace('_', ' ').toLowerCase(Locale.ENGLISH);
        return Character.toUpperCase(w.charAt(0)) + w.substring(1);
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
    static List<UUID> matches(Prepared run) {
        Object m = run.scope().get("matches");
        return m == null
                ? null
                : ((List<Object>) m)
                        .stream().map(x -> UUID.fromString(String.valueOf(x))).toList();
    }

    @SuppressWarnings("unchecked")
    static Map<UUID, String> shops(Prepared run) {
        Map<UUID, String> out = new LinkedHashMap<>();
        Object s = run.scope().get("shops");
        if (s != null) {
            ((Map<String, Object>) s).forEach((id, name) -> out.put(UUID.fromString(id), String.valueOf(name)));
        }
        return out;
    }
}
