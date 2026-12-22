package com.rincoltech.bms.retail.catalogue.internal;

import static org.assertj.core.api.Assertions.assertThat;

import com.rincoltech.bms.retail.catalogue.internal.CatalogueApi.Category;
import com.rincoltech.bms.retail.catalogue.internal.NamingApi.Suggestion;
import com.rincoltech.bms.retail.catalogue.internal.NamingApi.TidyRow;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

/**
 * Issue #1207 slice 1 (ADR-186, FR-RET-130, FR-AIA-12): the free checks while a category is named, the rows of Tidy my
 * names, and the checks every model answer passes before anything of it is shown. No database, no model.
 */
class NamingServiceTest {

    static final JsonMapper JSON = JsonMapper.builder().build();

    static Category category(String name, int items) {
        return new Category(UUID.randomUUID(), name, true, "TST", "TST-0001", items, 1);
    }

    static JsonNode json(String text) {
        return JSON.readTree(text);
    }

    @Test
    void aDuplicateCategoryIsOfferedAndAShoutingNameTidied() {
        Category hotplate = category("Hotplate", 4);
        List<Suggestion> s = NamingService.categoryChecks("HOTPLATES", List.of(hotplate, category("Kettles", 2)));
        assertThat(s).extracting(Suggestion::type).containsExactly("existing", "tidy");
        assertThat(s.get(0).existingId()).isEqualTo(hotplate.id());
        assertThat(s.get(1).value()).isEqualTo("Hotplates");
        assertThat(NamingService.categoryChecks("Irons", List.of(hotplate))).isEmpty();
    }

    @Test
    void tidyMergesIntoTheCategoryWithMostItemsAndRenamesShoutingNames() {
        Category one = category("Hotplate", 1);
        Category many = category("HOTPLATES", 9);
        Category loud = category("FLATIRONS", 3);
        NamingRepository.Item item =
                new NamingRepository.Item(UUID.randomUUID(), "Solar Bulb 5 Wts", 2, loud.id(), "FLATIRONS");
        List<TidyRow> rows = NamingService.ruleRows(List.of(one, many, loud), List.of(item));
        assertThat(rows)
                .extracting(TidyRow::action, TidyRow::fromName, TidyRow::intoName, TidyRow::newName)
                .containsExactly(
                        org.assertj.core.groups.Tuple.tuple("merge_category", "Hotplate", "HOTPLATES", null),
                        org.assertj.core.groups.Tuple.tuple("rename_category", "HOTPLATES", null, "Hotplates"),
                        org.assertj.core.groups.Tuple.tuple("rename_category", "FLATIRONS", null, "Flatirons"),
                        org.assertj.core.groups.Tuple.tuple("rename_item", "Solar Bulb 5 Wts", null, "Solar Bulb 5 W"));
        assertThat(rows).extracting(TidyRow::source).containsOnly("rules");
    }

    @Test
    void aModelAnswerKeepsOnlyNamesThatPassOurChecks() {
        List<Category> shop = List.of(category("Blenders", 2), category("Kettles", 1));
        List<Suggestion> s = NamingService.readCategory(json("""
            {"looks_like_product": true, "parent_group": "blenders", "corrected_name": null,
             "standard_groups": ["Irons", "Kettles", "Phones 2025", "<script>", "Irons", "Fans"]}
            """), "Panda Blender", shop);
        assertThat(s)
                .extracting(Suggestion::type, Suggestion::value)
                .containsExactly(
                        org.assertj.core.groups.Tuple.tuple("parent", null),
                        org.assertj.core.groups.Tuple.tuple("group", "Irons"),
                        org.assertj.core.groups.Tuple.tuple("group", "Fans"));
        assertThat(s.get(0).existingId()).isEqualTo(shop.get(0).id());
        // Not the object asked for: refused whole.
        assertThat(NamingService.readCategory(json("{\"groups\": []}"), "Irons", shop))
                .isNull();
    }

    @Test
    void aNameFromTheModelMayNotAddOrChangeANumber() {
        assertThat(NamingService.checkedName("mukwano cooking oil 1.75 L", "Mukwano oil 1.75 litres"))
                .isEqualTo("Mukwano Cooking Oil 1.75 L");
        assertThat(NamingService.checkedName("Mukwano Cooking Oil 3 L", "Mukwano oil 1.75 litres"))
                .isNull();
        assertThat(NamingService.checkedName("Itel Phone 2160", "Intel 2160")).isEqualTo("Itel Phone 2160");
        assertThat(NamingService.checkedName("Kettles 2", "")).isNull();
        assertThat(NamingService.checkedName(
                        "A name that is far too long for a shop to ever write on a price list", ""))
                .isNull();
    }

    @Test
    void falseLookalikesAreNeverMergedAndAGroupHoldsOnlyNamesAllTheSame() {
        Category shirts = category("Shirts", 4);
        Category skirts = category("Skirts", 2);
        Category cable = category("Cable", 5);
        Category cables = category("Cables", 1);
        Category table = category("Table", 3);
        List<TidyRow> rows = NamingService.ruleRows(List.of(shirts, skirts, cable, cables, table), List.of());
        assertThat(rows)
                .extracting(TidyRow::action, TidyRow::fromName, TidyRow::intoName)
                .containsExactly(org.assertj.core.groups.Tuple.tuple("merge_category", "Cables", "Cable"));
    }

    @Test
    void aRefusalReadsAsItsOwnStatus() {
        assertThat(NamingAi.status(com.rincoltech.bms.core.ai.AiGateway.Reason.INPUT_REFUSED))
                .isEqualTo("refused");
        assertThat(NamingAi.status(com.rincoltech.bms.core.ai.AiGateway.Reason.TENANT_TOKEN_CAP))
                .isEqualTo("daily_cap");
        assertThat(NamingAi.status(com.rincoltech.bms.core.ai.AiGateway.Reason.PLATFORM_COST_CAP))
                .isEqualTo("daily_cap");
        assertThat(NamingAi.status(com.rincoltech.bms.core.ai.AiGateway.Reason.NOT_ENABLED))
                .isEqualTo("off");
        assertThat(NamingAi.status(com.rincoltech.bms.core.ai.AiGateway.Reason.TIMEOUT))
                .isEqualTo("unavailable");
    }

    /** ADR-209: each kind of question has a strict schema, and it is the shape its own prompt ends with. */
    @Test
    void everyKindHasAStrictSchemaOfTheShapeOfItsPrompt() {
        java.util.Map<String, String> prompts = java.util.Map.of(
                "category", NamingAi.CATEGORY,
                "item", NamingAi.ITEM,
                "tidy_categories", NamingAi.TIDY_CATEGORIES,
                "tidy_items", NamingAi.TIDY_ITEMS);
        assertThat(NamingAi.SCHEMAS.keySet()).isEqualTo(prompts.keySet());
        prompts.forEach((kind, prompt) -> com.rincoltech.bms.core.ai.AnswerSchemas.check(
                NamingAi.SCHEMAS.get(kind),
                prompt.substring(prompt.indexOf("Reply exactly: ") + "Reply exactly: ".length())));
    }
}
