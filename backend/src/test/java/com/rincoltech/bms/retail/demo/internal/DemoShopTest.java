package com.rincoltech.bms.retail.demo.internal;

import static org.assertj.core.api.Assertions.assertThat;

import java.io.IOException;
import java.math.BigDecimal;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

/**
 * The demo business shows the shop of the help videos (issue #1106, ADR-163 decision 1; ADR-162): the items, prices and
 * stock here are the ones of {@code frontend/src/api/retail-mock-demo-shop.ts}, and the export a reset writes is the same
 * for the same day and leaves exactly that stock. Only the names differ: the demo business keeps its Demo names,
 * the videos show plain shop names (ADR-183 decision 10).
 */
class DemoShopTest {

    static final Path VIDEO_SEED = Path.of("../frontend/src/api/retail-mock-demo-shop.ts");

    static final Pattern PRODUCT =
            Pattern.compile("\\['(DS\\d\\d)', '([^']+)', '([^']+)', '([^']+)', (\\d+), (\\d+)\\]");

    static final Pattern STOCK = Pattern.compile("(DS\\d\\d): \\[(\\d+), (\\d+)\\]");

    @Test
    void frDemo01_theItemsAndStockAreTheHelpVideosDemoShop() throws IOException {
        String ts = Files.readString(VIDEO_SEED);
        List<DemoShop.Item> fromVideos = new ArrayList<>();
        Map<String, int[]> stock = new HashMap<>();
        Matcher s = STOCK.matcher(ts);
        while (s.find()) {
            stock.put(s.group(1), new int[] {Integer.parseInt(s.group(2)), Integer.parseInt(s.group(3))});
        }
        Matcher m = PRODUCT.matcher(ts);
        while (m.find()) {
            int[] held = stock.get(m.group(1));
            fromVideos.add(new DemoShop.Item(
                    m.group(1),
                    m.group(2),
                    m.group(3),
                    m.group(4),
                    Long.parseLong(m.group(5)),
                    Long.parseLong(m.group(6)),
                    held[0],
                    held[1]));
        }
        assertThat(DemoShop.ITEMS).isEqualTo(fromVideos);
        // The names differ by design (ADR-183 decision 10): the demo business says it is a demo, a video shows plain
        // shop names. Both stay fabricated.
        assertThat(ts).contains("fabricated: true").doesNotContain("'" + DemoShop.SHOP_NAME + "'");
        assertThat(DemoShop.SHOP_NAME).startsWith("Demo ");
    }

    @Test
    void frDemo01_theSameDayWritesTheSameExportAndItLeavesTheShopsStock(@TempDir Path a, @TempDir Path b)
            throws IOException {
        LocalDate day = LocalDate.of(2026, 12, 14);
        new DemoShopExport(day).write(a);
        new DemoShopExport(day).write(b);
        try (var files = Files.list(a)) {
            for (Path f : files.toList()) {
                assertThat(Files.readString(b.resolve(f.getFileName()))).isEqualTo(Files.readString(f));
            }
        }

        JsonMapper json = JsonMapper.builder().build();
        Map<String, BigDecimal> held = new HashMap<>();
        for (String line : Files.readAllLines(a.resolve("purchases.jsonl"))) {
            JsonNode p = json.readTree(line);
            p.get("qty_by_branch")
                    .properties()
                    .forEach(e -> held.merge(
                            e.getKey() + ":" + p.get("product_code").asString(),
                            new BigDecimal(e.getValue().asString()),
                            BigDecimal::add));
        }
        for (String line : Files.readAllLines(a.resolve("sales.jsonl"))) {
            JsonNode r = json.readTree(line);
            held.merge(
                    r.get("branch").asString() + ":" + r.get("product_code").asString(),
                    new BigDecimal(r.get("qty").asString()).negate(),
                    BigDecimal::add);
            assertThat(LocalDate.parse(r.get("sold_at").asString().substring(0, 10)))
                    .isBefore(day);
        }
        for (String line : Files.readAllLines(a.resolve("usage.jsonl"))) {
            JsonNode r = json.readTree(line);
            held.merge(
                    r.get("branch").asString() + ":" + r.get("product_code").asString(),
                    new BigDecimal(r.get("qty").asString()).negate(),
                    BigDecimal::add);
        }
        for (String line : Files.readAllLines(a.resolve("balances.jsonl"))) {
            JsonNode r = json.readTree(line);
            assertThat(held.get(r.get("branch").asString() + ":"
                            + r.get("product_code").asString()))
                    .as(line)
                    .isEqualByComparingTo(r.get("qty").asString());
        }
        assertThat(Files.readString(a.resolve("sales.jsonl"))).contains("\"payment_method\":\"credit\"");
        // Fabricated phones only.
        assertThat(Files.readString(a.resolve("customers.jsonl"))).containsPattern("\\+2567000000\\d\\d");
    }
}
