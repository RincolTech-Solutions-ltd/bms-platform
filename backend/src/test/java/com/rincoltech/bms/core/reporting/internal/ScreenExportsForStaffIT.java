package com.rincoltech.bms.core.reporting.internal;

import static org.assertj.core.api.Assertions.assertThat;

import com.rincoltech.bms.TestDatabase;
import com.rincoltech.bms.retail.RetailTestSupport;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.springframework.context.annotation.Import;
import org.springframework.http.HttpMethod;
import org.springframework.http.ResponseEntity;
import org.springframework.test.context.TestPropertySource;
import tools.jackson.databind.JsonNode;

/**
 * Files for staff (issue #1881, ADR-196 addendum For staff, FR-RPT-20): All sales and Past purchases with {@code for_staff} hold
 * no buying price, cost, purchase total, supplier or profit in any sheet, note, parameter or the stored scope, whatever the
 * person asking may see, and never says they were left out (issue #1886); the sales file is one table, each item with its
 * quantity in each shop and its amount, and the purchases file says each item's selling price, with the old and the new where
 * the purchase changed it, read from the price history (the column only when a price changed). Every
 * business, item and figure is fabricated. Item ST-01 costs 1,234 and sold for 2,000 until one purchase set it to 2,500; item
 * ST-02 costs 567 and sells for 900, a price the purchase left alone.
 */
@Import(TestReports.class)
@TestPropertySource(
        properties = {
            "bms.reports.max-concurrent-runs=1",
            "bms.reports.timeout=PT30S",
            "bms.reports.runner-enabled=false",
            "bms.push.ephemeral-keys=true",
            "db-scheduler.enabled=false"
        })
class ScreenExportsForStaffIT extends ScreenExportsItSupport {

    static final String SALES = "retail.export.sales";
    static final String RESTOCKS = "retail.export.restocks";
    static final String OWNER =
            perms("retail.sale.read", "retail.sale.all_sellers", "retail.profit.read", "retail.purchase.create");
    static final String NO_PROFIT = perms("retail.sale.read", "retail.sale.all_sellers", "retail.purchase.create");
    static final String ONE = "Test Product ST-01";
    static final String TWO_ITEM = "Test Product ST-02";
    static final String SHOP_TWO = "Test Branch Two";

    /**
     * The costs, the purchase total (2 x 1,234 + 1 x 1,234 + 4 x 567 = 5,970) and the profits (ST-01 1,266 a piece, 2,532 for
     * two; ST-02 333 a piece, 999 for three; 3,531 in all): none may be a cell of a file for staff.
     */
    static final Set<String> SECRET =
            Set.of("1234", "567", "5970", "3702", "2268", "1266", "2532", "333", "999", "3531");

    record Biz(TestDatabase.Fixture t, RetailTestSupport api, UUID one, UUID two, UUID purchase) {}

    Biz biz() {
        TestDatabase.Fixture t = TestDatabase.tenant("stf", false, true);
        RetailTestSupport api = new RetailTestSupport(http, t);
        String etag = api.get("/settings/capabilities", "core.settings.manage")
                .getHeaders()
                .getETag();
        ScreenExportsSlice3gIT.ok(api.call(
                HttpMethod.PUT,
                "/settings/capabilities",
                Map.of("purchasing", true),
                "core.settings.manage",
                "*",
                etag == null ? Map.of() : Map.of("If-Match", etag)));
        UUID one = api.product("ST-01", 1_234, 2_000);
        UUID two = api.product("ST-02", 567, 900);
        // One purchase over two shops: ST-01 2 at the head office and 1 at shop two, its price set to 2,500; ST-02 4 at
        // the
        // head office, its price left as it was.
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("purchased_on", "2026-10-08");
        body.put("payment_method", "cash");
        List<Map<String, Object>> split = List.of(
                Map.of("branch_id", t.headOffice(), "qty", "2"), Map.of("branch_id", t.secondBranch(), "qty", "1"));
        Map<String, Object> changed =
                Map.of("product_id", one, "cost_minor", 1_234, "sell_minor", 2_500, "qty_by_branch", split);
        Map<String, Object> same = Map.of(
                "product_id",
                two,
                "cost_minor",
                567,
                "qty_by_branch",
                List.of(Map.of("branch_id", t.headOffice(), "qty", "4")));
        body.put("lines", List.of(changed, same));
        JsonNode purchase = ScreenExportsSlice3gIT.keyed(api, "/purchases", body, RetailTestSupport.ADMIN);
        // Sales: ST-01 one at each shop at 2,500; ST-02 three at the head office at 900.
        ScreenExportsAllItemsIT.sale(api, t.headOffice(), "cash", Map.of(one, "1", two, "3"));
        ScreenExportsAllItemsIT.sale(api, t.secondBranch(), "cash", Map.of(one, "1"));
        return new Biz(t, api, one, two, UUID.fromString(purchase.get("id").asString()));
    }

    /**
     * Issue #1886: no cost or profit word anywhere in the file, the last sheet included, not even to say they were left out, and
     * no secret figure in any cell. The file opens on its items, and its short About this file sheet is the last.
     */
    static void holdsNoCostOrProfit(XlsxReader book) {
        String all = text(book, true).toLowerCase(java.util.Locale.ENGLISH);
        assertThat(all).doesNotContain("profit", "cost", "buying", "margin", "for staff", "left out");
        for (XlsxReader.Sheet sheet : book.sheets) {
            for (Map<String, String> row : rows(sheet)) {
                assertThat(row.values()).as("a cell of %s", sheet.name()).doesNotContainAnyElementsOf(SECRET);
            }
        }
        assertThat(book.sheets.getFirst().name()).isNotEqualTo(XlsxWriter.ABOUT);
        assertThat(book.sheets.getLast().name()).isEqualTo(XlsxWriter.ABOUT);
        assertThat(book.sheets).noneMatch(s -> s.name().equals("Parameters"));
    }

    /** The About this file sheet's lines, one text each. */
    static List<String> about(XlsxReader book) {
        return rows(book.sheets.getLast()).stream()
                .map(r -> r.get("A"))
                .filter(java.util.Objects::nonNull)
                .toList();
    }

    /** The stored parameters and scope of a run. */
    static Map<String, Object> stored(JsonNode export) {
        return TestDatabase.owner()
                .sql("SELECT params::text AS params, scope::text AS scope FROM report_runs WHERE id = ?::uuid")
                .param(export.get("id").asString())
                .query()
                .singleRow();
    }

    static XlsxReader.Sheet first(XlsxReader book) {
        return book.sheets.getFirst();
    }

    @Test
    void anOwnersSalesFileForStaffIsOneTableOfItemsByShopWithNoBuyerDebtOrProfitWhateverTheView() throws Exception {
        Biz b = biz();
        UUID owner = UUID.randomUUID();
        // A third item sold once and voided: it is not in the file.
        UUID voided = b.api().product("ST-03", 4_321, 7_000);
        b.api().stockUp(b.t().headOffice(), voided, "5");
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("branch_id", b.t().headOffice());
        body.put("payment_method", "cash");
        body.put("lines", List.of(Map.of("product_id", voided, "qty", "1")));
        ResponseEntity<JsonNode> sold = b.api()
                .postKeyed(
                        "/sales",
                        body,
                        RetailTestSupport.ADMIN,
                        "*",
                        UUID.randomUUID().toString());
        assertThat(sold.getStatusCode().value()).as("%s", sold.getBody()).isEqualTo(201);
        ResponseEntity<JsonNode> undone = b.api()
                .post(
                        "/sales/" + sold.getBody().get("id").asString() + "/void",
                        Map.of("reason", "Rang up twice"),
                        RetailTestSupport.ADMIN);
        assertThat(undone.getStatusCode().is2xxSuccessful())
                .as("%s", undone.getBody())
                .isTrue();
        for (String level : new String[] {"day", "month", "item", "branch"}) {
            JsonNode made = made(b.t(), owner, OWNER, SALES, params("level", level, "for_staff", "true"));
            assertThat(made.get("file_name").asString()).contains("Sales for staff");
            XlsxReader book = workbook(b.t(), owner, OWNER, made);
            holdsNoCostOrProfit(book);
            // One table only, then the About this file sheet: no list of sales, no day or price list table.
            assertThat(book.sheets).extracting(XlsxReader.Sheet::name).containsExactly("Items sold", XlsxWriter.ABOUT);
            String all = text(book, true).toLowerCase(java.util.Locale.ENGLISH);
            assertThat(all)
                    .doesNotContain("buyer", "customer", "paid", "owed", "owing", "voided", "test product st-03");
            // The About this file sheet: the business, the title, the shops and days, when it was made; nothing else.
            List<String> about = about(book);
            assertThat(about).as(level).hasSize(4).noneMatch(l -> l.contains("Africa/Kampala"));
            assertThat(about.get(1)).isEqualTo("Sales");
            assertThat(about.get(2)).isEqualTo("All shops, All days");
            assertThat(about.get(3)).startsWith("Made ");
            XlsxReader.Sheet items = first(book);
            // A quantity column per shop and their total; one amount, added at the bottom.
            assertThat(figure(items, ONE, SHOP_TWO)).isEqualByComparingTo("1");
            assertThat(figure(items, ONE, "Head Office")).isEqualByComparingTo("1");
            assertThat(figure(items, ONE, "Total quantity")).isEqualByComparingTo("2");
            assertThat(figure(items, ONE, "Amount sold (UGX)")).isEqualByComparingTo("5000");
            assertThat(figure(items, TWO_ITEM, SHOP_TWO)).isEqualByComparingTo("0");
            assertThat(figure(items, TWO_ITEM, "Total quantity")).isEqualByComparingTo("3");
            assertThat(figure(items, TWO_ITEM, "Amount sold (UGX)")).isEqualByComparingTo("2700");
            assertThat(figure(items, "Total", "Amount sold (UGX)")).isEqualByComparingTo("7700");
            assertThat(rows(items)).hasSize(4);
            Map<String, Object> run = stored(made);
            assertThat(String.valueOf(run.get("params"))).contains("\"for_staff\": \"true\"");
            assertThat(String.valueOf(run.get("scope")))
                    .contains("\"profit\": false", "\"for_staff\": true")
                    .doesNotContain("cost");
        }
        // The owner's own file of the same days has its profit.
        assertThat(data(b.t(), owner, OWNER, SALES, params("level", "item"))).contains("Profit");
    }

    @Test
    void theSalespersonLevelForStaffIsMadeForAnOwnerWithoutProfitAndStillRefusedWithoutProfitRead() throws Exception {
        Biz b = biz();
        UUID owner = UUID.randomUUID();
        XlsxReader book = workbook(b.t(), owner, OWNER, SALES, params("level", "seller", "for_staff", "true"));
        holdsNoCostOrProfit(book);
        assertThat(ask(b.t(), UUID.randomUUID(), NO_PROFIT, SALES, params("level", "seller", "for_staff", "true"))
                        .getStatusCode()
                        .value())
                .isEqualTo(403);
    }

    @Test
    void aFileForStaffAndAnOwnersFileOfTheSameDaysAreTwoFilesAndBothStillDownload() throws Exception {
        Biz b = biz();
        UUID owner = UUID.randomUUID();
        JsonNode staff = made(b.t(), owner, OWNER, SALES, params("level", "day", "for_staff", "true"));
        JsonNode own = made(b.t(), owner, OWNER, SALES, params("level", "day"));
        assertThat(staff.get("id").asString()).isNotEqualTo(own.get("id").asString());
        assertThat(staff.get("document_id").asString())
                .isNotEqualTo(own.get("document_id").asString());
        assertThat(own.get("file_name").asString()).doesNotContain("for staff");
        // The file for staff is refused later to nobody it was not refused to before: a downloader who lost profit read
        // still
        // gets it, the owner's own file is theirs no longer.
        assertThat(downloadUrl(b.t(), owner, NO_PROFIT, staff).getStatusCode().value())
                .isEqualTo(200);
        assertThat(downloadUrl(b.t(), owner, NO_PROFIT, own).getStatusCode().value())
                .isEqualTo(404);
        JsonNode staffBuys = made(b.t(), owner, OWNER, RESTOCKS, params("for_staff", "true"));
        JsonNode ownBuys = made(b.t(), owner, OWNER, RESTOCKS, Map.of());
        assertThat(staffBuys.get("id").asString())
                .isNotEqualTo(ownBuys.get("id").asString());
    }

    @Test
    void aPersonWithoutProfitReadGetsTheSameFileAsBefore() throws Exception {
        Biz b = biz();
        UUID seller = UUID.randomUUID();
        XlsxReader book = workbook(b.t(), seller, NO_PROFIT, SALES, params("level", "item"));
        String text = text(book, true);
        assertThat(text).doesNotContain("Profit", "for staff", "Items sold").contains("Sales by item");
        // Issue #1886: the owner's own screen export opens on its first table too, its About this file sheet last.
        assertThat(first(book).name()).startsWith("Sales by item");
        assertThat(book.sheets.getLast().name()).isEqualTo(XlsxWriter.ABOUT);
    }

    @Test
    void anOwnersPurchasesFileForStaffSaysEachItemsShopsUnitAndSellingPriceChangedPricesFirst() throws Exception {
        Biz b = biz();
        UUID owner = UUID.randomUUID();
        JsonNode made = made(
                b.t(), owner, OWNER, RESTOCKS, params("from", "2026-10-01", "to", "2026-10-08", "for_staff", "true"));
        assertThat(made.get("file_name").asString()).contains("Past purchases for staff");
        XlsxReader book = workbook(b.t(), owner, OWNER, made);
        holdsNoCostOrProfit(book);
        // No supplier and no amount paid: the purchases' own sheets are not in it.
        assertThat(text(book, true).toLowerCase(java.util.Locale.ENGLISH)).doesNotContain("supplier", "paid by");
        assertThat(book.sheets)
                .noneMatch(
                        s -> s.name().startsWith("Past purchases") || s.name().startsWith("Purchase lines"));
        XlsxReader.Sheet items = first(book);
        assertThat(items.name()).startsWith("Items that came in");
        assertThat(figure(items, ONE, SHOP_TWO)).isEqualByComparingTo("1");
        assertThat(figure(items, ONE, "Head Office")).isEqualByComparingTo("2");
        assertThat(figure(items, ONE, "Total quantity")).isEqualByComparingTo("3");
        assertThat(figure(items, ONE, "Selling price (UGX)")).isEqualByComparingTo("2500");
        assertThat(figure(items, TWO_ITEM, "Total quantity")).isEqualByComparingTo("4");
        assertThat(figure(items, TWO_ITEM, "Selling price (UGX)")).isEqualByComparingTo("900");
        assertThat(text(book, false)).contains("Was UGX 2,000, now UGX 2,500");
        // The changed price first.
        List<Map<String, String>> rows = rows(items);
        int changed = indexOf(rows, ONE);
        int same = indexOf(rows, TWO_ITEM);
        assertThat(changed).isLessThan(same);
        assertThat(rows.get(same).values()).noneMatch(v -> v.startsWith("Was "));
        assertThat(about(book)).containsSubsequence("Past purchases", "All shops, 1 Oct 2026 to 8 Oct 2026");
        assertThat(about(book))
                .containsOnlyOnce("Quantities and selling prices are for each item's usual unit.")
                .hasSize(5);
        Map<String, Object> run = stored(made);
        assertThat(String.valueOf(run.get("scope")))
                .contains("\"for_staff\": true")
                .doesNotContain("cost");
    }

    @Test
    void sendToStaffMakesTheFileOfOnePurchaseAndOnlyTheShopOnScreen() throws Exception {
        Biz b = biz();
        UUID owner = UUID.randomUUID();
        Map<String, Object> one = params(
                "purchase_id", b.purchase().toString(),
                "branch_id", List.of(b.t().secondBranch().toString()),
                "for_staff", "true");
        JsonNode made = made(b.t(), owner, OWNER, RESTOCKS, one);
        assertThat(made.get("file_name").asString()).contains("Past purchases for staff", SHOP_TWO, "Purchase");
        XlsxReader book = workbook(b.t(), owner, OWNER, made);
        holdsNoCostOrProfit(book);
        String text = text(book, false);
        assertThat(text).contains(ONE, "Was UGX 2,000, now UGX 2,500").doesNotContain(TWO_ITEM);
        assertThat(figure(first(book), ONE, "Quantity")).isEqualByComparingTo("1");
        // Issue #1886: its own title and one line of its shop, number and day; the title says nothing of staff.
        List<String> lines = about(book);
        assertThat(lines.get(1)).isEqualTo("Stock that came in");
        assertThat(lines.get(2)).startsWith(SHOP_TWO + ", Purchase").endsWith(", 8 Oct 2026");

        // JUSTIFICATION-A3: issue #1886's Price change column needs a purchase that changed no price to prove it
        // absent.
        Map<String, Object> plain = new LinkedHashMap<>();
        plain.put("purchased_on", "2026-10-08");
        plain.put("payment_method", "cash");
        plain.put(
                "lines",
                List.of(Map.of(
                        "product_id",
                        b.two(),
                        "cost_minor",
                        567,
                        "qty_by_branch",
                        List.of(Map.of("branch_id", b.t().headOffice(), "qty", "2")))));
        JsonNode same = ScreenExportsSlice3gIT.keyed(b.api(), "/purchases", plain, RetailTestSupport.ADMIN);
        XlsxReader unchanged = workbook(
                b.t(),
                owner,
                OWNER,
                RESTOCKS,
                params("purchase_id", same.get("id").asString(), "for_staff", "true"));
        holdsNoCostOrProfit(unchanged);
        assertThat(text(unchanged, true)).contains(TWO_ITEM).doesNotContain("Price change", "Was UGX");
        assertThat(about(unchanged).get(2)).startsWith("Purchase").endsWith(", 8 Oct 2026");

        // One purchase is for staff only, and only for someone who may open it.
        assertThat(ask(
                                b.t(),
                                owner,
                                OWNER,
                                RESTOCKS,
                                params("purchase_id", b.purchase().toString()))
                        .getStatusCode()
                        .value())
                .isEqualTo(422);
        ResponseEntity<JsonNode> notTheirs = ask(
                b.t(),
                UUID.randomUUID(),
                NO_PROFIT,
                RESTOCKS,
                params("purchase_id", b.purchase().toString(), "for_staff", "true"));
        assertThat(notTheirs.getStatusCode().value()).isEqualTo(404);
    }

    static int indexOf(List<Map<String, String>> rows, String item) {
        for (int i = 0; i < rows.size(); i++) {
            if (rows.get(i).containsValue(item)) {
                return i;
            }
        }
        throw new AssertionError("no row " + item);
    }
}
