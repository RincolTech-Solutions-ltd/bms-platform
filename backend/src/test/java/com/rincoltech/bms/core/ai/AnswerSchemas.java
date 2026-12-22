package com.rincoltech.bms.core.ai;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.HashSet;
import java.util.Map;
import java.util.Set;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

/**
 * Checks the answer schema of an AI caller (ADR-209): it holds only the keywords every strict provider takes, every object
 * requires all its properties and allows no others, and an answer the caller's own reader accepts has its shape.
 */
public final class AnswerSchemas {

    private static final Set<String> KEYWORDS =
            Set.of("type", "properties", "required", "additionalProperties", "items", "enum");
    private static final JsonMapper JSON = JsonMapper.builder().build();

    private AnswerSchemas() {}

    /** @param answer an answer of the shape the prompt asks for */
    public static void check(String schema, String answer) {
        JsonNode root = JSON.readTree(schema);
        assertThat(root.get("type").asString()).isEqualTo("object");
        strict(root);
        assertThat(fits(root, JSON.readTree(answer))).as(answer).isTrue();
    }

    private static void strict(JsonNode s) {
        Set<String> names = names(s);
        assertThat(KEYWORDS).containsAll(names);
        if (s.has("properties")) {
            assertThat(s.get("additionalProperties").isBoolean()).isTrue();
            assertThat(s.get("additionalProperties").asBoolean()).isFalse();
            Set<String> required = new HashSet<>();
            s.get("required").forEach(r -> required.add(r.asString()));
            assertThat(required).isEqualTo(names(s.get("properties")));
            s.get("properties").properties().forEach(p -> strict(p.getValue()));
        }
        if (s.has("items")) {
            strict(s.get("items"));
        }
    }

    private static Set<String> names(JsonNode node) {
        Set<String> names = new HashSet<>();
        for (Map.Entry<String, JsonNode> e : node.properties()) {
            names.add(e.getKey());
        }
        return names;
    }

    private static boolean fits(JsonNode s, JsonNode value) {
        JsonNode type = s.get("type");
        if (type.isArray()) {
            for (JsonNode one : type) {
                if (isA(one.asString(), value)) {
                    return true;
                }
            }
            return false;
        }
        if (!isA(type.asString(), value)) {
            return false;
        }
        if (s.has("enum")) {
            boolean listed = false;
            for (JsonNode one : s.get("enum")) {
                listed |= one.equals(value);
            }
            if (!listed) {
                return false;
            }
        }
        if (value.isObject()) {
            if (!names(value).equals(names(s.get("properties")))) {
                return false;
            }
            for (Map.Entry<String, JsonNode> e : value.properties()) {
                if (!fits(s.get("properties").get(e.getKey()), e.getValue())) {
                    return false;
                }
            }
        }
        if (value.isArray()) {
            for (JsonNode item : value) {
                if (!fits(s.get("items"), item)) {
                    return false;
                }
            }
        }
        return true;
    }

    private static boolean isA(String type, JsonNode value) {
        return switch (type) {
            case "object" -> value.isObject();
            case "array" -> value.isArray();
            case "string" -> value.isString();
            case "integer" -> value.isIntegralNumber();
            case "boolean" -> value.isBoolean();
            case "null" -> value.isNull();
            default -> false;
        };
    }
}
