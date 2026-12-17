package com.rincoltech.bms.retail.purchasing.internal;

import com.rincoltech.bms.core.audit.AuditLog;
import com.rincoltech.bms.core.operations.Idempotency;
import com.rincoltech.bms.core.operations.Idempotency.Outcome;
import com.rincoltech.bms.core.tenancy.Branches;
import com.rincoltech.bms.core.tenancy.CurrentTenant;
import com.rincoltech.bms.kernel.ApiException;
import com.rincoltech.bms.kernel.ApiException.FieldProblem;
import com.rincoltech.bms.kernel.BusinessClock;
import com.rincoltech.bms.retail.purchasing.internal.OrdersApi.Order;
import com.rincoltech.bms.retail.purchasing.internal.OrdersApi.OrderLineRequest;
import com.rincoltech.bms.retail.purchasing.internal.OrdersApi.OrderRequest;
import com.rincoltech.bms.retail.purchasing.internal.ReorderApi.BuildLine;
import com.rincoltech.bms.retail.purchasing.internal.ReorderApi.BuildRequest;
import com.rincoltech.bms.retail.purchasing.internal.ReorderApi.Built;
import com.rincoltech.bms.retail.purchasing.internal.ReorderApi.LeadDays;
import com.rincoltech.bms.retail.purchasing.internal.ReorderApi.LeadDaysList;
import com.rincoltech.bms.retail.purchasing.internal.ReorderApi.LeadDaysRequest;
import com.rincoltech.bms.retail.purchasing.internal.ReorderApi.Line;
import com.rincoltech.bms.retail.purchasing.internal.ReorderApi.Reorder;
import com.rincoltech.bms.retail.purchasing.internal.ReorderApi.SupplierGroup;
import com.rincoltech.bms.retail.purchasing.internal.ReorderRepository.Pack;
import com.rincoltech.bms.retail.purchasing.internal.ReorderRepository.Product;
import com.rincoltech.bms.retail.purchasing.internal.ReorderRepository.SupplierRow;
import com.rincoltech.bms.retail.reports.SalesPace;
import com.rincoltech.bms.retail.reports.SalesPace.ItemPace;
import com.rincoltech.bms.retail.stock.Quantities;
import com.rincoltech.bms.retail.stock.RetailBranchContext;
import com.rincoltech.bms.retail.stock.RetailCapabilities;
import java.math.BigDecimal;
import java.math.RoundingMode;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.UUID;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * The reorder brain (issue #1150, ADR-177): which items run out before the next delivery, how many to order, and one tap that
 * makes a draft purchase order per supplier and shop. The pace is {@link SalesPace}, the run-out calculation of the evening
 * report (#1144); the rules are {@link ReorderMath}. An order made here is an ordinary draft ({@link OrdersService}): it is
 * checked, numbered and audited as one raised by hand, and sending it keeps its approval rule.
 */
@Service
class ReorderService {

    static final String PATH = "/api/v1/retail/reorder";
    /** Rows read from each pace window; a business past it is told the list may be short. */
    static final int PACE_LIMIT = 2_000;
    /** How far back an item out of stock must have sold to stay listed as out now: a year, so a dead line drops off. */
    static final int OUT_SINCE_DAYS = 365;
    /** Suppliers the Delivery days list shows; a business has tens. */
    static final int SUPPLIER_LIMIT = 500;

    static final String NOTE = "Made from Running out";

    private final SalesPace pace;
    private final ReorderRepository repo;
    private final RetailBranchContext branches;
    private final RetailCapabilities capabilities;
    private final CurrentTenant tenant;
    private final BusinessClock clock;
    private final OrdersService orders;
    private final Idempotency idempotency;
    private final AuditLog audit;

    ReorderService(
            SalesPace pace,
            ReorderRepository repo,
            RetailBranchContext branches,
            RetailCapabilities capabilities,
            CurrentTenant tenant,
            BusinessClock clock,
            OrdersService orders,
            Idempotency idempotency,
            AuditLog audit) {
        this.pace = pace;
        this.repo = repo;
        this.branches = branches;
        this.capabilities = capabilities;
        this.tenant = tenant;
        this.clock = clock;
        this.orders = orders;
        this.idempotency = idempotency;
        this.audit = audit;
    }

    @Transactional(readOnly = true)
    Reorder plan(UUID branchId) {
        capabilities.require(RetailCapabilities.PURCHASING);
        LocalDate today = clock.today(tenant.profile().timezone());
        Map<UUID, String> shops = new LinkedHashMap<>();
        for (Branches.Branch b : branches.visible(OrdersService.PERMISSION)) {
            if (b.stocksGoods() && (branchId == null || b.id().equals(branchId))) {
                shops.put(b.id(), b.name());
            }
        }
        if (shops.isEmpty()) {
            return reorder(today, false, List.of());
        }
        List<UUID> ids = List.copyOf(shops.keySet());
        List<ItemPace> longer = pace.pace(ids, today, ReorderMath.LONG_DAYS, null, PACE_LIMIT);
        List<ItemPace> recent = pace.pace(ids, today, ReorderMath.RECENT_DAYS, null, PACE_LIMIT);
        Map<String, BigDecimal> recentSold = new HashMap<>();
        recent.forEach(p -> recentSold.put(ReorderRepository.key(p.branchId(), p.productId()), p.sold()));
        // Items out for the whole window sold nothing in it, so the pace query misses them: they stay listed as out
        // now.
        List<ItemPace> items = new ArrayList<>(longer);
        Set<String> paced = new HashSet<>();
        longer.forEach(p -> paced.add(ReorderRepository.key(p.branchId(), p.productId())));
        List<ItemPace> out = repo.outOfStock(ids, today.minusDays(OUT_SINCE_DAYS), PACE_LIMIT);
        out.stream()
                .filter(p -> !paced.contains(ReorderRepository.key(p.branchId(), p.productId())))
                .forEach(items::add);
        Set<UUID> productIds = new LinkedHashSet<>();
        items.forEach(p -> productIds.add(p.productId()));

        ReorderRepository.LastSuppliers last = repo.lastSuppliers(productIds);
        Set<UUID> named = new LinkedHashSet<>(last.byShop().values());
        named.addAll(last.byItem().values());
        Map<UUID, SupplierRow> suppliers = repo.suppliers(named);
        Map<String, BigDecimal> onOrder = repo.onOrder(productIds);
        Map<UUID, Pack> packs =
                capabilities.enabled(RetailCapabilities.UNITS) ? repo.buyingPacks(productIds) : Map.of();
        Map<UUID, Product> products = repo.products(productIds);

        Map<UUID, List<Line>> bySupplier = new LinkedHashMap<>();
        Map<UUID, SupplierRow> groupOf = new HashMap<>();
        UUID none = new UUID(0L, 0L);
        for (ItemPace p : items) {
            String key = ReorderRepository.key(p.branchId(), p.productId());
            // A supplier no longer in use keeps its own group, marked inactive, so its items are not taken as never
            // bought.
            UUID lastId = last.of(p.branchId(), p.productId());
            SupplierRow s = lastId == null ? null : suppliers.get(lastId);
            int lead = ReorderMath.leadDays(s == null ? null : s.leadDays());
            BigDecimal blended = ReorderMath.blendedSold(recentSold.get(key), p.sold());
            BigDecimal due = onOrder.getOrDefault(key, BigDecimal.ZERO);
            if (!ReorderMath.runsOut(p.qty(), due, blended, lead)) {
                continue;
            }
            Pack pack = packs.get(p.productId());
            BigDecimal factor = pack == null ? BigDecimal.ONE : pack.factor();
            BigDecimal qty = ReorderMath.suggest(p.qty(), due, blended, lead, factor);
            Product product = products.get(p.productId());
            long cost = product == null ? 0 : Quantities.packPrice(product.costMinor(), factor);
            int days = ReorderMath.daysLeft(p.qty(), blended);
            // A supplier no longer in use has nothing to order (ADR-177 decision 4): no suggestion and no cost.
            boolean orderable = s == null || s.active();
            BigDecimal perWeek = blended.multiply(BigDecimal.valueOf(7))
                    .divide(BigDecimal.valueOf(ReorderMath.BLEND_DAYS), Quantities.SCALE, RoundingMode.HALF_UP);
            Line line = new Line(
                    p.branchId(),
                    shops.get(p.branchId()),
                    p.productId(),
                    p.code(),
                    p.description(),
                    p.unit(),
                    Quantities.format(p.qty().max(BigDecimal.ZERO)),
                    Quantities.format(due.setScale(Quantities.SCALE, RoundingMode.HALF_UP)),
                    Quantities.format(perWeek),
                    days,
                    today.plusDays(days),
                    pack == null ? null : pack.unitId(),
                    pack == null ? p.unit() : pack.unit(),
                    Quantities.format(factor.setScale(Quantities.SCALE, RoundingMode.HALF_UP)),
                    orderable ? Quantities.format(qty.setScale(Quantities.SCALE, RoundingMode.HALF_UP)) : null,
                    orderable
                            ? Quantities.format(qty.multiply(factor).setScale(Quantities.SCALE, RoundingMode.HALF_UP))
                            : null,
                    orderable ? cost : null,
                    orderable ? Quantities.value(qty, cost) : null);
            UUID group = s == null ? none : s.id();
            bySupplier.computeIfAbsent(group, k -> new ArrayList<>()).add(line);
            groupOf.put(group, s);
        }
        Comparator<Line> urgent = Comparator.comparingInt(Line::daysLeft)
                .thenComparing(Line::code, Comparator.nullsLast(Comparator.naturalOrder()))
                .thenComparing(l -> l.branchName() == null ? "" : l.branchName());
        List<SupplierGroup> groups = new ArrayList<>();
        bySupplier.forEach((id, lines) -> {
            lines.sort(urgent);
            SupplierRow s = groupOf.get(id);
            Long total = s != null && !s.active() ? null : 0L;
            for (Line l : lines) {
                if (total != null) {
                    total = Math.addExact(total, l.lineTotalMinor());
                }
            }
            groups.add(new SupplierGroup(
                    s == null ? null : s.id(),
                    s == null ? null : s.name(),
                    s == null ? null : s.contact(),
                    s == null ? null : s.active(),
                    s == null ? null : s.leadDays(),
                    ReorderMath.leadDays(s == null ? null : s.leadDays()),
                    total,
                    List.copyOf(lines)));
        });
        // The most urgent supplier first; those that cannot be ordered here last: inactive suppliers, then no supplier.
        groups.sort(Comparator.comparing((SupplierGroup g) -> g.supplierId() == null)
                .thenComparing(g -> !Boolean.TRUE.equals(g.active()))
                .thenComparingInt(g -> g.lines().getFirst().daysLeft())
                .thenComparing(g -> g.supplierName() == null ? "" : g.supplierName()));
        boolean truncated = longer.size() >= PACE_LIMIT || recent.size() >= PACE_LIMIT || out.size() >= PACE_LIMIT;
        return reorder(today, truncated, groups);
    }

    private Reorder reorder(LocalDate today, boolean truncated, List<SupplierGroup> groups) {
        return new Reorder(
                today,
                tenant.profile().currency(),
                ReorderMath.RECENT_DAYS,
                ReorderMath.LONG_DAYS,
                ReorderMath.REVIEW_DAYS,
                ReorderMath.COVER_DAYS,
                ReorderMath.DEFAULT_LEAD_DAYS,
                truncated,
                groups);
    }

    /**
     * One draft order per supplier and shop of the lines sent, in the order they first appear, each expected after the
     * supplier's lead days. All or none: a line the order checks refuse rolls every order back.
     */
    @Transactional
    Outcome<Built> build(String key, BuildRequest r) {
        capabilities.require(RetailCapabilities.PURCHASING);
        return idempotency.once(key, "POST", PATH + "/orders", r, Built.class, () -> buildNow(r));
    }

    private Built buildNow(BuildRequest r) {
        List<List<BuildLine>> groups = orders(r.lines());
        if (groups.size() > ReorderApi.MAX_ORDERS) {
            throw ApiException.validation(List.of(new FieldProblem(
                    "lines",
                    "too_many_orders",
                    "At most " + ReorderApi.MAX_ORDERS
                            + " orders at once. Make each supplier's order with Make this order on its card.")));
        }
        Set<UUID> supplierIds = new LinkedHashSet<>();
        r.lines().forEach(l -> supplierIds.add(l.supplierId()));
        Map<UUID, SupplierRow> suppliers = repo.suppliers(supplierIds);
        if (!suppliers.keySet().containsAll(supplierIds)) {
            throw ApiException.validation(List.of(new FieldProblem(
                    "lines",
                    "unknown_supplier",
                    "A supplier on the list is not one of this business's. Open the list again.")));
        }
        for (UUID id : supplierIds) {
            SupplierRow s = suppliers.get(id);
            if (!s.active()) {
                throw ApiException.validation(List.of(new FieldProblem(
                        "lines",
                        "supplier_inactive",
                        s.name() + " is no longer in use, so nothing can be ordered from them here.")));
            }
        }
        LocalDate today = clock.today(tenant.profile().timezone());
        List<Order> made = new ArrayList<>();
        for (List<BuildLine> lines : groups) {
            BuildLine first = lines.getFirst();
            SupplierRow s = suppliers.get(first.supplierId());
            int lead = ReorderMath.leadDays(s.leadDays());
            made.add(orders.record(new OrderRequest(
                    first.supplierId(),
                    first.branchId(),
                    null,
                    today.plusDays(lead),
                    NOTE,
                    lines.stream()
                            .map(l -> new OrderLineRequest(l.productId(), l.unitId(), l.qty(), l.costMinor()))
                            .toList())));
        }
        return new Built(List.copyOf(made));
    }

    /**
     * The lines of each order, in the order each supplier and shop first appears: one order per supplier and shop, split into
     * orders of at most {@link OrdersApi#MAX_LINES} lines so each draft can still be edited (review of #1173: a supplier with
     * more items running out than one order holds can still be ordered from).
     * JUSTIFICATION-A3: the grouping moved out of buildNow beside its split, the must-fix itself (RetailReorderIT proves it).
     */
    static List<List<BuildLine>> orders(List<BuildLine> lines) {
        Map<String, List<BuildLine>> groups = new LinkedHashMap<>();
        for (BuildLine l : lines) {
            groups.computeIfAbsent(l.supplierId() + "/" + l.branchId(), k -> new ArrayList<>())
                    .add(l);
        }
        List<List<BuildLine>> out = new ArrayList<>();
        for (List<BuildLine> group : groups.values()) {
            for (int from = 0; from < group.size(); from += OrdersApi.MAX_LINES) {
                out.add(group.subList(from, Math.min(group.size(), from + OrdersApi.MAX_LINES)));
            }
        }
        return out;
    }

    /**
     * A supplier's lead days as the Delivery days page shows them, read from the supplier itself and not from the list, so a
     * supplier with nothing running out still opens with the days already set (review of #1173).
     */
    @Transactional(readOnly = true)
    LeadDays leadDays(UUID supplierId) {
        capabilities.require(RetailCapabilities.PURCHASING);
        SupplierRow s = repo.suppliers(List.of(supplierId)).get(supplierId);
        if (s == null) {
            throw ApiException.notFound();
        }
        return leadDays(s, s.leadDays());
    }

    /**
     * The suppliers in use with their lead days, by name: the Delivery days list, reached from the top of Running out, so the
     * days of a supplier with nothing running out are set ahead (review of #1173).
     */
    @Transactional(readOnly = true)
    LeadDaysList leadDaysList() {
        capabilities.require(RetailCapabilities.PURCHASING);
        List<SupplierRow> rows = repo.activeSuppliers(SUPPLIER_LIMIT + 1);
        boolean truncated = rows.size() > SUPPLIER_LIMIT;
        return new LeadDaysList(
                rows.stream()
                        .limit(SUPPLIER_LIMIT)
                        .map(s -> leadDays(s, s.leadDays()))
                        .toList(),
                truncated);
    }

    private static LeadDays leadDays(SupplierRow s, Integer days) {
        return new LeadDays(s.id(), s.name(), s.active(), days, ReorderMath.leadDays(days));
    }

    /** Sets or clears a supplier's lead days, with an audit row. The same days again change nothing and audit nothing. */
    @Transactional
    LeadDays setLeadDays(UUID supplierId, LeadDaysRequest r) {
        capabilities.require(RetailCapabilities.PURCHASING);
        SupplierRow was = repo.suppliers(List.of(supplierId)).get(supplierId);
        if (was == null) {
            throw ApiException.notFound();
        }
        if (Objects.equals(was.leadDays(), r.leadDays())) {
            return leadDays(was, was.leadDays());
        }
        if (!repo.setLeadDays(supplierId, r.leadDays())) {
            throw ApiException.notFound();
        }
        Map<String, Object> before = new LinkedHashMap<>();
        before.put("lead_days", was.leadDays());
        Map<String, Object> after = new LinkedHashMap<>();
        after.put("lead_days", r.leadDays());
        audit.record(new AuditLog.Entry(
                "retail.supplier.lead_days_set", "retail.supplier", supplierId, null, before, after));
        return leadDays(was, r.leadDays());
    }
}
