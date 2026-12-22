package com.rincoltech.bms.core.help.internal;

import static org.assertj.core.api.Assertions.assertThat;

import com.rincoltech.bms.core.help.FigureQuestions.Answer;
import com.rincoltech.bms.core.help.FigureQuestions.Link;
import com.rincoltech.bms.core.help.FigureQuestions.Result;
import java.util.Map;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

/**
 * The words a question about figures may hold (FR-AIA-11, ADR-176, ADR-209, issue #1364): what owners type every day passes, and
 * a name still stops the whole question, whatever case it is typed in. Fabricated places; the names are common given and family
 * names, nobody's in particular.
 */
class FigureQuestionWordsTest {

    static final Map<String, String> PLACES = Map.of("B1", "Zorvex Branch", "B2", "Quillam");

    static FigureQuestionsService.Vetted vet(String question, Map<String, String> places) {
        return FigureQuestionsService.vet(FigureQuestionsService.coded(question, places), places);
    }

    @ParameterizedTest
    @ValueSource(
            strings = {
                "How much money is out on loan?",
                "How much do they still owe?",
                "How much money do people owe me right now?",
                "How much is still not paid back?",
                "How many loans did we give out this month?",
                "How many borrowers haven't paid this week?",
                "Who hasn't paid yet?",
                "What's our total outstanding loan balance?",
                "How much interest did we get last month?",
                "How much did customers repay between Monday and Friday?",
                "How much came in yesterday?",
                "How much money went out last week?",
                "Which loans are overdue for more than 30 days?",
                "How much is in arrears at Quillam?",
                "Are we doing better than last month?",
                "How much should we collect before the end of the month?",
                "How much did members save in November?",
                "How much savings do we have in total?",
                "Did we lend more money this year than last year?",
                "Is the money coming in going up or down?",
                "How much have clients paid back since January?",
                "What percentage of loans are late?",
                "How much did we sell today, cash and mobile money?",
                "How much profit did I make after expenses?",
                "What did the shop sell in the morning?",
                "How much did we spend on rent and transport?",
                "What is my stock worth?",
                "How much do buyers owe us altogether?",
                "Which shop sold the most over the weekend?",
                "Why are sales low this week?",
                "How much did we bank in the first week of December?",
                "Can you tell me how much we've collected so far?",
                "I don't know how much we're owed, please show me",
                "How much was written off this quarter?",
                "How many instalments were missed last month?"
            })
    void frAia11_anOrdinaryQuestionIsSent(String question) {
        FigureQuestionsService.Vetted vetted = vet(question, PLACES);
        assertThat(vetted.stoppedBy()).as(question).isNull();
        assertThat(vetted.sent()).as(question).isNotBlank().doesNotContainIgnoringCase("quillam");
    }

    @ParameterizedTest
    @ValueSource(
            strings = {
                "Okello",
                "Nakato",
                "Mukasa",
                "Namubiru",
                "Wasswa",
                "Babirye",
                "Akello",
                "Opio",
                "Tumusiime",
                "Atim",
                "Kato",
                "Mugisha",
                "Ainembabazi",
                "John",
                "Mary",
                "Moses",
                "Sarah",
                "Peter",
                "Ali",
                "Fatuma",
                "Sam",
                "Don",
                "Grace",
                "Hope",
                "Joy",
                "Peace",
                "Gift",
                "Patience",
                "Mercy",
                "Faith",
                "Rose",
                "Happy",
                "Bright",
                "Innocent",
                "Precious",
                "Blessing",
                "Charity",
                "Comfort",
                "Lucky",
                "Prosper",
                "Given",
                "Mark",
                "Bill",
                "Grant",
                "Rich",
                "Frank",
                "Penny",
                "Dawn",
                "Early",
                "Price",
                "Long",
                "Young",
                "Major",
                "King",
                "Haven"
            })
    void frAia11_aNameStillStopsTheWholeQuestionInAnyCase(String name) {
        for (String typed : new String[] {name, name.toLowerCase(), name.toUpperCase()}) {
            for (String question : new String[] {
                "How much does " + typed + " still owe?",
                typed + "'s loan balance",
                "money out to " + typed + " and others",
                "why haven't they paid, is it " + typed + "?"
            }) {
                FigureQuestionsService.Vetted vetted = vet(question, PLACES);
                assertThat(vetted.sent()).as(question).isNull();
                assertThat(vetted.stoppedBy()).as(question).isEqualTo(typed);
            }
        }
    }

    @Test
    void frAia11_noWordOfTheListLooksLikeACodeOrIsWrittenInCapitals() {
        assertThat(FigureQuestionsService.VOCABULARY).allMatch(w -> w.equals(w.toLowerCase()));
        assertThat(FigureQuestionsService.VOCABULARY).noneMatch(w -> w.matches("[a-z][0-9]{1,3}"));
    }

    @Test
    void frAia11_shortFormsAreSpelledOutSoNoHalfWordIsLeft() {
        assertThat(vet("Who hasn't paid?", PLACES).sent()).isEqualTo("who has not paid");
        assertThat(vet("we can\u2019t see what they\u2019ve paid", PLACES).sent())
                .isEqualTo("we not see what they paid");
        // Not a short form: the letters before the apostrophe are a name's and are still read.
        assertThat(vet("what does O'Day owe", PLACES).stoppedBy()).isEqualTo("O");
    }

    @Test
    void frAia11_anOrdinaryWordInAPlacesNameStillStandsForThatPlace() {
        Map<String, String> one = Map.of("S1", "Main Street Shop", "S2", "Quillam");
        assertThat(vet("how much did the main shop sell?", one).sent()).isEqualTo("how much did the S1 shop sell");
        // In two names it could be either: asking about every shop instead would be a wrong answer, so nothing is sent.
        Map<String, String> two = Map.of("S1", "Main Street Shop", "S2", "Main Road Shop");
        assertThat(vet("how much did the main shop sell?", two).stoppedBy()).isEqualTo("main");
        assertThat(vet("how much did we sell?", two).sent()).isEqualTo("how much did we sell");
    }

    @Test
    void frAia11_aRefusalShowsTheWordAndSaysWhatToDoNextAndKeepsTheWordOutOfTheLog() {
        Result refused = Result.notSent("brontu");
        Answer answer = Answer.unanswered(refused, new Link("/staff/insights", "Insights"));
        assertThat(answer.reason()).isEqualTo("not_sent");
        assertThat(answer.answer())
                .startsWith("Your question was not sent.")
                .contains("\"brontu\"")
                .contains("Take it out or use an everyday word, then ask again.");
        assertThat(refused.toString()).doesNotContain("brontu");
        assertThat(new FigureQuestionsService.Vetted(null, "brontu").toString()).doesNotContain("brontu");
        // A very long word is cut; a question with no word at all still says what to do.
        assertThat(Answer.unanswered(Result.notSent("x".repeat(300)), null).answer())
                .hasSizeLessThan(260);
        assertThat(Answer.unanswered(Result.notSent(null), null).answer()).contains("Type it again in plain words");
    }
}
