package com.rincoltech.bms.retail.catalogue;

import static com.rincoltech.bms.retail.RetailTestSupport.ADMIN;
import static com.rincoltech.bms.retail.RetailTestSupport.SALES;
import static org.assertj.core.api.Assertions.assertThat;

import com.rincoltech.bms.IntegrationTest;
import com.rincoltech.bms.TestDatabase;
import com.rincoltech.bms.retail.RetailTestSupport;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.resttestclient.TestRestTemplate;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import tools.jackson.databind.JsonNode;

/** The CSV product import for a new client (#146): dry run, apply, idempotency, permissions. Fabricated rows. */
class RetailProductImportIT extends IntegrationTest {

    static final String ADMINISTRATOR = ADMIN + ",core.settings.manage";
    // Review of #1163, must-fix 1 (ADR-174): every row that makes an item carries its buying price.
    static final String HEADER = "code,description,category,unit,cost price,sell price";

    @Autowired
    TestRestTemplate http;

    TestDatabase.Fixture t;
    RetailTestSupport api;

    @BeforeEach
    void setUp() {
        t = TestDatabase.tenant("retail-imp", false, true);
        api = new RetailTestSupport(http, t);
    }

    ResponseEntity<JsonNode> run(String csv, boolean dry, String permissions) {
        return api.post("/products/import?dry_run=" + dry, Map.of("csv", csv), permissions);
    }

    long products() {
        return TestDatabase.owner()
                .sql("SELECT count(*) FROM retail_products WHERE tenant_id = ?")
                .param(t.tenantId())
                .query(Long.class)
                .single();
    }

    @Test
    void aDryRunReportsAddedSkippedAndErrorsAndChangesNothing() {
        api.product("IMP-OLD", 100, 200);
        long before = products();
        String csv = HEADER + "\n"
                + "IMP-1,Test cable,Cables,roll,9000,\"12,000\"\n"
                + "imp-old,Test existing,Cables,roll,300,500\n"
                + "IMP-2,Test bulb,Lighting,piece,100,abc\n"
                + "IMP-1,Test cable again,Cables,roll,9000,13000\n"
                + "\n"
                + "IMP-3,\"Test, with comma\",Lighting,piece,600,900\n";
        ResponseEntity<JsonNode> dry = run(csv, true, ADMINISTRATOR);
        assertThat(dry.getStatusCode()).isEqualTo(HttpStatus.OK);
        JsonNode body = dry.getBody();
        assertThat(body.get("dry_run").asBoolean()).isTrue();
        assertThat(body.get("added").asInt()).isEqualTo(2);
        assertThat(body.get("skipped").asInt()).isEqualTo(2);
        assertThat(body.get("errors").asInt()).isEqualTo(1);
        assertThat(body.get("rows_read").asInt()).isEqualTo(5);
        assertThat(body.get("rows").get(2).get("outcome").asString()).isEqualTo("error");
        assertThat(body.get("rows").get(2).get("line").asInt()).isEqualTo(4);
        assertThat(body.get("categories_created").toString()).contains("Lighting");
        assertThat(products()).isEqualTo(before);
    }

    @Test
    void anApplyWithAnErrorRowAddsNothing() {
        long before = products();
        ResponseEntity<JsonNode> r = run(
                HEADER + "\nIMP-1,Test cable,Cables,roll,60,100\nIMP-2,Test,Cables,roll,60,x\n", false, ADMINISTRATOR);
        assertThat(r.getStatusCode()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        assertThat(r.getBody().get("code").asString()).isEqualTo("import_has_errors");
        assertThat(products()).isEqualTo(before);
    }

    @Test
    void anApplyAddsItemsCreatesCategoriesAndUnitsAndIsIdempotentOnTheCode() {
        // A tab separated paste from a spreadsheet, with a byte order mark, a no-break space and a full-width code.
        String csv = "﻿" + HEADER.replace(',', '\t') + "\n"
                + " IMP-A \tTest cable\tCables\troll\t9000\t12000\n"
                + "ＩＭＰ-B\tTest bulb\tlighting\tPiece\t600\t900\n";
        ResponseEntity<JsonNode> first = run(csv, false, ADMINISTRATOR);
        assertThat(first.getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(first.getBody().get("added").asInt()).isEqualTo(2);
        assertThat(first.getBody().get("categories_created")).hasSize(2);
        assertThat(api.get("/products?query=imp-a", ADMIN).getBody().get("items"))
                .hasSize(1);
        assertThat(api.get("/products?query=IMP-B", ADMIN).getBody().get("items"))
                .hasSize(1);
        assertThat(api.get("/categories", ADMIN).getBody().get("items")).hasSize(2);
        long after = products();

        ResponseEntity<JsonNode> again = run(csv.replace("12000", "99999"), false, ADMINISTRATOR);
        assertThat(again.getBody().get("added").asInt()).isZero();
        assertThat(again.getBody().get("skipped").asInt()).isEqualTo(2);
        assertThat(again.getBody().get("categories_created")).isEmpty();
        assertThat(products()).isEqualTo(after);
        assertThat(api.get("/products?query=imp-a", ADMIN)
                        .getBody()
                        .get("items")
                        .get(0)
                        .get("sell_minor")
                        .asLong())
                .isEqualTo(12_000);

        String audited = TestDatabase.owner()
                .sql("SELECT string_agg(cast(data AS text), ' ') FROM audit_log WHERE tenant_id = ?"
                        + " AND action IN ('retail.product.created', 'retail.product.imported')")
                .param(t.tenantId())
                .query(String.class)
                .single();
        assertThat(audited).contains("\"added\"").doesNotContain("cost");
    }

    @Test
    void whoeverMayManageTheCatalogueMayImportAsOnQuickAdd() {
        // Issue #870: the owner's stock manager imports as they Quick add; core.settings.manage is no longer needed.
        String csv = HEADER + "\nIMP-1,Test cable,Cables,roll,60,100\n";
        assertThat(run(csv, true, SALES + ",core.settings.manage").getStatusCode())
                .isEqualTo(HttpStatus.FORBIDDEN);
        assertThat(products()).isZero();
        assertThat(run(csv, false, ADMIN).getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(products()).isEqualTo(1);
    }

    @Test
    void theCostColumnIsAcceptedOnlyWithProfitRead() {
        String csv = HEADER + "\nIMP-1,Test cable,Cables,roll,700,1000\n";
        String noProfit = "retail.catalogue.manage,retail.stock.read,core.settings.manage";
        ResponseEntity<JsonNode> refused = run(csv, true, noProfit);
        assertThat(refused.getStatusCode()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        assertThat(refused.getBody().get("code").asString()).isEqualTo("cost_not_allowed");
        // Issue #1161 (ADR-174): without buying prices no item is added at all.
        ResponseEntity<JsonNode> noItems =
                run("code,description,category,unit,sell price\nIMP-1,Test cable,Cables,roll,1000\n", false, noProfit);
        assertThat(noItems.getStatusCode()).isEqualTo(HttpStatus.FORBIDDEN);
        assertThat(noItems.getBody().get("code").asString()).isEqualTo("add_item_needs_buying_prices");

        assertThat(run(csv.replace("IMP-1", "IMP-2").replace("Test cable", "Test cable two"), false, ADMINISTRATOR)
                        .getStatusCode())
                .isEqualTo(HttpStatus.OK);
        JsonNode item =
                api.get("/products?query=IMP-2", ADMIN).getBody().get("items").get(0);
        assertThat(item.get("cost_minor").asLong()).isEqualTo(700);
        JsonNode plain = api.get("/products?query=IMP-2", "retail.stock.read")
                .getBody()
                .get("items")
                .get(0);
        assertThat(plain.has("cost_minor")).isFalse();
        ResponseEntity<JsonNode> below = run(
                csv.replace("IMP-1", "IMP-3")
                        .replace("Test cable", "Test cable three")
                        .replace("700,1000", "700,600"),
                true,
                ADMINISTRATOR);
        // Issue #870: selling below buying is a warning on the row, never a refusal.
        assertThat(below.getBody().get("errors").asInt()).isZero();
        assertThat(below.getBody().toString()).contains("The selling price is below the buying price.");
    }

    @Test
    void theBuyingPriceAndSellingPriceHeadersTheHelpNamesAreRead() {
        // #494: the import help names the columns buying price and selling price, in that order.
        String csv = "code,description,category,unit,buying price,selling price\nIMP-9,Test lamp,Bulbs,pc,700,1000\n";
        assertThat(run(csv, false, ADMINISTRATOR).getStatusCode()).isEqualTo(HttpStatus.OK);
        JsonNode item =
                api.get("/products?query=IMP-9", ADMIN).getBody().get("items").get(0);
        assertThat(item.get("cost_minor").asLong()).isEqualTo(700);
        assertThat(item.get("sell_minor").asLong()).isEqualTo(1000);
        ResponseEntity<JsonNode> missing =
                run("code,description,category,unit\nIMP-8,Test,Bulbs,pc\n", true, ADMINISTRATOR);
        assertThat(missing.getBody().toString()).contains("needs a column called selling price");
        ResponseEntity<JsonNode> bad = run(
                "code,description,category,unit,buying price,selling price\nIMP-7,Test lamp two,Bulbs,pc,900,800\n",
                true,
                ADMINISTRATOR);
        assertThat(bad.getBody().get("errors").asInt()).isZero();
        assertThat(bad.getBody().toString()).contains("The selling price is below the buying price.");
    }

    // JUSTIFICATION-A3: the review of #1163 (must-fix 1) asks a test that a plain file, with no qty column, needs the
    // buying price too.
    @Test
    void aPlainFileMakesNoItemWithoutItsBuyingPriceForWhoeverSeesBuyingPrices() {
        // Review of #1163, must-fix 1 (ADR-174): a manager who sees buying prices but may not count stock sends a list
        // with no qty column. Every row that makes an item still needs its buying price.
        String manager = "retail.catalogue.manage,retail.stock.read,retail.profit.read";
        api.product("IMP-OLD", 100, 200);
        String noColumn = "code,description,category,unit,sell price\n"
                + "IMP-1,Test plain mop,Cleaning,piece,1500\n"
                + "IMP-OLD,Test old one,Cleaning,piece,1500\n";
        JsonNode dry = run(noColumn, true, manager).getBody();
        assertThat(dry.get("errors").asInt()).as("%s", dry).isEqualTo(1);
        assertThat(dry.get("added").asInt()).isZero();
        assertThat(dry.get("rows").get(0).get("message").asString())
                .isEqualTo("Add a buying price column: every item is added with what you paid for one.");
        // A row that makes no item (the code is there already) is skipped as before, with or without a price.
        assertThat(dry.get("rows").get(1).get("outcome").asString()).isEqualTo("skipped");

        String blankOrZero = HEADER
                + "\nIMP-2,Test plain bucket,Cleaning,piece,,1500\nIMP-3,Test plain broom,Cleaning,piece,0,900\n";
        // The check (dry run) names the problem on each row; the apply refuses the list and adds nothing.
        JsonNode checked = run(blankOrZero, true, manager).getBody();
        assertThat(checked.get("errors").asInt()).as("%s", checked).isEqualTo(2);
        for (int i = 0; i < 2; i++) {
            JsonNode row = checked.get("rows").get(i);
            assertThat(row.get("outcome").asString()).isEqualTo("error");
            assertThat(row.get("message").asString())
                    .isEqualTo("Type the buying price: every item is added with what you paid for one.");
        }
        ResponseEntity<JsonNode> applied = run(blankOrZero, false, manager);
        assertThat(applied.getStatusCode()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        assertThat(applied.getBody().get("code").asString()).isEqualTo("import_has_errors");
        assertThat(products()).isEqualTo(1);

        String withPrices = blankOrZero.replace(",,1500", ",900,1500").replace(",0,900", ",600,900");
        ResponseEntity<JsonNode> priced = run(withPrices, false, manager);
        assertThat(priced.getStatusCode()).as("%s", priced.getBody()).isEqualTo(HttpStatus.OK);
        assertThat(priced.getBody().get("added").asInt()).isEqualTo(2);
        assertThat(api.get("/products?query=IMP-3", ADMIN)
                        .getBody()
                        .get("items")
                        .get(0)
                        .get("cost_minor")
                        .asLong())
                .isEqualTo(600);
    }

    @Test
    void aFileWithoutTheRequiredColumnsIsRefusedInPlainWords() {
        ResponseEntity<JsonNode> r = run("code,description\nIMP-1,Test\n", true, ADMINISTRATOR);
        assertThat(r.getStatusCode()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        assertThat(r.getBody().toString()).contains("needs a column called category");
    }

    @Test
    void anotherTenantsCodesAreNotSeen() {
        api.product("IMP-SAME", 100, 200);
        TestDatabase.Fixture other = TestDatabase.tenant("retail-imp-2", false, true);
        RetailTestSupport theirs = new RetailTestSupport(http, other);
        ResponseEntity<JsonNode> r = theirs.post(
                "/products/import?dry_run=true",
                Map.of("csv", HEADER + "\nIMP-SAME,Test,Cables,roll,60,100\n"),
                ADMINISTRATOR);
        assertThat(r.getBody().get("added").asInt()).isEqualTo(1);
        assertThat(r.getBody().get("skipped").asInt()).isZero();
    }

    @Test
    void twoSpellingsOfOneNewCategoryAndUnitAreOneRowInTheDryRunAndTheApply() {
        String csv = HEADER + "\nIMP-1,Test cola,Drinks,Crate,60,100\nIMP-2,Test juice,drinks ,crate,150,200\n";
        JsonNode dry = run(csv, true, ADMINISTRATOR).getBody();
        assertThat(dry.get("errors").asInt()).isZero();
        assertThat(dry.get("categories_created")).hasSize(1);
        assertThat(dry.get("categories_created").get(0).asString()).isEqualTo("Drinks");
        assertThat(dry.get("units_created")).hasSize(1);
        assertThat(dry.get("units_created").get(0).asString()).isEqualTo("Crate");

        ResponseEntity<JsonNode> applied = run(csv, false, ADMINISTRATOR);
        assertThat(applied.getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(applied.getBody().get("added").asInt()).isEqualTo(2);
        assertThat(applied.getBody().get("categories_created")).hasSize(1);
        assertThat(api.get("/categories", ADMIN).getBody().get("items")).hasSize(1);
        assertThat(api.get("/units", ADMIN).getBody().get("items")).hasSize(1);
        assertThat(products()).isEqualTo(2);
    }

    /** Review of #715 (issue #698): spaces inside a name and another spelling of a unit find what the shop has. */
    @Test
    void anExistingCategoryWithOtherSpacingAndAUnitInAnotherSpellingAreMatched() {
        api.category("Test Cables");
        api.unit("Piece");
        String csv = HEADER + "\nIMP-1,Test flex,Test  Cables,pcs,60,100\nIMP-2,Test twin,test   cables ,PC,150,200\n";
        JsonNode dry = run(csv, true, ADMINISTRATOR).getBody();
        assertThat(dry.get("errors").asInt()).isZero();
        assertThat(dry.get("categories_created")).isEmpty();
        assertThat(dry.get("units_created")).isEmpty();
        ResponseEntity<JsonNode> applied = run(csv, false, ADMINISTRATOR);
        assertThat(applied.getStatusCode()).as("%s", applied.getBody()).isEqualTo(HttpStatus.OK);
        assertThat(applied.getBody().get("added").asInt()).isEqualTo(2);
        assertThat(api.get("/categories", ADMIN).getBody().get("items")).hasSize(1);
        assertThat(api.get("/units", ADMIN).getBody().get("items")).hasSize(1);

        // Two new spellings in one file, spaces apart, make one category.
        String two = HEADER + "\nIMP-3,Test glue,Test  Glues,pcs,60,100\nIMP-4,Test tape,test glues,pcs,150,200\n";
        JsonNode planned = run(two, true, ADMINISTRATOR).getBody();
        assertThat(planned.get("categories_created")).hasSize(1);
        assertThat(run(two, false, ADMINISTRATOR).getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(api.get("/categories", ADMIN).getBody().get("items")).hasSize(2);
    }

    @Test
    void anExistingCategoryAndUnitAreMatchedIgnoringCase() {
        api.category("Drinks");
        api.unit("Crate");
        String csv = HEADER + "\nIMP-1,Test cola,DRINKS,crate,60,100\n";
        JsonNode dry = run(csv, true, ADMINISTRATOR).getBody();
        assertThat(dry.get("categories_created")).isEmpty();
        assertThat(dry.get("units_created")).isEmpty();
        assertThat(run(csv, false, ADMINISTRATOR).getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(api.get("/categories", ADMIN).getBody().get("items")).hasSize(1);
        assertThat(api.get("/units", ADMIN).getBody().get("items")).hasSize(1);
    }

    @Test
    void aSwitchedOffCategoryOrUnitIsAnErrorOnThatRowInTheDryRunAndTheApply() {
        UUID category = api.category("Old Drinks");
        UUID unit = api.unit("Old Crate");
        TestDatabase.owner()
                .sql("UPDATE retail_categories SET active = false WHERE id = ?")
                .param(category)
                .update();
        TestDatabase.owner()
                .sql("UPDATE retail_units SET active = false WHERE id = ?")
                .param(unit)
                .update();
        String csv = HEADER + "\nIMP-1,Test cola,old drinks,piece,60,100\nIMP-2,Test juice,Cables,OLD CRATE,150,200\n"
                + "IMP-3,Test fine,Cables,piece,200,300\n";
        JsonNode dry = run(csv, true, ADMINISTRATOR).getBody();
        assertThat(dry.get("errors").asInt()).isEqualTo(2);
        assertThat(dry.get("added").asInt()).isEqualTo(1);
        assertThat(dry.get("rows").get(0).get("message").asString())
                .contains("Line 2")
                .contains("old drinks")
                .contains("switched off");
        assertThat(dry.get("rows").get(1).get("message").asString())
                .contains("OLD CRATE")
                .contains("switched off");
        ResponseEntity<JsonNode> applied = run(csv, false, ADMINISTRATOR);
        assertThat(applied.getStatusCode()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        assertThat(applied.getBody().get("code").asString()).isEqualTo("import_has_errors");
        assertThat(products()).isZero();
    }

    @Test
    void pricesAreReadInMajorUnitsWithTheTenantCurrencyExponent() {
        String csv = HEADER
                + "\nIMP-1,Test whole,Cables,roll,9000,\"12,000\"\nIMP-2,Test decimal,Cables,roll,9000,12000.50\n";
        JsonNode ugx = run(csv, true, ADMINISTRATOR).getBody();
        assertThat(ugx.get("added").asInt()).isEqualTo(1);
        assertThat(ugx.get("errors").asInt()).isEqualTo(1);
        assertThat(ugx.get("rows").get(1).get("message").asString()).contains("whole number");
        assertThat(run(csv.replace("12000.50", "13000"), false, ADMINISTRATOR).getStatusCode())
                .isEqualTo(HttpStatus.OK);
        assertThat(api.get("/products?query=IMP-1", ADMIN)
                        .getBody()
                        .get("items")
                        .get(0)
                        .get("sell_minor")
                        .asLong())
                .isEqualTo(12_000);
    }

    @Test
    void aTwoDecimalCurrencyTenantImportsDecimalsAsMinorUnits() {
        TestDatabase.owner()
                .sql("UPDATE tenants SET currency = 'KES' WHERE id = ?")
                .param(t.tenantId())
                .update();
        String csv = HEADER + "\nIMP-1,Test whole,Cables,roll,90,120\nIMP-2,Test decimal,Cables,roll,900,\"1,200.50\"\n"
                + "IMP-3,Test too fine,Cables,roll,5,10.505\n";
        JsonNode dry = run(csv, true, ADMINISTRATOR).getBody();
        assertThat(dry.get("added").asInt()).isEqualTo(2);
        assertThat(dry.get("errors").asInt()).isEqualTo(1);
        assertThat(run(csv.replace("10.505", "10.50"), false, ADMINISTRATOR).getStatusCode())
                .isEqualTo(HttpStatus.OK);
        assertThat(api.get("/products?query=IMP-1", ADMIN)
                        .getBody()
                        .get("items")
                        .get(0)
                        .get("sell_minor")
                        .asLong())
                .isEqualTo(12_000);
        assertThat(api.get("/products?query=IMP-2", ADMIN)
                        .getBody()
                        .get("items")
                        .get(0)
                        .get("sell_minor")
                        .asLong())
                .isEqualTo(120_050);
    }
}
