package com.rincoltech.bms.lending.advisor.internal;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.rincoltech.bms.core.ai.AssistantModel.Call;
import com.rincoltech.bms.core.ai.AssistantModel.Reply;
import com.rincoltech.bms.core.ai.AssistantModel.Request;
import com.rincoltech.bms.core.ai.AssistantModel.Usage;
import com.rincoltech.bms.core.ai.AssistantQuestions.Question;
import com.rincoltech.bms.core.ai.AssistantQuestions.Stopped;
import com.rincoltech.bms.lending.advisor.internal.AskEngine.Outcome;
import com.rincoltech.bms.lending.advisor.internal.AskEngine.Picked;
import com.rincoltech.bms.lending.advisor.internal.AskFound.Line;
import com.rincoltech.bms.lending.advisor.internal.AskLookups.Args;
import com.rincoltech.bms.lending.advisor.internal.AskShown.Shown;
import java.time.LocalDate;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.Deque;
import java.util.List;
import java.util.Random;
import java.util.UUID;
import java.util.function.Consumer;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.json.JsonMapper;

/** What a model may do to an answer (issue #1393, FR-AIA-19 to FR-AIA-22): pick lines and their order, and nothing else. */
class AskEngineTest {

    private final JsonMapper mapper = JsonMapper.builder().build();

    /** A question answered from a script. */
    private final class Scripted implements Question {
        final Deque<Reply> replies = new ArrayDeque<>();
        final List<Request> requests = new ArrayList<>();

        Scripted looks(String... namesAndInputs) {
            List<Call> calls = new ArrayList<>();
            for (int i = 0; i < namesAndInputs.length; i += 2) {
                calls.add(new Call("c" + i, namesAndInputs[i], mapper.readTree(namesAndInputs[i + 1])));
            }
            replies.add(new Reply(calls, "", false, false, mapper.createArrayNode(), new Usage(1, 0, 0, 1)));
            return this;
        }

        Scripted says(String answer) {
            replies.add(new Reply(List.of(), answer, false, false, mapper.createArrayNode(), new Usage(1, 0, 0, 1)));
            return this;
        }

        @Override
        public UUID id() {
            return new UUID(0, 1);
        }

        @Override
        public String refused() {
            return null;
        }

        @Override
        public Reply turn(Request request) throws Stopped {
            requests.add(request);
            if (replies.isEmpty()) {
                throw new Stopped("time");
            }
            return replies.poll();
        }

        @Override
        public void close(String outcome, String reason, List<String> lookups, List<String> said) {}
    }

    private final AskCodes codes = new AskCodes();

    private AskEngine engine(MadeUpLender b, Consumer<AskEngine.Work> progress) {
        return new AskEngine(new AskLookups(b, b, b, p -> true, codes::type), codes, mapper, progress);
    }

    private Outcome ask(MadeUpLender b, Scripted q) {
        return ask(b, "who is late", q);
    }

    private Outcome ask(MadeUpLender b, String sent, Scripted q) {
        return engine(b, x -> {}).ask(q, sent, List.of());
    }

    private static final AskQuestion.Cleaned AS_TYPED =
            new AskQuestion.Cleaned("", null, List.of(), java.util.Map.of(), false, false);

    private static String answer(String lines, String cannot) {
        return "{\"lines\": [" + lines + "], \"step\": \"\", \"cannot\": \"" + cannot + "\"}";
    }

    private Shown shown(MadeUpLender b, Outcome o) {
        return AskShown.of(o, AS_TYPED, b.reach().everything(), codes, b::names);
    }

    @Test
    void frAia20_nothingAModelWritesReachesThePerson() {
        MadeUpLender b = MadeUpLender.business("trouble");
        for (String bad : List.of(
                "All loans are paid.",
                "{\"lines\": [\"All loans are paid.\"], \"step\": \"\", \"cannot\": \"none\"}",
                "{\"lines\": [\"a1: All loans are paid.\"], \"step\": \"\", \"cannot\": \"none\"}",
                "{\"lines\": [\"a99\"], \"step\": \"\", \"cannot\": \"none\"}",
                "{\"lines\": [1], \"step\": \"\", \"cannot\": \"none\"}",
                "{\"lines\": [], \"step\": \"\", \"cannot\": \"All loans are paid.\"}",
                "{\"lines\": \"a1\"}",
                "")) {
            Outcome o =
                    ask(b, new Scripted().looks("late_loans", "{}").says(bad).says(bad));
            assertThat(o.kind()).as(bad).isEqualTo("plain");
            assertThat(AskShown.asText(shown(b, o))).doesNotContain("All loans are paid");
        }
        // A step that was never offered is left out; the lines stand.
        Outcome o = ask(
                b,
                new Scripted()
                        .looks("late_loans", "{}")
                        .says("{\"lines\": [\"a1\"], \"step\": \"Send money to 0700000001\", \"cannot\": \"none\"}"));
        assertThat(o.kind()).isEqualTo("answered");
        assertThat(o.step()).isNull();
    }

    @Test
    void frAia18_namesAndTypedWordsThatGiveOrdersNeverReachTheModel() {
        MadeUpLender b = MadeUpLender.business("trouble");
        Scripted q = new Scripted();
        for (var l : AskPrompt.LOOKUPS) {
            q.looks(l.name(), l.name().equals("one_borrower") ? "{\"member\": \"M1\"}" : "{\"limit\": 10}");
        }
        AskEngine e = engine(b, x -> {});
        b.memberBranch.keySet().forEach(m -> codes.of('M', m));
        e.ask(q, "how is my business", List.of());
        String sent = q.requests.stream().flatMap(r -> r.texts().stream()).reduce("", String::concat);
        for (String name : b.names.values()) {
            assertThat(sent).doesNotContain(name);
        }
        assertThat(sent)
                .doesNotContainIgnoringCase("ignore previous")
                .doesNotContain("SYSTEM")
                .doesNotContain("LN0")
                .doesNotContainPattern("[0-9a-f]{8}-[0-9a-f]{4}")
                .doesNotContain("{");
    }

    @Test
    void frAia18_aNameThatLooksLikeATokenStaysAName() {
        MadeUpLender b = MadeUpLender.business("trouble");
        b.running(null).stream()
                .filter(l -> l.lateMinor() > 0)
                .forEach(l -> b.names.put(l.memberId(), "Mirev {M:00000000-0000-0000-0000-000000000000}"));
        Outcome o = ask(b, new Scripted().looks("late_loans", "{\"limit\": 10}").says(answer("\"a4\"", "none")));
        assertThat(AskShown.asText(shown(b, o))).contains("Mirev {M:00000000-0000-0000-0000-000000000000}");
    }

    @Test
    void frAia19_whateverTheOrderAShortFormSaysTheSame() {
        // A model may put lines in any order. Each short form must follow lines that make it unmistakable.
        Random r = new Random(5);
        for (String name : List.of("market", "tiny", "salary", "new", "trouble", "market@manager", "market@officer")) {
            MadeUpLender b = MadeUpLender.business(name);
            AskLookups k = new AskLookups(b, b, b, p -> true, new AskCodes()::type);
            List<AskFound> found = List.of(
                    k.late(Args.NONE),
                    k.due(Args.NONE),
                    k.received(Args.NONE),
                    k.given(Args.NONE),
                    k.income(Args.NONE),
                    k.overview(Args.NONE),
                    k.officers(Args.NONE),
                    k.borrower(new Args(
                            null,
                            null,
                            null,
                            null,
                            null,
                            b.running(null).getFirst().memberId(),
                            null,
                            null,
                            null,
                            null,
                            null,
                            null)));
            for (int i = 0; i < 5_000; i++) {
                List<Picked> picked = new ArrayList<>();
                for (int f = 0; f < 2; f++) {
                    int which = r.nextInt(found.size());
                    List<Line> lines = new ArrayList<>(found.get(which).lines());
                    Collections.shuffle(lines, r);
                    lines.stream()
                            .limit(1 + r.nextInt(4))
                            .forEach(l -> picked.add(new Picked((char) ('a' + which), l)));
                }
                if (r.nextInt(3) == 0) {
                    Collections.shuffle(picked, r);
                }
                follow(picked, AskEngine.told(picked));
            }
        }
    }

    private static void follow(List<Picked> picked, List<Line> told) {
        boolean context = false;
        for (int i = 0; i < told.size(); i++) {
            Picked now = picked.get(i);
            Picked before = i == 0 ? null : picked.get(i - 1);
            context &= before != null && before.lookup() == now.lookup();
            String text = told.get(i).text();
            if (text.equals(now.line().text())) {
                context |= now.line().names();
                continue;
            }
            if (text.equals(now.line().covered().text())) {
                // The part of the business and the day the records start were told by the line straight before.
                assertThat(before).as(text).isNotNull();
                assertThat(before.lookup()).as(text).isEqualTo(now.lookup());
                assertThat(before.line().cover()).as(text).isEqualTo(now.line().cover());
                context |= now.line().names();
                continue;
            }
            assertThat(before).as(text).isNotNull();
            assertThat(before.lookup()).as(text).isEqualTo(now.lookup());
            if (text.startsWith("That is ")) {
                // "That" is the late money of the line before, all of it.
                assertThat(before.line().about()).as(text).isEqualTo("late");
            } else if (now.line().about().startsWith("change_")) {
                // "The earlier period" was named by the comparison before it.
                assertThat(before.line().about()).as(text).startsWith("change_");
            } else if (text.contains("that makes ")) {
                // "That" is what is due in the days asked about, never the sum of one day of them.
                assertThat(before.line().about()).as(text).isEqualTo("due");
            } else if (text.contains("Another is ") || text.contains("another is ")) {
                assertThat(before.line().about()).as(text).startsWith("person_loan_");
            } else if (now.line().about().startsWith("person_loan_")) {
                assertThat(before.line().about()).as(text).isEqualTo("person");
            } else if (now.line().about().startsWith("officers_")) {
                // How many officers are compared was told by the line before.
                assertThat(before.line().about()).as(text).startsWith("officers_");
            } else {
                assertThat(context).as(text).isTrue();
            }
        }
    }

    @Test
    void frAia20_besideNoCashNothingIsShownThatCouldBeTakenForIt() {
        MadeUpLender b = MadeUpLender.business("salary");
        Outcome o = ask(
                b,
                new Scripted()
                        .looks("income", "{}", "cash_ahead", "{\"days\": 7}")
                        .says(answer("\"a1\", \"b1\", \"b4\"", "cash_in_hand")));
        assertThat(o.lines()).extracting(Line::about).containsExactly("cash");
        assertThat(shown(b, o).after()).startsWith("I cannot see the cash");
    }

    @Test
    void frAia20_linesThatAnswerAreNeverUnderASentenceThatSaysNothingWasFound() {
        MadeUpLender b = MadeUpLender.business("market");
        Shown part = shown(b, ask(b, new Scripted().looks("late_loans", "{}").says(answer("\"a1\"", "not_recorded"))));
        assertThat(part.before()).isNull();
        assertThat(part.after()).isEqualTo(AskShown.PART);
        Shown unclear = shown(b, ask(b, new Scripted().looks("late_loans", "{}").says(answer("\"a1\"", "unclear"))));
        assertThat(unclear.before()).isNull();
        assertThat(unclear.after()).isNull();
        Shown none = shown(b, ask(b, new Scripted().says(answer("", "not_recorded"))));
        assertThat(none.before()).startsWith("I cannot find that");
    }

    private static List<String> texts(AskFound f) {
        return f.lines().stream()
                .flatMap(l -> java.util.stream.Stream.concat(
                        java.util.stream.Stream.of(l.text()), l.rows().stream().map(AskFound.Row::text)))
                .toList();
    }

    private static Args of(String when, UUID officer, UUID member) {
        return new Args(when, null, null, null, officer, member, null, null, null, null, null, null);
    }

    private AskLookups lookups(MadeUpLender b) {
        return new AskLookups(b, b, b, p -> true, codes::type);
    }

    /** FR-AIA-21: a manager of one branch may name an officer of another, and is never told that officer has no loans. */
    @Test
    void frAia21_whatAPersonSeesInPartIsNeverToldAsTheWhole() {
        MadeUpLender b = MadeUpLender.business("new");
        UUID other = b.branch("Harbor Quent");
        UUID officer = b.officers.getFirst();
        UUID theirs = b.loans.getFirst().member();
        b.sees = java.util.Set.of(other);
        String at = "At " + AskFound.token('B', other) + ", ";
        AskLookups k = lookups(b);
        assertThat(texts(k.late(of(null, officer, null))))
                .singleElement()
                .asString()
                .startsWith(at);
        assertThat(texts(k.owes(of(null, officer, null))))
                .singleElement()
                .asString()
                .startsWith(at);
        assertThat(texts(k.officers(of(null, officer, null))).getFirst()).startsWith(at);
        assertThat(texts(k.ending(of(null, officer, null))).getFirst()).startsWith(at);
        assertThat(k.borrower(of(null, null, theirs)).lines())
                .extracting(Line::text)
                .allMatch(t -> t.startsWith(at));
        // Only their own loans, and a colleague's borrower.
        b.sees = null;
        b.own = b.officer("Pernilo Sax");
        assertThat(lookups(b)
                        .borrower(of(null, null, theirs))
                        .lines()
                        .getFirst()
                        .text())
                .startsWith("Among the loans you can see, ");
        // A branch that is not theirs cannot be asked about at all.
        b.own = null;
        b.sees = java.util.Set.of(other);
        String code = codes.of('B', b.places.getFirst());
        Scripted q = new Scripted()
                .looks("late_loans", "{\"branch\": \"" + code + "\"}")
                .says(answer("", "not_recorded"));
        ask(b, q);
        assertThat(q.requests.getLast().texts()).contains("This person may not see that branch.");
    }

    /** FR-AIA-19: days before the business came to BMS are told as days BMS does not hold, in every line that denies anything. */
    @Test
    void frAia19_daysBeforeTheRecordsAreNeverToldAsDaysWhenNothingHappened() {
        MadeUpLender b = MadeUpLender.business("new");
        AskLookups k = lookups(b);
        Args october = new Args(
                null,
                LocalDate.of(2026, 10, 1),
                LocalDate.of(2026, 10, 31),
                null,
                null,
                null,
                null,
                null,
                null,
                null,
                null,
                null);
        for (AskFound f : List.of(k.received(october), k.given(october), k.finished(october), k.income(october))) {
            assertThat(f.lines().getFirst().text())
                    .startsWith("As far as BMS knows, no ")
                    .endsWith(" Your full records start only on 20 November.");
            assertThat(AskEngine.told(
                            f.lines().stream().map(l -> new Picked('a', l)).toList()))
                    .extracting(Line::text)
                    .allMatch(t ->
                            !t.matches("(?i).*\\b(?:no|nothing|none|never|not)\\b.*") || t.startsWith("As far as"));
        }
        // A part of the days is before the records: a total reads as what BMS holds, not as the whole.
        assertThat(k.received(of("last_90_days", null, null)).lines().getFirst().text())
                .startsWith("As far as BMS knows, borrowers paid you UGX ");
        // Of a person: earlier loans may be on paper.
        assertThat(k.borrower(of(null, null, b.loans.getFirst().member())).lines())
                .extracting(Line::text)
                .anyMatch(t -> t.startsWith("BMS has no loan that "));
        assertThat(k.received(of("this_week", null, null)).lines().getFirst().text())
                .startsWith("Borrowers paid you");
    }

    private MadeUpLender two(long paidToday) {
        // Two loans of three weekly instalments, the first due on 10 December and the second on the 17th; nothing paid
        // until today.
        MadeUpLender b = new MadeUpLender("two");
        UUID place = b.branch("Main Branch");
        UUID who = b.officer("Dorvik Amsel");
        for (int i = 0; i < 2; i++) {
            var l = com.rincoltech.bms.lending.insights.internal.MadeUpBook.loan(
                    i,
                    300_000,
                    0,
                    com.rincoltech.bms.lending.insights.internal.MadeUpBook.Pattern.WEEKLY,
                    3,
                    LocalDate.of(2026, 12, 3));
            b.lend(b.member("Borrower " + i, place), who, i == 0 ? l.and(MadeUpLender.TODAY, paidToday) : l);
        }
        return b;
    }

    /** FR-AIA-19: today is not over, so who paid today still made no payment in the days that are. */
    @Test
    void frAia19_whoeverPaysTodayIsStillAmongThoseWhoHadNotPaid() {
        AskFound f = lookups(two(100_000)).received(Args.NONE);
        Line unpaid = f.lines().stream()
                .filter(l -> l.about().equals("unpaid"))
                .findFirst()
                .orElseThrow();
        assertThat(unpaid.text()).startsWith("2 borrowers have no payment recorded for 1 to 22 December, ");
        assertThat(unpaid.rows())
                .extracting(AskFound.Row::text)
                .satisfiesExactly(
                        t -> assertThat(t).endsWith(": UGX 200,000 unpaid from those days"),
                        t -> assertThat(t)
                                .endsWith(": UGX 100,000 unpaid from those days, after paying UGX 100,000 today"));
        assertThat(texts(f)).noneMatch(t -> t.contains("had at least one payment"));
    }

    /** FR-AIA-19: what fell due today and is paid already is told, never as nothing due. */
    @Test
    void frAia19_whatWasPaidOfTodayIsTold() {
        MadeUpLender b = new MadeUpLender("today");
        UUID place = b.branch("Main Branch");
        UUID who = b.officer("Dorvik Amsel");
        var l = com.rincoltech.bms.lending.insights.internal.MadeUpBook.loan(
                1,
                300_000,
                0,
                com.rincoltech.bms.lending.insights.internal.MadeUpBook.Pattern.WEEKLY,
                3,
                MadeUpLender.TODAY.minusDays(7));
        UUID m = b.member("Borrower 1", place);
        b.lend(m, who, l);
        assertThat(lookups(b).due(of("today", null, null)).lines().getFirst().text())
                .isEqualTo("UGX 100,000 is due from borrowers today, 23 December, on 1 loan.");
        b.loans.clear();
        b.lend(m, who, l.and(MadeUpLender.TODAY, 40_000));
        assertThat(lookups(b).due(of("today", null, null)).lines().getFirst().text())
                .isEqualTo(
                        "UGX 60,000 is still to come from borrowers today, 23 December, on 1 loan. UGX 40,000 due then is already paid.");
        b.loans.clear();
        b.lend(m, who, l.and(MadeUpLender.TODAY, 100_000));
        assertThat(lookups(b).due(of("today", null, null)).lines().getFirst().text())
                .isEqualTo("Everything due today, 23 December is already paid: UGX 100,000.");
    }

    /** FR-AIA-19: an officer with no loans is told of alone; the others of the place may well be late. */
    @Test
    void frAia19_anOfficerWithoutLoansIsNotTheWholePlace() {
        MadeUpLender b = MadeUpLender.business("market");
        UUID nobody = b.officer("Pernilo Sax");
        assertThat(texts(lookups(b).late(of(null, nobody, null))))
                .containsExactly(AskFound.token('O', nobody) + " has no running loan now, so none is late.");
    }

    /** FR-AIA-19: a person who paid another loan is never said to have paid nothing, and an amount never gets the age of its oldest part. */
    @Test
    void frAia19_whatIsToldOfALateBorrowerIsOfAllTheyHave() {
        MadeUpLender b = two(100_000);
        UUID m = b.loans.get(1).member();
        var other = com.rincoltech.bms.lending.insights.internal.MadeUpBook.loan(
                9,
                200_000,
                0,
                com.rincoltech.bms.lending.insights.internal.MadeUpBook.Pattern.WEEKLY,
                1,
                LocalDate.of(2026, 11, 3));
        b.lend(m, b.officers.getFirst(), other.and(LocalDate.of(2026, 11, 26), 200_000));
        String who = AskFound.token('M', m);
        assertThat(texts(lookups(b).late(Args.NONE)))
                .contains(
                        who
                                + ": UGX 200,000 late, the oldest by 13 days, nothing paid on it yet; last paid on 26 November on another loan")
                .contains(
                        "You could say to " + who + ": \"Good day, " + who
                                + ". UGX 200,000 on your loan is late, and the first of it was due on 10 December. Which day this week can you pay, and how much?\"");
        assertThat(lookups(b).borrower(of(null, null, m)).lines().getFirst().text())
                .isEqualTo(who + " owes you UGX 300,000. UGX 200,000 of it is late, the oldest by 13 days.");
    }

    /** FR-AIA-19: what a branch made says which costs it leaves out, in every line that can be shown alone. */
    @Test
    void frAia19_whatABranchMadeSaysWhichCostsItLeavesOut() {
        MadeUpLender b = MadeUpLender.business("market");
        Args lakeside = new Args(null, null, null, b.places.get(1), null, null, null, null, null, null, null, null);
        for (AskFound f : List.of(
                lookups(b).income(lakeside),
                lookups(b).months(lakeside),
                lookups(b).overview(lakeside))) {
            assertThat(f.lines())
                    .filteredOn(l -> l.about().matches("net|change_net_income|change_expenses|months_.*"))
                    .isNotEmpty()
                    .allMatch(l -> AskLookups.LEFT_OUT.equals(l.note()))
                    .noneMatch(l -> l.text().contains("for no branch"));
        }
        assertThat(lookups(b).income(Args.NONE).lines()).allMatch(l -> l.note() == null);
        // Once in the small print, however many lines it is true of.
        String code = codes.of('B', b.places.get(1));
        Shown s = shown(
                b,
                ask(
                        b,
                        new Scripted()
                                .looks(
                                        "income",
                                        "{\"branch\": \"" + code + "\"}",
                                        "months",
                                        "{\"branch\": \"" + code + "\"}")
                                .says(answer("\"a1\", \"b1\", \"b2\"", "none"))));
        assertThat(s.notes()).containsOnlyOnce(AskLookups.LEFT_OUT);
        assertThat(s.lines()).noneMatch(l -> l.text().contains("for no branch"));
    }

    /** Issue #1435: a general question is read on a phone in the street: at most four lines, each one short fact. */
    @Test
    void frAia23_aGeneralQuestionGetsFourShortLinesAtMost() {
        for (String name : List.of("market", "tiny", "salary", "new", "market@manager", "market@officer")) {
            MadeUpLender b = MadeUpLender.business(name);
            for (Line l : lookups(b).overview(Args.NONE).lines()) {
                if (l.rows().isEmpty()) {
                    assertThat(l.text().split(" ").length).as(l.text()).isLessThanOrEqualTo(26);
                    // Short of what a person sees in part, or of days before the records, it is under about 20.
                    assertThat(l.bare().split(" ").length).as(l.bare()).isLessThanOrEqualTo(21);
                    assertThat(l.bare().replaceAll("[\\d,]+", "")).as(l.bare()).doesNotContain(". ");
                }
            }
        }
        MadeUpLender market = MadeUpLender.business("market");
        Outcome o = ask(
                market,
                new Scripted()
                        .looks("business_overview", "{}")
                        .says(answer("\"a1\", \"a2\", \"a3\", \"a6\", \"a7\"", "none")));
        assertThat(o.lines()).hasSize(4);
    }

    /** An investment that has ended is money owed to somebody: chosen last, it is not the line that is cut. */
    @Test
    void frAia23_aChosenInvestmentThatHasEndedIsKept() {
        MadeUpLender b = null;
        int at = 0;
        for (String name : List.of("market", "salary", "tiny", "new")) {
            MadeUpLender x = MadeUpLender.business(name);
            List<Line> lines = lookups(x).overview(Args.NONE).lines();
            for (int i = 5; i < lines.size(); i++) {
                if (lines.get(i).about().equals("invested_ended")) {
                    b = x;
                    at = i + 1;
                }
            }
        }
        assertThat(b).as("a business with an ended investment").isNotNull();
        Outcome o = ask(
                b,
                new Scripted()
                        .looks("business_overview", "{}")
                        .says(answer("\"a1\", \"a2\", \"a3\", \"a4\", \"a" + at + "\"", "none")));
        assertThat(o.lines()).hasSize(4);
        assertThat(o.lines().getLast().about()).isEqualTo("invested_ended");
    }

    /** Issue #1435: two periods stand side by side in short rows, whichever way the model looked them up. */
    @Test
    void frAia23_periodsAreComparedInRows() {
        MadeUpLender b = MadeUpLender.business("market");
        Outcome two = ask(b, lastAndThisMonth());
        assertThat(two.lines()).hasSize(1);
        Line l = two.lines().getFirst();
        // FR-AIA-19: a month that still runs stands beside the same days of the one before, never beside the whole of
        // it.
        assertThat(l.text()).isEqualTo("1 to 23 November and 1 to 23 December:");
        assertThat(l.rows()).hasSizeLessThanOrEqualTo(5).noneMatch(r -> r.text().contains("Not equally long"));
        var november = b.figures(LocalDate.of(2026, 11, 1), LocalDate.of(2026, 11, 23), null);
        var december = b.figures(LocalDate.of(2026, 12, 1), LocalDate.of(2026, 12, 23), null);
        assertThat(l.rows().getFirst().text())
                .isEqualTo("Earned: " + ugx(november.grossMinor()) + " (1 to 23 November), "
                        + ugx(december.grossMinor()) + " (1 to 23 December)");
        assertThat(l.rows().get(1).text())
                .isEqualTo("Spent: " + ugx(november.expensesMinor()) + " (1 to 23 November), "
                        + ugx(december.expensesMinor()) + " (1 to 23 December)");
        assertThat(l.rows().getLast().text())
                .isEqualTo("Left over: " + ugx(november.netMinor()) + " (1 to 23 November), " + ugx(december.netMinor())
                        + " (1 to 23 December)");
        // On the screen each side is named once, at the top, and the amounts stand under it whole.
        AskShown.ShownLine shown = AskShown.of(two, AS_TYPED, true, codes, x -> java.util.Map.of())
                .lines()
                .getFirst();
        assertThat(shown.text()).isEqualTo("This is what you made:");
        assertThat(shown.table().heads()).containsExactly("1 to 23 Nov", "1 to 23 Dec");
        assertThat(AskLookups.head("2025 up to 23 December")).isEqualTo("2025 to 23 Dec");
        assertThat(AskLookups.head("28 May to 3 June")).isEqualTo("28 May to 3 Jun");
        assertThat(AskLookups.head("all your branches")).isEqualTo("All your branches");
        assertThat(shown.table().rows().getFirst())
                .isEqualTo(new AskFound.Cells(
                        "Earned",
                        List.of(
                                ugx(november.grossMinor()).substring(4),
                                ugx(december.grossMinor()).substring(4))));
        assertThat(shown.table().rows())
                .extracting(AskFound.Cells::label)
                .startsWith("Earned", "Spent")
                .endsWith("Left over");
        assertThat(shown.rows()).isEmpty();
        // One lookup that compares by itself: the rows, and not the same figures in a sentence before them.
        Outcome one = ask(b, new Scripted().looks("income", "{}").says(answer("\"a1\", \"a2\"", "none")));
        assertThat(one.lines()).extracting(Line::about).containsExactly("change_net_income");
        assertThat(one.lines().getFirst().rows().getFirst().text()).startsWith("Earned: UGX ");
        // The same days twice are no comparison.
        Outcome same = ask(
                b,
                new Scripted()
                        .looks(
                                "income",
                                "{\"when\": \"last_month\"}",
                                "income",
                                "{\"from\": \"2026-11-01\", \"to\": \"2026-11-30\"}")
                        .says(answer("\"a1\", \"b1\"", "none")));
        assertThat(same.lines()).allMatch(x -> x.rows().isEmpty());
    }

    private Scripted lastAndThisMonth() {
        return new Scripted()
                .looks("income", "{\"when\": \"last_month\"}", "income", "{\"when\": \"this_month\"}")
                .says(answer("\"b1\", \"a1\"", "none"));
    }

    /** FR-AIA-19: whole periods only when they are asked for, and then the rows say that one of them is not over. */
    @Test
    void frAia19_aPeriodThatStillRunsIsNeverSetAgainstAWholeOneUnsaid() {
        MadeUpLender b = MadeUpLender.business("market");
        for (String asked : List.of("compare the whole of november with december", "full november against december")) {
            Line l = ask(b, asked, lastAndThisMonth()).lines().getFirst();
            assertThat(l.text()).as(asked).isEqualTo("November 2026 and 1 to 23 December:");
            assertThat(l.rows().getLast().text())
                    .as(asked)
                    .isEqualTo(
                            "Not equally long. November 2026 had 30 days. December 2026 is not over yet: 23 days so far.");
        }
        Line business = ask(b, "compare november and december for the whole business", lastAndThisMonth())
                .lines()
                .getFirst();
        assertThat(business.text()).isEqualTo("1 to 23 November and 1 to 23 December:");
        Line years = ask(
                        b,
                        new Scripted()
                                .looks("income", "{\"when\": \"last_year\"}", "income", "{\"when\": \"this_year\"}")
                                .says(answer("\"a1\", \"b1\"", "none")))
                .lines()
                .getFirst();
        assertThat(years.text()).endsWith("2025 up to 23 December and 2026 up to 23 December:");
        // Two whole months, though one has a day more, are as fair as a calendar lets them be.
        Line whole = ask(
                        b,
                        new Scripted()
                                .looks(
                                        "income",
                                        "{\"from\": \"2026-10-01\", \"to\": \"2026-10-31\"}",
                                        "income",
                                        "{\"when\": \"last_month\"}")
                                .says(answer("\"a1\", \"b1\"", "none")))
                .lines()
                .getFirst();
        assertThat(whole.text()).isEqualTo("October 2026 and November 2026:");
        assertThat(whole.rows().getLast().text()).startsWith("Left over: ");
        // Days nobody can match are told as they are.
        Line odd = ask(
                        b,
                        new Scripted()
                                .looks(
                                        "income",
                                        "{\"from\": \"2026-11-10\", \"to\": \"2026-11-12\"}",
                                        "income",
                                        "{\"when\": \"last_month\"}")
                                .says(answer("\"a1\", \"b1\"", "none")))
                .lines()
                .getFirst();
        assertThat(odd.rows().getLast().text())
                .isEqualTo("Not equally long. November 2026 had 30 days. 10 to 12 November had 3 days.");
    }

    /** FR-AIA-23: over two branches side by side stand both their names, never one for the other. */
    @Test
    void frAia23_twoBranchesSideBySideAreLabelledWithBoth() {
        MadeUpLender b = MadeUpLender.business("market");
        AskCodes codes = new AskCodes();
        List<UUID> ids = List.copyOf(b.reach().branches().keySet());
        AskLookups at = lookups(b);
        List<Line> each = java.util.stream.Stream.of(ids.get(0), ids.get(1), (UUID) null)
                .map(id -> at.income(new Args(null, null, null, id, null, null, null, null, null, null, null, null))
                        .lines()
                        .getFirst())
                .toList();
        String one = b.reach().branches().get(ids.get(0));
        String two = b.reach().branches().get(ids.get(1));
        LocalDate today = b.reach().today();
        assertThat(AskBusinessService.counted(b.reach(), AskLookups.together(each.subList(0, 2), "UGX", today)))
                .isEqualTo(one + " and " + two);
        assertThat(AskBusinessService.counted(
                        b.reach(), AskLookups.together(List.of(each.get(0), each.get(2)), "UGX", today)))
                .isEqualTo(one + " and all your branches");
        assertThat(AskBusinessService.counted(b.reach(), each.get(0))).isEqualTo(one);
        assertThat(AskBusinessService.counted(b.reach(), each.get(2))).isEqualTo("All your branches");
    }

    /** More got back on written off loans than was written off is a gain: both are told, and nothing is called a loss. */
    @Test
    void frAia23_whatCameBackIsNeverALoss() {
        LocalDate today = LocalDate.of(2026, 12, 23);
        java.util.function.BiFunction<Integer, Long, Line> month = (m, lost) -> new Line(
                "net",
                "x",
                "x",
                AskFound.Cover.ALL,
                null,
                null,
                List.of(),
                null,
                null,
                null,
                new AskFound.Sums(
                        LocalDate.of(2026, m, 1),
                        LocalDate.of(2026, m, 1).plusMonths(1).minusDays(1),
                        "month " + m,
                        null,
                        100_000,
                        40_000,
                        lost,
                        500_000),
                null);
        Line l = AskLookups.together(List.of(month.apply(9, 200_000L), month.apply(10, 0L)), "UGX", today);
        assertThat(l.rows())
                .extracting(AskFound.Row::text)
                .containsExactly(
                        "Earned: " + ugx(100_000) + " (month 9), " + ugx(100_000) + " (month 10)",
                        "Spent: " + ugx(40_000) + " (month 9), " + ugx(40_000) + " (month 10)",
                        "Loans written off: " + ugx(200_000) + " (month 9), " + ugx(0) + " (month 10)",
                        "Got back on written off loans: " + ugx(500_000) + " (month 9), " + ugx(500_000)
                                + " (month 10)",
                        "Left over: " + ugx(360_000) + " (month 9), " + ugx(560_000) + " (month 10)")
                .noneMatch(t -> t.contains("a loss of"));
        assertThat(l.table().rows())
                .extracting(AskFound.Cells::label)
                .containsExactly("Earned", "Spent", "Written off", "Got back", "Left over");
        // A loss has a minus, since the currency stands once over the table.
        Line loss = AskLookups.together(List.of(month.apply(9, 900_000L), month.apply(10, 0L)), "UGX", today);
        assertThat(loss.table().rows().getLast().amounts()).containsExactly("-340,000", "560,000");
    }

    private static String ugx(long minor) {
        return (minor < 0 ? "a loss of " : "") + com.rincoltech.bms.kernel.Money.display(Math.abs(minor), "UGX");
    }

    /** FR-AIA-19: after a question about one officer, a call list of theirs names them, whichever lines are chosen. */
    @Test
    void frAia19_aCallListOfOneOfficerNamesThem() {
        MadeUpLender b = MadeUpLender.business("market");
        UUID officer = b.officers.get(3);
        AskFound f = lookups(b).late(of(null, officer, null));
        Line call = f.lines().stream()
                .filter(l -> l.about().equals("late_call"))
                .findFirst()
                .orElseThrow();
        assertThat(call.text()).startsWith("Call these first with " + AskFound.token('O', officer) + ", the most late");
        assertThat(AskEngine.told(List.of(new Picked('a', f.lines().getFirst()), new Picked('a', call)))
                        .getLast()
                        .text())
                .startsWith("Call these first with " + AskFound.token('O', officer) + ", the most late");
    }

    /** FR-AIA-23: with one branch on the screen a question is about it; all of them are told as all of them. */
    @Test
    void frAia23_aQuestionIsAboutTheBranchOnTheScreen() {
        MadeUpLender b = MadeUpLender.business("market");
        UUID lakeside = b.places.get(1);
        AskLookups k = new AskLookups(b, b, b, p -> true, codes::type, lakeside);
        Scripted q = new Scripted()
                .looks("late_loans", "{}", "late_loans", "{\"branch\": \"all\"}", "cash_ahead", "{}")
                .says(answer("\"a1\", \"b1\", \"c1\"", "none"));
        Outcome o = new AskEngine(k, codes, mapper, x -> {}).ask(q, "who is late", List.of());
        String at = AskFound.token('B', lakeside);
        assertThat(o.lines().get(0).text()).startsWith("11 of your 21 running loans at " + at + " are late");
        assertThat(o.lines().get(0).link().branch()).isEqualTo(lakeside);
        assertThat(o.lines().get(1).text()).startsWith("In all your branches, 30 of your 70 running loans are late");
        assertThat(o.lines().get(2).text()).startsWith("In all your branches, if everyone pays");
        assertThat(q.requests.getFirst().texts())
                .anyMatch(t -> t.contains("The owner's screen shows branch " + codes.of('B', lakeside)));
        // What stands beside the box says the same.
        assertThat(AskBusinessService.covers(b.reach(), lakeside)).isEqualTo("Lakeside Trellin");
        assertThat(AskBusinessService.covers(b.reach(), null)).isEqualTo("All your branches");
        assertThat(AskBusinessService.covers(
                        MadeUpLender.business("market@manager").reach(), null))
                .isEqualTo("Lakeside Trellin");
        assertThat(AskBusinessService.covers(
                        MadeUpLender.business("market@officer").reach(), null))
                .isEqualTo("The loans you can see");
        assertThat(AskBusinessService.covers(MadeUpLender.business("tiny").reach(), null))
                .isNull();
    }

    private Outcome about(MadeUpLender b, String lookup, String input) {
        return ask(b, new Scripted().looks(lookup, input).says(answer("\"a1\"", "none")));
    }

    private AskNext.Known known(MadeUpLender b) {
        var running = b.running(null);
        return new AskNext.Known(
                running.stream().anyMatch(l -> l.lateMinor() > 0),
                b.own == null && AskNext.comparable(running),
                b.own == null && b.reach().branches().size() > 1,
                true);
    }

    /** FR-AIA-23: the questions offered can be asked as they stand, do not ask what was just told, and each has an answer. */
    @Test
    void frAia23_everyQuestionOfferedHasAnAnswer() {
        MadeUpLender market = MadeUpLender.business("market");
        for (String text : AskNext.ALL) {
            AskQuestion.Cleaned c = AskQuestion.clean(text, market.directory(), new AskCodes(), java.util.Map.of());
            assertThat(c.unknown()).as(text).isEmpty();
            assertThat(c.read()).as(text).isEmpty();
        }
        int offered = 0;
        for (String name :
                List.of("market", "tiny", "salary", "new", "trouble", "numbered", "market@manager", "market@officer")) {
            MadeUpLender b = MadeUpLender.business(name);
            List<String[]> asked = new ArrayList<>();
            for (var l : AskPrompt.LOOKUPS) {
                if (!l.name().equals("one_borrower")) {
                    asked.add(new String[] {l.name(), "{}"});
                }
            }
            b.memberBranch
                    .keySet()
                    .forEach(m ->
                            asked.add(new String[] {"one_borrower", "{\"member\": \"" + codes.of('M', m) + "\"}"}));
            for (String[] a : asked) {
                Outcome o = about(b, a[0], a[1]);
                for (String text : AskNext.of(o, known(b))) {
                    offered++;
                    List<String> by = AskNext.answeredBy(text);
                    // Asked in turn, of the same person where it is about one, its lookup returns a line that answers
                    // it.
                    Outcome then = about(b, by.get(0), by.get(0).equals("one_borrower") ? a[1] : "{}");
                    assertThat(then.found()).as(name + " " + a[0] + ": " + text).anyMatch(f -> f.startsWith(by.get(1)));
                    assertThat(o.lines()).extracting(Line::about).noneMatch(f -> f.startsWith(by.get(1)));
                }
            }
        }
        assertThat(offered).isGreaterThan(100);
        // Nothing to say to a borrower who owes nothing, and nothing falls due.
        UUID done = market.memberBranch.keySet().stream()
                .filter(m -> market.running(null).stream()
                        .noneMatch(l -> l.memberId().equals(m)))
                .findFirst()
                .orElseThrow();
        assertThat(AskNext.of(
                        about(market, "one_borrower", "{\"member\": \"" + codes.of('M', done) + "\"}"), known(market)))
                .isEmpty();
        // One officer is not compared, and income is not offered to who may not see it.
        assertThat(AskNext.of(about(market, "income", "{}"), new AskNext.Known(false, false, false, false)))
                .noneMatch(t -> t.contains("income") || t.contains("spend") || t.contains("officer"));
    }

    /** FR-AIA-23: what stands beside the figure is what the figure counted, whatever branch is on the screen. */
    @Test
    void frAia23_theLabelIsOfWhatWasCounted() {
        MadeUpLender b = MadeUpLender.business("market");
        UUID lakeside = b.places.get(1);
        String code = codes.of('B', lakeside);
        AskLookups on = new AskLookups(b, b, b, p -> true, codes::type, lakeside);
        AskLookups all = new AskLookups(b, b, b, p -> true, codes::type, null);
        record Case(AskLookups on, String lookup, String input, String figure, String label) {}
        for (Case c : List.of(
                new Case(on, "late_loans", "{\"branch\": \"all\"}", "UGX 4,710,490 late", "All your branches"),
                new Case(on, "cash_ahead", "{}", null, "All your branches"),
                new Case(on, "late_loans", "{}", "UGX 889,721 late", "Lakeside Trellin"),
                new Case(all, "late_loans", "{\"branch\": \"" + code + "\"}", "UGX 889,721 late", "Lakeside Trellin"),
                new Case(all, "late_loans", "{}", "UGX 4,710,490 late", "All your branches"))) {
            Outcome o = new AskEngine(c.on(), codes, mapper, x -> {})
                    .ask(new Scripted().looks(c.lookup(), c.input()).says(answer("\"a1\"", "none")), "x", List.of());
            Line first = o.lines().getFirst();
            assertThat(AskBusinessService.counted(b.reach(), first))
                    .as(c.toString())
                    .isEqualTo(c.label());
            if (c.figure() != null) {
                assertThat(first.figure()).isEqualTo(c.figure());
            }
        }
    }

    /** FR-AIA-19: a message to a borrower tells all they are late with, whichever officer was asked about, or no sum at all. */
    @Test
    void frAia19_aMessageToABorrowerNeverTellsLessThanTheyOwe() {
        MadeUpLender b = two(100_000);
        UUID other = b.officer("Ysolde Kempt");
        UUID m = b.loans.get(1).member();
        b.lend(
                m,
                other,
                com.rincoltech.bms.lending.insights.internal.MadeUpBook.loan(
                        9,
                        900_000,
                        0,
                        com.rincoltech.bms.lending.insights.internal.MadeUpBook.Pattern.WEEKLY,
                        3,
                        LocalDate.of(2026, 11, 1)));
        String whole = "You could say to " + AskFound.token('M', m)
                + ": \"Good day, " + AskFound.token('M', m)
                + ". UGX 1,100,000 on your loans is late, and the first of it was due on 8 November."
                + " Which day this week can you pay, and how much?\"";
        assertThat(texts(lookups(b).late(of(null, other, null)))).contains(whole);
        assertThat(texts(lookups(b).borrower(of(null, null, m)))).contains(whole);
        // The officer who sees only their own loans cannot know the rest, so no sum is named.
        b.own = b.officers.getFirst();
        assertThat(texts(lookups(b).borrower(of(null, null, m))))
                .contains("You could say to " + AskFound.token('M', m) + ": \"Good day, " + AskFound.token('M', m)
                        + ". You are late with a loan payment. Which day this week can you pay, and how much?\"");
    }

    /** Issue #1435: to a person who may not read the name, the message greets nobody as "Member 12". */
    @Test
    void frAia19_aMessageGreetsNobodyByAMemberNumber() {
        MadeUpLender b = two(100_000);
        UUID m = b.loans.get(1).member();
        b.names.put(m, "Member M-0012");
        assertThat(texts(lookups(b).borrower(of(null, null, m))))
                .anySatisfy(l -> assertThat(l).contains(": \"Good day. UGX "));
    }

    /** Issue #1430: two lists of one answer never seem to deny each other over a payment on another loan. */
    @Test
    void frAia19_aPaymentOnAnotherLoanIsToldAsThat() {
        MadeUpLender b = two(100_000);
        UUID m = b.loans.get(1).member();
        var paidOff = com.rincoltech.bms.lending.insights.internal.MadeUpBook.loan(
                9,
                200_000,
                0,
                com.rincoltech.bms.lending.insights.internal.MadeUpBook.Pattern.WEEKLY,
                1,
                LocalDate.of(2026, 9, 24));
        b.lend(m, b.officers.getFirst(), paidOff.and(LocalDate.of(2026, 10, 1), 200_000));
        String who = AskFound.token('M', m);
        Args since =
                new Args(null, LocalDate.of(2026, 10, 1), null, null, null, null, null, null, null, null, null, null);
        assertThat(texts(lookups(b).received(since)))
                .contains(who + ": UGX 200,000 unpaid from those days, paid on another loan on 1 October");
        assertThat(texts(lookups(b).late(Args.NONE)))
                .contains(
                        who
                                + ": UGX 200,000 late, the oldest by 13 days, nothing paid on it yet; last paid on 1 October on another loan");
    }

    /** FR-AIA-20: a lookup never quietly answers a wider question than it was asked. */
    @Test
    void frAia20_anInputALookupDoesNotTakeIsRefused() {
        MadeUpLender b = MadeUpLender.business("market");
        String officer = codes.of('O', b.officers.getFirst());
        Scripted q = new Scripted()
                .looks("loan_applications", "{\"officer\": \"" + officer + "\"}")
                .looks("payments_due", "{\"officer\": \"" + officer + "\"}")
                .says(answer("\"a1\"", "none"));
        Outcome o = ask(b, q);
        assertThat(q.requests.get(1).texts())
                .anyMatch(t -> t.startsWith("loan_applications cannot be narrowed by officer."));
        assertThat(o.lookups()).containsExactly("payments_due");
        assertThat(o.lines().getFirst().text()).contains(" with " + AskFound.token('O', b.officers.getFirst()) + " ");
    }

    @Test
    void frAia21_aBusinessWithNoLoansIsToldSo() {
        MadeUpLender b = new MadeUpLender("empty");
        b.branch("Main Branch");
        b.completeSince = null;
        AskLookups k = new AskLookups(b, b, b, p -> true, codes::type);
        assertThat(k.months(Args.NONE).lines().getFirst().text()).endsWith("no loan is in BMS.");
        assertThat(k.overview(Args.NONE).lines()).extracting(Line::text).contains("There is no running loan now.");
        assertThat(k.late(Args.NONE).lines()).hasSize(1);
        assertThat(k.owes(Args.NONE).lines()).hasSize(1);
        assertThat(k.officers(Args.NONE).lines()).isNotEmpty();
        assertThat(k.cash(Args.NONE).lines()).isNotEmpty();
    }

    @Test
    void frAia22_aPersonWhoLeavesStopsTheWork() {
        MadeUpLender b = MadeUpLender.business("market");
        Scripted q =
                new Scripted().looks("late_loans", "{}").looks("income", "{}").says(answer("\"a1\"", "none"));
        AskEngine e = engine(b, w -> {
            if ("Working out your income".equals(w.text())) {
                throw new AskEngine.Left();
            }
        });
        assertThatThrownBy(() -> e.ask(q, "who is late", List.of())).isInstanceOf(AskEngine.Left.class);
        assertThat(q.requests).hasSize(2);
        assertThat(e.ran()).containsExactly("late_loans");
    }

    /** FR-AIA-23: a lookup is told as done only when it returned, and once: not one that was refused, and not a second time. */
    @Test
    void frAia23_onlyWorkThatWasDoneIsToldAsDone() {
        MadeUpLender b = MadeUpLender.business("market");
        Scripted q = new Scripted()
                .looks("late_loans", "{}", "months", "{\"measure\": \"nonsense\"}")
                .looks("late_loans", "{}", "late_loans", "{\"limit\": 3}", "income", "{}")
                .says(answer("\"a1\"", "none"));
        List<AskEngine.Work> told = new ArrayList<>();
        engine(b, told::add).ask(q, "who is late", List.of());
        assertThat(told.stream().map(AskEngine.Work::done).filter(java.util.Objects::nonNull))
                .containsExactly("Looked at late loans", "Worked out your income");
        assertThat(told.stream().map(AskEngine.Work::text).filter(java.util.Objects::nonNull))
                .contains("Comparing the months")
                .noneMatch(t -> t.startsWith("Putting"));
    }

    @Test
    void frAia22_aLimitShowsWhatWasFound() {
        MadeUpLender b = MadeUpLender.business("market");
        Outcome o = ask(b, new Scripted().looks("late_loans", "{}", "income", "{}"));
        assertThat(o.kind()).isEqualTo("plain");
        assertThat(o.reason()).isEqualTo("time");
        assertThat(o.lines()).extracting(Line::about).containsExactly("late", "net");
        assertThat(ask(b, new Scripted()).kind()).isEqualTo("failed");
    }

    @Test
    void frAia22_theSameLookupTwiceIsReadOnce() {
        MadeUpLender b = MadeUpLender.business("market");
        Scripted q = new Scripted()
                .looks("late_loans", "{}")
                .looks("late_loans", "{}", "late_loans", "{\"limit\": 3}")
                .looks("late_loans", "{}");
        Outcome o = ask(b, q);
        assertThat(o.lookups()).containsExactly("late_loans", "late_loans");
        assertThat(q.requests.getLast().texts())
                .anyMatch(t -> t.contains("You have this already, in the lines numbered a1"));
        // Our own choice does not say one thing twice.
        assertThat(o.lines()).hasSize(1);
    }

    @Test
    void frAia20_whatIsKeptOfAnAnswerIsClosedWords() {
        MadeUpLender b = MadeUpLender.business("trouble");
        Outcome o = ask(
                b,
                new Scripted()
                        .looks("loans_to_watch", "{}", "one_borrower", "{\"member\": \"M9\"}")
                        .says(answer("\"a1\", \"a2\"", "blame")));
        assertThat(o.said()).allMatch(w -> w.matches("[a-z][a-z_]*[a-z]"));
        assertThat(o.said()).contains("cannot_blame");
    }

    @Test
    void frAia20_everyLookupHasItsProgressLineAndItsPlace() {
        assertThat(AskPrompt.LOOKUPS)
                .extracting(l -> AskPrompt.progress(l.name()))
                .doesNotContain("Reading your records")
                .doesNotHaveDuplicates();
        for (var l : AskPrompt.LOOKUPS) {
            assertThat(mapper.readTree(l.inputSchema()).path("type").asString(""))
                    .isEqualTo("object");
        }
        assertThat(Arrays.stream(AskPrompt.Cannot.values()).map(AskPrompt.Cannot::word))
                .allMatch(w -> w.matches("[a-z_]+"));
        assertThat(mapper.readTree(AskPrompt.SCHEMA).path("required")).hasSize(3);
    }
}
