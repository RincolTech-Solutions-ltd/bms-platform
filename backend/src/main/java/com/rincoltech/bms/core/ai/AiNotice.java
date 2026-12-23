package com.rincoltech.bms.core.ai;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.ArrayList;
import java.util.HexFormat;
import java.util.List;
import java.util.Set;

/**
 * The notice a business administrator reads and accepts before the AI assistant is switched on (ADR-210, issue #1364): what
 * leaves BMS for each use of the assistant, where it goes and what comes back. One switch serves every module of a business, so
 * one notice does too, and it lives beside the switch: it holds the paragraphs of the modules the business uses and of no other,
 * under a version of its own ({@code assistant-3-lending}, {@code assistant-3-shop}, {@code assistant-3-both}).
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

    /**
     * Raised with every change of wording. The first edition was {@code advisor-1} and {@code retail-advisor-1}; the third brought
     * Ask your business (issue #1393, ADR-220) and left out the uses that ask no AI any more (ADR-212 to ADR-215).
     */
    static final int EDITION = 3;

    private static final String WHERE =
            "When the AI assistant is on, BMS sends the information below to outside companies that run AI services, in"
                    + " countries outside Uganda. Once it is sent, we cannot take it back.";

    private static final String SHORT_WHERE =
            "When the AI assistant is on, BMS sends some of your figures to AI companies outside Uganda.";

    private static final String SHORT_LENDING =
            "What goes for your lending: the words of your questions, and what BMS looks up to answer them. That is totals, and"
                    + " also amounts, days and counts about single borrowers, loans, loan officers and branches. They go as codes:"
                    + " M1 for a borrower, L1 for a loan, O1 for an officer, B1 for a branch.";

    private static final String SHORT_SHOP =
            "What goes for your shop: totals, even when only one buyer is behind them, and the words of your questions. Names of"
                    + " items, categories and units go as you typed them, even if they hold a person's name or number.";

    private static final String SHORT_NOT =
            "What does not go: phone numbers, ID numbers, loan numbers, your notes, and the names of %s. BMS takes names out of your"
                    + " questions. The one exception is a name that is also an everyday word, such as May or Sunday.";

    private static final String SHORT_READING_LENDING =
            "For your lending, the AI only chooses which sentences to show you. BMS writes every sentence from your records.";

    private static final String SHORT_END =
            "The AI can choose badly, so check before you act. It cannot change your records. You can switch it off at any time.";

    private static final String SHORT_FULL =
            "Accepting covers the full list, under See everything that is sent. Ask BMS help and reading a list or photo"
                    + " are separate from this switch and can send more, names included.";

    private static final String LENDING_QUESTION =
            "Ask your business, your question: its everyday words, and any amount or short number in it. BMS checks every word first."
                    + " A borrower, a loan officer or a branch you name goes as a code such as M1. Any other word that is not on our"
                    + " list of everyday words is left out, or read as the word of lending it is nearly spelled like, and BMS tells you"
                    + " which. A name that is also an everyday word, such as May or Sunday, can be sent.";

    private static final String LENDING_RECORDS =
            "Ask your business, what BMS looks up to answer it, for the loans you may see: what is owed, late, due, paid, lent and"
                    + " written off; income and expenses, with each kind of expense as E1 and not by its name; loan applications;"
                    + " promises to pay; savings held, saved and withdrawn; and what investors have with you. This can be about one borrower or one loan"
                    + " officer: their amounts and days, how they paid before, and what Loans to watch found about them. They go as"
                    + " codes: M1, O1, L1, B1, and P1 for a loan product.";

    private static final String LENDING_KEPT =
            "If you ask a follow-up, your last four questions and what was answered go again, in codes. BMS keeps them for 30 minutes to"
                    + " do that, and does not store them after. It records who asked and when, which lookups ran, and whether you said"
                    + " the answer was wrong.";

    private static final String LENDING_EXPLAIN =
            "Explain this, on How my lending is doing: income, expenses, net income, money collected and"
                    + " lent out, the number of loans, write-offs, recoveries and arrears, for the dates you choose"
                    + " and the time before them, even when only a few loans are behind a total; and what each loan"
                    + " officer collected and has in arrears, with their number of active loans. Officers go as"
                    + " Officer A and Officer B.";

    private static final String LENDING_FIGURES =
            "Ask about your figures, in Help, for a business that does not have Ask your business: the words of your question and any"
                    + " small number or amount in words, never a figure from your records.";

    private static final String SHOP_BRIEF =
            "Shop morning brief: totals, counts and changes for your sales, profit, stock, credit and"
                    + " orders, and for cancelled sales, returns and changed prices. A credit total goes even when"
                    + " only one buyer owes you. Your best selling items go as Item A and Item B.";

    private static final String SHOP_NAMES =
            "Name suggestions, while you add an item or a category, and Tidy my names: your kind of business and the"
                    + " names of your items, categories and units as you typed them. If you typed a person's name or a number into"
                    + " one of them, it can be sent. BMS stops most phone and ID numbers there, but not one split into small parts.";

    private static final String SHOP_QUESTIONS =
            "Ask about your shop's figures: the words of your question and any small number or amount in words you type, never a"
                    + " figure from your records. Names of your shops go as codes such as S1. If a word is not on our list of everyday"
                    + " words, or a number could be a phone or ID number, the question is not sent and BMS tells you why.";

    private static final String HELP =
            "Ask BMS, when no help page has the answer: only the words of your question that the app itself uses, and"
                    + " the app's own list of screens and tips.";

    private static final String NOT_SENT =
            "Apart from what is said above, BMS does not send the name of your business or of any %s, and it does not"
                    + " send phone numbers, ID numbers, %s or notes.";

    private static final String READING =
            "BMS writes every answer and every brief itself. The AI only chooses among sentences or facts that BMS wrote from your"
                    + " records. Its own words show in %s. It can choose badly, so check before you act. The assistant cannot change"
                    + " your records.";

    private static final String OWN_WORDS = "one place: the line of Ask BMS that names a screen to open";

    private static final String OWN_WORDS_SHOP =
            "two places: the names it suggests for items and categories, and the line of Ask BMS that names a screen to open";

    private static final String SEPARATE =
            "Not covered by this notice or this switch: Ask BMS answers from the help pages, which send your question"
                    + " after taking out the names and numbers BMS can spot; and reading a list or a photo for you, which"
                    + " sends the whole list or photo. The platform switches these on for a business separately.";

    private static final String OFF =
            "You can switch the assistant off at any time. After that, BMS sends nothing for the uses listed above.";

    /** The accepted texts that tell of Ask your business: this edition's, word for word, with lending in it. */
    private static final Set<String> TELL_OF_ASKING =
            Set.of(forModules(true, false).acceptedAs(), forModules(true, true).acceptedAs());

    /**
     * Whether what a business accepted tells of Ask your business. An earlier edition does not, nor the text for a shop alone, so
     * neither lets a question go ({@link AssistantQuestions}).
     *
     * @param accepted as {@link #acceptedAs} wrote it, or null
     */
    public static boolean tellsOfAsking(String accepted) {
        return accepted != null && TELL_OF_ASKING.contains(accepted);
    }

    /** The notice for a business with these modules; with neither, everything the assistant can send. */
    public static AiNotice forModules(boolean lending, boolean retail) {
        boolean loans = lending || !retail;
        boolean shop = retail || !lending;
        String people = loans && shop
                ? "borrowers, buyers, staff, shops and branches"
                : loans ? "borrowers, staff and branches" : "buyers, staff and shops";
        List<String> brief = new ArrayList<>();
        brief.add(SHORT_WHERE);
        List<String> full = new ArrayList<>();
        full.add(WHERE);
        if (loans) {
            brief.add(SHORT_LENDING);
            full.addAll(List.of(LENDING_QUESTION, LENDING_RECORDS, LENDING_KEPT, LENDING_EXPLAIN, LENDING_FIGURES));
        }
        if (shop) {
            brief.add(SHORT_SHOP);
            full.addAll(List.of(SHOP_BRIEF, SHOP_NAMES, SHOP_QUESTIONS));
        }
        brief.add(SHORT_NOT.formatted(people));
        if (loans) {
            brief.add(SHORT_READING_LENDING);
        }
        brief.addAll(List.of(SHORT_END, SHORT_FULL));
        full.add(HELP);
        full.add(
                loans && shop
                        ? NOT_SENT.formatted("borrower, buyer, staff member, shop or branch", "loan and sale numbers")
                        : loans
                                ? NOT_SENT.formatted("borrower, staff member or branch", "loan numbers")
                                : NOT_SENT.formatted("buyer, staff member or shop", "sale numbers"));
        full.add(READING.formatted(shop ? OWN_WORDS_SHOP : OWN_WORDS));
        full.addAll(List.of(SEPARATE, OFF));
        String kind = loans && shop ? "both" : loans ? "lending" : "shop";
        return new AiNotice("assistant-" + EDITION + "-" + kind, String.join("\n\n", brief), String.join("\n\n", full));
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
