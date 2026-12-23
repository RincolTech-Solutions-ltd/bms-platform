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

    private AskEngine engine(MadeUpLender b, Consumer<String> progress) {
        return new AskEngine(new AskLookups(b, b, b, p -> true, codes::type), codes, mapper, progress);
    }

    private Outcome ask(MadeUpLender b, Scripted q) {
        return engine(b, x -> {}).ask(q, "who is late", List.of());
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
                .contains(who + ": UGX 200,000 late, the oldest by 13 days, last paid on 26 November")
                .contains(
                        "You could say to " + who
                                + ": \"Good day. UGX 200,000 on your loan is late, and the first of it was due on 10 December. Which day this week can you pay, and how much?\"");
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
                    .allMatch(l -> l.text().contains("osts recorded for no branch are not counted"));
        }
        assertThat(texts(lookups(b).income(Args.NONE))).noneMatch(t -> t.contains("for no branch"));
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

    /** FR-AIA-23: the questions offered go on from the answer, can be asked as they stand, and do not ask what was just told. */
    @Test
    void frAia23_theQuestionsOfferedGoOnFromTheAnswer() {
        MadeUpLender b = MadeUpLender.business("market");
        for (String text : AskNext.ALL) {
            AskQuestion.Cleaned c = AskQuestion.clean(text, b.directory(), new AskCodes(), java.util.Map.of());
            assertThat(c.unknown()).as(text).isEmpty();
            assertThat(c.read()).as(text).isEmpty();
        }
        Outcome late = ask(b, new Scripted().looks("late_loans", "{}").says(answer("\"a1\", \"a7\"", "none")));
        assertThat(AskNext.of(late, b.reach(), p -> true)).hasSize(2).doesNotContain("Who is late now?");
        for (var l : AskPrompt.LOOKUPS) {
            Outcome o = ask(
                    b,
                    new Scripted()
                            .looks(
                                    l.name(),
                                    l.name().equals("one_borrower")
                                            ? "{\"member\": \""
                                                    + codes.of(
                                                            'M',
                                                            b.running(null)
                                                                    .getFirst()
                                                                    .memberId()) + "\"}"
                                            : "{}")
                            .says(answer("\"a1\"", "none")));
            assertThat(AskNext.of(o, b.reach(), p -> true))
                    .as(l.name())
                    .hasSize(2)
                    .doesNotHaveDuplicates();
            assertThat(AskNext.of(o, b.reach(), p -> false))
                    .as(l.name())
                    .noneMatch(t -> t.contains("income") || t.contains("spend") || t.contains("month was"));
        }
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
        List<String> told = new ArrayList<>();
        AskEngine e = engine(b, x -> {
            told.add(x);
            if (told.size() == 3) {
                throw new AskEngine.Left();
            }
        });
        assertThatThrownBy(() -> e.ask(q, "who is late", List.of())).isInstanceOf(AskEngine.Left.class);
        assertThat(told).containsExactly("Looking at late loans", AskPrompt.CHOOSING, "Working out your income");
        assertThat(q.requests).hasSize(2);
        assertThat(e.ran()).containsExactly("late_loans");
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
