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
 * The words a question about figures may hold (FR-AIA-11, ADR-176, ADR-210, issue #1364): what owners type every day passes, and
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
                "Haven",
                "Said",
                "Among",
                "Too",
                "Night",
                "Never",
                "Million",
                "Nothing",
                "Momo",
                "Amin",
                "Noor",
                "Hassan",
                "Juma",
                "Musa",
                "Yusuf",
                "Ismail",
                "Aisha",
                "Zainab",
                "Rehema",
                "Neema",
                "Baraka",
                "Sang",
                "Aber",
                "Apio",
                "Deng"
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

    // Issue #1364: a phone or ID number never passes, however it is split or spelled; every number here is made up.
    @ParameterizedTest
    @ValueSource(
            strings = {
                "How much does 07 72 12 34 56 owe?",
                "How much does 0772123456 owe?",
                "How much does 0772 123 456 owe?",
                "loan for 04 14 12 34 56",
                "loan for 77 21 23 45 6",
                "loan for 7 7 2 1 2 3 4 5 6",
                "how much does +256 772 123 456 owe",
                "how much does +25 67 72 12 34 56 owe",
                "how much does 25-67-72-12-34-56 owe",
                "how much does 07.72.12.34.56 owe",
                "balance of seven seven two one two three four five six",
                "balance of 07 seven two 12 three four five six",
                "balance of 77 two 12 thirty four 5 six",
                "how much does 07 and 72 and 12 and 34 and 56 owe",
                "how much does 77 or 21 or 23 or 45 or 6 owe",
                "loan of 90 01 23 45 67 89 01",
                "loan of 12345678",
                "loan 07",
                "loan 17 12 2026 77 21",
                "loan for 772 123 456",
                "loan for 772,123,456",
                "how much does 772 123 owe",
                "balance of 1234",
                "loan 07-12-23-11-05",
                "loan 07/12/23 and 11/05",
                "loan 07/12 23/11 05",
                "loan 07/12 and 23/11 and 05",
                "loan 77 21 23 45 6 days",
                "loan 7/12 and 34 56 78",
                "loans over 500,000",
                "loans over 1,250,000",
                "loan for 256 772 12 34 56",
                "loan for seven seventy two twelve thirty four fifty six"
            })
    void frAia11_aPhoneOrIdNumberInAnyFormIsNeverSent(String question) {
        FigureQuestionsService.Vetted vetted = vet(question, PLACES);
        assertThat(vetted.sent()).as(question).isNull();
        assertThat(Answer.unanswered(Result.notSent(vetted.stoppedBy()), null).answer())
                .as(question)
                .contains("could be a phone, ID or account number")
                .contains("then ask again");
    }

    @ParameterizedTest
    @ValueSource(
            strings = {
                "How many loans are more than 30 days late?",
                "How much was due in the last 30, 60 and 90 days?",
                "How much did we collect on 5 December 2026?",
                "How much did we collect on 05 December?",
                "How much did we collect on 17/12/2026?",
                "How much did we lend between 1 and 15 November 2026?",
                "How much did we sell between 10 December and 25 December, and 10 November and 25 November?",
                "Did we lend more in 2026 than in 2025?",
                "sales 2025 2026",
                "How many loans over five hundred thousand did we give this year?",
                "How much did the two shops sell in the last three months?",
                "What are the top 10 loans of the first quarter?",
                "How many loans are 180 days late?",
                "How many loans are 30 or 180 days late?",
                "loans over 300 thousand",
                "How much fell due in the last 7, 14, 30 and 60 days?",
                "How much did we collect on 05/12?",
                "How much did we collect between 1-12 and 15-12?",
                "How much did we collect between 01/12/26 and 15/12/26?",
                "Top 5 loans between 05/12 and 15/12",
                "How many loans over fifty thousand are 90 days late?"
            })
    void frAia11_anOrdinaryAmountDateOrCountStillPasses(String question) {
        FigureQuestionsService.Vetted vetted = vet(question, PLACES);
        assertThat(vetted.stoppedBy()).as(question).isNull();
        assertThat(vetted.sent()).as(question).isNotBlank();
    }

    // "Were" is a verb and a common family name. As the verb it is read and left out; as anything else the question
    // stops,
    // so nobody gets the whole business's total for one person's.
    @ParameterizedTest
    @ValueSource(
            strings = {
                "how many loans were late",
                "How much were sales last week?",
                "What were our expenses in May?",
                "Were sales better this week?",
                "how many were paid on time",
                "HOW MANY LOANS WERE LATE"
            })
    void frAia11_wereAsAVerbIsReadAndNeverSent(String question) {
        assertThat(vet(question, PLACES).sent()).as(question).isNotBlank().doesNotContain("were");
    }

    @ParameterizedTest
    @ValueSource(
            strings = {
                "How much did Were pay in May?",
                "how much did were pay in may",
                "how much does were owe",
                "were owes how much",
                "Were's loan balance",
                "loan of were",
                "loans to Were",
                "which loans Were took",
                "how much have customers and were paid"
            })
    void frAia11_wereThatMayBeAPersonStopsTheQuestion(String question) {
        FigureQuestionsService.Vetted vetted = vet(question, PLACES);
        assertThat(vetted.sent()).as(question).isNull();
        assertThat(vetted.stoppedBy()).isEqualToIgnoringCase("were");
    }

    @Test
    void frAia11_theRefusalOfANumberGivesItsTrueReasonAndTheWayRound() {
        String figures = Answer.unanswered(
                        Result.notSent(vet("loans over 500,000", PLACES).stoppedBy()), null)
                .answer();
        assertThat(figures).contains("numbers in figures that are long").contains("Write an amount in words");
        assertThat(vet("loans over five hundred thousand", PLACES).sent())
                .isEqualTo("loans over five hundred thousand");
        String spelled = Answer.unanswered(
                        Result.notSent(vet("balance of seven seven two one two three four five six", PLACES)
                                .stoppedBy()),
                        null)
                .answer();
        assertThat(spelled).doesNotContain("figures").contains("could be a phone, ID or account number");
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
