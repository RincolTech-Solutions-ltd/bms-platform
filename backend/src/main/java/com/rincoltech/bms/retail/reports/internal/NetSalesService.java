package com.rincoltech.bms.retail.reports.internal;

import com.rincoltech.bms.retail.reports.NetSales;
import com.rincoltech.bms.retail.reports.internal.SalesAnalysisRepository.Dimension;
import com.rincoltech.bms.retail.reports.internal.SalesAnalysisRepository.Order;
import java.time.LocalDate;
import java.util.List;
import java.util.UUID;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/** {@link NetSales} from the sales analysis' own net lines (issue #1382). */
@Service
class NetSalesService implements NetSales {

    /** More categories than any shop has: a limit only so that a query is never unbounded. */
    private static final int CATEGORIES = 5_000;

    private final SalesAnalysisRepository sales;

    NetSalesService(SalesAnalysisRepository sales) {
        this.sales = sales;
    }

    @Override
    @Transactional(readOnly = true)
    public Total total(List<UUID> branchIds, LocalDate from, LocalDate to) {
        return sales.netTotal(branchIds, from, to);
    }

    @Override
    @Transactional(readOnly = true)
    public List<Category> categories(List<UUID> branchIds, LocalDate from, LocalDate to) {
        return sales.grouped(Dimension.CATEGORY, branchIds, from, to, Order.SALES, null, CATEGORIES).stream()
                .map(a -> new Category(a.id(), a.label(), a.sales() - a.cost()))
                .toList();
    }
}
