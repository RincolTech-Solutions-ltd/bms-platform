package com.rincoltech.bms.retail.reports.internal;

import com.rincoltech.bms.core.tenancy.CurrentTenant;
import com.rincoltech.bms.kernel.BusinessClock;
import com.rincoltech.bms.kernel.CurrentPrincipal;
import com.rincoltech.bms.kernel.Principal;
import com.rincoltech.bms.retail.reports.internal.AnalyticsSupport.Window;
import com.rincoltech.bms.retail.reports.internal.ItemByShopApi.Cell;
import com.rincoltech.bms.retail.reports.internal.ItemByShopApi.Item;
import com.rincoltech.bms.retail.reports.internal.ItemByShopApi.Report;
import com.rincoltech.bms.retail.reports.internal.ItemByShopApi.Shop;
import com.rincoltech.bms.retail.reports.internal.ItemByShopRepository.Branch;
import com.rincoltech.bms.retail.reports.internal.ItemByShopRepository.ShopCosts;
import com.rincoltech.bms.retail.stock.Quantities;
import java.math.BigDecimal;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * The item by shop matrix of issue #1275 (ADR-197): per item and shop, what sold, what came in, what was used or spoilt, the gross
 * profit and the profit after damage, and the stock of today at cost and at price; every shop a column and a total last. Profit
 * follows ADR-194 decision 3: gross profit is sales less cost of goods; net profit takes off own use and damage, bad debts and
 * expenses. Bad debts and expenses belong to a shop, not an item, so an item row stops at the profit after damage and only the
 * shops' totals and the grand total carry the net profit. It adds up every seller's sales, so it has the sales analysis's scope
 * and refusal (ADR-055).
 */
@Service
class ItemByShopService {

    static final String STOCK_READ = "retail.stock.read";
    static final int DEFAULT_TOP = 50;
    static final int MAX_TOP = 500;

    private final ItemByShopRepository repo;
    private final CurrentTenant tenant;
    private final BusinessClock clock;

    ItemByShopService(ItemByShopRepository repo, CurrentTenant tenant, BusinessClock clock) {
        this.repo = repo;
        this.tenant = tenant;
        this.clock = clock;
    }

    @Transactional(readOnly = true)
    Report report(List<UUID> branchIds, LocalDate from, LocalDate to, Integer topParam) {
        Principal principal = CurrentPrincipal.require();
        List<UUID> filter = AnalyticsSupport.everySellerFilter(principal, branchIds);
        Window w =
                AnalyticsSupport.window(from, to, clock.today(tenant.profile().timezone()));
        int top = topParam == null ? DEFAULT_TOP : Math.clamp(topParam, 1, MAX_TOP);
        boolean profit = AnalyticsSupport.profitVisible(principal, filter);
        boolean stock = AnalyticsSupport.heldEverywhere(principal, STOCK_READ, filter);
        return reportOf(filter, w, top, profit, stock);
    }

    /**
     * The matrix of the branches in {@code filter} (null for every branch), read with no principal: the Export's job runs it
     * with what the caller may see frozen at the request (issue #1243 slice 2).
     */
    Report reportOf(List<UUID> filter, Window w, int top, boolean profit, boolean stock) {
        List<ItemByShopRepository.Cell> cells = repo.cells(filter, w.from(), w.to(), top, profit, stock);
        Map<UUID, ShopCosts> costs = profit ? repo.shopCosts(filter, w.from(), w.to()) : Map.of();
        Set<UUID> seen = new LinkedHashSet<>();
        cells.forEach(c -> seen.add(c.branchId()));
        seen.addAll(costs.keySet());
        List<Branch> branches = repo.branches(filter, seen);

        // The items in rank order, each with its cells by shop; the rank 0 rows are the shops' totals.
        Map<UUID, List<ItemByShopRepository.Cell>> byItem = new LinkedHashMap<>();
        Map<UUID, ItemByShopRepository.Cell> shopTotal = new HashMap<>();
        int itemsTotal = 0;
        for (ItemByShopRepository.Cell c : cells) {
            if (c.item() == null) {
                shopTotal.put(c.branchId(), c);
            } else {
                byItem.computeIfAbsent(c.item(), k -> new ArrayList<>()).add(c);
                itemsTotal = c.itemsTotal();
            }
        }
        List<Item> items = new ArrayList<>();
        for (List<ItemByShopRepository.Cell> row : byItem.values()) {
            Map<UUID, ItemByShopRepository.Cell> at = new HashMap<>();
            row.forEach(c -> at.put(c.branchId(), c));
            ItemByShopRepository.Cell first = row.getFirst();
            items.add(new Item(
                    first.item(),
                    first.code(),
                    first.label(),
                    first.unit(),
                    branches.stream()
                            .map(b -> cell(b.id(), at.get(b.id()), profit, stock))
                            .toList(),
                    cell(null, sum(row), profit, stock)));
        }
        List<Cell> shopTotals = branches.stream()
                .map(b -> total(b.id(), shopTotal.get(b.id()), costs.get(b.id()), profit, stock))
                .toList();
        long badDebts = 0;
        long expenses = 0;
        for (ShopCosts c : costs.values()) {
            badDebts = Math.addExact(badDebts, c.badDebts());
            expenses = Math.addExact(expenses, c.expenses());
        }
        return new Report(
                w.from(),
                w.to(),
                tenant.profile().currency(),
                top,
                profit,
                stock,
                branches.stream()
                        .map(b -> new Shop(b.id(), b.code(), b.name(), b.closed()))
                        .toList(),
                itemsTotal,
                items,
                shopTotals,
                total(null, sum(List.copyOf(shopTotal.values())), new ShopCosts(badDebts, expenses), profit, stock));
    }

    /**
     * One item's cell; a shop with nothing for the item reads as zeros, so every row has a cell under every column. The
     * quantities bought in and used or spoilt are restock and damage figures, which need retail.profit.read as the damage share
     * does (ADR-127); the quantity in stock needs retail.stock.read.
     */
    static Cell cell(UUID branchId, ItemByShopRepository.Cell c, boolean profit, boolean stock) {
        ItemByShopRepository.Cell v = c == null ? sum(List.of()) : c;
        return new Cell(
                branchId,
                Quantities.format(v.soldQty()),
                v.sales(),
                profit ? Quantities.format(v.boughtQty()) : null,
                profit ? v.bought() : null,
                profit ? Quantities.format(v.lostQty()) : null,
                profit ? v.lost() : null,
                profit ? grossProfit(v.sales(), v.cost()) : null,
                profit ? afterDamage(v.sales(), v.cost(), v.lost()) : null,
                null,
                null,
                null,
                stock ? Quantities.format(v.stockQty()) : null,
                profit && stock ? v.atCost() : null,
                profit && stock ? v.atPrice() : null);
    }

    /**
     * A total over every item, of one shop or of every shop: money only, since pieces, kilograms and litres do not add up; with
     * the shop's bad debts and expenses, so its net profit is ADR-194's.
     */
    static Cell total(UUID branchId, ItemByShopRepository.Cell c, ShopCosts costs, boolean profit, boolean stock) {
        ItemByShopRepository.Cell v = c == null ? sum(List.of()) : c;
        ShopCosts k = costs == null ? new ShopCosts(0, 0) : costs;
        return new Cell(
                branchId,
                null,
                v.sales(),
                null,
                profit ? v.bought() : null,
                null,
                profit ? v.lost() : null,
                profit ? grossProfit(v.sales(), v.cost()) : null,
                profit ? afterDamage(v.sales(), v.cost(), v.lost()) : null,
                profit ? k.badDebts() : null,
                profit ? k.expenses() : null,
                profit ? netProfit(v.sales(), v.cost(), v.lost(), k) : null,
                null,
                profit && stock ? v.atCost() : null,
                profit && stock ? v.atPrice() : null);
    }

    /** Gross profit (ADR-194 decision 3): sales less the cost of goods sold. */
    static long grossProfit(long sales, long cost) {
        return Math.subtractExact(sales, cost);
    }

    /** Gross profit less the cost of what was used or spoilt: the first step from gross to net profit (ADR-194 decision 3). */
    static long afterDamage(long sales, long cost, long usedOrSpoilt) {
        return Math.subtractExact(grossProfit(sales, cost), usedOrSpoilt);
    }

    /** Net profit (ADR-194 decision 3): gross profit less own use and damage, bad debts and expenses. */
    static long netProfit(long sales, long cost, long usedOrSpoilt, ShopCosts costs) {
        return Math.subtractExact(
                Math.subtractExact(afterDamage(sales, cost, usedOrSpoilt), costs.badDebts()), costs.expenses());
    }

    /** The sum of several cells, for an item's Total and the grand total. */
    static ItemByShopRepository.Cell sum(List<ItemByShopRepository.Cell> cells) {
        BigDecimal soldQty = BigDecimal.ZERO;
        BigDecimal boughtQty = BigDecimal.ZERO;
        BigDecimal lostQty = BigDecimal.ZERO;
        BigDecimal stockQty = BigDecimal.ZERO;
        long[] m = new long[6]; // sales, cost, bought, lost, at cost, at price
        for (ItemByShopRepository.Cell c : cells) {
            soldQty = soldQty.add(c.soldQty());
            boughtQty = boughtQty.add(c.boughtQty());
            lostQty = lostQty.add(c.lostQty());
            stockQty = stockQty.add(c.stockQty());
            m[0] = Math.addExact(m[0], c.sales());
            m[1] = Math.addExact(m[1], c.cost());
            m[2] = Math.addExact(m[2], c.bought());
            m[3] = Math.addExact(m[3], c.lost());
            m[4] = Math.addExact(m[4], c.atCost());
            m[5] = Math.addExact(m[5], c.atPrice());
        }
        return new ItemByShopRepository.Cell(
                null, null, null, null, null, soldQty, m[0], m[1], boughtQty, m[2], lostQty, m[3], stockQty, m[4], m[5],
                0, 0);
    }
}
