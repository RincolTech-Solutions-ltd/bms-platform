package com.rincoltech.bms.retail.catalogue.internal;

import static org.assertj.core.api.Assertions.assertThat;

import com.rincoltech.bms.retail.catalogue.internal.NamingRules.Likeness;
import java.nio.file.Path;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

/**
 * Issue #1207 slice 1 (ADR-186, FR-RET-130): the free naming checks, from the cases the PWA's naming-rules.test.ts
 * reads too.
 */
class NamingRulesTest {

    static final JsonNode CASES = JsonMapper.builder()
            .build()
            .readTree(Path.of("../fixtures/retail/naming-1207.json").toFile());

    @Test
    void oneCategoryOrItemTwiceIsFoundWhateverTheCasePluralPunctuationOrAFewLetters() {
        for (JsonNode c : CASES.get("same")) {
            String a = c.get(0).asString();
            String b = c.get(1).asString();
            assertThat(NamingRules.likeness(a, b)).as(a + " / " + b).isEqualTo(Likeness.SAME);
            assertThat(NamingRules.likeness(b, a)).as(b + " / " + a).isEqualTo(Likeness.SAME);
        }
    }

    @Test
    void aKindOfAnExistingNameIsRelatedAndADifferentThingNeverIs() {
        for (JsonNode c : CASES.get("related")) {
            assertThat(NamingRules.likeness(c.get(0).asString(), c.get(1).asString()))
                    .as(c.toString())
                    .isEqualTo(Likeness.RELATED);
        }
        for (String list : new String[] {"different", "left_to_ai"}) {
            for (JsonNode c : CASES.get(list)) {
                assertThat(NamingRules.likeness(c.get(0).asString(), c.get(1).asString()))
                        .as(c.toString())
                        .isNull();
            }
        }
    }

    @Test
    void shoutingCapitalsAreTidiedAndCodesKept() {
        for (JsonNode c : CASES.get("caps")) {
            assertThat(com.rincoltech.bms.retail.catalogue.CatalogueNames.display(
                            NamingRules.tidyCapitals(c.get("typed").asString())))
                    .as(c.get("typed").asString())
                    .isEqualTo(c.get("tidy").asString());
        }
    }

    @Test
    void aUnitAfterANumberTakesItsShortForm() {
        for (JsonNode c : CASES.get("units")) {
            assertThat(NamingRules.normaliseUnits(c.get("typed").asString()))
                    .as(c.get("typed").asString())
                    .isEqualTo(c.get("tidy").asString());
        }
    }

    @Test
    void theTidyNameIsOfferedOnlyWhenItDiffersFromWhatSavingStores() {
        for (JsonNode c : CASES.get("tidy")) {
            assertThat(NamingRules.tidy(c.get("typed").asString()))
                    .as(c.get("typed").asString())
                    .isEqualTo(c.get("tidy").asString());
        }
        assertThat(NamingRules.suggestion("POWER BANK")).isEqualTo("Power Bank");
        assertThat(NamingRules.suggestion("itel T102")).isNull();
        assertThat(NamingRules.suggestion(" ")).isNull();
    }
}
