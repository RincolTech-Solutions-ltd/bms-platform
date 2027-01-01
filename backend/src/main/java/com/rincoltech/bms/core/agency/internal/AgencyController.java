package com.rincoltech.bms.core.agency.internal;

import com.rincoltech.bms.core.agency.internal.AgencyApi.CountRequest;
import com.rincoltech.bms.core.agency.internal.AgencyApi.Day;
import com.rincoltech.bms.core.agency.internal.AgencyApi.DayList;
import com.rincoltech.bms.core.agency.internal.AgencyApi.Line;
import com.rincoltech.bms.core.agency.internal.AgencyApi.LineList;
import com.rincoltech.bms.core.agency.internal.AgencyApi.LinePatch;
import com.rincoltech.bms.core.agency.internal.AgencyApi.LineRequest;
import com.rincoltech.bms.core.agency.internal.AgencyApi.MovementRequest;
import com.rincoltech.bms.core.operations.Idempotency.Outcome;
import com.rincoltech.bms.kernel.RequiresPermission;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.tags.Tag;
import jakarta.validation.Valid;
import java.net.URI;
import java.time.LocalDate;
import java.util.UUID;
import org.springframework.format.annotation.DateTimeFormat;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PatchMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

/**
 * Agent banking and mobile money counted every morning and evening (issue #1878, ADR-260, chapter 7 section 7.11.29). Every route
 * needs core.agency.count; core.agency.read_all widens it to every person's days and sets up the lines.
 */
@RestController
@RequestMapping(path = "/api/v1/agency", produces = MediaType.APPLICATION_JSON_VALUE)
@Tag(name = "agency")
class AgencyController {

    static final String COUNT = "core.agency.count";
    static final String READ_ALL = "core.agency.read_all";
    private static final String KEY = "Idempotency-Key";

    private final AgencyService service;

    AgencyController(AgencyService service) {
        this.service = service;
    }

    @GetMapping("/lines")
    @RequiresPermission(COUNT)
    @Operation(
            summary = "The banks and mobile money networks (FR-AGB-01)",
            operationId = "listAgencyLines",
            description = "An empty list means agent banking is off in this business: nobody added a line yet")
    LineList lines() {
        return service.lines();
    }

    @PostMapping("/lines")
    @RequiresPermission(READ_ALL)
    @Operation(
            summary = "Add a bank or network (FR-AGB-01)",
            operationId = "createAgencyLine",
            description = "409 duplicate_line when a line in use has the same name, whatever its case and spaces")
    ResponseEntity<Line> addLine(@Valid @RequestBody LineRequest request) {
        Line line = service.addLine(request);
        return ResponseEntity.created(URI.create("/api/v1/agency/lines/" + line.id()))
                .body(line);
    }

    @PatchMapping("/lines/{line_id}")
    @RequiresPermission(READ_ALL)
    @Operation(
            summary = "Rename a line, stop using it, or start it again (FR-AGB-01)",
            operationId = "updateAgencyLine",
            description =
                    "A line stopped with money on it is still counted the same evening where the morning counted it, and left out from"
                            + " the next morning; last_float_minor says what it held at its last count")
    Line patchLine(@PathVariable("line_id") UUID id, @Valid @RequestBody LinePatch patch) {
        return service.patchLine(id, patch);
    }

    @GetMapping("/today")
    @RequiresPermission(COUNT)
    @Operation(
            summary = "One branch's counter today, or yesterday while its evening is still to count (FR-AGB-02)",
            operationId = "getAgencyToday",
            description = "business_date may be today or yesterday; 403 outside the caller's branches")
    Day today(
            @RequestParam("branch_id") UUID branchId,
            @RequestParam(name = "business_date", required = false) @DateTimeFormat(iso = DateTimeFormat.ISO.DATE)
                    LocalDate businessDate) {
        return service.today(branchId, businessDate);
    }

    @PostMapping("/counts")
    @RequiresPermission(COUNT)
    @Operation(
            summary = "The morning or evening count, or a count put right (FR-AGB-02, FR-AGB-04, FR-AGB-05)",
            operationId = "createAgencyCount",
            description =
                    "Needs Idempotency-Key. A first count (revision 0) is for today, or for yesterday's evening while that day is open;"
                            + " 409 already_counted when somebody counted first. To put a count right send its current revision: the"
                            + " one who made it may on the same day, a holder of core.agency.read_all on any day (else 403"
                            + " not_yours_to_correct). 422 morning_not_counted, day_not_open, floats_do_not_match")
    ResponseEntity<Day> count(
            @RequestHeader(name = KEY, required = false) String key, @Valid @RequestBody CountRequest request) {
        return ok(service.count(key, request));
    }

    @PostMapping("/movements")
    @RequiresPermission(COUNT)
    @Operation(
            summary = "Money put into the counter or taken out of it (FR-AGB-02)",
            operationId = "createAgencyMovement",
            description =
                    "Needs Idempotency-Key. Today, or yesterday while that day is open; a closed day takes one only from a holder of"
                            + " core.agency.read_all (else 422 day_closed). A float topped up from the counter's own cash is not one")
    ResponseEntity<Day> move(
            @RequestHeader(name = KEY, required = false) String key, @Valid @RequestBody MovementRequest request) {
        return ok(service.move(key, request));
    }

    @GetMapping("/days")
    @RequiresPermission(COUNT)
    @Operation(
            summary = "The days of a month, with short, over and commission (FR-AGB-06, FR-AGB-07)",
            operationId = "listAgencyDays",
            description =
                    "Without core.agency.read_all only the days the caller counted or moved money on. A day opened and never closed is"
                            + " state open (Not closed)")
    DayList days(
            @RequestParam("month") String month, @RequestParam(name = "branch_id", required = false) UUID branchId) {
        return service.days(month, branchId);
    }

    @GetMapping("/days/{day_id}")
    @RequiresPermission(COUNT)
    @Operation(
            summary = "One day opened: by line, every movement, who and when (FR-AGB-06)",
            operationId = "getAgencyDay",
            description = "404 for a day of somebody else without core.agency.read_all")
    Day day(@PathVariable("day_id") UUID id) {
        return service.day(id);
    }

    private static <T> ResponseEntity<T> ok(Outcome<T> outcome) {
        ResponseEntity.BodyBuilder response = ResponseEntity.ok();
        if (outcome.replayed()) {
            response.header("Idempotent-Replayed", "true");
        }
        return response.body(outcome.body());
    }
}
