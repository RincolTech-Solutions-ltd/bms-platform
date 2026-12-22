package com.rincoltech.bms.retail.leakage.internal;

import static org.assertj.core.api.Assertions.assertThat;

import com.rincoltech.bms.core.ai.CheckedCall.Verdict;
import com.rincoltech.bms.core.ai.internal.RealAnswers;
import com.rincoltech.bms.core.ai.internal.RealAnswers.Judged;
import com.rincoltech.bms.retail.leakage.internal.LeakageApi.Line;
import com.rincoltech.bms.retail.leakage.internal.LeakageRepository.BelowFloor;
import com.rincoltech.bms.retail.leakage.internal.LeakageRepository.BelowZero;
import com.rincoltech.bms.retail.leakage.internal.LeakageRepository.CategoryProfit;
import com.rincoltech.bms.retail.leakage.internal.LeakageRepository.CountShort;
import com.rincoltech.bms.retail.leakage.internal.LeakageRepository.CreditFlow;
import com.rincoltech.bms.retail.leakage.internal.LeakageRepository.ExpenseCategory;
import com.rincoltech.bms.retail.leakage.internal.LeakageRepository.LargeExpense;
import com.rincoltech.bms.retail.leakage.internal.LeakageRepository.OverLimit;
import com.rincoltech.bms.retail.leakage.internal.LeakageRepository.ProfitPeriod;
import com.rincoltech.bms.retail.leakage.internal.LeakageRepository.SellerFigures;
import com.rincoltech.bms.retail.leakage.internal.LeakageRepository.ShopSales;
import com.rincoltech.bms.retail.leakage.internal.LeakageRepository.SmallExpenses;
import com.rincoltech.bms.retail.leakage.internal.LeakageRepository.Usage;
import com.rincoltech.bms.retail.leakage.internal.LeakageRepository.Window2;
import com.rincoltech.bms.retail.leakage.internal.LeakageRules.Draft;
import com.rincoltech.bms.retail.leakage.internal.LeakageRules.PriceGap;
import java.math.BigDecimal;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Map;
import java.util.Random;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import tools.jackson.databind.ObjectMapper;
import tools.jackson.databind.json.JsonMapper;

/**
 * Real answers for Where money is leaking and the profit's Explain this (issue #1371); see {@link RealAnswers} for how to run
 * it. Here a refused line falls back alone, so an answer counts as accepted only when every one of its lines is kept.
 */
@EnabledIfEnvironmentVariable(named = RealAnswers.KEY, matches = ".+")
class LeakageRealAnswersTest {

    private static final ObjectMapper JSON = JsonMapper.builder().build();

    @Test
    void whereMoneyIsLeaking() throws Exception {
        assertThat(RealAnswers.run("leakage", leaks(RealAnswers.cases())).goodEnough())
                .isTrue();
    }

    @Test
    void explainTheProfit() throws Exception {
        assertThat(RealAnswers.run("profit_explain", profits(RealAnswers.cases()))
                        .goodEnough())
                .isTrue();
    }

    private static Judged judged(String answer, String key, List<String> sources) {
        Verdict<Map<Integer, String>> v = LeakageWriter.verdict(JSON, answer, key, sources);
        int kept = v.value() == null ? 0 : v.value().size();
        return new Judged(
                v.refusedBy() == null,
                v.refusedBy() == null ? List.of() : List.of(v.refusedBy(), "kept_" + kept + "_of_" + sources.size()),
                kept == 0 ? List.of() : List.copyOf(v.value().values()));
    }

    static List<RealAnswers.Case> leaks(int n) {
        List<RealAnswers.Case> out = new ArrayList<>();
        for (int i = 0; i < n; i++) {
            Random r = new Random(5371L + i);
            List<Draft> drafts = new ArrayList<>(LeakageRules.findings(input(r, new long[] {1, 8, 60}[i % 3])));
            Collections.shuffle(drafts, r);
            LeakageWriter.Prompt prompt =
                    LeakageWriter.prompt(drafts.subList(0, Math.min(1 + i % LeakageService.TOP, drafts.size())));
            out.add(new RealAnswers.Case(
                    String.format("%02d-findings-%d", i + 1, prompt.coded().size()),
                    prompt.request(),
                    answer -> judged(answer, "finding", prompt.coded())));
        }
        return out;
    }

    static List<RealAnswers.Case> profits(int n) {
        List<RealAnswers.Case> out = new ArrayList<>();
        for (int i = 0; i < n; i++) {
            Random r = new Random(6371L + i);
            long scale = new long[] {1, 8, 60}[i % 3];
            LocalDate from = LocalDate.of(2026, 11, 1);
            List<Line> fixed = ProfitExplainer.sentences(new ProfitExplainer.Facts(
                    from,
                    from.plusDays(29),
                    from.minusDays(30),
                    from.minusDays(1),
                    "UGX",
                    profit(r, scale, i % 5 == 4),
                    profit(r, scale, i % 7 == 6),
                    i % 4 == 3
                            ? null
                            : new CategoryProfit(
                                    "Drinks", scale * r.nextInt(90) * 1000, scale * r.nextInt(90) * 1000)));
            List<String> texts = fixed.stream().map(Line::text).toList();
            out.add(new RealAnswers.Case(
                    String.format("%02d-facts-%d", i + 1, texts.size()),
                    ProfitExplainer.request(fixed),
                    answer -> judged(answer, "fact", texts)));
        }
        return out;
    }

    private static ProfitPeriod profit(Random r, long scale, boolean loss) {
        long sales = scale * (900 + r.nextInt(2000)) * 1000;
        long credit = r.nextInt(3) == 0 ? 0 : sales / 5;
        return new ProfitPeriod(
                sales,
                loss ? sales + sales / 9 : sales * (60 + r.nextInt(25)) / 100,
                30 + r.nextInt(900),
                r.nextInt(5) == 0 ? 0 : sales / (5 + r.nextInt(9)),
                r.nextInt(2) == 0 ? 0 : sales / 60,
                credit,
                credit == 0 ? 0 : credit * r.nextInt(140) / 100);
    }

    private static UUID id(int n) {
        return new UUID(0, n);
    }

    private static Window2 sold(Random r, long scale, int events, long given, long costShare) {
        long sales = scale * (900 + r.nextInt(900)) * 1000;
        return new Window2(
                60 + r.nextInt(200), sales, sales * costShare / 100, 24, events, given, events, given, events, given);
    }

    /** A business in which every rule but overdue credit has something to say. */
    private static LeakageRules.Input input(Random r, long scale) {
        UUID one = id(1);
        UUID two = id(2);
        long k = scale * 1000;
        return new LeakageRules.Input(
                "UGX",
                List.of(new ShopSales(one, 9000 * k, 17_000 * k), new ShopSales(two, 5000 * k, 12_000 * k)),
                List.of(new ExpenseCategory(one, id(9), "Transport", (400 + r.nextInt(200)) * k, 500 * k, 9, 12)),
                List.of(new LargeExpense(
                        two, "Repairs", null, (300 + r.nextInt(90)) * k, LocalDate.of(2026, 11, 9), 60 * k, 7)),
                List.of(new SmallExpenses(one, "Airtime", 5 * k, 14 + r.nextInt(9), 70 * k, 9, 30 * k)),
                List.of(
                        new SellerFigures(one, id(21), sold(r, scale, 9, 160 * k, 90), sold(r, scale, 1, 4 * k, 72)),
                        new SellerFigures(one, id(22), sold(r, scale, 1, 3 * k, 70), sold(r, scale * 9, 1, 4 * k, 70))),
                List.of(),
                List.of(),
                LocalDate.of(2026, 11, 1),
                List.of(
                        new Usage(one, "used", (90 + r.nextInt(60)) * k, 80 * k),
                        new Usage(two, "damaged", 120 * k, 60 * k)),
                List.of(new CountShort(two, id(31), "Cooking oil 1 L", "bottles", 3, new BigDecimal("7.5"), 45 * k)),
                List.of(new BelowZero(one, id(32), "Sugar 1 kg", "packets", 4, new BigDecimal("12"), 4 * k)),
                List.of(),
                List.of(new CreditFlow(one, (700 + r.nextInt(300)) * k, 900 * k, 300 * k, 800 * k)),
                new OverLimit(6 + r.nextInt(9), 210 * k),
                List.of(
                        new BelowFloor(two, "Soap bar", "pieces", new BigDecimal("40"), 20 * k, 50 * k),
                        new BelowFloor(two, "Rice 5 kg", "bags", new BigDecimal("9"), 0, 30 * k)),
                List.of(new PriceGap("Bread", "cost_up", 4500, 5200, new BigDecimal(60 * scale))));
    }
}
