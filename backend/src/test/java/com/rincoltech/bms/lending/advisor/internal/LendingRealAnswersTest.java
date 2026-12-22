package com.rincoltech.bms.lending.advisor.internal;

import static org.assertj.core.api.Assertions.assertThat;

import com.rincoltech.bms.core.ai.CheckedCall.Verdict;
import com.rincoltech.bms.core.ai.LlmClient;
import com.rincoltech.bms.core.ai.internal.RealAnswers;
import com.rincoltech.bms.core.ai.internal.RealAnswers.Judged;
import com.rincoltech.bms.lending.advisor.MadeUpPortfolios;
import com.rincoltech.bms.lending.insights.LendingPerformance.ExpenseKind;
import com.rincoltech.bms.lending.insights.LendingPerformance.Figures;
import com.rincoltech.bms.lending.insights.LendingPerformance.Officer;
import com.rincoltech.bms.lending.insights.LendingPerformance.PeriodFacts;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.List;
import java.util.Random;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import tools.jackson.databind.json.JsonMapper;

/** Real answers for the lending morning brief and Explain this (issue #1371); see {@link RealAnswers} for how to run it. */
@EnabledIfEnvironmentVariable(named = RealAnswers.KEY, matches = ".+")
class LendingRealAnswersTest {

    @Test
    void theMorningBrief() throws Exception {
        assertThat(RealAnswers.run("brief", briefs(RealAnswers.cases())).goodEnough())
                .isTrue();
    }

    @Test
    void explainThis() throws Exception {
        assertThat(RealAnswers.run("lending_explain", periods(RealAnswers.cases()))
                        .goodEnough())
                .isTrue();
    }

    static List<RealAnswers.Case> briefs(int n) {
        return MadeUpPortfolios.of(n).stream()
                .map(p -> {
                    AliasedFacts facts = AliasedFacts.of(p.facts());
                    return new RealAnswers.Case(p.name(), PromptBuilder.brief(facts), answer -> {
                        NumericValidator.Result r =
                                StructuredValidator.validate(answer, NumericValidator.Context.of(facts));
                        return new Judged(
                                r.valid(),
                                r.violations().stream()
                                        .map(NumericValidator.Violation::code)
                                        .distinct()
                                        .toList(),
                                r.valid()
                                        ? r.answer().points().stream()
                                                .map(AdvisorAnswer.Point::text)
                                                .toList()
                                        : List.of());
                    });
                })
                .toList();
    }

    static List<RealAnswers.Case> periods(int n) {
        ExplainLendingService service = new ExplainLendingService(
                null, null, null, null, JsonMapper.builder().build());
        List<RealAnswers.Case> out = new ArrayList<>();
        for (int i = 0; i < n; i++) {
            PeriodFacts f = period(i, new Random(2371L + i));
            ExplainLendingService.Facts facts = ExplainLendingService.facts(f);
            out.add(new RealAnswers.Case(
                    String.format("%02d-officers-%d", i + 1, f.officers().size()),
                    new LlmClient.Request(
                            List.of(
                                    new LlmClient.Message("system", ExplainLendingService.INSTRUCTIONS),
                                    new LlmClient.Message("user", facts.text())),
                            ExplainLendingService.MAX_TOKENS,
                            true,
                            ExplainLendingService.SCHEMA),
                    answer -> {
                        Verdict<List<String>> v = service.check(answer, facts);
                        return v.value() == null
                                ? new Judged(false, List.of(v.refusedBy()), List.of())
                                : new Judged(true, List.of(), v.value());
                    }));
        }
        return out;
    }

    private static Figures figures(Random r, long scale, boolean quiet) {
        return new Figures(
                scale * (40 + r.nextInt(60)) * 1000,
                scale * r.nextInt(12) * 1000,
                quiet ? 0 : scale * r.nextInt(6) * 500,
                r.nextInt(4) == 0 ? scale * 3000 : 0,
                r.nextInt(3) == 0 ? scale * 25_000 : 0,
                quiet ? 0 : scale * (10 + r.nextInt(100)) * 1000,
                scale * (300 + r.nextInt(400)) * 1000,
                quiet ? 0 : scale * (200 + r.nextInt(500)) * 1000,
                quiet ? 0 : 1 + r.nextInt((int) Math.min(400, scale)));
    }

    private static PeriodFacts period(int i, Random r) {
        long scale = new long[] {4, 40, 400}[i % 3];
        boolean quiet = i % 7 == 6;
        List<Officer> officers = new ArrayList<>();
        for (int o = 0; o < i % 5; o++) {
            officers.add(new Officer(
                    new UUID(0, o + 1),
                    scale * r.nextInt(200) * 1000,
                    scale * r.nextInt(200) * 1000,
                    scale * r.nextInt(60) * 1000,
                    r.nextInt(80)));
        }
        List<ExpenseKind> kinds = new ArrayList<>();
        if (!quiet) {
            kinds.add(new ExpenseKind("Operating expenses", "operating_expenses", scale * 9000));
            kinds.add(new ExpenseKind("Made-up account", null, scale * 4000));
        }
        LocalDate from = LocalDate.of(2026, 11, 1);
        boolean clean = i % 4 == 3;
        long arrears = clean ? 0 : scale * (20 + r.nextInt(200)) * 1000;
        return new PeriodFacts(
                from,
                LocalDate.of(2026, 11, 30),
                from.minusMonths(1),
                LocalDate.of(2026, 10, 31),
                "UGX",
                figures(r, scale, quiet),
                figures(r, scale, false),
                kinds,
                i % 5 == 4 ? null : Long.valueOf(arrears),
                i % 5 == 4 ? null : Long.valueOf(clean ? 0 : scale * (20 + r.nextInt(200)) * 1000),
                // A period that ended a while ago: arrears have moved since.
                i % 6 == 5 ? arrears * 9 / 10 : arrears,
                clean ? 0 : 1 + r.nextInt(60),
                officers);
    }
}
