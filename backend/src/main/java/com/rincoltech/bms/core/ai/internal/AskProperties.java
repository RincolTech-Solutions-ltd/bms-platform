package com.rincoltech.bms.core.ai.internal;

import java.util.Arrays;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.UUID;
import java.util.stream.Collectors;
import org.springframework.boot.context.properties.ConfigurationProperties;

/**
 * The assistant that looks things up (issue #1393, ADR-220): who may use it, its own daily allowance and its model. The endpoint,
 * the key and the prices are those of {@link AiProperties}; it runs only on an endpoint that speaks the Messages API. Everything
 * unset is safe: no business may use it.
 *
 * @param tenants {@code BMS_ASK_TENANTS}: comma separated business ids. Empty (the default) or {@code off} is nobody. A business that is
 *     named may ask once its own administrator has accepted the notice that tells of it ({@code AiNotice.tellsOfAsking}). {@code *}
 *     is every business, and startup refuses it outside the dev and test profiles
 * @param model {@code BMS_ASK_MODEL}; empty is {@code BMS_AI_MODEL}
 * @param effort {@code BMS_ASK_EFFORT}: how much the model thinks, {@code low}, {@code medium} or {@code high}
 * @param questionsPerDay {@code BMS_ASK_QUESTIONS_PER_DAY}: questions a business a day
 * @param tenantDailyTokens tokens a business a day; {@code tenantDailyCostMicro} the same for estimated cost
 * @param platformDailyTokens tokens of every business together a day; {@code platformDailyCostMicro} the same for estimated cost
 */
@ConfigurationProperties("bms.ask")
record AskProperties(
        String tenants,
        String model,
        String effort,
        Integer questionsPerDay,
        Long tenantDailyTokens,
        Long tenantDailyCostMicro,
        Long platformDailyTokens,
        Long platformDailyCostMicro) {

    static final List<String> EFFORTS = List.of("low", "medium", "high");

    AskProperties {
        tenants = tenants == null ? "" : tenants.strip();
        model = model == null || model.isBlank() ? null : model.strip();
        effort = effort == null || effort.isBlank() ? "low" : effort.strip().toLowerCase(Locale.ROOT);
        if (!EFFORTS.contains(effort)) {
            throw new IllegalArgumentException("BMS_ASK_EFFORT must be low, medium or high");
        }
        questionsPerDay =
                questionsPerDay == null ? 40 : (int) notNegative("BMS_ASK_QUESTIONS_PER_DAY", questionsPerDay);
        tenantDailyTokens =
                tenantDailyTokens == null ? 1_500_000L : notNegative("BMS_ASK_TENANT_DAILY_TOKENS", tenantDailyTokens);
        tenantDailyCostMicro = tenantDailyCostMicro == null
                ? 500_000L
                : notNegative("BMS_ASK_TENANT_DAILY_COST_MICRO", tenantDailyCostMicro);
        platformDailyTokens = platformDailyTokens == null
                ? 15_000_000L
                : notNegative("BMS_ASK_PLATFORM_DAILY_TOKENS", platformDailyTokens);
        platformDailyCostMicro = platformDailyCostMicro == null
                ? 5_000_000L
                : notNegative("BMS_ASK_PLATFORM_DAILY_COST_MICRO", platformDailyCostMicro);
    }

    private static long notNegative(String name, long value) {
        if (value < 0) {
            throw new IllegalArgumentException(name + " must be 0 (stop) or more");
        }
        return value;
    }

    boolean everybody() {
        return tenants.equals("*");
    }

    /** The ids named; an entry that is no id names nobody. */
    Set<UUID> ids() {
        return Arrays.stream(tenants.split(","))
                .map(String::strip)
                .filter(e -> e.matches("^[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$"))
                .map(UUID::fromString)
                .collect(Collectors.toUnmodifiableSet());
    }
}
