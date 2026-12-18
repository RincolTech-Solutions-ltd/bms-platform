package com.rincoltech.bms.core.help;

import io.swagger.v3.oas.annotations.media.Schema;
import java.time.Instant;
import java.util.List;

/**
 * The questions Ask BMS could not answer from an article (issue #1242, ADR-189), for the platform operator's weekly list in
 * {@code core.platform}: the most asked across every business in a window, read with no tenant bound through a definer
 * function. A gap holds only words the app itself uses ({@code _} for any other word) and no person, so the list shows no
 * business and no name.
 */
public interface HelpGaps {

    /** The most asked gaps from {@code from} (inclusive) to {@code to} (exclusive), at most {@code limit} (1 to 200). */
    List<Gap> top(Instant from, Instant to, int limit);

    @Schema(name = "PlatformHelpGap")
    record Gap(
            @Schema(description = "The question as asked, with every word the app does not use shown as _")
            String words,

            @Schema(description = "How many times it was asked in the window")
            long asked,

            @Schema(description = "In how many businesses") long businesses,

            @Schema(description = "How many of those times the app map suggested a screen")
            long appMap) {}
}
