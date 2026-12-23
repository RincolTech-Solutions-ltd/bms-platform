package com.rincoltech.bms.core.ai;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.ArrayList;
import java.util.HexFormat;
import java.util.List;

/**
 * The notice a business administrator reads and accepts before the AI assistant is switched on (ADR-210, issue #1364): what
 * leaves BMS for each use of the assistant, where it goes and what comes back. One switch serves every module of a business, so
 * one notice does too, and it lives beside the switch: it holds the paragraphs of the modules the business uses and of no other,
 * under a version of its own ({@code assistant-2-lending}, {@code assistant-2-shop}, {@code assistant-2-both}).
 *
 * <p>It has two parts under the one version. The short text is always on the screen and holds everything an owner would be
 * surprised by; the full text names every use and opens under it. Accepting covers both, and the digest is of both.
 *
 * <p>Every sentence must be true of the code. Whoever adds a use of the assistant, or a field to a prompt, changes the text here
 * and raises {@link #EDITION}, so a business that accepted the earlier text is told; {@code AiNoticeTest} pins the wording to
 * the edition. The product owner approves the wording.
 *
 * @param version what the client echoes when the notice is accepted
 * @param shortText the part that is always shown, paragraphs parted by an empty line
 * @param text the full list of what is sent, the same way
 */
public record AiNotice(String version, String shortText, String text) {

    /** Raised with every change of wording. The first edition was {@code advisor-1} and {@code retail-advisor-1}. */
    static final int EDITION = 2;

    /**
     * Whether the notice with Ask your business ({@link AiNoticeNext}, issue #1393) is in force. The product owner approves its words
     * first; until then {@link AssistantQuestions} lets in one business at most, the demo lender.
     */
    public static final boolean ASK_IN_FORCE = false;

    private static final String WHERE =
            "When the AI assistant is on, BMS sends the information below to outside companies that run AI services, in"
                    + " countries outside Uganda. Once it is sent, we cannot take it back.";

    private static final String SHORT_WHERE =
            "When the AI assistant is on, BMS sends some of your figures to AI companies outside Uganda.";

    private static final String SHORT_LENDING =
            "What goes: totals, the words of your questions, and amounts and dates about single loans, members and loan"
                    + " officers, marked Loan L1, Member M1 or Officer A.";

    private static final String SHORT_SHOP =
            "What goes: totals, even when only one buyer is behind them, the words of your questions,"
                    + " figures about single sellers, marked Seller A, and, if you switch on What to look at, what"
                    + " single buyers owe, marked B1.";

    private static final String SHORT_BOTH =
            "What goes: totals, even when only one buyer is behind them, the words of your questions, and"
                    + " amounts and dates about single loans, members, loan officers and sellers, marked Loan L1,"
                    + " Member M1, Officer A or Seller A. If you switch on What to look at, also what single buyers"
                    + " owe, marked B1.";

    private static final String SHORT_TYPED =
            " Names of items, categories and expense categories go as you typed them, even if they hold a person's name or number.";

    private static final String SHORT_NOT =
            "What does not go: phone numbers, ID numbers, and the names of your business, %s. The one%s exception is a"
                    + " name in a question that is also an everyday word, such as May or Sunday.";

    private static final String SHORT_END =
            "The AI can be wrong, so check before you act. It cannot change your records. You can switch it off at any"
                    + " time.";

    private static final String SHORT_FULL =
            "Accepting covers the full list, under See everything that is sent. Ask BMS help and reading a list or photo"
                    + " are separate from this switch and can send more, names included.";

    private static final String LENDING_BRIEF =
            "Morning brief: totals, counts and changes for your loans, income and members, for the whole business and"
                    + " for each branch and loan product. Branches and products go as Branch 1 and Product A. A figure"
                    + " about fewer than 5 loans or members is not sent.";

    private static final String LENDING_EXPLAIN =
            "Explain this, on How my lending is doing: income, expenses, net income, money collected and"
                    + " lent out, the number of loans, write-offs, recoveries and arrears, for the dates you choose"
                    + " and the time before them, even when only a few loans are behind a total; and what each loan"
                    + " officer collected and has in arrears, with their number of active loans. Officers go as"
                    + " Officer A and Officer B.";

    private static final String LENDING_WEEKLY =
            "Weekly note on loans to watch: facts about single loans, members and loan officers, and"
                    + " about the loans of one product and branch, with the real amounts, counts and dates. For"
                    + " example what is still owed, missed or late payments, loans rescheduled, written off, above"
                    + " the limit or without a guarantor, and cash payments reversed or entered late. They go as"
                    + " Loan L1, Member M1, Officer A, Product A and Branch 1.";

    private static final String SHOP_BRIEF =
            "Shop morning brief: totals, counts and changes for your sales, profit, stock, credit and"
                    + " orders, and for cancelled sales, returns and changed prices. A credit total goes even when"
                    + " only one buyer owes you. Your best selling items go as Item A and Item B.";

    private static final String SHOP_EVENING =
            "Evening report, only if you switch on What to look at: each shop's sales, how they were"
                    + " paid, profit, expenses and banking, against the day before and the same day last week;"
                    + " your top items, the items about to run out, cancelled sales and returns; and how much each of the"
                    + " buyers who owe you most owes. In this report shops, items and buyers go as S1, I1 and B1.";

    private static final String SHOP_LEAKAGE =
            "Where money is leaking: amounts, counts and dates about your shops and about single sellers,"
                    + " such as discounts, cancelled sales, returns, profit margins and cash banked short, and"
                    + " about expenses, stock, credit and prices. Shops and sellers go as Shop 1 and Seller A. What"
                    + " is overdue or over a credit limit is not sent when fewer than 5 buyers owe it. Names of"
                    + " items, units and expense categories go as you typed them.";

    private static final String SHOP_EXPLAIN =
            "Explain this, on Business evaluation: your sales, profit, expenses, own use and damage, and"
                    + " credit sold and collected, with their dates, and the profit and name of one item category"
                    + " as you typed it.";

    private static final String SHOP_NAMES =
            "Name suggestions, while you add an item or a category, and Tidy my names: your kind of business and the"
                    + " names of your items, categories and units as you typed them.";

    private static final String SHOP_TYPED =
            "If you typed a person's name or a number into the name of an item, a unit, a category or an"
                    + " expense category, it can be sent. BMS stops most phone and ID numbers there, but not one"
                    + " split into small parts.";

    private static final String QUESTIONS =
            "Ask about your figures: the words of your question and any small number or amount in words"
                    + " you type, never a figure from your records. BMS checks every word first. Names of your %s"
                    + " go as codes such as %s. If a word is not on our list of everyday words, and most people's"
                    + " names are not, or a number could be a phone or ID number, the question is not sent and BMS"
                    + " tells you why. A name that is also an everyday word, such as May, Sunday or Will, can be"
                    + " sent.";

    private static final String HELP =
            "Ask BMS, when no help page has the answer: only the words of your question that the app itself uses, and"
                    + " the app's own list of screens and tips.";

    private static final String NOT_SENT =
            "Apart from what is said above, BMS does not send the name of your business or of any %s, and it does not"
                    + " send phone numbers, ID numbers or %s.";

    private static final String READING =
            "BMS writes the morning brief and the answers about your figures itself. In the other uses the words come"
                    + " from the AI. BMS checks them and drops what fails, but they can still be wrong, so check before"
                    + " you act. The assistant cannot change your records.";

    private static final String SEPARATE =
            "Not covered by this notice or this switch: Ask BMS answers from the help pages, which send your question"
                    + " after taking out the names and numbers BMS can spot; and reading a list or a photo for you, which"
                    + " sends the whole list or photo.%s The platform switches these on for a business separately.";

    private static final String SHOP_CASH_WHY =
            " Also the AI sentence on why a day's cash looks wrong, which sends the amounts and dates.";

    private static final String OFF =
            "You can switch the assistant off at any time. After that, BMS sends nothing for the uses listed above.";

    /** The notice for a business with these modules; with neither, everything the assistant can send. */
    public static AiNotice forModules(boolean lending, boolean retail) {
        return ASK_IN_FORCE ? AiNoticeNext.forModules(lending, retail) : edition2(lending, retail);
    }

    private static AiNotice edition2(boolean lending, boolean retail) {
        boolean loans = lending || !retail;
        boolean shop = retail || !lending;
        List<String> out = new ArrayList<>();
        out.add(WHERE);
        if (loans) {
            out.addAll(List.of(LENDING_BRIEF, LENDING_EXPLAIN, LENDING_WEEKLY));
        }
        if (shop) {
            out.addAll(List.of(SHOP_BRIEF, SHOP_EVENING, SHOP_LEAKAGE, SHOP_EXPLAIN, SHOP_NAMES, SHOP_TYPED));
        }
        out.add(
                loans && shop
                        ? QUESTIONS.formatted("shops and branches", "S1 for a shop or B1 for a branch")
                        : loans ? QUESTIONS.formatted("branches", "B1") : QUESTIONS.formatted("shops", "S1"));
        out.add(HELP);
        out.add(
                loans && shop
                        ? NOT_SENT.formatted("member, buyer, staff member, shop or branch", "loan and sale numbers")
                        : loans
                                ? NOT_SENT.formatted("member, staff member or branch", "loan numbers")
                                : NOT_SENT.formatted("buyer, staff member or shop", "sale numbers"));
        out.add(READING);
        out.add(SEPARATE.formatted(shop ? SHOP_CASH_WHY : ""));
        out.add(OFF);
        String kind = loans && shop ? "both" : loans ? "lending" : "shop";
        return new AiNotice("assistant-" + EDITION + "-" + kind, shortText(loans, shop), String.join("\n\n", out));
    }

    private static String shortText(boolean loans, boolean shop) {
        String goes = loans && shop ? SHORT_BOTH : loans ? SHORT_LENDING : SHORT_SHOP;
        String people = loans && shop
                ? "members, buyers, staff, shops and branches"
                : loans ? "members, staff and branches" : "buyers, staff and shops";
        return String.join(
                "\n\n",
                SHORT_WHERE,
                shop ? goes + SHORT_TYPED : goes,
                SHORT_NOT.formatted(people, shop ? " other" : ""),
                SHORT_END,
                SHORT_FULL);
    }

    /**
     * What is stored with an acceptance: the version and a digest of the exact wording of both parts, so the record names the text even after
     * the wording changes. The client echoes the version alone, so this is a recorded acceptance, not proof of what was on a
     * screen (ADR-037, amendment of 2026-10-18).
     */
    public String acceptedAs() {
        try {
            byte[] hash = MessageDigest.getInstance("SHA-256")
                    .digest((shortText + "\n\n" + text).getBytes(StandardCharsets.UTF_8));
            return version + "+" + HexFormat.of().formatHex(hash, 0, 6);
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException("SHA-256 is part of every Java platform", e);
        }
    }
}
