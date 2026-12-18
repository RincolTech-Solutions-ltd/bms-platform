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
 * The item by shop matrix of issue #1275 (ADR-197): per item and shop, what sold, what came in, what was used or spoilt, the profit
 * net of damage (pending ADR-194) and the stock of today at cost and at price; every shop a column and a total last. It adds up
 * every seller's sales, so it has the sales analysis's scope and refusal (ADR-055).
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

        List<ItemByShopRepository.Cell> cells = repo.cells(filter, w.from(), w.to(), top);
        Set<UUID> seen = new LinkedHashSet<>();
        cells.forEach(c -> seen.add(c.branchId()));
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
                .map(b -> cell(b.id(), shopTotal.get(b.id()), profit, stock))
                .toList();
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
                cell(null, sum(List.copyOf(shopTotal.values())), profit, stock));
    }

    /** One cell; a shop with nothing for the item reads as zeros, so every row has a cell under every column. */
    static Cell cell(UUID branchId, ItemByShopRepository.Cell c, boolean profit, boolean stock) {
        ItemByShopRepository.Cell v = c == null ? sum(List.of()) : c;
        return new Cell(
                branchId,
                Quantities.format(v.soldQty()),
                v.sales(),
                Quantities.format(v.boughtQty()),
                profit ? v.bought() : null,
                Quantities.format(v.lostQty()),
                profit ? v.lost() : null,
                profit ? netProfit(v.sales(), v.cost(), v.lost()) : null,
                stock ? Quantities.format(v.stockQty()) : null,
                profit && stock ? v.atCost() : null,
                profit && stock ? v.atPrice() : null);
    }

    /** Profit net of damage (pending ADR-194): sales less the cost of what was sold less the cost of what was used or spoilt. */
    static long netProfit(long sales, long cost, long usedOrSpoilt) {
        return Math.subtractExact(Math.subtractExact(sales, cost), usedOrSpoilt);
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
