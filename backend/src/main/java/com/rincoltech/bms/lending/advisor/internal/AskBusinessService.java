package com.rincoltech.bms.lending.advisor.internal;

import com.rincoltech.bms.core.ai.AssistantQuestions;
import com.rincoltech.bms.core.ai.AssistantQuestions.Question;
import com.rincoltech.bms.kernel.ApiException;
import com.rincoltech.bms.kernel.CurrentPrincipal;
import com.rincoltech.bms.kernel.Money;
import com.rincoltech.bms.kernel.Principal;
import com.rincoltech.bms.kernel.TenantContext;
import com.rincoltech.bms.lending.advisor.internal.AskApi.AnswerView;
import com.rincoltech.bms.lending.advisor.internal.AskApi.AskRequest;
import com.rincoltech.bms.lending.advisor.internal.AskApi.CallView;
import com.rincoltech.bms.lending.advisor.internal.AskApi.ChoiceView;
import com.rincoltech.bms.lending.advisor.internal.AskApi.LineView;
import com.rincoltech.bms.lending.advisor.internal.AskApi.LinkView;
import com.rincoltech.bms.lending.advisor.internal.AskApi.OptionView;
import com.rincoltech.bms.lending.advisor.internal.AskApi.RowView;
import com.rincoltech.bms.lending.advisor.internal.AskApi.StatusView;
import com.rincoltech.bms.lending.advisor.internal.AskConversations.Conversation;
import com.rincoltech.bms.lending.advisor.internal.AskEngine.Left;
import com.rincoltech.bms.lending.advisor.internal.AskEngine.Outcome;
import com.rincoltech.bms.lending.advisor.internal.AskEngine.Turn;
import com.rincoltech.bms.lending.advisor.internal.AskFound.Line;
import com.rincoltech.bms.lending.advisor.internal.AskFound.Link;
import com.rincoltech.bms.lending.advisor.internal.AskShown.Shown;
import com.rincoltech.bms.lending.insights.LendingPerformance;
import com.rincoltech.bms.lending.insights.LoanRecords;
import com.rincoltech.bms.lending.insights.LoanRecords.Contact;
import com.rincoltech.bms.lending.insights.LoanRecords.Reach;
import com.rincoltech.bms.lending.insights.LoanRecords.Running;
import com.rincoltech.bms.lending.watch.LoanWatchFindings;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.function.Consumer;
import java.util.stream.IntStream;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import tools.jackson.databind.ObjectMapper;

/**
 * Ask your business (issue #1393, ADR-220): a question in the owner's own words, answered from the records by lookups that run as the
 * signed-in person. The order: the switches and the day's allowance, the question made fit to leave ({@link AskQuestion}), the
 * lookups and the choice of lines ({@link AskEngine}), and the names put back ({@link AskShown}). Not transactional: each lookup opens
 * its own read, and no connection is held while the model is waited for. No text of a question or an answer is stored or logged.
 */
@Service
class AskBusinessService {

    static final String NOT_ALLOWED = "You do not have access to these figures. Ask your manager.";

    static final String LANGUAGE = "I can answer in English only for now. Please ask again in English.";

    /** Options shown for a name that fits several; more than this and the person is asked for the full name. */
    static final int OPTIONS = 6;

    private static final Logger log = LoggerFactory.getLogger(AskBusinessService.class);

    /** What a person must hold to open a screen: a link they cannot use is not shown. */
    private static final Map<String, String> SCREENS = Map.of(
            "loan", "lending.loans.read",
            "loans", "lending.loans.read",
            "late", "lending.loans.read",
            "member", "lending.members.read",
            "members", "lending.members.read",
            "insights", "lending.insights.read",
            "performance", LendingPerformance.PERMISSION,
            "investments", "lending.investments.read",
            "reports", LendingPerformance.PERMISSION);

    /** The line of people to call. */
    private static final String CALL = "late_call";

    private final AssistantQuestions questions;
    private final AskConversations conversations;
    private final LoanRecords records;
    private final LendingPerformance performance;
    private final LoanWatchFindings watch;
    private final ObjectMapper mapper;

    AskBusinessService(
            AssistantQuestions questions,
            AskConversations conversations,
            LoanRecords records,
            LendingPerformance performance,
            LoanWatchFindings watch,
            ObjectMapper mapper) {
        this.questions = questions;
        this.conversations = conversations;
        this.records = records;
        this.performance = performance;
        this.watch = watch;
        this.mapper = mapper;
    }

    private static String refusal(String reason) {
        return switch (reason) {
            case "daily_limit" ->
                "Your business has used all its questions for today. You can ask again tomorrow. Insights has the figures meanwhile.";
            case "unavailable" -> "The assistant cannot be reached right now. Insights has the figures meanwhile.";
            case "not_allowed" -> NOT_ALLOWED;
            default -> "Ask your business is not switched on for your business. Insights has the figures.";
        };
    }

    /** What the figure over an answer counted: taken from the line it stands over, whatever branch is on the screen. */
    static String counted(Reach reach, Line first) {
        if (first.cover().beside().isEmpty()) {
            return covers(reach, first.cover().branch());
        }
        // Two branches side by side: both, and never one of them for the other.
        List<String> names = first.cover().beside().stream()
                .map(b -> covers(reach, b))
                .filter(java.util.Objects::nonNull)
                .toList();
        return names.isEmpty()
                ? null
                : names.stream()
                        .map(n -> n.equals("All your branches") ? "all your branches" : n)
                        .collect(java.util.stream.Collectors.joining(" and "))
                        .replaceFirst("^all your", "All your");
    }

    private AskNext.Known known(Reach reach, Principal me) {
        List<Running> running = records.running(null);
        return new AskNext.Known(
                running.stream().anyMatch(l -> l.lateMinor() > 0),
                !reach.ownLoans() && AskNext.comparable(running),
                !reach.ownLoans() && reach.branches().size() > 1,
                me.hasPermission(LendingPerformance.PERMISSION));
    }

    /** What the answers are about: said beside the box, so a figure of every branch is never read as one of the branch chosen. */
    static String covers(Reach reach, UUID chosen) {
        if (reach.ownLoans()) {
            return "The loans you can see";
        }
        if (chosen != null
                && reach.branches().containsKey(chosen)
                && reach.branches().size() > 1) {
            return reach.branches().get(chosen);
        }
        if (reach.everything()) {
            return reach.branches().size() > 1 ? "All your branches" : null;
        }
        return reach.places() == 1 && reach.branches().size() == 1
                ? reach.branches().values().iterator().next()
                : "The branches you can see";
    }

    StatusView status(UUID branchId) {
        String reason = questions.refusal();
        if (reason == null) {
            try {
                return new StatusView(
                        true,
                        null,
                        null,
                        false,
                        questions.left(),
                        questions.used(),
                        examples(),
                        covers(records.reach(), branchId));
            } catch (ApiException e) {
                if (e.status() != HttpStatus.FORBIDDEN) {
                    throw e;
                }
                reason = "not_allowed";
            }
        }
        return new StatusView(
                false,
                reason,
                refusal(reason),
                reason.equals("off") && questions.waitsForNotice(),
                0,
                reason.equals("off") ? 0 : questions.used(),
                List.of(),
                null);
    }

    /** Questions that this business's own records can answer now, the most pressing first. */
    private List<String> examples() {
        Reach reach = records.reach();
        List<Running> running = records.running(null);
        List<String> out = new ArrayList<>();
        out.add("How is my business doing?");
        if (running.stream().anyMatch(l -> l.lateMinor() > 0)) {
            out.add("Who should I call first today?");
        }
        if (CurrentPrincipal.require().hasPermission(LendingPerformance.PERMISSION)) {
            out.add("Why did my income change this month?");
        }
        out.add("How much should come in this week?");
        if (reach.branches().size() > 1) {
            out.add("Which branch has the most late loans?");
        } else if (running.stream().map(Running::officerId).distinct().count() > 1 && !reach.ownLoans()) {
            out.add("Which loan officer is doing best?");
        }
        return List.copyOf(out.subList(0, Math.min(4, out.size())));
    }

    /**
     * @param progress told what is being looked at; it throws {@link Left} when the person has gone, and then nothing more is read or
     *     asked
     */
    AnswerView ask(AskRequest request, Consumer<AskEngine.Work> progress) {
        String refusal = questions.refusal();
        if (refusal != null) {
            return refused(refusal, request.conversationId());
        }
        Principal me = CurrentPrincipal.require();
        Conversation c = conversations.take(request.conversationId(), TenantContext.require(), me.userId());
        try {
            return ask(request, me, c, progress);
        } catch (ApiException e) {
            if (e.status() == HttpStatus.FORBIDDEN) {
                return simple("not_allowed", null, c, NOT_ALLOWED, null);
            }
            throw e;
        } finally {
            conversations.give(c);
        }
    }

    private AnswerView ask(AskRequest request, Principal me, Conversation c, Consumer<AskEngine.Work> progress) {
        AskLookups lookups =
                new AskLookups(records, performance, watch, me::hasPermission, c.codes::type, request.branchId());
        Map<String, UUID> chosen = request.chosen() == null
                ? c.picked(null, null)
                : c.picked(request.chosen().word(), request.chosen().id());
        AskQuestion.Cleaned cleaned = AskQuestion.clean(request.question(), records.directory(), c.codes, chosen);
        if (cleaned.choice() != null && cleaned.change()) {
            // Whoever is meant, it cannot be done here: asking "who do you mean" first would promise that it can.
            return simple("cannot", null, c, AskPrompt.Cannot.CHANGE.text, "loans");
        }
        if (cleaned.choice() != null) {
            return choose(cleaned.choice(), lookups.reach(), c);
        }
        c.understood();
        if (cleaned.foreign()) {
            return simple("language", null, c, LANGUAGE, null);
        }
        Question question = questions.open(me.userId());
        if (question.refused() != null) {
            return refused(question.refused(), c.id);
        }
        AskEngine engine = new AskEngine(lookups, c.codes, mapper, progress);
        Outcome o;
        try {
            // The first word to the person may already find them gone: from here on the question is always closed.
            progress.accept(AskEngine.Work.now(AskPrompt.READING));
            o = engine.ask(question, cleaned.sent(), c.turns());
        } catch (Left e) {
            question.close("stopped", null, engine.ran(), List.of());
            throw e;
        } catch (RuntimeException e) {
            // The type only: a message can quote a record.
            log.error("ask failed internally error={}", e.getClass().getSimpleName());
            question.close("failed", "internal_error", engine.ran(), List.of());
            return simple("failed", "internal_error", c, AskShown.FAILED, "insights");
        }
        question.close(o.kind(), o.reason(), o.lookups(), o.said());
        c.add(new Turn(cleaned.sent(), AskShown.told(o, engine::coded)));
        Shown shown = AskShown.of(o, cleaned, lookups.reach().everything(), c.codes, records::names);
        // Read only now, for the screen alone: the model and the conversation never hold a phone number.
        Map<UUID, Contact> contacts =
                records.contacts(IntStream.range(0, o.lines().size())
                        .filter(i -> o.lines().get(i).about().equals(CALL))
                        .mapToObj(i -> shown.lines().get(i).rows().stream())
                        .flatMap(rows -> rows)
                        .filter(r -> r.link() != null && r.link().id() != null)
                        .map(r -> r.link().id())
                        .toList());
        List<LineView> lines = new ArrayList<>();
        for (int i = 0; i < shown.lines().size(); i++) {
            AskShown.ShownLine l = shown.lines().get(i);
            Line of = o.lines().get(i);
            lines.add(new LineView(
                    l.text(),
                    l.table() == null
                            ? null
                            : new AskApi.TableView(
                                    lookups.reach().currency(),
                                    l.table().heads(),
                                    l.table().rows().stream()
                                            .map(r -> new AskApi.TableRowView(r.label(), r.amounts()))
                                            .toList()),
                    l.rows().stream()
                            .map(r -> new RowView(
                                    r.text(),
                                    link(r.link(), me),
                                    of.about().equals(CALL) && r.link() != null
                                            ? call(contacts.get(r.link().id()))
                                            : null))
                            .toList(),
                    link(l.link(), me),
                    of.about().equals("late_say") ? quoted(l.text()) : null,
                    of.about().equals(CALL)));
        }
        return new AnswerView(
                o.kind(),
                o.reason(),
                question.id(),
                c.id,
                shown.before(),
                // Under a sentence that says it cannot, a figure standing large would be taken for the answer.
                shown.before() != null || o.lines().isEmpty()
                        ? null
                        : o.lines().getFirst().figure(),
                lines,
                shown.after(),
                link(shown.link(), me),
                shown.step() == null
                        ? null
                        : new RowView(shown.step().text(), link(shown.step().link(), me), null),
                shown.notes(),
                null,
                questions.left() < 1 ? List.of() : AskNext.of(o, known(lookups.reach(), me)),
                o.lines().isEmpty() ? null : counted(lookups.reach(), o.lines().getFirst()),
                questions.left());
    }

    private static CallView call(Contact c) {
        return c == null ? null : new CallView(c.name(), c.phone());
    }

    private static LinkView link(Link link, Principal me) {
        if (link == null) {
            return null;
        }
        String needs = SCREENS.get(link.screen());
        return needs == null || me.hasPermission(needs)
                ? new LinkView(link.screen(), link.id(), link.branch(), link.officer())
                : null;
    }

    /** The words between the first and the last quote: a message to copy. */
    private static String quoted(String text) {
        int from = text.lastIndexOf(": \"");
        return from < 0 || !text.endsWith("\"") ? null : text.substring(from + 3, text.length() - 1);
    }

    private AnswerView refused(String reason, UUID conversation) {
        return new AnswerView(
                "refused",
                reason,
                null,
                conversation,
                refusal(reason),
                null,
                List.of(),
                null,
                new LinkView("insights", null, null, null),
                null,
                List.of(),
                null,
                List.of(),
                null,
                0);
    }

    private AnswerView simple(String kind, String reason, Conversation c, String text, String screen) {
        return new AnswerView(
                kind,
                reason,
                null,
                c.id,
                text,
                null,
                List.of(),
                null,
                screen == null ? null : new LinkView(screen, null, null, null),
                null,
                List.of(),
                null,
                List.of(),
                null,
                questions.left());
    }

    /** The people or places a name may mean, with what tells them apart. */
    private AnswerView choose(AskQuestion.Choice choice, Reach reach, Conversation c) {
        List<AskQuestion.Candidate> fits = choice.candidates();
        boolean many = fits.size() > OPTIONS;
        Map<UUID, Long> owed = records.running(null).stream()
                .collect(java.util.stream.Collectors.groupingBy(
                        Running::memberId, java.util.stream.Collectors.summingLong(Running::owedMinor)));
        List<OptionView> options = fits.stream()
                .limit(OPTIONS)
                .map(f -> new OptionView(
                        f.id(),
                        f.name(),
                        switch (f.kind()) {
                            case 'O' -> "Works for you";
                            case 'B' -> "Branch";
                            default ->
                                (owed.containsKey(f.id())
                                                ? "Owes " + Money.display(owed.get(f.id()), reach.currency())
                                                : reach.everything()
                                                        ? "No running loan"
                                                        : "No running loan you can see")
                                        + (reach.branches().size() > 1
                                                        && reach.branches().containsKey(f.branchId())
                                                ? ", " + reach.branches().get(f.branchId())
                                                : "");
                        }))
                .toList();
        return new AnswerView(
                "choose",
                null,
                null,
                c.id,
                fits.size() == 1
                        ? "Do you mean " + fits.getFirst().name() + "?"
                        : many
                                ? "More than " + OPTIONS + " names fit \"" + choice.word()
                                        + "\". Pick one, or type the full name."
                                : "Who do you mean by \"" + choice.word() + "\"?",
                null,
                List.of(),
                null,
                null,
                null,
                List.of(),
                new ChoiceView(choice.word(), options),
                List.of(),
                null,
                questions.left());
    }

    boolean wrong(UUID questionId) {
        return questions.wrong(questionId, CurrentPrincipal.require().userId());
    }
}
