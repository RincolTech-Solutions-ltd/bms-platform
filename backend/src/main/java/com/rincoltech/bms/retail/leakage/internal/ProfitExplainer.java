package com.rincoltech.bms.retail.leakage.internal;

import com.rincoltech.bms.retail.leakage.internal.LeakageApi.Explanation;
import com.rincoltech.bms.retail.leakage.internal.LeakageApi.Line;
import com.rincoltech.bms.retail.leakage.internal.LeakageRepository.CategoryProfit;
import com.rincoltech.bms.retail.leakage.internal.LeakageRepository.ProfitPeriod;
import com.rincoltech.bms.retail.leakage.internal.LeakageRules.Money;
import java.time.LocalDate;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;

/**
 * Explain this (issue #1152, ADR-195): a period's profit set against the period of the same length just before it, in at
 * most five plain sentences, each with the screen that shows its records. Our code works out every figure and writes every
 * sentence; no AI is asked, since all of them are always shown and there is nothing to choose (ADR-212).
 */
final class ProfitExplainer {

    private static final DateTimeFormatter DAY = DateTimeFormatter.ofPattern("d MMM yyyy", Locale.ENGLISH);

    /** The figures behind the sentences: the period, the one before, and the category whose profit moved most. */
    record Facts(
            LocalDate from,
            LocalDate to,
            LocalDate previousFrom,
            LocalDate previousTo,
            String currency,
            ProfitPeriod now,
            ProfitPeriod before,
            CategoryProfit mover,
            boolean moverTied) {

        /** With one category that moved most. */
        Facts(
                LocalDate from,
                LocalDate to,
                LocalDate previousFrom,
                LocalDate previousTo,
                String currency,
                ProfitPeriod now,
                ProfitPeriod before,
                CategoryProfit mover) {
            this(from, to, previousFrom, previousTo, currency, now, before, mover, false);
        }

        boolean empty() {
            return nothing(now) && nothing(before);
        }

        /** Goods taken back are no sale, and yet they move the figures. */
        private static boolean nothing(ProfitPeriod p) {
            return p.sales() == 0
                    && p.salesMinor() == 0
                    && p.costMinor() == 0
                    && p.expensesMinor() == 0
                    && p.usageMinor() == 0;
        }
    }

    private ProfitExplainer() {}

    static Explanation explain(Facts f) {
        return new Explanation(f.from(), f.to(), f.previousFrom(), f.previousTo(), sentences(f));
    }

    /**
     * The fixed sentences, at most five: profit from sales, sales and margin, expenses with own use and damage and what is
     * left, cash against profit because of credit, and the category whose profit moved most. Facts and figures only.
     */
    static List<Line> sentences(Facts f) {
        Money m = new Money(f.currency());
        ProfitPeriod n = f.now();
        ProfitPeriod b = f.before();
        String period = DAY.format(f.from()) + " to " + DAY.format(f.to());
        String previous = DAY.format(f.previousFrom()) + " to " + DAY.format(f.previousTo());
        List<Line> out = new ArrayList<>();
        if (f.empty()) {
            out.add(new Line(
                    "No sales and no expenses were recorded from " + period + " or in the period before, so there is no"
                            + " profit to explain yet.",
                    "/staff/retail/sales",
                    "profit"));
            return out;
        }
        out.add(new Line(
                n.profitMinor() < 0 && b.profitMinor() > 0
                        ? "Sales went from a profit of " + m.of(b.profitMinor()) + " from " + previous
                                + " to a loss of " + m.of(-n.profitMinor()) + " from " + period + "."
                        : "Profit from sales was " + amount(m, n.profitMinor()) + " from " + period + ", against "
                                + amount(m, b.profitMinor()) + " from " + previous
                                + move(n.profitMinor(), b.profitMinor())
                                + ".",
                "/staff/retail/profit",
                "profit"));
        // Below zero when more was taken back than sold; the profit line above tells that period.
        if (n.salesMinor() >= 0 && b.salesMinor() >= 0) {
            out.add(new Line(
                    "Sales were " + m.of(n.salesMinor()) + " on " + count(n.sales()) + ", against "
                            + m.of(b.salesMinor()) + " on " + count(b.sales()) + margins(n, b) + ".",
                    "/staff/retail/sales-analysis",
                    "sales"));
        }
        long nOut = n.expensesMinor() + n.usageMinor();
        long bOut = b.expensesMinor() + b.usageMinor();
        if (nOut > 0 || bOut > 0) {
            boolean usage = n.usageMinor() > 0 || b.usageMinor() > 0;
            out.add(new Line(
                    "Expenses were " + m.of(n.expensesMinor()) + " against " + m.of(b.expensesMinor())
                            + (usage
                                    ? ", and own use and damage came to " + m.of(n.usageMinor()) + " at cost against "
                                            + m.of(b.usageMinor())
                                    : "")
                            + ", so profit after " + (usage ? "them" : "expenses") + " was "
                            + amount(m, n.profitMinor() - nOut) + " against " + amount(m, b.profitMinor() - bOut)
                            + ".",
                    "/staff/retail/expenses-report",
                    "expenses"));
        }
        // Below zero when more credit goods were taken back than sold, and with money paid out for goods of a credit
        // sale credit is
        // not the whole difference: then there is nothing true to tell in one line.
        if (!n.creditRefunded()
                && n.creditSoldMinor() >= 0
                && n.creditCollectedMinor() >= 0
                && (n.creditSoldMinor() > 0 || n.creditCollectedMinor() > 0)) {
            long gap = n.creditSoldMinor() - n.creditCollectedMinor();
            out.add(new Line(
                    m.of(n.creditSoldMinor()) + " of the sales were on credit and "
                            + m.of(n.creditCollectedMinor())
                            + " was collected on credit sales, so "
                            + (gap == 0
                                    ? "credit made no difference to the money that came in from sales."
                                    : "the money that came in from sales was " + m.of(Math.abs(gap))
                                            + (gap > 0 ? " less" : " more") + " than the sales show."),
                    "/staff/retail/credit-control",
                    "credit"));
        }
        CategoryProfit c = f.mover();
        if (c != null && out.size() < 5) {
            out.add(new Line(
                    (f.moverTied()
                                    ? "One of the biggest changes by category was "
                                    : "The biggest change by category was ")
                            + c.category() + ": profit " + amount(m, c.now())
                            + " against " + amount(m, c.before()) + ".",
                    "/staff/retail/margins",
                    "category"));
        }
        return out;
    }

    /** "UGX 12,500", or "a loss of UGX 12,500" below zero, so a sign never carries the meaning. */
    static String amount(Money m, long minor) {
        return minor < 0 ? "a loss of " + m.of(-minor) : m.of(minor);
    }

    /** A rise of more than this many percent, from almost nothing, says less than the two amounts do. */
    static final long MOST = 500;

    /**
     * ": up 20%", ": down 12%", ": the same" or ": about the same"; nothing when either period made a loss or the one before
     * made nothing, since a share of a profit then says nothing, nor for a rise above {@link #MOST}.
     */
    static String move(long now, long before) {
        if (before <= 0 || now < 0) {
            return "";
        }
        if (now == before) {
            return ": the same";
        }
        long p = Math.round((double) (now - before) / before * 100);
        if (p == 0) {
            return ": about the same";
        }
        if (p > MOST) {
            return "";
        }
        return (p > 0 ? ": up " : ": down ") + Math.abs(p) + "%";
    }

    private static String count(int sales) {
        return sales == 1 ? "1 sale" : sales + " sales";
    }

    private static String margins(ProfitPeriod n, ProfitPeriod b) {
        if (n.salesMinor() <= 0 || b.salesMinor() <= 0) {
            return "";
        }
        return "; the margin was " + LeakageRules.margin((double) n.profitMinor() / n.salesMinor()) + " against "
                + LeakageRules.margin((double) b.profitMinor() / b.salesMinor());
    }
}
