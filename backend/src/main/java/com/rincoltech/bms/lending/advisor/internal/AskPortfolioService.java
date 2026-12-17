package com.rincoltech.bms.lending.advisor.internal;

import com.rincoltech.bms.core.help.FigureQuestions;
import com.rincoltech.bms.core.help.FigureQuestions.Answer;
import com.rincoltech.bms.core.help.FigureQuestions.Choice;
import com.rincoltech.bms.core.help.FigureQuestions.Link;
import com.rincoltech.bms.core.help.FigureQuestions.Period;
import com.rincoltech.bms.core.help.FigureQuestions.Tool;
import com.rincoltech.bms.core.tenancy.Branches;
import com.rincoltech.bms.core.tenancy.CurrentTenant;
import com.rincoltech.bms.kernel.ApiException;
import com.rincoltech.bms.kernel.BusinessClock;
import com.rincoltech.bms.kernel.CurrentPrincipal;
import com.rincoltech.bms.kernel.Money;
import com.rincoltech.bms.kernel.Principal;
import com.rincoltech.bms.lending.insights.InsightsFigures;
import com.rincoltech.bms.lending.insights.InsightsFigures.ParGroupBy;
import com.rincoltech.bms.lending.insights.InsightsFigures.PortfolioScope;
import java.time.LocalDate;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * Ask about my portfolio (issues #230 and #1148, ADR-176, FR-AIA-11): a lender's plain question about the loan book, mapped by
 * the model through {@link FigureQuestions} to one of four read-only queries of the insights figures ({@link InsightsFigures},
 * the queries of the formal reports and the insights page), each resolved for the asker's own scope ({@code
 * lending.insights.read}, their branches, their officers). The sentence and the link are written here; the model never sees a
 * figure, a member or a loan. Branches are coded {@code B1}, {@code B2}; their names stay here. Not transactional: each query
 * opens its own read transaction.
 */
@Service
class AskPortfolioService {

    static final String KIND = "lending_ask";
    static final String ABOUT = "a money lender's loan book; a place is a branch";
    static final String DEFAULT_PERIOD = "this_month";

    static final List<Tool> TOOLS = List.of(
            new Tool("outstanding", "the loan principal outstanding now, at one branch or all", false),
            new Tool("arrears", "the amount in arrears now, who is late, the portfolio at risk", false),
            new Tool("collected", "how much was collected from borrowers in a period", true),
            new Tool("disbursed", "how much was lent out, and how many loans, in a period", true));

    static final Link INSIGHTS = new Link("/staff/insights", "Insights");

    private final FigureQuestions questions;
    private final InsightsFigures insights;
    private final Branches branches;
    private final CurrentTenant tenant;
    private final BusinessClock clock;
    private final TransactionTemplate reading;

    AskPortfolioService(
            FigureQuestions questions,
            InsightsFigures insights,
            Branches branches,
            CurrentTenant tenant,
            BusinessClock clock,
            PlatformTransactionManager transactions) {
        this.questions = questions;
        this.insights = insights;
        this.branches = branches;
        this.tenant = tenant;
        this.clock = clock;
        this.reading = new TransactionTemplate(transactions);
        this.reading.setReadOnly(true);
    }

    record Place(String code, UUID branchId, String name) {}

    Answer ask(String question) {
        Principal principal = CurrentPrincipal.require();
        Map<String, Place> places = places(principal);
        Map<String, String> names = new LinkedHashMap<>();
        places.values().forEach(p -> names.put(p.code(), p.name()));
        // The business's own day, as the shops' path reads it, so "today" near midnight is the lender's today.
        LocalDate today = clock.today(tenant.profile().timezone());
        FigureQuestions.Result result = questions.choose(
                new FigureQuestions.Request(KIND, ABOUT, TOOLS, names, question), today, DEFAULT_PERIOD);
        if (result.choice() == null) {
            return Answer.unanswered(result.reason(), INSIGHTS);
        }
        return answer(result.choice(), places, today);
    }

    /** The active branches the asker reads insights in, coded B1, B2 in the order of the branch list. */
    Map<String, Place> places(Principal principal) {
        List<Branches.Branch> all = reading.execute(status -> branches.all());
        Map<String, Place> out = new LinkedHashMap<>();
        int n = 0;
        for (Branches.Branch branch : all == null ? List.<Branches.Branch>of() : all) {
            if (!branch.active()) {
                continue;
            }
            n++;
            if (principal.may("lending.insights.read", branch.id())) {
                String code = "B" + n;
                out.put(code, new Place(code, branch.id(), branch.name()));
            }
        }
        return out;
    }

    Answer answer(Choice choice, Map<String, Place> places, LocalDate today) {
        Place place = choice.place() == null ? null : places.get(choice.place());
        List<UUID> branchIds = place == null ? null : List.of(place.branchId());
        String where = place == null ? "" : " at " + place.name();
        Period period = choice.period();
        try {
            Answer answer = reading.execute(status -> switch (choice.tool()) {
                case "outstanding" -> outstanding(branchIds, where, today);
                case "arrears" -> arrears(branchIds, where, today);
                case "collected" -> collected(branchIds, where, period);
                case "disbursed" -> disbursed(branchIds, where, period);
                default -> Answer.unanswered("unknown", INSIGHTS);
            });
            return answer == null ? Answer.unanswered("all_failed", INSIGHTS) : answer;
        } catch (ApiException e) {
            if (e.status() == HttpStatus.FORBIDDEN) {
                return Answer.notAllowed("You do not have access to these figures. Ask your manager.", INSIGHTS);
            }
            if (e.status() == HttpStatus.UNPROCESSABLE_ENTITY || e.status() == HttpStatus.BAD_REQUEST) {
                return Answer.unanswered("unknown", INSIGHTS);
            }
            throw e;
        }
    }

    private Answer outstanding(List<UUID> branchIds, String where, LocalDate today) {
        PortfolioScope scope = insights.scope(today, today, branchIds, null, null);
        InsightsFigures.PortfolioFigures f = insights.portfolio(scope, ParGroupBy.NONE, () -> {});
        InsightsFigures.PortfolioGroup t = f.total();
        return Answer.figure(
                "Principal outstanding" + where + " is " + money(f.currency(), t.principalOutstandingMinor()) + " on "
                        + t.loans() + (t.loans() == 1 ? " loan." : " loans."),
                INSIGHTS);
    }

    private Answer arrears(List<UUID> branchIds, String where, LocalDate today) {
        PortfolioScope scope = insights.scope(today, today, branchIds, null, null);
        InsightsFigures.ParFigures f = insights.par(scope, ParGroupBy.NONE, () -> {});
        InsightsFigures.ParGroup t = f.total();
        String par = t.par30Bp() == null ? "" : " Portfolio at risk over 30 days is " + percent(t.par30Bp()) + ".";
        return Answer.figure(
                "Arrears" + where + " are " + money(f.currency(), t.arrearsMinor()) + " today." + par
                        + " The arrears list shows who is late.",
                INSIGHTS);
    }

    private Answer collected(List<UUID> branchIds, String where, Period period) {
        PortfolioScope scope = insights.scope(period.from(), period.to(), branchIds, null, null);
        InsightsFigures.CollectionFigures f = insights.collections(scope, ParGroupBy.NONE, () -> {});
        InsightsFigures.CollectionGroup t = f.total();
        String rate = t.collectionRateBp() == null
                ? ""
                : " That is " + percent(t.collectionRateBp()) + " of what fell due on time.";
        return Answer.figure(
                "You collected " + money(f.currency(), t.totalCollectedMinor()) + where + " " + period.words() + "."
                        + rate,
                INSIGHTS);
    }

    private Answer disbursed(List<UUID> branchIds, String where, Period period) {
        PortfolioScope scope = insights.scope(period.from(), period.to(), branchIds, null, null);
        InsightsFigures.DisbursementFigures f = insights.disbursements(scope, ParGroupBy.NONE, () -> {}, line -> {});
        InsightsFigures.DisbursementGroup t = f.total();
        return Answer.figure(
                "You lent out " + money(f.currency(), t.principalMinor()) + where + " " + period.words() + " in "
                        + t.loans() + (t.loans() == 1 ? " loan." : " loans."),
                INSIGHTS);
    }

    /** The kernel's one display form, the currency's exponent applied: 125000 cents is {@code USD 1,250.00}. */
    static String money(String currency, long minor) {
        return Money.display(minor, currency);
    }

    /**
     * Basis points as a percentage with one decimal, rounded half away from zero and keeping its sign: 1250 is {@code 12.5%},
     * -15 is {@code -0.2%}; a value that rounds to zero is {@code 0.0%}.
     */
    static String percent(long bp) {
        long tenths = (Math.abs(bp) + 5) / 10;
        return (bp < 0 && tenths != 0 ? "-" : "") + (tenths / 10) + "." + (tenths % 10) + "%";
    }
}
