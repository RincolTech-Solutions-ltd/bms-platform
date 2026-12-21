package com.rincoltech.bms.retail.stock.internal;

import com.fasterxml.jackson.annotation.JsonInclude;
import com.rincoltech.bms.core.audit.AuditLog;
import com.rincoltech.bms.core.tenancy.Branches;
import com.rincoltech.bms.core.tenancy.CurrentTenant;
import com.rincoltech.bms.kernel.ApiException;
import com.rincoltech.bms.kernel.ApiException.FieldProblem;
import com.rincoltech.bms.kernel.BusinessClock;
import com.rincoltech.bms.kernel.CurrentPrincipal;
import com.rincoltech.bms.retail.stock.LowStockRule;
import com.rincoltech.bms.retail.stock.Quantities;
import com.rincoltech.bms.retail.stock.RetailBranchContext;
import com.rincoltech.bms.retail.stock.RetailCapabilities;
import io.swagger.v3.oas.annotations.media.Schema;
import jakarta.validation.Valid;
import jakarta.validation.constraints.Digits;
import jakarta.validation.constraints.NotEmpty;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Positive;
import jakarta.validation.constraints.Size;
import java.math.BigDecimal;
import java.math.RoundingMode;
import java.sql.Date;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * Issue #1289 (ADR-203): the two lists that keep the low stock badge honest. "Not selling lately" (FR-RET-140) is every active
 * item a branch has held that did not sell there in the selling window, with its stock, so the owner can hide it from the
 * list or retire it; those items never count in the badge. Suggested minimums (FR-RET-141) offer each item that sold in the
 * window about a week of its sales there as its minimum at that branch, at least 1; the owner accepts them all, one at a
 * time, or types his own on the item's page. A minimum the owner typed ({@code set_by_owner}) is never replaced, at the
 * branch or for every branch. Read with {@code retail.stock.read} at the branch; hiding and accepting need what setting the
 * branch's own level needs: {@code retail.catalogue.manage} or {@code retail.stocktake.commit} there.
 */
@Service
class SellingStockService {

    /** The days a suggested minimum covers: about a week of sales. */
    static final int WEEK_DAYS = 7;

    /** The window of the two lists when the owner switched the selling rule of the badge off. */
    static final int DEFAULT_WINDOW_DAYS = 30;

    /** At most this many rows in a list, the most stock first. */
    static final int LIMIT = 500;

    private final JdbcClient jdbc;
    private final RetailCapabilities capabilities;
    private final RetailBranchContext branches;
    private final BusinessClock clock;
    private final CurrentTenant tenant;
    private final AuditLog audit;

    SellingStockService(
            JdbcClient jdbc,
            RetailCapabilities capabilities,
            RetailBranchContext branches,
            BusinessClock clock,
            CurrentTenant tenant,
            AuditLog audit) {
        this.jdbc = jdbc;
        this.capabilities = capabilities;
        this.branches = branches;
        this.clock = clock;
        this.tenant = tenant;
        this.audit = audit;
    }

    @Schema(
            name = "RetailQuietItem",
            description = "An item that did not sell at the branch in the window (issue #1289)")
    @JsonInclude(JsonInclude.Include.NON_NULL)
    record QuietItem(
            UUID productId,
            String code,
            String description,
            String category,
            String unit,

            @Schema(description = "The stock at the branch, in the item's unit", type = "string")
            String qty,

            @Schema(description = "The last day it sold at the branch; absent when it never sold there")
            LocalDate lastSoldOn,

            @Schema(description = "The item's version, for Retire (PATCH the item with active false)")
            int productVersion,

            @Schema(
                    description =
                            "The other shops the caller can see where the item sold in the window; Retire switches the item"
                                    + " off at every shop, so it is offered only when this is empty")
            List<String> sellsAt,

            @Schema(description = "True on the hidden list: the item is hidden here until it sells again")
            boolean hidden) {}

    @Schema(name = "RetailQuietItems", description = "Not selling lately at one branch (issue #1289, FR-RET-140)")
    record QuietList(
            UUID branchId,

            @Schema(description = "The days of the selling window")
            int windowDays,

            @Schema(description = "The first day of the window")
            LocalDate since,

            @Schema(description = "True when the caller may hide an item here")
            boolean canHide,

            @Schema(description = "True when there are more than the items listed (at most " + LIMIT + ")")
            boolean more,

            List<QuietItem> items) {}

    @Schema(name = "RetailMinimumSuggestion", description = "A suggested minimum for an item at a branch (issue #1289)")
    @JsonInclude(JsonInclude.Include.NON_NULL)
    record Suggestion(
            UUID productId,
            String code,
            String description,
            String unit,

            @Schema(description = "Units sold at the branch in the window", type = "string")
            String soldQty,

            @Schema(
                    description = "The minimum that applies now; absent when the business's low stock level applies",
                    type = "string")
            String currentMinQty,

            @Schema(description = "About a week of sales, at least 1", type = "string")
            String suggestedMinQty) {}

    @Schema(
            name = "RetailMinimumSuggestions",
            description = "Suggested minimums at one branch (issue #1289, FR-RET-141)")
    record Suggestions(
            UUID branchId,

            @Schema(description = "The days of sales the suggestions read")
            int windowDays,

            @Schema(description = "True when the caller may accept them here")
            boolean canSet,

            List<Suggestion> items) {}

    /**
     * SQL: true when the minimum that applies at the branch is the owner's own: the branch's own row when it has one, else the
     * row for every branch. {@code mb} and {@code ma} are those two rows, left joined. The one predicate the suggestions and
     * accept share (review of #1300): a suggestion may replace an imported or suggested branch level even under an owner's
     * level for every branch, and never a level the owner typed that applies here.
     */
    static String ownerSetSql(String mb, String ma) {
        return "coalesce(" + mb + ".set_by_owner, " + ma + ".set_by_owner, false)";
    }

    @Schema(name = "HideRetailQuietItemRequest")
    record HideRequest(@NotNull UUID branchId, @NotNull UUID productId) {}

    @Schema(name = "AcceptRetailMinimumLine")
    record AcceptLine(
            @NotNull UUID productId,

            @NotNull @Positive @Digits(integer = 11, fraction = 3) @Schema(type = "string", example = "4")
            BigDecimal minQty) {}

    @Schema(name = "AcceptRetailMinimumsRequest")
    record AcceptRequest(
            @NotNull UUID branchId,
            @NotEmpty @Size(max = LIMIT) List<@Valid AcceptLine> items) {}

    @Schema(name = "AcceptRetailMinimumsResult")
    record AcceptResult(
            @Schema(description = "Minimums saved") int saved,

            @Schema(
                    description =
                            "Left alone: the owner set the item's minimum, or the item is unknown or switched off")
            int skipped) {}

    /** The window the lists read: the badge's selling window, or 30 days when the owner switched that rule off. */
    int windowDays() {
        int days = capabilities.lowStockSellingDays();
        return days > 0 ? days : DEFAULT_WINDOW_DAYS;
    }

    private LocalDate since(int days) {
        return clock.today(tenant.profile().timezone()).minusDays(days - 1L);
    }

    @Transactional(readOnly = true)
    QuietList quiet(UUID branchId, boolean hidden) {
        requireReadable(branchId);
        int days = windowDays();
        LocalDate since = since(days);
        Quiet q = quietOf(branchId, hidden, since, LIMIT, otherShops(branchId));
        return new QuietList(branchId, days, since, mayAt(branchId), q.more(), q.items());
    }

    /** One page of the quiet items: at most {@code limit}, and whether there are more. */
    record Quiet(List<QuietItem> items, boolean more) {}

    /** The shops other than {@code branchId} the caller can see, by name: where an item may still sell. */
    Map<UUID, String> otherShops(UUID branchId) {
        Map<UUID, String> names = new LinkedHashMap<>();
        branches.visible(StockMinimumService.READ).stream()
                .filter(b -> !b.id().equals(branchId))
                .forEach(b -> names.put(b.id(), b.name()));
        return names;
    }

    /** The shop's name as the caller sees it, for the Export's file name; empty when it is out of sight. */
    String shopName(UUID branchId) {
        return branches.visible(StockMinimumService.READ).stream()
                .filter(b -> b.id().equals(branchId))
                .map(Branches.Branch::name)
                .findFirst()
                .orElse("");
    }

    /** True when the caller may read the stock list of {@code branchId}: an active shop that stocks goods, in scope. */
    boolean readable(UUID branchId) {
        return branches.visible(StockMinimumService.READ).stream()
                .filter(Branches.Branch::stocksGoods)
                .anyMatch(b -> b.id().equals(branchId));
    }

    /**
     * Not selling lately at {@code branchId} since {@code since}, the most stock first, at most {@code limit}, with the shops
     * of {@code others} where each still sells. It reads no principal, so the Export's job (issue #1311, ADR-196) lists the
     * same items as the screen from what was frozen at the request.
     */
    @Transactional(readOnly = true)
    Quiet quietOf(UUID branchId, boolean hidden, LocalDate since, int limit, Map<UUID, String> others) {
        // The last completed sale at the branch: a sale is a sale even if part of it came back later, not when all
        // of it did (issue #1301, as the badge reads it). Hidden until it sells there again: a sale recorded after
        // the hide AND dated on or after the hide's business day. A backdated sale (an offline sale synced late, an
        // edit) dated before the hide is not a new sale, so it leaves the hide standing (issue #1301).
        String hiddenRow = "(EXISTS (SELECT 1 FROM retail_stock_quiet_hides h WHERE h.tenant_id = p.tenant_id"
                + " AND h.branch_id = :branch AND h.product_id = p.id"
                + " AND NOT EXISTS (SELECT 1 FROM retail_sales hs JOIN retail_sale_lines hl ON hl.tenant_id = hs.tenant_id"
                + " AND hl.sale_id = hs.id WHERE hs.tenant_id = p.tenant_id AND hs.branch_id = :branch"
                + " AND hl.product_id = p.id AND hs.status = 'completed' AND hl.created_at > h.hidden_at"
                + " AND hs.sale_date >= CAST(h.hidden_at AT TIME ZONE :zone AS date) AND " + LowStockRule.keptSql("hl")
                + ")))";
        // The branch's returns are summed once and joined (issue #1340): the scan reads every completed sale line the
        // branch ever made, so a returns probe per line cost one index lookup per line.
        List<QuietItem> rows = jdbc.sql("WITH back AS (" + LowStockRule.returnedAtSql(":branch") + "),"
                        + " last AS (SELECT l.product_id, max(s.sale_date) AS sold_on"
                        + "  FROM retail_sales s JOIN retail_sale_lines l ON l.tenant_id = s.tenant_id AND l.sale_id = s.id"
                        + "  LEFT JOIN back ON back.sale_line_id = l.id"
                        + " WHERE s.branch_id = :branch AND s.status = 'completed' AND l.qty > coalesce(back.qty, 0)"
                        + " GROUP BY l.product_id)"
                        + " SELECT p.id, p.code, p.description, c.name AS category, u.name AS unit,"
                        + " coalesce(b.qty, 0) AS qty, last.sold_on, p.version"
                        + "  FROM retail_products p"
                        + "  LEFT JOIN last ON last.product_id = p.id"
                        + "  LEFT JOIN retail_stock_balances b ON b.tenant_id = p.tenant_id AND b.product_id = p.id"
                        + "       AND b.branch_id = :branch"
                        + "  LEFT JOIN retail_categories c ON c.tenant_id = p.tenant_id AND c.id = p.category_id"
                        + "  LEFT JOIN retail_units u ON u.tenant_id = p.tenant_id AND u.id = p.unit_id"
                        // Added on a business day before the window: it has had the whole window to sell.
                        + " WHERE p.active AND CAST(p.created_at AT TIME ZONE :zone AS date) < :since"
                        + "   AND (last.sold_on IS NULL OR last.sold_on < :since)"
                        + "   AND " + LowStockRule.heldSql("p.tenant_id", "p.id", ":branch")
                        + "   AND " + (hidden ? "" : "NOT ") + hiddenRow
                        + " ORDER BY coalesce(b.qty, 0) DESC, lower(p.description), p.id LIMIT :limit")
                .param("branch", branchId)
                .param("since", Date.valueOf(since))
                .param("zone", tenant.profile().timezone().getId())
                .param("limit", limit + 1)
                .query((rs, n) -> new QuietItem(
                        rs.getObject("id", UUID.class),
                        rs.getString("code"),
                        rs.getString("description"),
                        rs.getString("category"),
                        rs.getString("unit"),
                        Quantities.format(rs.getBigDecimal("qty")),
                        rs.getObject("sold_on", LocalDate.class),
                        rs.getInt("version"),
                        List.of(),
                        hidden))
                .list();
        boolean more = rows.size() > limit;
        List<QuietItem> page = more ? rows.subList(0, limit) : rows;
        Map<UUID, List<String>> elsewhere = sellsElsewhere(others, since, page);
        List<QuietItem> items = page.stream()
                .map(i -> new QuietItem(
                        i.productId(),
                        i.code(),
                        i.description(),
                        i.category(),
                        i.unit(),
                        i.qty(),
                        i.lastSoldOn(),
                        i.productVersion(),
                        elsewhere.getOrDefault(i.productId(), List.of()),
                        hidden))
                .toList();
        return new Quiet(items, more);
    }

    /**
     * The other shops the caller can see where each item sold in the window, by name (review of #1300): Retire switches an
     * item off at every shop, so the list says where it still sells instead of offering it.
     */
    private Map<UUID, List<String>> sellsElsewhere(Map<UUID, String> names, LocalDate since, List<QuietItem> items) {
        Map<UUID, List<String>> out = new LinkedHashMap<>();
        if (names.isEmpty() || items.isEmpty()) {
            return out;
        }
        jdbc.sql("SELECT DISTINCT l.product_id, s.branch_id"
                        + "  FROM retail_sales s JOIN retail_sale_lines l ON l.tenant_id = s.tenant_id AND l.sale_id = s.id"
                        + " WHERE s.branch_id IN (:others) AND s.status = 'completed' AND s.sale_date >= :since"
                        + "   AND l.product_id IN (:items) AND " + LowStockRule.keptSql("l"))
                .param("others", List.copyOf(names.keySet()))
                .param("since", Date.valueOf(since))
                .param("items", items.stream().map(QuietItem::productId).toList())
                .query((rs, n) -> {
                    out.computeIfAbsent(rs.getObject("product_id", UUID.class), k -> new ArrayList<>())
                            .add(names.get(rs.getObject("branch_id", UUID.class)));
                    return null;
                })
                .list();
        out.values().forEach(l -> l.sort(String.CASE_INSENSITIVE_ORDER));
        return out;
    }

    @Transactional
    void hide(HideRequest r) {
        requireReadable(r.branchId());
        requireSetter(r.branchId());
        int found = jdbc.sql("SELECT count(*) FROM retail_products WHERE id = ?")
                .param(r.productId())
                .query(Integer.class)
                .single();
        if (found == 0) {
            throw ApiException.notFound();
        }
        jdbc.sql("""
                        INSERT INTO retail_stock_quiet_hides (tenant_id, branch_id, product_id, hidden_at, hidden_by)
                        VALUES (current_setting('app.tenant_id')::uuid, ?, ?, clock_timestamp(), ?)
                        ON CONFLICT (tenant_id, branch_id, product_id)
                        DO UPDATE SET hidden_at = EXCLUDED.hidden_at, hidden_by = EXCLUDED.hidden_by
                        """)
                .params(r.branchId(), r.productId(), CurrentPrincipal.require().userId())
                .update();
        audit.record(new AuditLog.Entry(
                "retail.quiet_item.hidden", "retail.product", r.productId(), r.branchId(), Map.of(), Map.of()));
    }

    @Transactional
    void unhide(HideRequest r) {
        requireReadable(r.branchId());
        requireSetter(r.branchId());
        int removed = jdbc.sql("DELETE FROM retail_stock_quiet_hides WHERE branch_id = ? AND product_id = ?")
                .params(r.branchId(), r.productId())
                .update();
        if (removed == 0) {
            throw ApiException.notFound();
        }
        audit.record(new AuditLog.Entry(
                "retail.quiet_item.shown", "retail.product", r.productId(), r.branchId(), Map.of(), Map.of()));
    }

    /**
     * The suggested minimum of an item that sold {@code sold} in {@code days}: about {@value #WEEK_DAYS} days of those sales,
     * rounded up to a whole number, and at least 1.
     */
    static BigDecimal suggested(BigDecimal sold, int days) {
        BigDecimal week = sold.max(BigDecimal.ZERO)
                .multiply(BigDecimal.valueOf(WEEK_DAYS))
                .divide(BigDecimal.valueOf(days), 0, RoundingMode.CEILING);
        return week.max(BigDecimal.ONE);
    }

    @Transactional(readOnly = true)
    Suggestions suggestions(UUID branchId) {
        requireReadable(branchId);
        int days = windowDays();
        List<Suggestion> items = new ArrayList<>();
        // Net of what came back on returns that stand, so a sale undone by a return does not raise the minimum.
        jdbc.sql("WITH sold AS (SELECT l.product_id, sum(l.qty - coalesce((SELECT sum(rl.qty)"
                        + "  FROM retail_sale_return_lines rl JOIN retail_sale_returns r ON r.tenant_id = rl.tenant_id"
                        + "       AND r.id = rl.return_id WHERE rl.tenant_id = l.tenant_id AND rl.sale_line_id = l.id"
                        + "       AND r.status = 'completed'), 0)) AS qty"
                        + "  FROM retail_sales s JOIN retail_sale_lines l ON l.tenant_id = s.tenant_id AND l.sale_id = s.id"
                        + " WHERE s.branch_id = :branch AND s.status = 'completed' AND s.sale_date >= :since"
                        + " GROUP BY l.product_id)"
                        + " SELECT p.id, p.code, p.description, u.name AS unit, sold.qty AS sold,"
                        + " coalesce(mb.min_qty, ma.min_qty) AS current_min"
                        + "  FROM sold JOIN retail_products p ON p.id = sold.product_id"
                        + "  LEFT JOIN retail_units u ON u.tenant_id = p.tenant_id AND u.id = p.unit_id"
                        + "  LEFT JOIN retail_stock_minimums mb ON mb.tenant_id = p.tenant_id AND mb.product_id = p.id"
                        + "       AND mb.branch_id = :branch"
                        + "  LEFT JOIN retail_stock_minimums ma ON ma.tenant_id = p.tenant_id AND ma.product_id = p.id"
                        + "       AND ma.branch_id IS NULL"
                        + " WHERE p.active AND sold.qty > 0"
                        // The minimum the owner typed is left alone: the branch's own, else the one for every branch.
                        + "   AND NOT " + ownerSetSql("mb", "ma")
                        + " ORDER BY sold.qty DESC, lower(p.description), p.id LIMIT :limit")
                .param("branch", branchId)
                .param("since", Date.valueOf(since(days)))
                .param("limit", LIMIT)
                .query((rs, n) -> {
                    BigDecimal sold = rs.getBigDecimal("sold");
                    BigDecimal current = rs.getBigDecimal("current_min");
                    BigDecimal suggested = suggested(sold, days);
                    if (current == null || current.compareTo(suggested) != 0) {
                        items.add(new Suggestion(
                                rs.getObject("id", UUID.class),
                                rs.getString("code"),
                                rs.getString("description"),
                                rs.getString("unit"),
                                Quantities.format(sold),
                                current == null ? null : Quantities.format(current),
                                Quantities.format(suggested)));
                    }
                    return null;
                })
                .list();
        return new Suggestions(branchId, days, mayAt(branchId), items);
    }

    /**
     * Saves the accepted minimums as the branch's own levels, marked as suggestions ({@code set_by_owner} false). An item whose
     * minimum the owner typed, at this branch or for every branch, is skipped, as is an unknown or switched off item; the
     * check is made on the row as it is now, under its lock, so a level the owner saves meanwhile is never overwritten.
     */
    @Transactional
    AcceptResult accept(AcceptRequest r) {
        requireReadable(r.branchId());
        requireSetter(r.branchId());
        for (AcceptLine line : r.items()) {
            if (!Quantities.exact(line.minQty()) || line.minQty().compareTo(Quantities.MAX_QTY) > 0) {
                throw ApiException.validation(List.of(
                        new FieldProblem("min_qty", "invalid", "Use a quantity above 0 with at most three places.")));
            }
        }
        UUID by = CurrentPrincipal.require().userId();
        int saved = 0;
        int skipped = 0;
        for (AcceptLine line : r.items()) {
            boolean active = jdbc.sql("SELECT active FROM retail_products WHERE id = ?")
                    .param(line.productId())
                    .query(Boolean.class)
                    .optional()
                    .orElse(false);
            // The rows are locked first, so a level the owner saves meanwhile waits and is then kept.
            jdbc.sql("SELECT 1 FROM retail_stock_minimums WHERE product_id = ? AND (branch_id = ? OR branch_id IS NULL)"
                            + " FOR UPDATE")
                    .params(line.productId(), r.branchId())
                    .query(Integer.class)
                    .list();
            Boolean owner = jdbc.sql(
                            "SELECT " + ownerSetSql("mb", "ma") + " FROM (SELECT 1) one"
                                    + " LEFT JOIN retail_stock_minimums mb ON mb.product_id = :product AND mb.branch_id = :branch"
                                    + " LEFT JOIN retail_stock_minimums ma ON ma.product_id = :product AND ma.branch_id IS NULL")
                    .param("product", line.productId())
                    .param("branch", r.branchId())
                    .query(Boolean.class)
                    .single();
            if (!active || Boolean.TRUE.equals(owner)) {
                skipped++;
                continue;
            }
            BigDecimal before = jdbc.sql(
                            "SELECT min_qty FROM retail_stock_minimums WHERE product_id = ? AND branch_id = ?")
                    .params(line.productId(), r.branchId())
                    .query(BigDecimal.class)
                    .optional()
                    .orElse(null);
            // The insert stands only while no owner's row has appeared since the check: a row the owner wrote meanwhile
            // conflicts and its set_by_owner keeps it.
            int written = jdbc.sql("""
                            INSERT INTO retail_stock_minimums (id, tenant_id, product_id, branch_id, min_qty, updated_by,
                                                               set_by_owner)
                            VALUES (?, current_setting('app.tenant_id')::uuid, ?, ?, ?, ?, false)
                            ON CONFLICT (tenant_id, product_id, branch_id)
                            DO UPDATE SET min_qty = EXCLUDED.min_qty, updated_at = now(), updated_by = EXCLUDED.updated_by
                             WHERE NOT retail_stock_minimums.set_by_owner
                            """)
                    .params(UUID.randomUUID(), line.productId(), r.branchId(), line.minQty(), by)
                    .update();
            if (written == 0) {
                skipped++;
                continue;
            }
            saved++;
            Map<String, Object> was = new LinkedHashMap<>();
            if (before != null) {
                was.put("min_qty", Quantities.format(before));
            }
            Map<String, Object> now = new LinkedHashMap<>();
            now.put("min_qty", Quantities.format(line.minQty()));
            now.put("scope", "branch");
            now.put("source", "suggestion");
            audit.record(new AuditLog.Entry(
                    "retail.stock_minimum.changed", "retail.product", line.productId(), r.branchId(), was, now));
        }
        return new AcceptResult(saved, skipped);
    }

    private void requireReadable(UUID branchId) {
        if (!readable(branchId)) {
            throw ApiException.validation(
                    List.of(new FieldProblem("branch_id", "unknown_branch", "No such active branch in your scope.")));
        }
    }

    private boolean mayAt(UUID branchId) {
        return StockMinimumService.mayAt(CurrentPrincipal.require(), branchId);
    }

    private void requireSetter(UUID branchId) {
        if (!mayAt(branchId)) {
            throw new ApiException(
                    HttpStatus.FORBIDDEN,
                    "permission_denied",
                    "Permission denied",
                    "Only an administrator, or someone who counts the stock at this branch, can change its low stock list.");
        }
    }
}
