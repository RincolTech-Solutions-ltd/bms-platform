package com.rincoltech.bms.lending.advisor.internal;

import com.fasterxml.jackson.annotation.JsonInclude;
import com.rincoltech.bms.core.tenancy.FiguresCover;
import io.swagger.v3.oas.annotations.media.Schema;
import java.time.Instant;
import java.time.LocalDate;
import java.util.List;
import java.util.Map;
import java.util.UUID;

/** The bodies of {@code /api/v1/lending/advisor} (chapter 7 section 7.11.24). */
final class AdvisorApi {

    private AdvisorApi() {}

    @Schema(name = "AdvisorLink", description = "The screen where the thing to do is done")
    record LinkView(
            @Schema(
                    description =
                            "loan: the loan of loan_id. investments: the investments that end soon. rows: the rows behind the point on the Insights page")
            String screen,

            UUID loanId,

            @Schema(description = "rows: the drill-down table, with its parameters, heading and days")
            String table,

            Map<String, String> params,
            String title,
            LocalDate from,
            LocalDate to) {}

    @Schema(
            name = "AdvisorPoint",
            description =
                    "One point of the brief, every word written by our code; link is null when the person may not open the screen")
    record PointView(
            @Schema(
                    description =
                            "What it is about: due_today, late, investors_owed, money_out, decide, ending or coming")
            String code,

            @Schema(description = "What is happening") String happening,

            @Schema(description = "Why it matters today") String why,

            @Schema(description = "One thing to do") String action,

            LinkView link,

            @Schema(description = "The three as one text") String text) {}

    @Schema(
            name = "AdvisorBrief",
            description =
                    "The morning brief: at most three points, the most important first. facts is always empty, for a page opened before ADR-215")
    record BriefView(
            @Schema(description = "Always true: every text here is advisory")
            boolean advisory,

            String label,

            @Schema(description = "When the figures were read")
            Instant asOf,

            @Schema(description = "The business date of the figures")
            LocalDate factsAsOf,

            @Schema(
                    description =
                            "The one line of a day that needs nothing, a line to say under the points, or that the figures cannot be read; else empty")
            String summary,

            List<PointView> points,
            List<String> facts,

            @Schema(description = "The small line under the text")
            String note,

            @JsonInclude(JsonInclude.Include.NON_NULL) FiguresCover covers) {}

    @Schema(name = "AdvisorAcknowledgement", description = "The text to show before switching on, and its version")
    record Acknowledgement(String textVersion, String shortText, String text) {}

    @Schema(name = "AdvisorSettings")
    record SettingsView(
            boolean enabled,

            @Schema(
                    description =
                            "The operator switched the AI assistant add-on on for the business (ADR-112); switching on is refused otherwise")
            boolean allowed,

            @Schema(
                    description =
                            "A provider is configured on the platform; false means our own code answers wherever the assistant would")
            boolean providerConfigured,

            long dailyTokenCap,
            long dailyCostCapMicro,
            String costCurrency,
            long tokensUsedToday,
            long costUsedTodayMicro,
            UUID acknowledgedBy,
            Instant acknowledgedAt,
            String acknowledgedTextVersion,
            Acknowledgement acknowledgement,
            int version) {}
}
