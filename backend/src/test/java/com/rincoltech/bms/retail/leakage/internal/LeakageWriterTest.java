package com.rincoltech.bms.retail.leakage.internal;

import static org.assertj.core.api.Assertions.assertThat;

import com.rincoltech.bms.retail.leakage.internal.LeakageRules.Draft;
import com.rincoltech.bms.retail.leakage.internal.LeakageRules.Names;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.function.Supplier;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.json.JsonMapper;

/**
 * The AI write-up's guards of Where money is leaking (issue #1152, ADR-195, FR-RET-136, FR-AIA-14), without a database:
 * what is sent carries codes and figures only, the fixed instructions come first, a line passes only with its own
 * finding's numbers and codes and no dash or word of blame, a mixed answer keeps the line that passes and replaces the
 * other, and a kept answer maps its codes back to the asker's own real names on every request, in one pass, Shop 10
 * never read as Shop 1 and a real name never read again. A near code in any case or spacing fails a line, a code's
 * digits are not numbers a line may use, and two requests at once for the same answer make one call. Every name here is
 * fabricated.
 */
class LeakageWriterTest {

    static final UUID SHOP = UUID.randomUUID();
    static final UUID SELLER = UUID.randomUUID();

    /** The rest of {@link #TOLD} after the seller. */
    static final String REST = " had UGX 200,000 off on 10 lines, which is 7% of their sales.";

    /** A line that tells the whole finding of {@link #draft}, in other words. */
    static final String TOLD = "At Shop 1, sales by Seller A" + REST;

    static Draft draft() {
        return new Draft(
                "seller_discounts",
                LeakageRules.SELLERS,
                180_000,
                SHOP,
                SELLER,
                "/staff/retail/controls",
                n -> n.shop(SHOP) + ": sales by " + n.seller(SELLER) + " had UGX 200,000 off on 10 lines, 7% of"
                        + " their sales.");
    }

    /** The same rule's words for any shop and person: two scopes with the same figures send the same coded text. */
    static Draft draftFor(UUID shop, UUID seller, String words) {
        return new Draft(
                "seller_discounts",
                LeakageRules.SELLERS,
                180_000,
                shop,
                seller,
                "/staff/retail/controls",
                n -> n.shop(shop) + ": sales by " + n.seller(seller) + words);
    }

    @Test
    void theRequestCarriesCodesAndTheFixedInstructionsFirst() {
        LeakageWriter.Prompt p = LeakageWriter.prompt(List.of(draft()));
        assertThat(p.request().messages().get(0).role()).isEqualTo("system");
        assertThat(p.request().messages().get(0).content()).isEqualTo(LeakageWriter.INSTRUCTIONS);
        assertThat(p.request().messages().get(1).content())
                .contains("1. Shop 1: sales by Seller A had UGX 200,000 off on 10 lines")
                .doesNotContain(SHOP.toString())
                .doesNotContain(SELLER.toString());
        assertThat(p.request().json()).isTrue();
    }

    @Test
    void aLinePassesOnlyWithItsOwnNumbersAndNoBlameOrDash() {
        String finding = "Shop 1: sales by Seller A had UGX 200,000 off on 10 lines, 7% of their sales.";
        assertThat(LeakageWriter.passes(TOLD, finding)).isTrue();
        assertThat(LeakageWriter.passes(TOLD.replace("200,000", "250,000"), finding))
                .isFalse();
        assertThat(LeakageWriter.passes("Seller A is lazy with prices.", finding))
                .isFalse();
        assertThat(LeakageWriter.passes("Seller A may be stealing.", finding)).isFalse();
        assertThat(LeakageWriter.passes("Seller A " + (char) 0x2014 + " UGX 200,000 off.", finding))
                .isFalse();
        assertThat(LeakageWriter.passes("", finding)).isFalse();
    }

    @Test
    void aCodesDigitsAreNotNumbersTheLineMayUse() {
        String finding = "Shop 1: sales by Seller A1 had UGX 200,000 off on 10 lines, 7% of their sales.";
        assertThat(LeakageWriter.passes(TOLD.replace("Seller A", "Seller A1"), finding))
                .isTrue();
        // 1 is only in the codes, so an invented "1 customer" or "UGX 1" fails.
        assertThat(LeakageWriter.passes("At Shop 1, 1 customer had UGX 200,000 off.", finding))
                .isFalse();
        assertThat(LeakageWriter.passes("Seller A1 gave UGX 1 off.", finding)).isFalse();
    }

    @Test
    void aLinePassesOnlyWithItsOwnFindingsCodes() {
        String finding = "Shop 1: sales by Seller A had UGX 200,000 off on 10 lines, 7% of their sales.";
        assertThat(LeakageWriter.passes(TOLD, finding)).isTrue();
        // A swapped code would put the finding on another person or shop.
        assertThat(LeakageWriter.passes("Seller B gave UGX 200,000 off at Shop 1.", finding))
                .isFalse();
        assertThat(LeakageWriter.passes("Seller A gave UGX 200,000 off at Shop 2.", finding))
                .isFalse();
        assertThat(LeakageWriter.passes("Seller A gave UGX 200,000 off at Shop 10.", finding))
                .isFalse();
        assertThat(LeakageWriter.passes("Seller A1 gave UGX 200,000 off at Shop 1.", finding))
                .isFalse();
        for (String other : List.of("Seller B", "Seller A1", "Seller AB")) {
            assertThat(LeakageWriter.passes(TOLD.replace("Seller A", other), finding))
                    .as(other)
                    .isFalse();
        }
        // A line names every code of its finding, or an owner of two shops is not told which (issue #1375).
        assertThat(LeakageWriter.passes(TOLD.replace("At Shop 1, s", "S"), finding))
                .isFalse();
    }

    /** Issue #1371: real answers told the finding's own period first, which moves no figure to another time or shop. */
    @Test
    void theFindingsFirstPeriodMayBeToldFirstAndNothingElseMayMove() {
        String finding = "Shop 2: Transport expenses were UGX 28,860,000 in the last 4 weeks, 92% above the usual UGX"
                + " 15,000,000, while sales rose 6%.";
        assertThat(LeakageWriter.passes(
                        "In the last 4 weeks, Shop 2 transport expenses were UGX 28,860,000, 92% above the usual UGX"
                                + " 15,000,000, while sales rose 6%.",
                        finding))
                .isTrue();
        // another period, a period of our own, amounts swapped, a figure added behind the period, the period told twice
        for (String line : List.of(
                "In the last 12 weeks, Shop 2 transport expenses were UGX 28,860,000, 92% above the usual UGX"
                        + " 15,000,000, while sales rose 6%.",
                "In the last 4 days, Shop 2 transport expenses were UGX 28,860,000, 92% above the usual UGX 15,000,000,"
                        + " while sales rose 6%.",
                "In the last 4 weeks, Shop 2 transport expenses were UGX 15,000,000, 92% above the usual UGX"
                        + " 28,860,000, while sales rose 6%.",
                "In the last 4 weeks, 3 Shop 2 transport expenses were UGX 28,860,000, 92% above the usual UGX"
                        + " 15,000,000, while sales rose 6%.",
                "In the last 4 weeks, Shop 2 transport expenses were UGX 28,860,000, 92% above the usual UGX 15,000,000"
                        + " in the last 4 weeks, while sales rose 6%.")) {
            assertThat(LeakageWriter.passes(line, finding)).as(line).isFalse();
        }
        String profit =
                "Profit from sales was UGX 300,000 from 1 Nov 2026 to 30 Nov 2026, against UGX 640,000 from 2 Oct"
                        + " 2026 to 31 Oct 2026: down 53%.";
        assertThat(LeakageWriter.passes(
                        "From 1 Nov 2026 to 30 Nov 2026, profit from sales was UGX 300,000, against UGX 640,000 from 2"
                                + " Oct 2026 to 31 Oct 2026. That is down 53%.",
                        profit))
                .isTrue();
        // The other period told first would put each amount in the wrong month.
        assertThat(LeakageWriter.passes(
                        "From 2 Oct 2026 to 31 Oct 2026, profit from sales was UGX 300,000, against UGX 640,000 from 1"
                                + " Nov 2026 to 30 Nov 2026. That is down 53%.",
                        profit))
                .isFalse();
    }

    /** Issue #1375: every number and code is the finding's, but one figure is told of something else. */
    @Test
    void aFigureToldOfAnotherLabelPeriodOrPersonFailsTheLine() {
        String profit =
                "Profit from sales was UGX 300,000 from 1 Nov 2026 to 30 Nov 2026, against UGX 640,000 from 2 Oct"
                        + " 2026 to 31 Oct 2026: down 53%.";
        String loss = "Expenses were UGX 90,000 against UGX 80,000, so profit after expenses was a loss of UGX 50,000"
                + " against UGX 450,000.";
        String margin = "Shop 1: sales by Seller A of UGX 1,652,000 in the last 4 weeks made a margin of 10%; the other"
                + " sellers there came to 30%, a difference of UGX 330,400.";
        Map<String, String> wrong = new java.util.LinkedHashMap<>();
        // the later period's figure dropped, so the earlier one is told with the later fall
        wrong.put("Profit from sales was UGX 640,000 from 2 Oct 2026 to 31 Oct 2026, down 53%.", profit);
        wrong.put("Profit from sales was UGX 300,000 from 1 Nov 2026 to 30 Nov 2026, down 53%.", profit);
        // two labels swapped, the numbers in their order
        wrong.put(
                "Profit after expenses was UGX 90,000 against UGX 80,000, so expenses were a loss of UGX 50,000 against"
                        + " UGX 450,000.",
                loss);
        // the loss moved to the other period
        wrong.put(
                "Expenses were UGX 90,000 against UGX 80,000. Profit after expenses was UGX 50,000 against a loss of UGX"
                        + " 450,000.",
                loss);
        // a loss called a profit
        wrong.put(
                "Expenses were UGX 90,000 against UGX 80,000. Profit after expenses was UGX 50,000 against UGX 450,000.",
                loss);
        // the seller's margin told of the others
        wrong.put(
                "At Shop 1, sales of UGX 1,652,000 in the last 4 weeks made a margin of 10% for the other sellers there,"
                        + " and Seller A came to 30%, a difference of UGX 330,400.",
                margin);
        wrong.put(
                "At Shop 1, the other sellers' sales of UGX 1,652,000 in the last 4 weeks made a margin of 10%, while"
                        + " Seller A came to 30%, a difference of UGX 330,400.",
                margin);
        // a cause our sentence does not give
        wrong.put(margin.replace("; the other", ", because the other"), margin);
        wrong.forEach((line, finding) ->
                assertThat(LeakageWriter.passes(line, finding)).as(line).isFalse());

        for (Map.Entry<String, String> right : Map.of(
                        "Profit from sales was UGX 300,000 from 1 Nov 2026 to 30 Nov 2026, compared with UGX 640,000 from"
                                + " 2 Oct 2026 to 31 Oct 2026. That is down 53%.",
                        profit,
                        "Expenses were UGX 90,000, against UGX 80,000. Profit after expenses was a loss of UGX 50,000,"
                                + " against UGX 450,000.",
                        loss,
                        "At Shop 1, Seller A's sales of UGX 1,652,000 in the last 4 weeks made a margin of 10%, while the"
                                + " other sellers there came to 30%, a difference of UGX 330,400.",
                        margin)
                .entrySet()) {
            assertThat(LeakageWriter.passes(right.getKey(), right.getValue()))
                    .as(right.getKey())
                    .isTrue();
        }
    }

    /** Issue #1371: the operator reads which rule refused a line, never the line. */
    @Test
    void theRuleThatRefusedALineIsNamed() {
        List<String> source = List.of("Shop 1: sales by Seller A had UGX 200,000 off on 10 lines, 7% of their sales.");
        Map<String, String> byLine = Map.of(
                "Seller A gave UGX 250,000 off.", "invented_number",
                "On 10 lines Seller A gave UGX 200,000 off.", "number_order",
                "Seller B gave UGX 200,000 off.", "unknown_code",
                "Seller A may be stealing.", "blame",
                "Seller A gave UGX 200,000 off, up from before.", "direction_mismatch");
        byLine.forEach((line, rule) -> assertThat(LeakageWriter.verdict(
                        JsonMapper.builder().build(),
                        "{\"lines\": [{\"finding\": 1, \"text\": \"" + line + "\"}]}",
                        "finding",
                        source))
                .as(line)
                .isEqualTo(com.rincoltech.bms.core.ai.CheckedCall.Verdict.refused(rule)));
    }

    @Test
    void aMinusSignOrAFlippedOrDroppedDirectionFailsTheLine() {
        // Review of 7c53f28, must-fix 1: the numbers alone are not enough.
        String finding = "Shop 1: Transport expenses were UGX 300,000 in the last 4 weeks, 50% above the usual UGX"
                + " 200,000, while sales fell 10%.";
        assertThat(LeakageWriter.passes(
                        "At Shop 1, Transport expenses were UGX 300,000 in the last 4 weeks, which is 50% above the"
                                + " usual UGX 200,000, while sales fell 10%.",
                        finding))
                .isTrue();
        // up and down swapped
        assertThat(LeakageWriter.passes(
                        "At Shop 1, Transport cost UGX 300,000 in 4 weeks, 50% below the usual UGX 200,000, while"
                                + " sales rose 10%.",
                        finding))
                .isFalse();
        // a direction dropped
        assertThat(LeakageWriter.passes("At Shop 1, Transport cost UGX 300,000 in 4 weeks.", finding))
                .isFalse();
        // an ASCII minus on a figure
        assertThat(LeakageWriter.passes(
                        "At Shop 1, Transport cost UGX 300,000, 50% above UGX 200,000, while sales went -10%.",
                        finding))
                .isFalse();
        String loss = "Shop 1: T-shirts sold below cost 3 times in the last 4 weeks, UGX 40,000 under the lowest"
                + " allowed prices.";
        // A hyphen inside a word is not a sign.
        assertThat(LeakageWriter.passes(
                        "At Shop 1, T-shirts were sold below cost 3 times in the last 4 weeks, UGX 40,000 under the"
                                + " lowest allowed prices.",
                        loss))
                .isTrue();
        assertThat(LeakageWriter.passes("At Shop 1, T-shirts sold for UGX -40,000 3 times.", loss))
                .isFalse();
        assertThat(LeakageWriter.passes("At Shop 1, T-shirts sold 3 times, UGX - 40,000.", loss))
                .isFalse();
        assertThat(LeakageWriter.directions("a loss of UGX 5, down 3%, then up, rose"))
                .containsExactly("loss", "down", "up");
    }

    @Test
    void aSpacedHyphenIsADash() {
        // Review of a7e10b5, should-fix 4.
        String finding = "Shop 1: sales by Seller A had UGX 200,000 off on 10 lines, 7% of their sales.";
        assertThat(LeakageWriter.passes(finding.replace("Shop 1:", "Shop 1 -"), finding))
                .isFalse();
        assertThat(LeakageWriter.passes(finding, finding)).isTrue();
    }

    @Test
    void theWordSellersIsNotACode() {
        // Review of 7c53f28, should-fix 4: the rules' own seller sentences say "the other sellers there".
        String finding = "Shop 1: sales by Seller A had UGX 200,000 off on 10 lines, 7% of their sales; the other"
                + " sellers there came to 2%.";
        assertThat(LeakageWriter.passes(
                        "At Shop 1, sales by Seller A had UGX 200,000 off on 10 lines, 7% of their sales, while the"
                                + " other sellers there came to 2%.",
                        finding))
                .isTrue();
        assertThat(LeakageWriter.passes("At Shop 1, SellerA gave UGX 200,000 off; other sellers 2%.", finding))
                .isFalse();
    }

    @Test
    void nearCodesInAnyCaseOrSpacingFailTheLine() {
        String finding = "Shop 1: sales by Seller A had UGX 200,000 off on 10 lines, 7% of their sales.";
        assertThat(LeakageWriter.passes("seller a gave UGX 200,000 off at Shop 1.", finding))
                .isFalse();
        assertThat(LeakageWriter.passes("Seller A gave UGX 200,000 off at Shop1.", finding))
                .isFalse();
        assertThat(LeakageWriter.passes("Seller A gave UGX 200,000 off at SHOP 1.", finding))
                .isFalse();
        assertThat(LeakageWriter.passes("SellerA gave UGX 200,000 off at Shop 1.", finding))
                .isFalse();
    }

    @Test
    void aKeptAnswerMapsBackToTheAskersOwnNamesOnEveryRequest() {
        String words = " had UGX 200,000 off on 10 lines, 7% of their sales.";
        UUID otherShop = UUID.randomUUID();
        UUID otherSeller = UUID.randomUUID();
        List<Draft> mine = List.of(draftFor(SHOP, SELLER, words));
        List<Draft> theirs = List.of(draftFor(otherShop, otherSeller, words));
        LeakageWriter.Prompt first = LeakageWriter.prompt(mine);
        LeakageWriter.Prompt second = LeakageWriter.prompt(theirs);
        // Two scopes with the same coded figures share the key, so they share what is kept.
        assertThat(LeakageWriter.hash(second.request())).isEqualTo(LeakageWriter.hash(first.request()));
        Map<Integer, String> kept = LeakageWriter.checked(
                ProfitExplainerTest.MAPPER,
                "{\"lines\": [{\"finding\": 1, \"text\": \"" + TOLD + "\"}]}",
                "finding",
                first.coded());
        assertThat(kept).containsExactly(Map.entry(0, TOLD));

        Names me = LeakageService.real(Map.of(SHOP, "Test Shop North"), Map.of(SELLER, "Test Person One"));
        Names them = LeakageService.real(Map.of(otherShop, "Test Shop South"), Map.of(otherSeller, "Test Person Two"));
        assertThat(LeakageWriter.lines(kept, first, mine, me).getFirst().text())
                .isEqualTo("At Test Shop North, sales by Test Person One" + REST);
        // The second asker reads their own shop and person, never the first asker's.
        assertThat(LeakageWriter.lines(kept, second, theirs, them).getFirst().text())
                .isEqualTo("At Test Shop South, sales by Test Person Two" + REST);
        // A rename shows at once: what is kept holds codes, not names.
        Names renamed = LeakageService.real(Map.of(SHOP, "Test Shop Renamed"), Map.of(SELLER, "Test Person One"));
        assertThat(LeakageWriter.lines(kept, first, mine, renamed).getFirst().text())
                .isEqualTo("At Test Shop Renamed, sales by Test Person One" + REST);
    }

    @Test
    void aMixedAnswerKeepsTheLineThatPassesAndReplacesTheOther() {
        UUID secondSeller = UUID.randomUUID();
        List<Draft> top = List.of(
                draftFor(SHOP, SELLER, " had UGX 200,000 off on 10 lines, 7% of their sales."),
                draftFor(SHOP, secondSeller, " had UGX 90,000 off on 4 lines, 3% of their sales."));
        LeakageWriter.Prompt p = LeakageWriter.prompt(top);
        Map<Integer, String> written = LeakageWriter.checked(
                ProfitExplainerTest.MAPPER,
                "{\"lines\": [{\"finding\": 1, \"text\": \"" + TOLD + "\"},"
                        + " {\"finding\": 2, \"text\": \"Seller A gave UGX 90,000 off.\"}]}",
                "finding",
                p.coded());
        // The second line names the first finding's person: it is replaced, the first is kept.
        assertThat(written).containsOnlyKeys(0);
        Names real = LeakageService.real(
                Map.of(SHOP, "Test Shop North"), Map.of(SELLER, "Test Person One", secondSeller, "Test Person Two"));
        List<LeakageApi.Line> lines = LeakageWriter.lines(written, p, top, real);
        assertThat(lines).hasSize(2);
        assertThat(lines.get(0).text()).isEqualTo("At Test Shop North, sales by Test Person One" + REST);
        assertThat(lines.get(1).text())
                .isEqualTo("Test Shop North: sales by Test Person Two had UGX 90,000 off on 4 lines, 3% of their"
                        + " sales.");
        assertThat(lines.get(1).kind()).isEqualTo("seller_discounts");
    }

    @Test
    void codesMapBackLongestFirst() {
        LeakageWriter.Codes codes = new LeakageWriter.Codes();
        UUID[] shops = new UUID[10];
        for (int i = 0; i < 10; i++) {
            shops[i] = UUID.randomUUID();
            codes.shop(shops[i]);
        }
        codes.seller(SELLER);
        Map<UUID, String> shopNames = Map.of(shops[0], "Test Shop North", shops[9], "Test Shop South");
        Names real = LeakageService.real(shopNames, Map.of(SELLER, "Test Person"));
        assertThat(codes.back("Shop 10 and Shop 1; Seller A.", real))
                .isEqualTo("Test Shop South and Test Shop North; Test Person.");
    }

    @Test
    void codesMapBackInOnePassSoARealNameIsNeverRewritten() {
        LeakageWriter.Codes codes = new LeakageWriter.Codes();
        UUID first = UUID.randomUUID();
        UUID second = UUID.randomUUID();
        codes.shop(first);
        codes.shop(second);
        codes.seller(SELLER);
        // An imported shop whose real name holds another shop's code.
        Names real = LeakageService.real(
                Map.of(first, "Shop 2 Annex", second, "Test Shop South"), Map.of(SELLER, "Seller A Test"));
        assertThat(codes.back("Shop 1 and Shop 2; Seller A.", real))
                .isEqualTo("Shop 2 Annex and Test Shop South; Seller A Test.");
    }

    @Test
    void theRulesWordsAreFactsWithNoDash() {
        assertThat(LeakageRules.percent(0.256)).isEqualTo("26%");
        assertThat(LeakageRules.change(-0.12)).isEqualTo("fell 12%");
        assertThat(LeakageRules.change(0.001)).isEqualTo("stayed level");
        assertThat(LeakageRules.times(900_000, 100_000)).isEqualTo("9 times");
        assertThat(LeakageRules.severity(600_000, 10_000_000)).isEqualTo("high");
        assertThat(LeakageRules.severity(150_000, 10_000_000)).isEqualTo("medium");
        assertThat(LeakageRules.severity(30_000, 10_000_000)).isEqualTo("low");
        assertThat(LeakageWeekly.countWords(1)).isEqualTo("1 thing");
        assertThat(LeakageWeekly.countWords(4)).isEqualTo("4 things");
    }

    @Test
    void twoRequestsAtOnceForTheSameKeyMakeOneCall() throws Exception {
        LeakageWriter.Once<String> once = new LeakageWriter.Once<>();
        AtomicInteger calls = new AtomicInteger();
        CompletableFuture<Void> inCall = new CompletableFuture<>();
        CompletableFuture<String> answer = new CompletableFuture<>();
        Supplier<String> call = () -> {
            calls.incrementAndGet();
            inCall.complete(null);
            return answer.join();
        };
        try (ExecutorService pool = Executors.newVirtualThreadPerTaskExecutor()) {
            CompletableFuture<String> first = CompletableFuture.supplyAsync(() -> once.shared("t:k", call), pool);
            inCall.get(5, TimeUnit.SECONDS);
            CompletableFuture<String> second = CompletableFuture.supplyAsync(() -> once.shared("t:k", call), pool);
            // The second request waits on the first one's call instead of making its own.
            Thread.sleep(100);
            assertThat(second).isNotDone();
            answer.complete("the answer");
            assertThat(first.get(5, TimeUnit.SECONDS)).isEqualTo("the answer");
            assertThat(second.get(5, TimeUnit.SECONDS)).isEqualTo("the answer");
        }
        assertThat(calls).hasValue(1);
    }

    @Test
    void aWaiterGetsTheFirstAskersOwnError() throws Exception {
        LeakageWriter.Once<String> once = new LeakageWriter.Once<>();
        CompletableFuture<Void> inCall = new CompletableFuture<>();
        CompletableFuture<Void> fail = new CompletableFuture<>();
        Supplier<String> call = () -> {
            inCall.complete(null);
            fail.join();
            throw new IllegalStateException("provider down");
        };
        try (ExecutorService pool = Executors.newVirtualThreadPerTaskExecutor()) {
            CompletableFuture<String> first = CompletableFuture.supplyAsync(() -> once.shared("t:e", call), pool);
            inCall.get(5, TimeUnit.SECONDS);
            CompletableFuture<Throwable> second = CompletableFuture.supplyAsync(
                    () -> {
                        try {
                            once.shared("t:e", call);
                            return null;
                        } catch (RuntimeException e) {
                            return e;
                        }
                    },
                    pool);
            Thread.sleep(100);
            fail.complete(null);
            assertThat(second.get(5, TimeUnit.SECONDS))
                    .isInstanceOf(IllegalStateException.class)
                    .hasMessage("provider down");
            assertThat(first).failsWithin(5, TimeUnit.SECONDS);
        }
    }

    /** ADR-209: the schema sent to a provider that takes nothing else is strict and is the shape the prompt asks for. */
    @Test
    void theAnswerSchemaIsStrictAndTheShapeOfThePrompt() {
        com.rincoltech.bms.core.ai.AnswerSchemas.check(
                LeakageWriter.SCHEMA, "{\"lines\": [{\"finding\": 1, \"text\": \"Shop 1.\"}]}");
    }
}
