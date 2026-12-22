package com.rincoltech.bms.lending.advisor;

import com.rincoltech.bms.lending.insights.PortfolioFacts.Dimension;
import com.rincoltech.bms.lending.insights.PortfolioFacts.FactSet;
import com.rincoltech.bms.lending.insights.PortfolioFacts.Kind;
import com.rincoltech.bms.lending.insights.PortfolioFacts.Polarity;
import java.util.ArrayList;
import java.util.List;
import java.util.Random;

/**
 * Made-up lending businesses for the real answers evaluation (issue #1371): every fact the daily brief sends, in the order and
 * under the labels it sends them, for five kinds of business in turn. The figures come from a fixed seed, so a run can be
 * repeated; none is anybody's.
 */
public final class MadeUpPortfolios {

    private static final Polarity BETTER = Polarity.HIGHER_IS_BETTER;
    private static final Polarity WORSE = Polarity.HIGHER_IS_WORSE;
    private static final Polarity NEUTRAL = Polarity.NEUTRAL;

    /** @param facts what the daily brief would be made from */
    public record Portfolio(String name, FactSet facts) {}

    private static final String[] KINDS = {"steady", "small", "large", "no-arrears", "high-arrears"};

    private MadeUpPortfolios() {}

    public static List<Portfolio> of(int n) {
        List<Portfolio> out = new ArrayList<>();
        for (int i = 0; i < n; i++) {
            String kind = KINDS[i % KINDS.length];
            out.add(new Portfolio(String.format("%02d-%s", i + 1, kind), facts(kind, new Random(1371L + i))));
        }
        return out;
    }

    /** A change of up to a tenth either way; now and then none is known, now and then nothing moved. */
    private static Long moved(Random r, long value) {
        int turn = r.nextInt(10);
        if (turn == 0) {
            return null;
        }
        return turn == 1 ? 0L : Math.round(value * (r.nextDouble() - 0.5) / 5);
    }

    private static FactSet facts(String kind, Random r) {
        boolean small = "small".equals(kind);
        boolean clean = "no-arrears".equals(kind);
        boolean bad = "high-arrears".equals(kind);
        long loans = switch (kind) {
            case "small" -> 9 + r.nextInt(20);
            case "large" -> 900 + r.nextInt(2000);
            default -> 80 + r.nextInt(300);
        };
        long principal = loans * (300 + r.nextInt(900)) * 1000L;
        long par1 = clean ? 0 : bad ? 4200 + r.nextInt(3000) : 600 + r.nextInt(1200);
        long par30 = par1 * (50 + r.nextInt(30)) / 100;
        long par60 = par30 * (40 + r.nextInt(40)) / 100;
        long par90 = par60 * (30 + r.nextInt(50)) / 100;
        long rate = clean ? 9900 + r.nextInt(100) : bad ? 3500 + r.nextInt(2500) : 7800 + r.nextInt(1800);
        long expected = principal / 6;
        long collected = expected * rate / 10_000;
        long arrears = principal * par1 / 10_000 / 2;
        long lent = principal / (6 + r.nextInt(8));
        long lentCount = Math.max(1, loans / 9);
        long interest = principal / 14;

        Facts f = Facts.asOf("2026-11-" + (10 + r.nextInt(18)));
        f.money("brief.disbursed_today", "Money out today", BETTER, small ? 0 : lent / 12, moved(r, lent / 12), null);
        f.count("brief.disbursed_loans_today", "Loans disbursed today", BETTER, small ? 0 : 5 + r.nextInt(9), 2L, null);
        if (small) {
            f.small("brief.collected_today", "Money in today", Kind.MONEY, BETTER);
        } else {
            f.money("brief.collected_today", "Money in today", BETTER, collected / 14, moved(r, collected / 14), null);
        }
        f.money("brief.expected_today", "Due today", NEUTRAL, expected / 14, moved(r, expected / 14), null);
        if (small) {
            f.small("brief.collection_rate_today", "Collection rate today", Kind.BASIS_POINTS, BETTER);
        } else {
            f.rate("brief.collection_rate_today", "Collection rate today", BETTER, rate, moved(r, 2000), null);
        }
        if (clean) {
            f.count("brief.new_arrears", "New arrears", WORSE, 0, null, null);
            f.money("brief.new_arrears_amount", "New arrears amount", WORSE, 0, null, null);
            f.count("brief.going_bad", "Going bad this week", WORSE, 0, null, null);
            f.money("brief.going_bad_principal", "Principal going bad this week", WORSE, 0, null, null);
        } else if (small) {
            f.small("brief.new_arrears", "New arrears", Kind.COUNT, WORSE);
            f.small("brief.new_arrears_amount", "New arrears amount", Kind.MONEY, WORSE);
            f.small("brief.going_bad", "Going bad this week", Kind.COUNT, WORSE);
            f.small("brief.going_bad_principal", "Principal going bad this week", Kind.MONEY, WORSE);
        } else {
            f.count("brief.new_arrears", "New arrears", WORSE, 5 + r.nextInt(12), null, null);
            f.money("brief.new_arrears_amount", "New arrears amount", WORSE, arrears / 9, null, null);
            f.count("brief.going_bad", "Going bad this week", WORSE, 5 + r.nextInt(8), null, null);
            f.money("brief.going_bad_principal", "Principal going bad this week", WORSE, arrears / 5, null, null);
        }
        f.money(
                "portfolio.principal_outstanding",
                "Principal outstanding",
                NEUTRAL,
                principal,
                moved(r, principal),
                moved(r, principal * 2));
        f.count("portfolio.active_loans", "Active loans", NEUTRAL, loans, moved(r, loans), moved(r, loans * 2));
        f.count("portfolio.borrowers", "Active borrowers", NEUTRAL, loans - loans / 12, moved(r, loans), null);
        String[] par = {"par1", "par30", "par60", "par90"};
        long[] level = {par1, par30, par60, par90};
        if (small) {
            f.small("portfolio.arrears", "Arrears", Kind.MONEY, WORSE);
        } else {
            f.money("portfolio.arrears", "Arrears", WORSE, arrears, moved(r, arrears), moved(r, arrears * 2));
        }
        for (int i = 0; i < par.length; i++) {
            String label = "PAR " + par[i].substring(3);
            if (small) {
                f.small("portfolio." + par[i], label, Kind.BASIS_POINTS, WORSE);
            } else {
                f.rate(
                        "portfolio." + par[i],
                        label,
                        WORSE,
                        level[i],
                        clean ? Long.valueOf(0) : moved(r, 900),
                        moved(r, level[i]));
            }
        }
        f.money("portfolio.disbursed", "Disbursed", BETTER, lent, moved(r, lent * 3), moved(r, lent * 2));
        f.count("portfolio.disbursed_count", "Loans disbursed", BETTER, lentCount, moved(r, lentCount * 5), null);
        f.money("portfolio.collected", "Collected", BETTER, collected, moved(r, collected), moved(r, collected));
        f.money("portfolio.expected", "Expected", NEUTRAL, expected, moved(r, expected), moved(r, expected));
        f.rate("portfolio.collection_rate", "Collection rate", BETTER, rate, moved(r, 1500), moved(r, 2500));
        f.money("portfolio.forecast_7", "Expected next 7 days (estimate)", NEUTRAL, expected / 4, null, null);
        f.money("portfolio.forecast_30", "Expected next 30 days (estimate)", NEUTRAL, expected, null, null);
        f.money(
                "portfolio.written_off",
                "Written off",
                WORSE,
                bad ? arrears / 7 : 0,
                bad ? moved(r, arrears) : Long.valueOf(0),
                0L);
        f.count("portfolio.written_off_count", "Loans written off", WORSE, bad ? 6 : 0, 0L, 0L);
        f.money("portfolio.recovered", "Recovered", BETTER, 0, 0L, 0L);
        if (small) {
            f.small("portfolio.repeat_share", "Repeat share", Kind.BASIS_POINTS, BETTER);
            f.missing("portfolio.yield", "Portfolio yield (annualised)", Kind.BASIS_POINTS, BETTER);
        } else {
            f.rate("portfolio.repeat_share", "Repeat share", BETTER, 3000 + r.nextInt(5000), moved(r, 900), null);
            f.rate(
                    "portfolio.yield",
                    "Portfolio yield (annualised)",
                    BETTER,
                    4000 + r.nextInt(5000),
                    moved(r, 900),
                    null);
        }
        f.money("revenue.interest", "Interest earned", BETTER, interest, moved(r, interest), moved(r, interest * 2));
        f.money("revenue.fees", "Fees earned", BETTER, interest / 9, moved(r, interest / 9), null);
        f.money("revenue.penalties", "Penalties earned", NEUTRAL, bad ? interest / 8 : 0, 0L, null);
        f.money("revenue.recovered", "Bad debt recovered", BETTER, 0, 0L, 0L);
        f.money("revenue.write_off_expense", "Write-off expense", WORSE, bad ? arrears / 7 : 0, 0L, 0L);
        long net = interest + interest / 9 - (bad ? arrears / 7 : 0);
        f.money("revenue.contribution", "Profit contribution", BETTER, net, moved(r, interest), moved(r, interest));
        f.count("members.new_members", "New members", BETTER, small ? 0 : 6 + r.nextInt(40), moved(r, 90), null);
        f.count("members.applied", "Applied", NEUTRAL, lentCount + 6, moved(r, 90), null);
        f.count("members.approved", "Approved", NEUTRAL, lentCount + 5, moved(r, 90), null);
        f.count("members.disbursed", "Disbursed", BETTER, lentCount + 5, moved(r, 90), null);
        f.fact(
                "members.median_decision_hours",
                "Median time to decision",
                Kind.HOURS,
                WORSE,
                4 + r.nextInt(90),
                moved(r, 90),
                null);
        f.count("members.dormant", "Dormant members", WORSE, small ? 0 : 10 + r.nextInt(200), null, null);
        groups(
                f,
                Dimension.BRANCH,
                "branch",
                "large".equals(kind) ? 6 : small ? 1 : 2,
                loans,
                principal,
                par30,
                small,
                r);
        groups(f, Dimension.PRODUCT, "product", small ? 1 : 3, loans, principal, par30, small, r);
        return f.build();
    }

    private static void groups(
            Facts f,
            Dimension d,
            String prefix,
            int n,
            long loans,
            long principal,
            long par30,
            boolean small,
            Random r) {
        for (int i = 0; i < n; i++) {
            String id = prefix + "-" + i;
            f.group(d, id, "Made-up " + prefix + " " + (char) ('P' + i));
            if (n > 1 && i == n - 1) {
                f.smallGroup(d, id);
                continue;
            }
            long share = 100 / n + r.nextInt(9);
            f.groupFact(
                    d, id, prefix + ".loans", "Active loans", Kind.COUNT, NEUTRAL, Math.max(5, loans * share / 100));
            f.groupFact(
                    d,
                    id,
                    prefix + ".principal_outstanding",
                    "Principal outstanding",
                    Kind.MONEY,
                    NEUTRAL,
                    principal * share / 100);
            if (!small) {
                f.groupFact(
                        d,
                        id,
                        prefix + ".par30",
                        "PAR 30",
                        Kind.BASIS_POINTS,
                        WORSE,
                        par30 * (60 + r.nextInt(80)) / 100);
            }
        }
    }
}
