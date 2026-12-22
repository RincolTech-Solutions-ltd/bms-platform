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

    private static String answer(String lines, String cannot) {
        return "{\"lines\": [" + lines + "], \"step\": \"\", \"cannot\": \"" + cannot + "\"}";
    }

    private Shown shown(MadeUpLender b, Outcome o) {
        return AskShown.of(o, List.of(), b.reach(), codes, b::names);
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
        Outcome o = ask(b, new Scripted().looks("late_loans", "{\"limit\": 10}").says(answer("\"a4\"", "none")));
        assertThat(AskShown.asText(shown(b, o))).contains("Mirev {M:00000000-0000-0000-0000-000000000000}");
    }

    @Test
    void frAia19_whateverTheOrderAShortFormSaysTheSame() {
        // A model may put lines in any order. Each short form must follow lines that make it unmistakable.
        Random r = new Random(5);
        for (String name : MadeUpLender.ALL) {
            MadeUpLender b = MadeUpLender.business(name);
            AskLookups k = new AskLookups(b, b, b, p -> true, new AskCodes()::type);
            List<AskFound> found = List.of(
                    k.late(Args.NONE),
                    k.due(Args.NONE),
                    k.received(Args.NONE),
                    k.given(Args.NONE),
                    k.income(Args.NONE),
                    k.overview(Args.NONE),
                    k.borrower(new Args(
                            null,
                            null,
                            null,
                            null,
                            null,
                            b.memberBranch.keySet().iterator().next(),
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
            assertThat(before).as(text).isNotNull();
            assertThat(before.lookup()).as(text).isEqualTo(now.lookup());
            if (text.startsWith("That is ")) {
                // "That" is the late money of the line before, all of it.
                assertThat(before.line().about()).as(text).isEqualTo("late");
            } else if (now.line().about().startsWith("change_")) {
                // "The earlier period" was named by the comparison before it.
                assertThat(before.line().about()).as(text).startsWith("change_");
            } else if (now.line().about().equals("late")) {
                assertThat(before.line().about()).as(text).isEqualTo("size");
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

    @Test
    void frAia21_whatAPersonSeesInPartIsNeverToldAsTheWhole() {
        // Reads members everywhere and loans in one branch: a loan elsewhere must not be denied.
        MadeUpLender b = MadeUpLender.business("new");
        b.everything = false;
        UUID stranger = b.member("Veska Mosengo", b.places.getFirst());
        AskFound f = new AskLookups(b, b, b, p -> true, codes::type)
                .borrower(new Args(null, null, null, null, null, stranger, null, null, null, null, null, null));
        assertThat(f.lines()).extracting(Line::text).allMatch(t -> t.endsWith("you can see."));
        Outcome o = ask(b, new Scripted().looks("late_loans", "{}").says(answer("\"a1\"", "none")));
        assertThat(shown(b, o).notes()).contains("This covers the branches you can see.");
    }

    @Test
    void frAia21_aBusinessWithNoLoansIsToldSo() {
        MadeUpLender b = new MadeUpLender("empty");
        b.branch("Main Branch");
        b.completeSince = null;
        AskLookups k = new AskLookups(b, b, b, p -> true, codes::type);
        assertThat(k.months(Args.NONE).lines().getFirst().text()).endsWith("no loan is recorded yet.");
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
            if (told.size() == 2) {
                throw new AskEngine.Left();
            }
        });
        assertThatThrownBy(() -> e.ask(q, "who is late", List.of())).isInstanceOf(AskEngine.Left.class);
        assertThat(told).containsExactly("Looking at late loans", "Working out your income");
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
