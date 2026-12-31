package com.rincoltech.bms.retail.sales.internal;

import com.rincoltech.bms.retail.sales.internal.SalesApi.Sale;
import com.rincoltech.bms.retail.sales.internal.SalesApi.SaleLine;
import com.rincoltech.bms.retail.sales.internal.SalesApi.SaleLineRequest;
import com.rincoltech.bms.retail.sales.internal.SalesApi.SaleRequest;
import java.math.BigDecimal;
import java.util.List;
import java.util.Objects;
import java.util.UUID;
import java.util.function.Function;

/**
 * Whether a request under the client sale id of a recorded sale is that sale, although it was written otherwise (issue #1801):
 * the sale screen sends a price only where one was typed, and the copy made with no internet has the price of every line. Asked
 * only when the fingerprint of the request ({@link SalesService#requestHash}) is another one.
 */
final class SameSale {

    private SameSale() {}

    /**
     * The same shop, way of paying and lines, in their order: the item, the unit it was sold in, how many of that unit, and
     * the price of one, which is the price that was charged. {@code priceNow} is what a line sent without a price would be
     * charged now, or null when that is not known; such a line is then not the same.
     */
    static boolean asCharged(Sale sale, SaleRequest r, Function<SaleLineRequest, Long> priceNow) {
        List<SaleLine> sold = sale.lines();
        List<SaleLineRequest> asked = r.lines();
        if (!sale.branchId().equals(r.branchId())
                || !sale.paymentMethod().equals(r.paymentMethod())
                || !sameCustomer(sale, r)
                || asked == null
                || asked.size() != sold.size()) {
            return false;
        }
        for (int i = 0; i < asked.size(); i++) {
            if (!sameLine(sold.get(i), asked.get(i), priceNow)) {
                return false;
            }
        }
        return true;
    }

    /**
     * The request with a line sent in the item's own unit written as the sale keeps it, with no unit (issue #1803): one piece
     * is one piece, whether the line names the unit or not. {@code ownUnit} gives the own unit of an item, or null.
     */
    static SaleRequest inOwnUnits(SaleRequest r, Function<UUID, UUID> ownUnit) {
        if (r.lines() == null
                || r.lines().stream().allMatch(l -> l == null || l.unitId() == null || l.productId() == null)) {
            return r;
        }
        List<SaleLineRequest> lines = r.lines().stream()
                .map(l -> l == null
                                || l.unitId() == null
                                || l.productId() == null
                                || !l.unitId().equals(ownUnit.apply(l.productId()))
                        ? l
                        : new SaleLineRequest(
                                l.productId(), l.qty(), l.unitPriceMinor(), null, l.priceOverrideReason()))
                .toList();
        return new SaleRequest(
                r.branchId(),
                r.saleDate(),
                r.paymentMethod(),
                r.customerId(),
                r.buyerName(),
                r.buyerContact(),
                r.dueDate(),
                r.priceListId(),
                r.creditOverrideReason(),
                lines,
                r.clientSaleId(),
                r.occurredAt(),
                r.recordedOffline(),
                r.pricesAsOf(),
                r.location(),
                r.creditOverConfirmed());
    }

    /**
     * Two customers are two sales. A sale paid now may be sent without its customer, who changes neither the money nor the
     * goods, so there one that names nobody is the same sale (ADR-251); who owes a credit sale is always compared.
     */
    private static boolean sameCustomer(Sale sale, SaleRequest r) {
        return Objects.equals(sale.customerId(), r.customerId())
                || !"credit".equals(sale.paymentMethod()) && (sale.customerId() == null || r.customerId() == null);
    }

    private static boolean sameLine(SaleLine sold, SaleLineRequest asked, Function<SaleLineRequest, Long> priceNow) {
        // A pack line keeps its own quantity and price; those of the base unit are worked out from them, and rounded.
        boolean pack = sold.saleUnitId() != null;
        if (asked == null
                || asked.qty() == null
                || !sold.productId().equals(asked.productId())
                || !Objects.equals(sold.saleUnitId(), asked.unitId())
                || new BigDecimal(pack ? sold.saleQty() : sold.qty()).compareTo(asked.qty()) != 0) {
            return false;
        }
        Long charged = pack ? sold.saleUnitPriceMinor() : Long.valueOf(sold.unitPriceMinor());
        Long price = asked.unitPriceMinor() != null ? asked.unitPriceMinor() : priceNow.apply(asked);
        return price != null && price.equals(charged);
    }
}
