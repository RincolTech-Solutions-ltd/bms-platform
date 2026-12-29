package com.rincoltech.bms.core.operations.internal;

import java.math.BigDecimal;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeMap;
import java.util.regex.Pattern;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.node.ArrayNode;
import tools.jackson.databind.node.JsonNodeFactory;
import tools.jackson.databind.node.ObjectNode;

/**
 * What an entry said when it was sent, kept for good beside its key (issue #1740, ADR-249 decision 4), so that another entry
 * sent under the same key later is told from the same one. The facts are the request's numbers, days, ids, yes or no and
 * the few words of {@link #CODES}; a list of items is kept as its SHA-256. No other text of the request is kept: it can hold
 * a name or a phone number.
 *
 * <p>Not a hash of the request, which inside the 7 days is enough: a field added by a release, or a data key retired, would
 * give the phone's own entry another hash, and it would be refused though it is recorded. Here a field is compared by name,
 * and one that says nothing on either side (left out, null, false, 0, empty) decides nothing. Nor does a kept field that the
 * request does not have any more, except those of {@link #LEFT_OUT}.
 */
final class SentFacts {

    /** The texts that are one of a few fixed words, never typed: how it was paid, used or damaged, what a package is for. */
    private static final Set<String> CODES = Set.of("method", "payment_method", "paid_from", "kind", "packs.purpose");

    /**
     * The fields a request leaves out when they are not given (JsonInclude NON_NULL; every other field is written as null),
     * beside {@link #CODES}. One that was sent and is missing now was taken away by the person: a wholesale price of a box, then
     * of the piece. A release may not take one of these away from a request while phones may still hold entries with it.
     * SentFactsTest finds them in the requests and fails for one that is not here.
     */
    static final Set<String> LEFT_OUT = Set.of(
            "supplier_id",
            "shops",
            "wholesale_list_id",
            "wholesale_list_ref",
            "wholesale_prices",
            "unit_id",
            "price_minor",
            "clear",
            "commit",
            "acknowledged");

    /** The text of a list of items (POST /retail/products/import). */
    private static final String LIST = "csv";

    /** V203 made the facts of a key it copied from the stored answer, as the request itself was never kept. */
    static final String ANSWERED = "answered";

    private static final String WITH_REASON = "with_reason";
    private static final String ITEMS = "items";

    private static final Pattern ID =
            Pattern.compile("[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}");
    private static final Pattern DAY = Pattern.compile("\\d{4}-\\d{2}-\\d{2}");

    private SentFacts() {}

    static JsonNode of(JsonNode request) {
        JsonNode kept = fact("", request);
        return kept == null ? JsonNodeFactory.instance.objectNode() : kept;
    }

    /** The value as it is kept, or null for a text that is not. */
    private static JsonNode fact(String name, JsonNode value) {
        if (value.isObject()) {
            ObjectNode out = JsonNodeFactory.instance.objectNode();
            for (Map.Entry<String, JsonNode> field : value.properties()) {
                // A withdrawal's or an advance's purpose is typed; a package's is a choice.
                boolean choice = name.equals("packs") && field.getKey().equals("purpose");
                JsonNode kept = fact(choice ? "packs.purpose" : field.getKey(), field.getValue());
                if (kept != null) {
                    out.set(field.getKey(), kept);
                }
            }
            return out;
        }
        if (value.isArray()) {
            ArrayNode out = JsonNodeFactory.instance.arrayNode();
            for (JsonNode element : value) {
                JsonNode kept = fact(name, element);
                if (kept != null) {
                    out.add(kept);
                }
            }
            return out;
        }
        if (!value.isString()) {
            return value;
        }
        String text = value.asString();
        if (LIST.equals(name)) {
            return JsonNodeFactory.instance.stringNode(JdbcIdempotency.sha256(text));
        }
        return CODES.contains(name)
                        || ID.matcher(text).matches()
                        || DAY.matcher(text).matches()
                ? value
                : null;
    }

    /** Whether the request is the entry the facts were kept of. */
    static boolean same(JsonNode kept, JsonNode request) {
        return kept.has(ANSWERED) ? sameAsAnswered(kept, request) : agree(kept, of(request));
    }

    private static boolean agree(JsonNode kept, JsonNode sent) {
        if (kept.isNull() || sent.isNull()) {
            return kept.isNull() && sent.isNull();
        }
        if (kept.isObject() && sent.isObject()) {
            return kept.properties().stream()
                            .allMatch(f -> sent.has(f.getKey())
                                    ? agree(f.getValue(), sent.get(f.getKey()))
                                    : !takenAway(f.getKey()) || saysNothing(f.getValue()))
                    && sent.properties().stream().allMatch(f -> kept.has(f.getKey()) || saysNothing(f.getValue()));
        }
        if (kept.isArray() && sent.isArray()) {
            boolean same = kept.size() == sent.size();
            for (int i = 0; same && i < kept.size(); i++) {
                same = agree(kept.get(i), sent.get(i));
            }
            return same;
        }
        if (kept.isNumber() && sent.isNumber()) {
            return kept.decimalValue().compareTo(sent.decimalValue()) == 0;
        }
        // A field whose type a release changed cannot be compared, and decides nothing.
        return kept.getNodeType() != sent.getNodeType() || kept.equals(sent);
    }

    private static boolean takenAway(String field) {
        return CODES.contains(field) || LEFT_OUT.contains(field);
    }

    /** What a field a release added holds when an older phone sends its entry, which does not know the field. */
    private static boolean saysNothing(JsonNode value) {
        if (value.isContainer()) {
            return value.valueStream().allMatch(SentFacts::saysNothing);
        }
        return value.isNull()
                || (value.isBoolean() && !value.asBoolean())
                || (value.isNumber() && value.decimalValue().signum() == 0);
    }

    /**
     * A key V203 copied: what the record said when it was made. A field the request leaves out was filled in by the server,
     * so it decides nothing. {@code with_reason} holds a day that is the day sent only when the reason for it was sent too:
     * without one the day an entry was made on the phone is recorded instead (OfflineEntry). Where the money came from is
     * told by its absence too: an expense without it is paid from shop cash, a Quick add without it paid nothing.
     */
    private static boolean sameAsAnswered(JsonNode kept, JsonNode sent) {
        JsonNode request = sent.path("request").isObject() ? sent.get("request") : sent;
        return given(kept.get(ANSWERED), request)
                && samePaidFrom(kept, request)
                && (!hasReason(request) || given(kept.path(WITH_REASON), request))
                && (!kept.path(ITEMS).isObject() || quantities(kept.get(ITEMS)).equals(perItem(request)));
    }

    private static boolean hasReason(JsonNode request) {
        JsonNode reason = request.path("date_reason");
        return reason.isString() && !reason.asString().isBlank();
    }

    private static boolean samePaidFrom(JsonNode kept, JsonNode request) {
        JsonNode from = kept.get(ANSWERED).path("paid_from");
        boolean named = request.path("paid_from").isString();
        if (kept.path(ITEMS).has("")) {
            // The answer of a Quick add always says how it was paid.
            return from.isString() == named;
        }
        return !from.isString() || named || from.asString().equals("cash");
    }

    private static boolean given(JsonNode answered, JsonNode request) {
        return answered.properties().stream()
                .allMatch(f -> request.path(f.getKey()).isMissingNode()
                        || request.get(f.getKey()).isNull()
                        || agree(f.getValue(), request.get(f.getKey())));
    }

    private static Map<String, BigDecimal> quantities(JsonNode items) {
        Map<String, BigDecimal> all = new TreeMap<>();
        items.properties()
                .forEach(i -> all.put(i.getKey(), i.getValue().decimalValue().stripTrailingZeros()));
        return all;
    }

    /** The quantity of each item over every line and shop that names it, as V203 adds them up; a Quick add has no lines. */
    private static Map<String, BigDecimal> perItem(JsonNode request) {
        Map<String, BigDecimal> all = new TreeMap<>();
        if (request.path("lines").isArray()) {
            request.get("lines")
                    .forEach(line -> all.merge(line.path("product_id").asString(""), quantity(line), BigDecimal::add));
        } else {
            all.put("", quantity(request));
        }
        all.replaceAll((item, qty) -> qty.stripTrailingZeros());
        return all;
    }

    private static BigDecimal quantity(JsonNode line) {
        BigDecimal qty = number(line.path("qty")).add(number(line.path("counted_qty")));
        for (String shops : List.of("qty_by_branch", "shops")) {
            for (JsonNode shop : line.path(shops)) {
                qty = qty.add(number(shop.path("qty")));
            }
        }
        return qty;
    }

    private static BigDecimal number(JsonNode n) {
        return n.isNumber() ? n.decimalValue() : BigDecimal.ZERO;
    }
}
