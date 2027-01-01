package com.rincoltech.bms.core.reporting.internal;

import static org.assertj.core.api.Assertions.assertThat;

import com.rincoltech.bms.core.reporting.ReportDefinition;
import com.rincoltech.bms.core.reporting.ReportOutput.Column;
import com.rincoltech.bms.core.reporting.ReportOutput.Kind;
import com.rincoltech.bms.core.reporting.internal.Renderers.Header;
import com.rincoltech.bms.core.reporting.internal.Spool.TableMeta;
import java.math.BigDecimal;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneId;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import org.apache.pdfbox.Loader;
import org.apache.pdfbox.pdmodel.PDDocument;
import org.apache.pdfbox.pdmodel.PDDocumentInformation;
import org.apache.pdfbox.pdmodel.common.PDRectangle;
import org.apache.pdfbox.text.PDFTextStripper;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import tools.jackson.databind.json.JsonMapper;

/**
 * The PDF of a file for staff (issue #1886), rendered from fabricated rows through the real report template: the business, the
 * title, one line of the shops and days and a small Made line; no box of settings, no time zone, no word of cost or profit; a
 * portrait page the rows fill. Writes the three PDFs to {@code target/staff-file-samples/} for a person to look at. Every
 * business, shop, item and figure is fabricated.
 */
class StaffFilePdfTest {

    private static final Instant MADE = Instant.parse("2027-01-01T20:19:00Z");
    private static final ZoneId ZONE = ZoneId.of("Africa/Kampala");

    @TempDir
    Path dir;

    private static Presentation presentation(String line) {
        return new Presentation(
                "Test Owner",
                ZONE,
                "Test Trading Ltd",
                "#0D5C75",
                "#FFFFFF",
                "#E3EFF3",
                "Test Trading Ltd, Plot 1 Test Road",
                null,
                "Head Office",
                List.of(new Presentation.Line("Scope", "Head Office")),
                false,
                new Presentation.Head(line, List.of()));
    }

    private static Header header(String title, List<String> notes) {
        return new Header("retail.export.test", title, Map.of(), LocalDate.of(2027, 1, 1), MADE, MADE, "UGX", notes);
    }

    /** The PDF of these tables, through the report template, as the report run renders it. */
    private byte[] pdf(String name, Header h, Presentation p, List<TableMeta> tables, Spool spool) throws Exception {
        Map<String, Object> model = PdfReport.model(500, h, p, "RPT-20270101-ABC123", tables, spool, () -> {});
        // The document renderer is the documents module's own; the test reaches it the way the module's bean does.
        Class<?> type = Class.forName("com.rincoltech.bms.core.documents.internal.PdfRenderer");
        var make = type.getDeclaredConstructor();
        make.setAccessible(true);
        Object renderer = make.newInstance();
        var render = type.getDeclaredMethod("render", String.class, Map.class);
        render.setAccessible(true);
        byte[] bytes = (byte[]) render.invoke(renderer, PdfReport.TEMPLATE, model);
        Path out = Path.of("target/staff-file-samples");
        Files.createDirectories(out);
        Files.write(out.resolve(name), bytes);
        return bytes;
    }

    private static String page(PDDocument d, int n) throws Exception {
        PDFTextStripper s = new PDFTextStripper();
        s.setStartPage(n);
        s.setEndPage(n);
        return s.getText(d).replaceAll("\\s+", " ");
    }

    /** What no file for staff may say anywhere: on the page or in the document's properties. */
    private static void saysNothingOfCostOrStaff(PDDocument d) throws Exception {
        String all = new PDFTextStripper().getText(d).replaceAll("\\s+", " ");
        assertThat(all.toLowerCase(Locale.ENGLISH))
                .doesNotContain("profit", "cost", "buying", "for staff", "left out", "africa/kampala")
                .doesNotContain("as at", "scope", "level", "branches", "data read", "test owner");
        PDDocumentInformation info = d.getDocumentInformation();
        for (String v : new String[] {info.getTitle(), info.getSubject(), info.getKeywords(), info.getAuthor()}) {
            assertThat(String.valueOf(v).toLowerCase(Locale.ENGLISH))
                    .doesNotContain("profit", "cost", "buying", "staff");
        }
    }

    private static boolean portrait(PDDocument d) {
        PDRectangle box = d.getPage(0).getMediaBox();
        return box.getWidth() < box.getHeight();
    }

    /** Items sold: an item column, a quantity per shop (and their total for several), the amount, the amounts added. */
    private List<TableMeta> itemsSold(Spool spool, List<String> shops, int items) {
        try (Spool.Writer out = spool.writer(10_000, 10_000_000, () -> {})) {
            boolean several = shops.size() > 1;
            List<Column> columns = new ArrayList<>(List.of(new Column("item", "Item", Kind.TEXT)));
            for (int i = 0; i < shops.size(); i++) {
                columns.add(new Column("qty_" + i, several ? shops.get(i) : "Quantity sold", Kind.QUANTITY));
            }
            if (several) {
                columns.add(new Column("quantity", "Total quantity", Kind.QUANTITY));
            }
            columns.add(new Column("total_minor", "Amount sold", Kind.MONEY));
            var table = out.table("items_sold", "Items sold", columns);
            long total = 0;
            for (int n = 1; n <= items; n++) {
                List<Object> cells = new ArrayList<>(List.of(String.format("Test Product %02d", n)));
                BigDecimal all = BigDecimal.ZERO;
                for (int i = 0; i < shops.size(); i++) {
                    BigDecimal q = BigDecimal.valueOf((n + i) % 4 + 1);
                    cells.add(q);
                    all = all.add(q);
                }
                if (several) {
                    cells.add(all);
                }
                long amount = all.longValue() * 1_500L;
                cells.add(amount);
                total += amount;
                table.row(cells.toArray());
            }
            List<Object> totals = new ArrayList<>(java.util.Collections.nCopies(columns.size() - 1, null));
            totals.set(0, "Total");
            totals.add(total);
            table.total(totals.toArray());
            return out.finish();
        }
    }

    @Test
    void aFileOfAPartSaysSoInItsHead() {
        // Issue #1886 review: one salesperson's sales must never pass for the shop's, in the owner's file or the
        // staff's.
        List<ReportDefinition.Param> given = List.of(
                new ReportDefinition.Param("from", "date", false, ""),
                new ReportDefinition.Param("seller_id", "text", false, ""),
                new ReportDefinition.Param("category_id", "text", false, ""),
                new ReportDefinition.Param("sold_as", "text", false, ""),
                new ReportDefinition.Param("payment_method", "enum", false, "", List.of("cash")),
                new ReportDefinition.Param("purchase_id", "text", false, ""));
        String id = "00000000-0000-4000-8000-000000000001";
        assertThat(Presentation.filters(
                        given,
                        Map.of(
                                "from",
                                "2026-12-03",
                                "seller_id",
                                id,
                                "category_id",
                                id,
                                "sold_as",
                                id,
                                "payment_method",
                                "cash",
                                "purchase_id",
                                id,
                                "for_staff",
                                "true")))
                .extracting(l -> l.label() + ": " + l.value())
                .containsExactly(
                        "Only: one salesperson", "Only: one category", "Only: one price list", "Payment method: Cash");
        assertThat(Presentation.filters(given, Map.of("from", "2026-12-03"))).isEmpty();
    }

    @Test
    void aStaffSalesPdfOfOneShopIsOnePortraitPageWithTheHeadInOneLine() throws Exception {
        Spool spool = new Spool(dir.resolve("one"), JsonMapper.builder().build());
        List<TableMeta> tables = itemsSold(spool, List.of("Test Shop A"), 25);
        byte[] bytes = pdf(
                "staff-sales-one-shop.pdf",
                header("Sales", List.of()),
                presentation("Test Shop A, 3 Dec 2026 to 1 Jan 2027"),
                tables,
                spool);
        try (PDDocument d = Loader.loadPDF(bytes)) {
            assertThat(portrait(d)).isTrue();
            assertThat(d.getNumberOfPages()).isEqualTo(1);
            assertThat(page(d, 1))
                    .contains("Test Trading Ltd", "SALES", "Test Shop A, 3 Dec 2026 to 1 Jan 2027")
                    .contains("Made 1 Jan 2027, 23:19", "Items sold")
                    .contains("Test Product 01", "Test Product 25", "Quantity sold", "Amount sold (UGX)", "Total");
            saysNothingOfCostOrStaff(d);
        }
    }

    @Test
    void aStaffSalesPdfOfThreeShopsStaysPortraitAndTheRowsFillTheFirstPage() throws Exception {
        Spool spool = new Spool(dir.resolve("three"), JsonMapper.builder().build());
        List<TableMeta> tables = itemsSold(spool, List.of("Test Shop A", "Test Shop B", "Test Shop C"), 40);
        byte[] bytes = pdf(
                "staff-sales-three-shops.pdf",
                header("Sales", List.of()),
                presentation("3 shops, Dec 2026"),
                tables,
                spool);
        try (PDDocument d = Loader.loadPDF(bytes)) {
            assertThat(portrait(d)).isTrue();
            assertThat(d.getNumberOfPages()).isLessThanOrEqualTo(2);
            // The table starts on the first page under the head and fills it: never one row, then a new page.
            assertThat(page(d, 1)).contains("3 shops, Dec 2026").contains("Test Product 01", "Test Product 20");
            saysNothingOfCostOrStaff(d);
        }
    }

    @Test
    void aStaffPurchasePdfSaysThePurchaseAndItsDayAndOneShortNote() throws Exception {
        Spool spool = new Spool(dir.resolve("purchase"), JsonMapper.builder().build());
        List<TableMeta> tables;
        try (Spool.Writer out = spool.writer(10_000, 10_000_000, () -> {})) {
            var table = out.table(
                    "staff_items",
                    "Items that came in",
                    List.of(
                            new Column("item", "Item", Kind.TEXT),
                            new Column("code", "Code", Kind.TEXT),
                            new Column("unit", "Unit", Kind.TEXT),
                            new Column("shop_1", "Quantity", Kind.QUANTITY),
                            new Column("sell_minor", "Selling price", Kind.MONEY),
                            new Column("price_change", "Price change", Kind.TEXT)));
            for (int n = 1; n <= 12; n++) {
                table.row(
                        String.format("Test Product %02d", n),
                        String.format("TP-%02d", n),
                        "piece",
                        BigDecimal.valueOf(n % 5 + 1),
                        2_000L + n * 100L,
                        n <= 2 ? "Was UGX 2,000, now UGX 2," + n + "00" : "");
            }
            tables = out.finish();
        }
        byte[] bytes = pdf(
                "staff-purchase.pdf",
                header("Stock that came in", List.of("Quantities and selling prices are for each item's usual unit.")),
                presentation("Purchase RP00000041, 31 Dec 2026"),
                tables,
                spool);
        try (PDDocument d = Loader.loadPDF(bytes)) {
            assertThat(portrait(d)).isTrue();
            assertThat(d.getNumberOfPages()).isEqualTo(1);
            assertThat(page(d, 1))
                    .contains("STOCK THAT CAME IN", "Purchase RP00000041, 31 Dec 2026", "Made 1 Jan 2027, 23:19")
                    .contains("Quantities and selling prices are for each item's usual unit.")
                    .contains("Test Product 12", "Was UGX 2,000, now UGX 2,100");
            saysNothingOfCostOrStaff(d);
        }
    }
}
