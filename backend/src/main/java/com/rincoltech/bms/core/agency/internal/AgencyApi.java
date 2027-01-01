package com.rincoltech.bms.core.agency.internal;

import com.rincoltech.bms.core.tenancy.FiguresCover;
import io.swagger.v3.oas.annotations.media.Schema;
import jakarta.validation.Valid;
import jakarta.validation.constraints.Max;
import jakarta.validation.constraints.Min;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Pattern;
import jakarta.validation.constraints.Size;
import java.time.Instant;
import java.time.LocalDate;
import java.util.List;
import java.util.UUID;

/** The bodies of the agent banking routes (chapter 7 section 7.11.29, ADR-260). Amounts are whole units of the business's currency. */
final class AgencyApi {

    static final long MAX_MINOR = 1_000_000_000_000_000L;

    private AgencyApi() {}

    @Schema(name = "AgencyLine", description = "A bank or mobile money network the counter holds a float on")
    record Line(
            UUID id,
            String name,
            boolean active,

            @Schema(
                    description =
                            "On a stop: the float on the line at its last count at any branch; null when never counted")
            Long lastFloatMinor) {}

    @Schema(name = "AgencyLineList")
    record LineList(List<Line> items) {}

    @Schema(name = "AgencyLineRequest")
    record LineRequest(@NotBlank @Size(max = 60) String name) {}

    @Schema(
            name = "AgencyLinePatch",
            description = "A new name, or active false to stop using the line (true starts it again)")
    record LinePatch(@Size(min = 1, max = 60) String name, Boolean active) {}

    @Schema(name = "AgencyFloat")
    record FloatAmount(
            @NotNull UUID lineId,

            @Schema(accessMode = Schema.AccessMode.READ_ONLY)
            String name,

            @NotNull @Min(0) @Max(MAX_MINOR) Long amountMinor) {}

    @Schema(name = "AgencyCountRequest")
    record CountRequest(
            @NotNull UUID branchId,
            @NotNull LocalDate businessDate,
            @NotNull @Pattern(regexp = "morning|evening") String kind,

            @Schema(description = "0 for the first count of its kind that day; the current revision to put it right")
            @NotNull
            @Min(0)
            Integer revision,

            @NotNull @Min(0) @Max(MAX_MINOR) Long cashMinor,
            @NotNull @Size(max = 50) List<@Valid FloatAmount> floats) {}

    @Schema(name = "AgencyMovementRequest")
    record MovementRequest(
            @NotNull UUID branchId,
            @NotNull LocalDate businessDate,
            @NotNull @Pattern(regexp = "in|out") String direction,
            @NotNull @Min(1) @Max(MAX_MINOR) Long amountMinor,

            @Schema(
                    allowableValues = {"own_money", "from_bank", "commission", "to_owner", "to_bank", "expense", "other"
                    })
            @NotNull
            @Pattern(regexp = "own_money|from_bank|commission|to_owner|to_bank|expense|other")
            String purpose,

            @Size(max = 120) String note) {}

    @Schema(
            name = "AgencyCount",
            description = "A morning or evening count; earlier holds what it said before it was put right")
    record Count(
            int revision,
            long cashMinor,
            List<FloatAmount> floats,
            long totalMinor,
            UUID countedBy,
            String countedByName,
            Instant countedAt,
            List<Count> earlier) {}

    @Schema(name = "AgencyMovement")
    record Movement(
            UUID id,
            String direction,
            long amountMinor,
            String purpose,
            String note,
            UUID madeBy,
            String madeByName,
            Instant madeAt) {}

    @Schema(name = "AgencySums")
    record Sums(
            Long startMinor,
            long putInMinor,
            long takenOutMinor,
            Long expectedMinor,
            Long countedMinor,

            @Schema(description = "Counted less expected: below zero is short, above zero is over")
            Long differenceMinor,

            @Schema(allowableValues = {"correct", "short", "over"})
            String result) {}

    @Schema(
            name = "AgencyHint",
            description = "The last evening count of the branch, shown in the morning and never saved unless confirmed")
    record Hint(LocalDate businessDate, long cashMinor, List<FloatAmount> floats, long totalMinor) {}

    @Schema(name = "AgencyDay")
    record Day(
            UUID dayId,
            UUID branchId,
            LocalDate businessDate,
            String currency,

            @Schema(allowableValues = {"not_started", "open", "closed"})
            String state,

            @Schema(
                    description =
                            "The lines to count: every line in use, and any line of the morning count stopped since")
            List<Line> lines,

            Hint hint,

            @Schema(
                    description =
                            "The start less the last evening count when they differ; null when they agree or nothing to compare")
            Long startDiffersMinor,

            Count morning,
            Count evening,
            List<Movement> movements,
            Sums sums,

            @Schema(
                    description =
                            "Yesterday's day of this branch, when it was opened and never closed and today has not started")
            LocalDate openYesterday,

            boolean mayCorrectMorning,
            boolean mayCorrectEvening) {}

    @Schema(name = "AgencyDayRow")
    record DayRow(
            UUID dayId,
            UUID branchId,
            String branchName,
            LocalDate businessDate,
            @Schema(allowableValues = {"open", "closed"}) String state,
            Long differenceMinor,
            String result,
            String openedByName,
            String closedByName) {}

    @Schema(name = "AgencyMonthTotals")
    record Totals(long shortMinor, long overMinor, long commissionMinor, int notClosed) {}

    @Schema(name = "AgencyDayList")
    record DayList(String currency, List<DayRow> items, Totals totals, FiguresCover covers) {}
}
