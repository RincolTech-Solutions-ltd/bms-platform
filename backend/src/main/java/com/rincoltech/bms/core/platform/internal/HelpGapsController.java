package com.rincoltech.bms.core.platform.internal;

import com.rincoltech.bms.core.help.HelpGaps;
import com.rincoltech.bms.kernel.BusinessClock;
import com.rincoltech.bms.kernel.RequiresPermission;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.media.Schema;
import io.swagger.v3.oas.annotations.tags.Tag;
import java.time.Duration;
import java.time.Instant;
import java.util.List;
import org.springframework.http.MediaType;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

/**
 * {@code /api/v1/platform/help-gaps} (chapter 7 section 7.11.3, issue #1242, ADR-189): the questions Ask BMS could not answer
 * from an article in the last seven days (or {@code days}, 1 to 90), every business together, most asked first, so the team
 * knows which help articles to write. Platform operators only; no business and no person is named.
 */
@RestController
@RequestMapping(path = "/api/v1/platform/help-gaps", produces = MediaType.APPLICATION_JSON_VALUE)
@Tag(name = "platform")
class HelpGapsController {

    private final HelpGaps gaps;
    private final BusinessClock clock;

    HelpGapsController(HelpGaps gaps, BusinessClock clock) {
        this.gaps = gaps;
        this.clock = clock;
    }

    @Schema(name = "PlatformHelpGaps")
    record GapList(
            @Schema(description = "The start of the window") Instant from,
            @Schema(description = "The end of the window") Instant to,
            List<HelpGaps.Gap> items) {}

    @GetMapping
    @RequiresPermission("platform.tenants.read")
    @Operation(
            summary = "The questions the help could not answer from an article, every business together, most"
                    + " asked first",
            operationId = "platformListHelpGaps")
    GapList list(
            @RequestParam(name = "days", required = false) Integer days,
            @RequestParam(name = "limit", required = false) Integer limit) {
        Instant to = clock.now();
        Instant from = to.minus(Duration.ofDays(days == null ? 7 : Math.max(1, Math.min(90, days))));
        return new GapList(from, to, gaps.top(from, to, limit == null ? 50 : limit));
    }
}
