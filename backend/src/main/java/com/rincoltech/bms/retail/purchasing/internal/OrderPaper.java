package com.rincoltech.bms.retail.purchasing.internal;

import com.rincoltech.bms.core.documents.Documents;
import com.rincoltech.bms.core.tenancy.Branches;
import com.rincoltech.bms.core.tenancy.Letterheads;
import com.rincoltech.bms.core.tenancy.Letterheads.Letterhead;
import com.rincoltech.bms.kernel.ApiException;
import com.rincoltech.bms.retail.purchasing.internal.OrdersApi.Order;
import com.rincoltech.bms.retail.purchasing.internal.OrdersApi.OrderLine;
import java.math.BigDecimal;
import java.time.LocalDate;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.Base64;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.UUID;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Component;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * A purchase order as a clean one-page PDF (issue #1150, ADR-177), the file the owner shares to the supplier's WhatsApp from
 * the order page: the business letterhead, the supplier, the date expected, every line in the unit it was ordered in with its
 * cost, and the total. Laid out by the shared document renderer (ADR-034, template {@code purchase_order}) in the render place
 * of files people share from their phone (ADR-061), so it never waits behind a report. Nothing is stored.
 */
@Component
class OrderPaper {

    static final String TEMPLATE = "purchase_order";
    private static final DateTimeFormatter DATE = DateTimeFormatter.ofPattern("d MMM yyyy", Locale.ENGLISH);

    private final OrdersService orders;
    private final Letterheads letterheads;
    private final Branches branches;
    private final Documents documents;
    private final TransactionTemplate reading;

    OrderPaper(
            OrdersService orders,
            Letterheads letterheads,
            Branches branches,
            Documents documents,
            PlatformTransactionManager transactions) {
        this.orders = orders;
        this.letterheads = letterheads;
        this.branches = branches;
        this.documents = documents;
        this.reading = new TransactionTemplate(transactions);
        this.reading.setReadOnly(true);
    }

    /** The PDF of an approved (sent) order the caller may open; 404 as {@link OrdersService#get}, 409 for any other status. */
    byte[] pdf(UUID id) {
        Map<String, Object> model = reading.execute(status -> model(shareable(orders.get(id))));
        return documents.renderSharedPdf(TEMPLATE, () -> model);
    }

    /** A draft may still wait for a second person (ADR-033), so only a sent order with goods to come goes to the supplier. */
    static Order shareable(Order o) {
        if ("sent".equals(o.status()) || "partly_received".equals(o.status())) {
            return o;
        }
        throw new ApiException(
                HttpStatus.CONFLICT,
                "order_not_shareable",
                "Order not approved",
                "Only an order that was approved and sent is shared with the supplier. Send this one first.");
    }

    Map<String, Object> model(Order o) {
        Letterhead lh = letterheads.forBranch(o.branchId());
        Map<String, Object> letterhead = new LinkedHashMap<>();
        letterhead.put("name", lh.displayName());
        letterhead.put("colour", lh.brandColour());
        letterhead.put("onColour", lh.textOnBrand());
        letterhead.put("tint", tint(lh.brandColour()));
        letterhead.put("footer", lh.receiptFooter());
        letterhead.put(
                "logo",
                lh.logo()
                        .map(l -> "data:" + l.contentType() + ";base64,"
                                + Base64.getEncoder().encodeToString(l.bytes()))
                        .orElse(null));
        Map<String, Object> place = new LinkedHashMap<>();
        place.put(
                "name",
                branches.all().stream()
                        .filter(b -> b.id().equals(o.branchId()))
                        .map(Branches.Branch::name)
                        .findFirst()
                        .orElse(null));
        place.put("location", null);
        Map<String, Object> doc = new LinkedHashMap<>();
        doc.put("title", "PURCHASE ORDER");
        doc.put("number", o.orderNo());
        doc.put("date", date(o.orderedOn()));
        Map<String, Object> to = new LinkedHashMap<>();
        to.put("name", o.supplierName());
        Map<String, Object> ref = new LinkedHashMap<>();
        ref.put("expected", o.expectedOn() == null ? null : date(o.expectedOn()));
        ref.put("note", o.note());
        List<Map<String, Object>> lines = new ArrayList<>();
        for (OrderLine l : o.lines() == null ? List.<OrderLine>of() : o.lines()) {
            boolean pack = l.unitId() != null && l.unitQty() != null;
            Map<String, Object> m = new LinkedHashMap<>();
            m.put("no", l.lineNo());
            m.put("description", l.description());
            m.put("code", l.code());
            m.put("qty", plain(pack ? l.unitQty() : l.qty()));
            m.put("unit", pack ? l.unit() : l.baseUnit());
            m.put("pack", pack ? plain(l.unitFactor()) + " " + l.baseUnit() + " each" : null);
            m.put(
                    "unitCost",
                    money(pack && l.unitCostMinor() != null ? l.unitCostMinor() : l.costMinor(), o.currency()));
            m.put("total", money(l.lineTotalMinor(), o.currency()));
            lines.add(m);
        }
        Map<String, Object> totals = new LinkedHashMap<>();
        totals.put("total", money(o.totalMinor(), o.currency()));
        totals.put("count", lines.size() + (lines.size() == 1 ? " line" : " lines"));
        Map<String, Object> model = new LinkedHashMap<>();
        model.put("lh", letterhead);
        model.put("branch", place);
        model.put("doc", doc);
        model.put("to", to);
        model.put("ref", ref);
        model.put("lines", lines);
        model.put("currency", o.currency());
        model.put("totals", totals);
        return model;
    }

    static String date(LocalDate d) {
        return d == null ? "" : d.format(DATE);
    }

    /** Thousands separated; currencies with a minor unit show two decimals (UGX has none), as every document does. */
    static String money(long minor, String currency) {
        if ("UGX".equals(currency)) {
            return String.format(Locale.ENGLISH, "%,d", minor);
        }
        long abs = Math.abs(minor);
        return (minor < 0 ? "-" : "") + String.format(Locale.ENGLISH, "%,d.%02d", abs / 100, abs % 100);
    }

    /** A quantity without trailing zeros: 5.000 prints as 5 and 2.500 as 2.5. */
    static String plain(String qty) {
        return qty == null ? "" : new BigDecimal(qty).stripTrailingZeros().toPlainString();
    }

    /** The table's even-row tint: the brand colour 88 percent of the way to white, as every document's; light grey without one. */
    static String tint(String hex) {
        if (hex == null || !hex.matches("#[0-9A-Fa-f]{6}")) {
            return "#F2F2F2";
        }
        int rgb = Integer.parseInt(hex.substring(1), 16);
        int[] c = {(rgb >> 16) & 0xFF, (rgb >> 8) & 0xFF, rgb & 0xFF};
        StringBuilder out = new StringBuilder("#");
        for (int v : c) {
            out.append(String.format("%02X", Math.round(v + (255 - v) * 0.88f)));
        }
        return out.toString();
    }
}
