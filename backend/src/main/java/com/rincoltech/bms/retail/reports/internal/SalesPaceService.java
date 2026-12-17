package com.rincoltech.bms.retail.reports.internal;

import com.rincoltech.bms.retail.reports.SalesPace;
import java.time.LocalDate;
import java.util.List;
import java.util.UUID;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/** {@link SalesPace} (issue #1150, ADR-177): the stock health report's pace query, the one #1144 reads too. */
@Service
class SalesPaceService implements SalesPace {

    private final StockHealthRepository stock;

    SalesPaceService(StockHealthRepository stock) {
        this.stock = stock;
    }

    @Override
    @Transactional(readOnly = true)
    public List<ItemPace> pace(List<UUID> branchIds, LocalDate today, int windowDays, Integer withinDays, int limit) {
        LocalDate since = today.minusDays(windowDays - 1L);
        return stock.pace(branchIds, since, today, windowDays, withinDays, limit).stream()
                .map(p -> new ItemPace(
                        p.branchId(), p.productId(), p.code(), p.description(), p.unit(), p.qty(), p.sold()))
                .toList();
    }
}
