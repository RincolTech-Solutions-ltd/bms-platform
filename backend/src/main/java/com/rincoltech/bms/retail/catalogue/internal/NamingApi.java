package com.rincoltech.bms.retail.catalogue.internal;

import com.fasterxml.jackson.annotation.JsonInclude;
import io.swagger.v3.oas.annotations.media.Schema;
import jakarta.validation.Valid;
import jakarta.validation.constraints.Max;
import jakarta.validation.constraints.Min;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotEmpty;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Pattern;
import jakarta.validation.constraints.Size;
import java.util.List;
import java.util.UUID;

/**
 * Request and response bodies of the naming suggestions and Tidy my names (issue #1207 slice 1, ADR-186, FR-RET-130,
 * FR-AIA-12; chapter 7 section 7.11.20). Every suggestion is offered for a tap; nothing changes a name by itself.
 */
final class NamingApi {

    private NamingApi() {}

    static final String AI_STATUS =
            "answered (the model was asked now), cached (the same question was answered before), skipped"
                    + " (the free checks found something, or an item name has one word, so nothing was sent), off (the"
                    + " AI assistant is off for the business), daily_cap (a daily cap is used, or this business's Tidy"
                    + " my names batches for 24 hours are used), refused (the input screen refused what would have been"
                    + " sent,"
                    + " for example six digits in a name: nothing was sent and another batch may go), unavailable (the"
                    + " model failed or gave an answer that did not pass the checks); every one but answered and cached"
                    + " means the free checks are all there is";

    static final String TYPES = "existing (this business has it under another spelling), related (it looks like a kind"
            + " of an existing one), tidy (capitals or a unit tidied), name (a corrected name), group (a standard group"
            + " for this kind of business), parent (the name looks like an item: its group), unit (an existing unit),"
            + " category (an existing category)";

    @Schema(name = "RetailNamingRequest", description = "Issue #1207: a name being typed for a new category or item")
    record SuggestRequest(
            @NotNull @Pattern(regexp = "category|item") String kind,

            @NotBlank @Size(max = 300) String name) {}

    @Schema(
            name = "RetailNamingSuggestion",
            description = "One suggestion, offered as a chip the person taps; nothing is changed without the tap")
    @JsonInclude(JsonInclude.Include.NON_NULL)
    record Suggestion(
            @Schema(description = TYPES) String type,

            @Schema(description = "The words the screen shows, such as Hotplate already exists.")
            String text,

            @Schema(description = "The name a tap puts in the field; absent for existing, related, unit and category")
            String value,

            @Schema(description = "The existing category, item or unit a tap chooses")
            UUID existingId) {}

    @Schema(
            name = "RetailNamingSuggestions",
            description =
                    "Issue #1207: checks are the free checks' suggestions; ai, the AI assistant's, checked by our code"
                            + " and asked for only when the free checks found nothing")
    record Suggestions(
            List<Suggestion> checks,
            List<Suggestion> ai,
            @Schema(description = AI_STATUS) String aiStatus) {}

    @Schema(
            name = "RetailTidyRow",
            description = "One suggested change of Tidy my names: a category merged into another, or a category or item"
                    + " renamed")
    @JsonInclude(JsonInclude.Include.NON_NULL)
    record TidyRow(
            @Schema(description = "merge_category, rename_category or rename_item")
            String action,

            @Schema(description = "rules (the free checks) or ai")
            String source,

            UUID fromId,
            String fromName,

            @Schema(description = "Send back as from_version; a change made since refuses the row")
            int fromVersion,

            @Schema(description = "merge_category: the category its items move to")
            UUID intoId,

            String intoName,

            @Schema(description = "rename_category and rename_item: the new name")
            String newName,

            @Schema(description = "merge_category: how many items move")
            Integer items,

            @Schema(description = "Why, in a few plain words")
            String why) {}

    @Schema(name = "RetailTidyList", description = "Issue #1207: Tidy my names, the free checks' rows")
    record TidyList(
            List<TidyRow> rows,

            @Schema(description = "How many batches the AI assistant can check, one call each; 0 when it is off")
            int aiBatches,

            @Schema(description = "Whether the AI assistant is on for the business")
            boolean aiOn) {}

    @Schema(name = "RetailTidyBatchRequest", description = "Issue #1207: which AI batch of Tidy my names to check")
    record TidyBatchRequest(@NotNull @Min(0) @Max(999) Integer batch) {}

    @Schema(name = "RetailTidyBatch", description = "Issue #1207: the rows the AI assistant suggested for one batch")
    record TidyBatch(
            List<TidyRow> rows,
            int batch,
            int aiBatches,
            @Schema(description = AI_STATUS) String aiStatus) {}

    @Schema(name = "RetailTidyAction", description = "One ticked row to apply")
    record TidyAction(
            @NotNull @Pattern(regexp = "merge_category|rename_category|rename_item")
            String action,

            @NotNull UUID fromId,
            @NotNull @Min(1) Integer fromVersion,
            UUID intoId,
            @Size(min = 1, max = 300) String newName) {}

    @Schema(name = "RetailTidyApply", description = "Issue #1207: Apply the ticked ones")
    record ApplyRequest(@NotEmpty @Size(max = 200) List<@Valid TidyAction> actions) {}

    @Schema(name = "RetailTidyApplied", description = "What happened to one ticked row")
    @JsonInclude(JsonInclude.Include.NON_NULL)
    record Applied(
            String action,
            UUID fromId,
            boolean done,

            @Schema(description = "Why it was not applied, in plain words")
            String problem) {}

    @Schema(
            name = "RetailTidyResult",
            description = "Each ticked row in its own transaction: one that cannot be applied leaves the others done")
    record ApplyResult(List<Applied> results) {}
}
