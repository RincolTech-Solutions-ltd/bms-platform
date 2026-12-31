package com.rincoltech.bms.retail.evening.internal;

import static org.assertj.core.api.Assertions.assertThat;

import com.rincoltech.bms.core.tenancy.FiguresCover;
import com.rincoltech.bms.retail.evening.internal.EveningApi.Report;
import com.rincoltech.bms.retail.evening.internal.EveningApi.ShopDay;
import java.awt.image.BufferedImage;
import java.io.ByteArrayInputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import javax.imageio.ImageIO;
import org.apache.pdfbox.Loader;
import org.apache.pdfbox.pdmodel.PDDocument;
import org.junit.jupiter.api.Test;

/**
 * The evening report pictures (FR-RET-121, issue #1144, ADR-170): the phone picture is phone wide, never taller than WhatsApp
 * shows readably, the same bytes every time, and with the PDF it shows every figure the Evening report page shows, written
 * the way the page writes it.
 */
class EveningPictureTest {

    private final EveningPicture picture = new EveningPicture();

    @Test
    void thePictureIsPhoneWideAtMostSixteenHundredTallAndTheSameEveryTime() throws Exception {
        Report report = EveningSamples.report();
        EveningPicture.Picture first = picture.render(report);
        EveningPicture.Picture second = picture.render(report);
        assertThat(first.png()).isEqualTo(second.png());
        assertThat(first.pdf()).isEqualTo(second.pdf());
        BufferedImage image = ImageIO.read(new ByteArrayInputStream(first.png()));
        assertThat(image.getWidth()).isEqualTo(EveningPicture.WIDTH);
        assertThat(image.getHeight()).isBetween(1000, EveningPicture.MAX_HEIGHT);
        assertThat(new String(first.pdf(), 0, 5, StandardCharsets.US_ASCII)).isEqualTo("%PDF-");
        try (PDDocument pdf = Loader.loadPDF(first.pdf())) {
            assertThat(pdf.getNumberOfPages()).isEqualTo(1 + picture.detailPageCount(report));
        }
        assertThat(picture.png(report)).isEqualTo(first.png());
        // Kept for a look, and for the sample in docs/ui/evening-report/ (fabricated data only).
        Path out = Path.of("target/evening-report-sample.png");
        Files.createDirectories(out.getParent());
        Files.write(out, first.png());
        Files.write(Path.of("target/evening-report-sample.pdf"), first.pdf());
    }

    /** Page one: the hero, both changes, the profit, the What to look at lines and a line per shop, with the first lists. */
    @Test
    void pageOneIsTheSummary() {
        Report report = EveningSamples.report();
        String one = String.join(" ", picture.summaryTexts(report));
        assertThat(one)
                .contains(EveningText.amount(report.total().salesMinor()))
                .contains(EveningText.money("UGX", report.total().profitMinor()))
                .contains("than Monday")
                .contains("than last Tuesday")
                .contains("What to look at")
                .contains("Town Shop")
                .contains("Market Shop")
                .contains("About to run out")
                .contains("Who owes you most")
                .doesNotContain("Written by AI")
                .doesNotContain("\u2014");
        report.aiLines().forEach(line -> assertThat(one).contains(line.substring(0, 20)));
    }

    /** FR-RET-121: the picture and the PDF show every money figure of every shop, as the page writes it (UGX 125,000). */
    @Test
    void everyFigureOfThePageIsOnThePictureOrInThePdf() {
        Report report = EveningSamples.report();
        String all = String.join(" ", picture.texts(report));
        List<String> expected = new ArrayList<>();
        expected.add(EveningText.amount(report.total().salesMinor()));
        expected.add(EveningText.money("UGX", report.total().profitMinor()));
        for (ShopDay s : report.shops()) {
            for (long v : new long[] {
                s.salesMinor(),
                s.cashMinor(),
                s.mobileMoneyMinor(),
                s.creditMinor(),
                s.profitMinor(),
                s.expensesMinor(),
                s.savingsMinor(),
                s.cashExpectedMinor(),
                s.expectedToBankMinor(),
                s.bankedMinor()
            }) {
                expected.add(EveningText.money("UGX", v));
            }
            expected.add(s.name());
        }
        report.topItems().forEach(i -> expected.add(EveningText.money("UGX", i.salesMinor())));
        report.owing().forEach(o -> expected.add(EveningText.money("UGX", o.owedMinor())));
        report.sellers().forEach(s -> expected.add(EveningText.money("UGX", s.salesMinor())));
        report.cancels().forEach(c -> expected.add(EveningText.money("UGX", c.valueMinor())));
        assertThat(expected).allSatisfy(text -> assertThat(all).contains(text));
        assertThat(all).contains("12% more than Monday").contains("Cancelled or taken back");
    }

    @Test
    void tenShopsStillFitOnePhonePictureAndTheRestIsInThePdf() throws Exception {
        Report report = EveningSamples.with(EveningSamples.report(), EveningSamples.shops(10));
        assertThat(picture.summaryHeight(report)).isLessThanOrEqualTo(EveningPicture.MAX_HEIGHT);
        String one = String.join(" ", picture.summaryTexts(report));
        assertThat(one).contains("Shop 01").contains("in the PDF");
        String all = String.join(" ", picture.texts(report));
        for (ShopDay s : report.shops()) {
            assertThat(all).contains(s.name()).contains(EveningText.money("UGX", s.cashExpectedMinor()));
        }
        EveningPicture.Picture drawn = picture.render(report);
        try (PDDocument pdf = Loader.loadPDF(drawn.pdf())) {
            assertThat(pdf.getNumberOfPages()).isGreaterThan(2);
            for (int i = 0; i < pdf.getNumberOfPages(); i++) {
                assertThat(pdf.getPage(i).getMediaBox().getHeight())
                        .isLessThanOrEqualTo(EveningPicture.MAX_HEIGHT * 0.75f);
            }
        }
    }

    @Test
    void longLinesAndLongNamesNeverPushPageOnePastTheLimit() {
        String word = "Supercalifragilisticexpialidocious".repeat(6);
        Report base = EveningSamples.with(EveningSamples.report(), EveningSamples.shops(10));
        Report report = base.withLines(
                List.of("x ".repeat(EveningLines.MAX_CHARS / 2), word, "Town Shop sold UGX 1,250,000, " + word));
        assertThat(picture.summaryHeight(report)).isLessThanOrEqualTo(EveningPicture.MAX_HEIGHT);
        assertThat(picture.png(report)).isNotEmpty();
    }

    @Test
    void aDayWithNoSalesAndABusinessWithNoShopsStillDraw() {
        Report none = EveningSamples.with(
                EveningSamples.report(), List.of(EveningSamples.shop("Town Shop", 0, 0, 0, 0, 0, 0, 0)));
        assertThat(String.join(" ", picture.summaryTexts(none))).contains("Nothing sold");
        assertThat(picture.render(none).png()).isNotEmpty();
        Report empty = EveningSamples.with(EveningSamples.report(), List.of());
        assertThat(String.join(" ", picture.summaryTexts(empty))).doesNotContain("What to look at");
        EveningPicture.Picture drawn = picture.render(empty);
        assertThat(drawn.png()).isNotEmpty();
        assertThat(drawn.pdf()).isNotEmpty();
    }

    @Test
    void aWordWiderThanTheLineIsBrokenNotDrawnPastTheCard() {
        String word = "W".repeat(200);
        List<String> lines = EveningPicture.wrap(word, EveningPicture.BODY, 400);
        assertThat(lines).hasSizeGreaterThan(1);
        assertThat(String.join("", lines)).isEqualTo(word);
        assertThat(lines)
                .allSatisfy(l ->
                        assertThat(EveningPicture.width(l, EveningPicture.BODY)).isLessThanOrEqualTo(400));
        assertThat(EveningPicture.wrap("Town Shop sold well", EveningPicture.BODY, 2000))
                .containsExactly("Town Shop sold well");
        assertThat(EveningPicture.wrap("", EveningPicture.BODY, 400)).isEmpty();
    }

    @Test
    void aReportWithoutLinesShowsNoSection() {
        Report empty = EveningSamples.report().withLines(List.of());
        assertThat(String.join("\n", picture.texts(empty))).doesNotContain("What to look at");
    }

    /** Issue #1401: the picture and the PDF name the shops the owner chose, never All shops over some of them. */
    @Test
    void theHeroNamesTheShopsTheReportHolds() {
        Report two = EveningSamples.report();
        assertThat(EveningPicture.salesOf(two))
                .as("stored before the scope was")
                .isEqualTo("Sales, 2 shops");
        assertThat(EveningPicture.salesOf(covering(two, 2))).isEqualTo("Sales, all shops");
        assertThat(EveningPicture.salesOf(covering(two, 2, true))).isEqualTo("Sales, all open shops");
        Report some = covering(two, 3);
        assertThat(EveningPicture.salesOf(some)).isEqualTo("Sales, 2 of 3 shops");
        assertThat(String.join(" ", picture.texts(some)))
                .contains("Sales, 2 of 3 shops")
                .doesNotContain("all shops");
    }

    static Report covering(Report r, int of) {
        return covering(r, of, false);
    }

    static Report covering(Report r, int of, boolean closedLeftOut) {
        return new Report(
                r.businessDate(),
                r.businessName(),
                r.currency(),
                r.timezone(),
                r.total(),
                r.shops(),
                r.topItems(),
                r.runningOut(),
                r.owing(),
                r.sellers(),
                r.cancels(),
                r.aiLines(),
                null,
                null,
                FiguresCover.named(
                        r.shops().stream().map(EveningApi.ShopDay::name).toList(), of, closedLeftOut),
                List.of());
    }
}
