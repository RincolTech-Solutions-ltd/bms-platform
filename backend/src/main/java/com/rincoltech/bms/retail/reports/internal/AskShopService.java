package com.rincoltech.bms.retail.reports.internal;

import com.rincoltech.bms.core.help.FigureQuestions;
import com.rincoltech.bms.core.help.FigureQuestions.Answer;
import com.rincoltech.bms.core.help.FigureQuestions.Choice;
import com.rincoltech.bms.core.help.FigureQuestions.Link;
import com.rincoltech.bms.core.help.FigureQuestions.Period;
import com.rincoltech.bms.core.help.FigureQuestions.Tool;
import com.rincoltech.bms.core.tenancy.CurrentTenant;
import com.rincoltech.bms.kernel.ApiException;
import com.rincoltech.bms.kernel.BusinessClock;
import com.rincoltech.bms.kernel.CurrentPrincipal;
import com.rincoltech.bms.kernel.Principal;
import com.rincoltech.bms.retail.reports.EveningFigures;
import com.rincoltech.bms.retail.reports.ShopDayCash;
import java.time.LocalDate;
import java.time.temporal.ChronoUnit;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.UUID;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * Ask your shop (issue #1148, ADR-175): the owner's plain question about the shops' own figures, mapped by the model through
 * {@link FigureQuestions} to one of six read-only queries, each the query of a report screen run under the asker's own
 * permissions and branches: the owner dashboard (sales, profit, the shop that sold most, the stock value), the cash book's
 * days (expenses) and credit control (who owes). The sentence and the link are written here from the query's result; the
 * model never sees a figure. A figure the asker may not see is never read into an answer: the answer says so and links the
 * report. Not transactional: the model may take its whole budget, and each query opens its own read transaction.
 */
@Service
class AskShopService {

    static final String KIND = "retail_ask";
    static final String ABOUT = "a shop owner's shops; a place is a shop";
    static final String DEFAULT_PERIOD = "today";

    /** The most days the expenses of a question add up, one cash book day per shop and day: about three months. */
    static final int EXPENSE_DAYS = 93;

    /** The tools, in a fixed order: the system message is the same on every call. */
    static final List<Tool> TOOLS = List.of(
            new Tool("sales", "how much was sold, at one shop or all, in a period", true),
            new Tool("profit", "the gross profit made, at one shop or all, in a period", true),
            new Tool("expenses", "the money spent on expenses, at one shop or all, in a period", true),
            new Tool("best_shop", "which shop sold most in a period", true),
            new Tool("stock_value", "what the stock is worth now at selling prices, at one shop or all", false),
            new Tool("owed", "how much buyers owe now, and how much of it is past due, at one shop or all", false));

    static final Link DASHBOARD = new Link("/staff/retail", "Retail home");
    static final Link SALES = new Link("/staff/retail/sales-analysis", "Sales analysis");
    static final Link PROFIT = new Link("/staff/retail/profit", "Daily profit");
    static final Link EXPENSES = new Link("/staff/retail/expenses-report", "Expenses report");
    static final Link STOCK = new Link("/staff/retail/valuation", "Stock value");
    static final Link CREDIT = new Link("/staff/retail/credit-control", "Credit control");

    private final FigureQuestions questions;
    private final EveningFigures figures;
    private final DashboardService dashboard;
    private final CreditService credit;
    private final ShopDayCash cash;
    private final CurrentTenant tenant;
    private final BusinessClock clock;
    private final TransactionTemplate reading;

    AskShopService(
            FigureQuestions questions,
            EveningFigures figures,
            DashboardService dashboard,
            CreditService credit,
            ShopDayCash cash,
            CurrentTenant tenant,
            BusinessClock clock,
            PlatformTransactionManager transactions) {
        this.questions = questions;
        this.figures = figures;
        this.dashboard = dashboard;
        this.credit = credit;
        this.cash = cash;
        this.tenant = tenant;
        this.clock = clock;
        this.reading = new TransactionTemplate(transactions);
        this.reading.setReadOnly(true);
    }

    /** One shop the asker may name: its code for the model, its id and name for the answer. */
    record Place(String code, UUID branchId, String name) {}

    Answer ask(String question) {
        Principal principal = CurrentPrincipal.require();
        Map<String, Place> places = places(principal);
        Map<String, String> names = new LinkedHashMap<>();
        places.values().forEach(p -> names.put(p.code(), p.name()));
        LocalDate today = clock.today(tenant.profile().timezone());
        FigureQuestions.Result result = questions.choose(
                new FigureQuestions.Request(KIND, ABOUT, TOOLS, names, question), today, DEFAULT_PERIOD);
        if (result.choice() == null) {
            return Answer.unanswered(result.reason(), DASHBOARD);
        }
        return answer(result.choice(), places, principal);
    }

    /** The selling shops the asker sees sales in, coded S1, S2 in the order of the evening report's shops. */
    Map<String, Place> places(Principal principal) {
        List<EveningFigures.Shop> shops = reading.execute(status -> figures.shops());
        Map<String, Place> out = new LinkedHashMap<>();
        int n = 0;
        for (EveningFigures.Shop shop : shops == null ? List.<EveningFigures.Shop>of() : shops) {
            n++;
            if (principal.may("retail.sale.read", shop.id())) {
                String code = "S" + n;
                out.put(code, new Place(code, shop.id(), shop.name()));
            }
        }
        return out;
    }

    Answer answer(Choice choice, Map<String, Place> places, Principal principal) {
        Place place = choice.place() == null ? null : places.get(choice.place());
        List<UUID> branches = place == null ? null : List.of(place.branchId());
        String where = place == null ? "All your shops" : place.name();
        Period period = choice.period();
        try {
            return switch (choice.tool()) {
                case "sales" -> sales(branches, where, period);
                case "profit" -> profit(branches, where, period);
                case "expenses" -> expenses(principal, branches, where, period, places);
                case "best_shop" -> bestShop(period);
                case "stock_value" -> stockValue(branches, where);
                case "owed" -> owed(branches, where);
                default -> Answer.unanswered("unknown", DASHBOARD);
            };
        } catch (ApiException e) {
            if (e.status() == HttpStatus.FORBIDDEN) {
                return Answer.notAllowed("You do not have access to this figure. Ask the owner.", DASHBOARD);
            }
            if (e.status() == HttpStatus.UNPROCESSABLE_ENTITY || e.status() == HttpStatus.BAD_REQUEST) {
                return Answer.unanswered("unknown", DASHBOARD);
            }
            throw e;
        }
    }

    private DashboardApi.Range range(List<UUID> branches, Period period) {
        DashboardApi.Report report = dashboard.dashboard(branches, "custom", period.from(), period.to());
        return report.range();
    }

    private Answer sales(List<UUID> branches, String where, Period period) {
        DashboardApi.Range range = range(branches, period);
        String currency = tenant.profile().currency();
        long count = range.current().saleCount();
        return Answer.figure(
                where + " sold " + money(currency, range.current().salesMinor()) + " " + period.words() + " (" + count
                        + (count == 1 ? " sale)." : " sales)."),
                SALES);
    }

    private Answer profit(List<UUID> branches, String where, Period period) {
        DashboardApi.Range range = range(branches, period);
        Long profit = range.current().grossProfitMinor();
        if (profit == null) {
            return Answer.notAllowed("You do not have access to profit figures. Ask the owner.", PROFIT);
        }
        return Answer.figure(
                where + " made " + money(tenant.profile().currency(), profit) + " gross profit " + period.words() + ".",
                PROFIT);
    }

    private Answer bestShop(Period period) {
        DashboardApi.Range range = range(null, period);
        DashboardApi.Leader best = range.bestShop();
        if (best == null || best.salesMinor() == 0) {
            return Answer.figure("No shop sold anything " + period.words() + ".", SALES);
        }
        String amount = money(tenant.profile().currency(), best.salesMinor());
        return Answer.figure(best.label() + " sold most " + period.words() + ": " + amount + ".", SALES);
    }

    private Answer stockValue(List<UUID> branches, String where) {
        DashboardApi.Report report = dashboard.dashboard(branches, null, null, null);
        if (report.stock() == null || report.stock().valueAtPriceMinor() == null) {
            return Answer.notAllowed("You do not have access to the stock value. Ask the owner.", STOCK);
        }
        String subject = branches == null ? "The stock in all your shops" : "The stock at " + where;
        return Answer.figure(
                subject + " is worth "
                        + money(tenant.profile().currency(), report.stock().valueAtPriceMinor())
                        + " at selling prices.",
                STOCK);
    }

    private Answer owed(List<UUID> branches, String where) {
        CreditApi.Ageing totals =
                credit.report(branches, null, null, null, null).totals();
        String currency = tenant.profile().currency();
        long pastDue = totals.owedMinor() - totals.notDueMinor();
        String subject = branches == null ? "Buyers owe you " : "Buyers owe " + where + " ";
        String rest = totals.owedMinor() == 0
                ? "."
                : pastDue > 0 ? ", " + money(currency, pastDue) + " of it past due." : ", none of it past due.";
        return Answer.figure(subject + money(currency, totals.owedMinor()) + rest, CREDIT);
    }

    /**
     * The cash book's expenses of the shops and days asked, as the cash summary reads them; only shops where the asker holds
     * {@code retail.cashbook.read}, and the whole answer refused unless that covers every shop asked.
     */
    private Answer expenses(
            Principal principal, List<UUID> branches, String where, Period period, Map<String, Place> places) {
        List<UUID> asked = branches != null
                ? branches
                : places.values().stream().map(Place::branchId).toList();
        if (asked.isEmpty() || !asked.stream().allMatch(id -> principal.may("retail.cashbook.read", id))) {
            return Answer.notAllowed("You do not have access to the expenses of these shops. Ask the owner.", EXPENSES);
        }
        long days = ChronoUnit.DAYS.between(period.from(), period.to()) + 1;
        if (days > EXPENSE_DAYS) {
            return Answer.unanswered("unknown", EXPENSES);
        }
        Long total = reading.execute(status -> {
            long sum = 0;
            for (UUID branch : asked) {
                for (LocalDate d = period.from(); !d.isAfter(period.to()); d = d.plusDays(1)) {
                    sum = Math.addExact(sum, cash.of(branch, d).expensesMinor());
                }
            }
            return sum;
        });
        return Answer.figure(
                where + " spent " + money(tenant.profile().currency(), total == null ? 0 : total) + " on expenses "
                        + period.words() + ".",
                EXPENSES);
    }

    /** {@code UGX 125,000}, as the evening report writes an amount. */
    static String money(String currency, long minor) {
        String digits = String.format(Locale.ENGLISH, "%,d", Math.abs(minor));
        return (minor < 0 ? "-" : "") + currency + " " + digits;
    }
}
