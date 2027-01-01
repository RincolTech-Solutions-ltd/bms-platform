package com.rincoltech.bms.retail;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.function.BiFunction;
import java.util.stream.Collectors;
import tools.jackson.databind.JsonNode;

/**
 * Walks every step of a report opened by its levels (issue #1861) over the server's own answers: each group is opened with the filters the
 * screen sends, and the rows under it must add up to the amount of the row that was tapped, down to the last level.
 */
public final class LevelsAddUp {

    private static final Map<String, String> FILTER = Map.of(
            "branch", "branch_id",
            "seller", "seller_id",
            "supplier", "supplier_id",
            "category", "category_id",
            "item", "item_id",
            "person", "person_id");

    private LevelsAddUp() {}

    /**
     * @param read the answer of a level under a query string of filters
     * @param amount the field each row shows
     * @return how many groups were opened, so a walk over nothing never passes for one that was made
     */
    public static int walk(BiFunction<String, String, JsonNode> read, List<String> chain, String amount) {
        return under(read, chain, amount, new LinkedHashMap<>(), null);
    }

    private static int under(
            BiFunction<String, String, JsonNode> read,
            List<String> chain,
            String amount,
            Map<String, String> filters,
            Long above) {
        if (chain.isEmpty()) {
            return 0;
        }
        String level = chain.getFirst();
        String query = filters.entrySet().stream()
                .map(e -> e.getKey() + "=" + e.getValue())
                .collect(Collectors.joining("&"));
        JsonNode answer = read.apply(level, query);
        assertThat(answer.path("has_more").asBoolean())
                .as("every row is in hand")
                .isFalse();
        long sum = 0;
        int opened = 0;
        for (JsonNode group : answer.get("items")) {
            long total = group.path(amount).asLong();
            sum += total;
            // A group of voided records alone has no amount to open.
            if (total == 0) {
                continue;
            }
            Map<String, String> next = new LinkedHashMap<>(filters);
            if (FILTER.containsKey(level)) {
                next.put(FILTER.get(level), group.get("key").asString());
            } else {
                next.put("from", group.get("from").asString());
                next.put("to", group.get("to").asString());
            }
            opened += 1 + under(read, chain.subList(1, chain.size()), amount, next, total);
        }
        if (above != null) {
            assertThat(sum).as("the %s rows under %s", level, query).isEqualTo(above);
        }
        return opened;
    }
}
