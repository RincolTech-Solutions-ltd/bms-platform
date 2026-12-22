package com.rincoltech.bms.retail.advisor.internal;

import static org.assertj.core.api.Assertions.assertThat;

import com.rincoltech.bms.core.ai.CheckedCall.Verdict;
import com.rincoltech.bms.core.ai.internal.RealAnswers;
import com.rincoltech.bms.core.ai.internal.RealAnswers.Judged;
import com.rincoltech.bms.kernel.Money;
import com.rincoltech.bms.lending.insights.FactDisplay;
import com.rincoltech.bms.retail.reports.RetailBriefFacts.Change;
import com.rincoltech.bms.retail.reports.RetailBriefFacts.Fact;
import com.rincoltech.bms.retail.reports.RetailBriefFacts.FactSet;
import com.rincoltech.bms.retail.reports.RetailBriefFacts.ItemName;
import com.rincoltech.bms.retail.reports.RetailBriefFacts.Kind;
import com.rincoltech.bms.retail.reports.RetailBriefFacts.Polarity;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.List;
import java.util.Random;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;

/** Real answers for the shop morning brief (issue #1371); see {@link RealAnswers} for how to run it. */
@EnabledIfEnvironmentVariable(named = RealAnswers.KEY, matches = ".+")
class RetailRealAnswersTest {

    private static final Polarity BETTER = Polarity.HIGHER_IS_BETTER;
    private static final Polarity WORSE = Polarity.HIGHER_IS_WORSE;
    private static final Polarity NEUTRAL = Polarity.NEUTRAL;

    @Test
    void theShopMorningBrief() throws Exception {
        assertThat(RealAnswers.run("retail_brief", shops(RealAnswers.cases())).goodEnough())
                .isTrue();
    }

    static List<RealAnswers.Case> shops(int n) {
        String[] kinds = {"steady", "small", "large", "no-credit", "bad-week"};
        List<RealAnswers.Case> out = new ArrayList<>();
        for (int i = 0; i < n; i++) {
            String kind = kinds[i % kinds.length];
            PromptFacts facts = PromptFacts.of(facts(kind, new Random(4371L + i)));
            out.add(new RealAnswers.Case(String.format("%02d-%s", i + 1, kind), BriefWriter.request(facts), answer -> {
                Verdict<List<BriefWriter.Point>> v = BriefWriter.verdict(answer, facts);
                if (v.value() == null || v.value().isEmpty()) {
                    return new Judged(false, List.of(v.value() == null ? v.refusedBy() : BriefWriter.EMPTY), List.of());
                }
                return new Judged(
                        true,
                        List.of(),
                        v.value().stream().map(BriefWriter.Point::text).toList());
            }));
        }
        return out;
    }

    private static Fact money(String key, String label, Polarity p, long value, Long change, String against) {
        String sign = change == null || change == 0 ? "" : change > 0 ? "+" : "-";
        Change c = change == null
                ? null
                : new Change(
                        change, change == 0 ? "no change" : sign + Money.display(Math.abs(change), "UGX"), against);
        return new Fact(key, label, Kind.MONEY, p, value, Money.display(value, "UGX"), c, null);
    }

    private static Fact count(String key, String label, Polarity p, long value, Long change) {
        String sign = change == null || change == 0 ? "" : change > 0 ? "+" : "-";
        Change c = change == null
                ? null
                : new Change(
                        change,
                        change == 0 ? "no change" : sign + FactDisplay.count(Math.abs(change)),
                        "the seven days before");
        return new Fact(key, label, Kind.COUNT, p, value, FactDisplay.count(value), c, null);
    }

    /** Every fact the shop brief sends for the owner, in its order (BriefFactsService). */
    private static FactSet facts(String kind, Random r) {
        long day = switch (kind) {
            case "small" -> 60_000 + r.nextInt(90) * 1000L;
            case "large" -> 9_000_000 + r.nextInt(9000) * 1000L;
            default -> 700_000 + r.nextInt(900) * 1000L;
        };
        boolean bad = "bad-week".equals(kind);
        boolean credit = !"no-credit".equals(kind) && !"small".equals(kind);
        String week = "the seven days before";
        long swing = bad ? -day / 3 : Math.round(day * (r.nextDouble() - 0.5) / 2);
        List<Fact> f = new ArrayList<>();
        f.add(money("sales.yesterday", "Sales yesterday", BETTER, day, swing, "the usual Tuesday"));
        f.add(count("sales.yesterday_count", "Sales made yesterday", NEUTRAL, 9 + r.nextInt(120), null));
        f.add(money("sales.last_7_days", "Sales in the last seven days", BETTER, day * 6, swing * 5, week));
        f.add(money("profit.last_7_days", "Gross profit in the last seven days", BETTER, day, swing, week));
        List<ItemName> names = new ArrayList<>();
        for (int i = 0; i < ("small".equals(kind) ? 2 : 5); i++) {
            String id = "item-" + i;
            names.add(new ItemName(id, "Made-up item " + i));
            long sold = day * (9 - i) / 10;
            f.add(new Fact(
                    "item.sales_week",
                    "sales in the last seven days",
                    Kind.MONEY,
                    BETTER,
                    sold,
                    Money.display(sold, "UGX"),
                    null,
                    id));
        }
        f.add(money("credit.owed", "Owed by credit buyers", WORSE, credit ? day * 3 : 0, null, null));
        f.add(money("credit.overdue", "Owed past the due date", WORSE, credit ? day * (bad ? 2 : 1) : 0, null, null));
        f.add(count("credit.buyers", "Buyers who owe", NEUTRAL, credit ? 3 + r.nextInt(30) : 0, null));
        if ("large".equals(kind)) {
            f.add(money(
                    "wholesale.list_sales",
                    "Sales at a price list price in the last seven days",
                    BETTER,
                    day * 2,
                    swing,
                    week));
            f.add(count("credit.over_limit", "Credit customers over their limit", WORSE, r.nextInt(6), null));
        }
        f.add(count("stock.out", "Items out of stock", WORSE, bad ? 20 + r.nextInt(30) : r.nextInt(6), null));
        f.add(count("stock.low", "Items low on stock", WORSE, r.nextInt(40), null));
        f.add(count(
                "stock.slow_items",
                "Items in stock with no sale in thirty days",
                WORSE,
                "small".equals(kind) ? 0 : 10 + r.nextInt(300),
                null));
        long voids = bad ? 9 : r.nextInt(4);
        f.add(count(
                "controls.voided_sales",
                "Sales cancelled in the last seven days",
                WORSE,
                voids,
                bad ? 6L : (long) r.nextInt(3) - 1));
        f.add(count("controls.returns", "Goods taken back in the last seven days", WORSE, r.nextInt(4), 0L));
        f.add(count(
                "controls.price_overrides",
                "Prices changed at the till in the last seven days",
                WORSE,
                r.nextInt(20),
                (long) r.nextInt(9) - 4));
        f.add(count("orders.open", "Customer orders not yet delivered", NEUTRAL, r.nextInt(5), null));
        return new FactSet(LocalDate.of(2026, 11, 10).plusDays(r.nextInt(15)), "UGX", true, f, names);
    }
}
