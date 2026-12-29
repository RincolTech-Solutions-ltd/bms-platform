package com.rincoltech.bms.core.operations.internal;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.Map;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

/** What is kept of a request for good, and when a later one under the same key is the same entry (issue #1740, ADR-249). */
class SentFactsTest {

    static final String SHOP = "11111111-1111-4111-8111-111111111111";
    static final String ITEM = "22222222-2222-4222-8222-222222222222";
    static final String OTHER = "33333333-3333-4333-8333-333333333333";

    static final String EXPENSE = """
            {"branch_id": "%s", "amount_minor": 2000, "business_date": "2026-11-03", "paid_from": "cash", "party_id": null,
             "explanation": "Test words 0700000000"}""".formatted(SHOP);

    static JsonNode json(String text) {
        return JsonMapper.shared().readTree(text);
    }

    static boolean same(String first, String later) {
        // As it is read back from the table.
        return SentFacts.same(json(SentFacts.of(json(first)).toString()), json(later));
    }

    @Test
    void numbersDaysIdsAndChoicesAreKeptAndNoTypedText() {
        assertThat(SentFacts.of(json(EXPENSE))).isEqualTo(json("""
                {"branch_id": "%s", "amount_minor": 2000, "business_date": "2026-11-03", "paid_from": "cash", "party_id": null}""".formatted(SHOP)));
        assertThat(SentFacts.of(json("{\"request\": {\"csv\": \"Test Rice,5\"}, \"make_codes\": true}"))
                        .toString())
                .doesNotContain("Rice")
                .contains(JdbcIdempotency.sha256("Test Rice,5"));
    }

    @Test
    void theEntrySentAgainIsTheSame() {
        assertThat(same(EXPENSE, EXPENSE)).isTrue();
        assertThat(same("{\"lines\": [{\"qty\": 1.50}]}", "{\"lines\": [{\"qty\": 1.5}]}"))
                .isTrue();
    }

    /** A phone still holds the entry as it made it, so a field a release added is not in it, whatever that field starts as. */
    @Test
    void aFieldARequestGainedOrLostNeverMakesTheEntryAnotherOne() {
        for (String added : new String[] {"null", "false", "0", "[]", "{\"a\": null}"}) {
            assertThat(same(EXPENSE, EXPENSE.replace("{", "{\"new_field\": " + added + ", ")))
                    .as(added)
                    .isTrue();
        }
        assertThat(same(EXPENSE.replace("{", "{\"old_field\": 5, "), EXPENSE)).isTrue();
        assertThat(same(EXPENSE, EXPENSE.replace("2000", "\"2000\"")))
                .as("a field whose type changed")
                .isTrue();
    }

    @Test
    void aChangedAmountDayShopItemQuantityOrChoiceIsAnotherEntry() {
        Map<String, String> changes = Map.of(
                "2000",
                "20000",
                "2026-11-03",
                "2026-11-02",
                "\"2026-11-03\"",
                "null",
                SHOP,
                OTHER,
                "\"cash\"",
                "\"mobile_money\"");
        changes.forEach((from, to) ->
                assertThat(same(EXPENSE, EXPENSE.replace(from, to))).as(to).isFalse());
        assertThat(same(EXPENSE, EXPENSE.replace("\"party_id\": null", "\"party_id\": \"" + OTHER + "\"")))
                .isFalse();
        assertThat(same("{\"amount_minor\": 1}", "{\"amount_minor\": 1, \"supplier_id\": \"" + OTHER + "\"}"))
                .as("a field left out the first time")
                .isFalse();
        String lines = "{\"lines\": [{\"product_id\": \"" + ITEM + "\", \"qty\": 2}]}";
        assertThat(same(lines, lines.replace("2}", "3}"))).isFalse();
        assertThat(same(lines, lines.replace(ITEM, OTHER))).isFalse();
        assertThat(same(lines, lines.replace("}]", "}, {\"product_id\": \"" + OTHER + "\", \"qty\": 1}]")))
                .isFalse();
        assertThat(same("{\"csv\": \"a\"}", "{\"csv\": \"b\"}")).isFalse();
    }

    /** The phone leaves "paid from" out for shop cash, and other choices when they are not made. */
    @Test
    void aChoiceTakenAwayIsAnotherEntry() {
        String bank = EXPENSE.replace("\"cash\"", "\"bank\"");
        String shopCash = EXPENSE.replace("\"paid_from\": \"cash\",", "");
        assertThat(same(bank, shopCash)).isFalse();
        assertThat(same(shopCash, bank)).isFalse();
        assertThat(same(bank, bank)).isTrue();
        assertThat(same(shopCash, shopCash)).isTrue();
        String list = "{\"request\": {\"csv\": \"a\", \"paid_from\": \"cash\"}, \"make_codes\": true}";
        assertThat(same(list, list.replace(", \"paid_from\": \"cash\"", ""))).isFalse();
        assertThat(same(list, list)).isTrue();
        String count = "{\"commit\": true, \"lines\": []}";
        assertThat(same(count, count.replace("\"commit\": true, ", ""))).isFalse();
        String goods = "{\"lines\": [{\"qty\": 1, \"wholesale_prices\": [{\"price_minor\": 5}]}]}";
        assertThat(same(goods, "{\"lines\": [{\"qty\": 1}]}")).isFalse();
        assertThat(same("{\"commit\": false, \"acknowledged\": []}", "{}"))
                .as("nothing was said")
                .isTrue();
        String packs = "{\"purpose\": \"Typed words\", \"packs\": [{\"purpose\": \"buy\"}]}";
        assertThat(SentFacts.of(json(packs))).isEqualTo(json("{\"packs\": [{\"purpose\": \"buy\"}]}"));
        assertThat(same(packs, packs.replace("buy", "sell"))).isFalse();
        assertThat(same(packs, packs)).isTrue();
    }

    /** Typed words are not kept, so they alone do not make another entry: ADR-249 says so. */
    @Test
    void anotherExplanationAloneIsNotNoticed() {
        assertThat(same(EXPENSE, EXPENSE.replace("Test words", "Other words"))).isTrue();
    }

    static boolean copied(String answered, String withReason, String items, String request) {
        return SentFacts.same(
                json("{\"answered\": " + answered + ", \"with_reason\": " + withReason + ", \"items\": " + items + "}"),
                json(request));
    }

    @Test
    void aCopiedKeyIsComparedWithTheRecordAsItWasFirstAnswered() {
        String answered = "{\"amount_minor\": 2000, \"branch_id\": \"" + SHOP + "\"}";
        assertThat(copied(answered, "{}", "null", EXPENSE)).isTrue();
        assertThat(copied(answered, "{}", "null", EXPENSE.replace("2000", "3000")))
                .isFalse();
        // The server chose the shop and the amount (savings), so there is nothing to compare.
        assertThat(copied(answered, "{}", "null", "{\"branch_id\": null, \"amount_minor\": null}"))
                .isTrue();
        // A price change is one level down.
        assertThat(copied(
                        "{\"sell_minor\": 5}", "{}", "null", "{\"if_match\": \"1\", \"request\": {\"sell_minor\": 6}}"))
                .isFalse();
    }

    @Test
    void whereTheMoneyOfACopiedKeyCameFromIsComparedWhenItIsLeftOutToo() {
        String none = "{\"amount_minor\": 2000}";
        assertThat(copied("{\"paid_from\": \"bank\"}", "{}", "null", none)).isFalse();
        assertThat(copied("{\"paid_from\": \"cash\"}", "{}", "null", none))
                .as("the server answers cash to an expense without it")
                .isTrue();
        assertThat(copied("{\"paid_from\": \"cash\"}", "{}", "null", none.replace("}", ", \"paid_from\": \"bank\"}")))
                .isFalse();
        assertThat(copied("{\"paid_from\": \"cash\"}", "{}", "{\"\": 5}", "{\"qty\": 5, \"paid_from\": null}"))
                .as("a Quick add without it is opening stock")
                .isFalse();
    }

    @Test
    void theDayOfACopiedKeyIsComparedWhereItIsTheDaySent() {
        String day = "{\"purchased_on\": \"2026-11-03\"}";
        assertThat(copied("{}", day, "null", "{\"purchased_on\": \"2026-11-05\", \"date_reason\": null}"))
                .as("dated by the phone, not by the day sent")
                .isTrue();
        assertThat(copied("{}", day, "null", "{\"purchased_on\": \"2026-11-05\", \"date_reason\": \"  \"}"))
                .as("spaces are no reason")
                .isTrue();
        assertThat(copied("{}", day, "null", "{\"purchased_on\": \"2026-11-05\", \"date_reason\": \"Test\"}"))
                .isFalse();
        assertThat(copied("{}", day, "null", "{\"purchased_on\": \"2026-11-03\", \"date_reason\": \"Test\"}"))
                .isTrue();
    }

    @Test
    void theQuantitiesOfACopiedKeyAreAddedUpPerItem() {
        String items = "{\"" + ITEM + "\": 5.000}";
        String line = "{\"product_id\": \"" + ITEM + "\", ";
        assertThat(copied("{}", "{}", items, "{\"lines\": [" + line + "\"qty\": 2}, " + line + "\"qty\": 3}]}"))
                .isTrue();
        assertThat(copied(
                        "{}",
                        "{}",
                        items,
                        "{\"lines\": [" + line + "\"qty_by_branch\": [{\"qty\": 1}, {\"qty\": 4}]}]}"))
                .isTrue();
        assertThat(copied("{}", "{}", items, "{\"lines\": [" + line + "\"counted_qty\": 6}]}"))
                .isFalse();
        assertThat(copied("{}", "{}", items, "{\"lines\": []}")).isFalse();
        assertThat(copied("{}", "{}", "{\"\": 0}", "{\"qty\": null}")).isTrue();
        assertThat(copied("{}", "{}", "{\"\": 7}", "{\"shops\": [{\"qty\": 3}, {\"qty\": 4}]}"))
                .isTrue();
        assertThat(copied("{}", "{}", "{\"\": 7}", "{\"qty\": 70}")).isFalse();
    }
}
