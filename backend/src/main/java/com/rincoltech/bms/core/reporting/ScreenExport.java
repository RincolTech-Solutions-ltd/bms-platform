package com.rincoltech.bms.core.reporting;

import java.util.Locale;
import java.util.Set;

/**
 * The Export of one screen (issue #1243, ADR-196): the level and the filters on screen, as an Excel workbook or a PDF, made by
 * the report-run engine of ADR-038 and ADR-074. A vertical declares a bean of this type for each screen that offers Export,
 * and the screen asks for it through {@code /api/v1/exports}, never through {@code /api/v1/report-runs}.
 *
 * <p>It differs from a report of the report centre in four ways, and only these:
 *
 * <ul>
 *   <li>It is not in the report centre's catalogue, and the report centre's route refuses it: it is a screen's own button.
 *   <li>It needs no reports switch ({@code reports_enabled}): whoever may open the screen may take its figures away. Its module
 *       must still be on and its permission held, when it is asked for and again when the file is fetched.
 *   <li>It is offered as {@code xlsx} and {@code pdf} only.
 *   <li>Its file is named for people (ADR-196 decision 3): {@code <Business> <Report> <Shop or All shops> <Period> (exported <d
 *       Mon yyyy>)}, from {@link #fileReport()} and the {@code shop}, {@code period} and {@code exported_on} parameters its
 *       {@link #prepare} fills in ({@link ScreenExports#common}).
 * </ul>
 *
 * Everything else is a report's: {@link #prepare} freezes what the caller may see (branches, cost and profit) into the run,
 * and {@link #query} reads only that, in the run's one snapshot.
 */
public interface ScreenExport extends ReportDefinition {

    /** The two formats of the Export button (ADR-196 decision 2). */
    Set<String> FORMATS = Set.of("pdf", "xlsx");

    /** The report's name as the file name and the page say it, for example {@code Sales} or {@code Cash summary}. */
    String fileReport();

    /**
     * The staff screen the Export is asked from, for example {@code /staff/retail/sales}: a large Export's ready notice opens it
     * with {@code ?export=<run id>}, where the file is offered (ADR-196 decision 6).
     */
    String screenPath();

    @Override
    default String title() {
        return fileReport();
    }

    /**
     * The title of one run: the report's name, for a file for staff too (issue #1885: the owner sends it to the staff, so the
     * page never says it was made for them; only its file name does).
     */
    @Override
    default String title(java.util.Map<String, Object> params) {
        return fileReport();
    }

    // JUSTIFICATION-A3: issue #1885's head line; a screen (one purchase) may say it its own way.
    /**
     * The one line under the title (issue #1885): the shops in words ({@link #describeScope}), then the days,
     * {@code Head Office, 3 Dec 2026 to 1 Jan 2027}.
     */
    default String headLine(java.util.Map<String, Object> params, String shops) {
        return ScreenExports.headLine(shops, params);
    }

    @Override
    default String description() {
        return "The " + fileReport().toLowerCase(Locale.ENGLISH)
                + " on screen, at the level and with the filters shown.";
    }

    @Override
    default Set<String> formats() {
        return FORMATS;
    }
}
