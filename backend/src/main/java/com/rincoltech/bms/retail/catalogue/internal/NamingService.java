package com.rincoltech.bms.retail.catalogue.internal;

import com.rincoltech.bms.core.audit.AuditLog;
import com.rincoltech.bms.core.tenancy.ModuleSettings;
import com.rincoltech.bms.kernel.ApiException;
import com.rincoltech.bms.kernel.CurrentPrincipal;
import com.rincoltech.bms.kernel.Principal;
import com.rincoltech.bms.retail.catalogue.CatalogueNames;
import com.rincoltech.bms.retail.catalogue.internal.CatalogueApi.Category;
import com.rincoltech.bms.retail.catalogue.internal.CatalogueApi.Unit;
import com.rincoltech.bms.retail.catalogue.internal.CatalogueApi.UpdateCategoryRequest;
import com.rincoltech.bms.retail.catalogue.internal.CatalogueApi.UpdateProductRequest;
import com.rincoltech.bms.retail.catalogue.internal.NamingApi.Applied;
import com.rincoltech.bms.retail.catalogue.internal.NamingApi.ApplyRequest;
import com.rincoltech.bms.retail.catalogue.internal.NamingApi.ApplyResult;
import com.rincoltech.bms.retail.catalogue.internal.NamingApi.SuggestRequest;
import com.rincoltech.bms.retail.catalogue.internal.NamingApi.Suggestion;
import com.rincoltech.bms.retail.catalogue.internal.NamingApi.Suggestions;
import com.rincoltech.bms.retail.catalogue.internal.NamingApi.TidyAction;
import com.rincoltech.bms.retail.catalogue.internal.NamingApi.TidyBatch;
import com.rincoltech.bms.retail.catalogue.internal.NamingApi.TidyList;
import com.rincoltech.bms.retail.catalogue.internal.NamingApi.TidyRow;
import com.rincoltech.bms.retail.catalogue.internal.NamingRules.Likeness;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.regex.Pattern;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;
import tools.jackson.databind.JsonNode;

/**
 * Consistent names, slice 1 (issue #1207, ADR-186, FR-RET-130, FR-AIA-12): the suggestions while a new category or item
 * is named, and Tidy my names over the ones a business has. The free checks ({@link NamingRules}) always run first; the
 * AI assistant ({@link NamingAi}) is asked only when they found nothing, or, in Tidy my names, only about the names
 * they left, one batch per call. Every suggestion is a chip or a ticked row: nothing changes until the owner taps.
 * Reads run in short transactions of their own and the model call runs with no connection held. A merge moves the items
 * of one category to another and switches the first off with {@code merged_into_id}; nothing is deleted, every change
 * is audited.
 */
@Service
class NamingService {

    private static final Logger log = LoggerFactory.getLogger(NamingService.class);

    static final String MANAGE = "retail.catalogue.manage";
    /**
     * Tidy my names is the owner's: whoever manages the business's settings (the AI assistant's switch is theirs too).
     */
    static final String OWNER = "core.settings.manage";

    static final int BATCH = 25;
    static final int ITEMS_READ = 2000;
    static final int ITEMS_FOR_KIND = 30;
    static final int GROUPS_SHOWN = 5;
    static final int SUGGEST_TOKENS = 300;
    static final int TIDY_TOKENS = 700;
    static final int NAME_MAX = 60;
    /** The fewest words of an item name before the model is asked about it. */
    static final int ITEM_WORDS = 2;
    /**
     * The most Tidy my names calls a business makes in 24 hours, every call reserved counted (answered, failed or still
     * running), so one owner cannot use the caps the brief and Ask BMS share.
     */
    static final int TIDY_BATCHES_A_DAY = 20;

    /**
     * A name the model may give: letters, digits, spaces and the marks a product name uses. Its numbers are checked
     * apart, against the name it came from ({@link #checkedName}).
     */
    private static final Pattern SAFE_NAME = Pattern.compile("[\\p{L}\\p{N} &'.,/()+\\-]{1,60}");

    private static final Pattern NUMBER = Pattern.compile("\\d+(?:[.,]\\d+)?");

    private final CatalogueRepository catalogue;
    private final CatalogueService service;
    private final NamingRepository repo;
    private final NamingAi ai;
    private final ModuleSettings settings;
    private final AuditLog audit;
    private final TransactionTemplate reads;
    private final TransactionTemplate writes;

    NamingService(
            CatalogueRepository catalogue,
            CatalogueService service,
            NamingRepository repo,
            NamingAi ai,
            ModuleSettings settings,
            AuditLog audit,
            PlatformTransactionManager transactions) {
        this.catalogue = catalogue;
        this.service = service;
        this.repo = repo;
        this.ai = ai;
        this.settings = settings;
        this.audit = audit;
        this.reads = new TransactionTemplate(transactions);
        this.reads.setReadOnly(true);
        this.writes = new TransactionTemplate(transactions);
    }

    // ---- While a name is typed -----------------------------------------------------------------------------

    private record Shop(List<Category> categories, List<Unit> units, List<NamingRepository.Item> items, String kind) {

        List<Category> activeCategories() {
            return categories.stream().filter(Category::active).toList();
        }
    }

    private Shop shop(int itemsRead) {
        return reads.execute(s -> new Shop(
                catalogue.categories(),
                catalogue.units().stream().filter(Unit::active).toList(),
                repo.plainItems(itemsRead),
                settings.group("retail").get("profile") instanceof String k ? k.replace('_', ' ') : null));
    }

    /** The free checks, then, only when they found nothing, the AI assistant. Never a refusal for a name. */
    Suggestions suggest(SuggestRequest r) {
        String typed = r.name().strip();
        boolean category = "category".equals(r.kind());
        Shop shop = shop(category ? ITEMS_FOR_KIND : ITEMS_READ);
        List<Suggestion> checks = category ? categoryChecks(typed, shop) : itemChecks(typed, shop);
        // An item name of one word is still being typed (Mukwano, then Mukwano Cooking Oil): the model waits for a
        // second word.
        if (!checks.isEmpty() || (!category && NamingRules.words(typed).size() < ITEM_WORDS)) {
            return new Suggestions(checks, List.of(), "skipped");
        }
        UUID asker = CurrentPrincipal.require().userId();
        if (category) {
            NamingAi.Answer<List<Suggestion>> a = ai.ask(
                    "category",
                    NamingAi.CATEGORY,
                    categoryQuestion(typed, shop),
                    SUGGEST_TOKENS,
                    asker,
                    node -> readCategory(node, typed, shop));
            return new Suggestions(List.of(), a.value() == null ? List.of() : a.value(), a.status());
        }
        NamingAi.Answer<List<Suggestion>> a = ai.ask(
                "item",
                NamingAi.ITEM,
                itemQuestion(typed, shop),
                SUGGEST_TOKENS,
                asker,
                node -> readItem(node, typed, shop));
        return new Suggestions(List.of(), a.value() == null ? List.of() : a.value(), a.status());
    }

    static List<Suggestion> categoryChecks(String typed, List<Category> categories) {
        List<Suggestion> out = new ArrayList<>();
        Category related = null;
        for (Category c : categories) {
            if (!c.active() || CatalogueNames.nameKey(c.name()).equals(CatalogueNames.nameKey(typed))) {
                continue;
            }
            Likeness l = NamingRules.likeness(typed, c.name());
            if (l == Likeness.SAME) {
                out.add(new Suggestion("existing", c.name() + " already exists.", null, c.id()));
                break;
            }
            if (l == Likeness.RELATED && related == null) {
                related = c;
            }
        }
        if (out.isEmpty() && related != null) {
            out.add(new Suggestion("related", "Looks like " + related.name() + ".", null, related.id()));
        }
        String tidy = NamingRules.suggestion(typed);
        if (tidy != null) {
            out.add(new Suggestion("tidy", "Use " + tidy + "?", tidy, null));
        }
        return out;
    }

    private static List<Suggestion> categoryChecks(String typed, Shop shop) {
        return categoryChecks(typed, shop.categories());
    }

    private static List<Suggestion> itemChecks(String typed, Shop shop) {
        List<Suggestion> out = new ArrayList<>();
        for (NamingRepository.Item i : shop.items()) {
            if (!CatalogueNames.nameKey(i.name()).equals(CatalogueNames.nameKey(typed))
                    && NamingRules.likeness(typed, i.name()) == Likeness.SAME) {
                out.add(new Suggestion("existing", i.name() + " already exists.", null, i.id()));
                break;
            }
        }
        String tidy = NamingRules.suggestion(typed);
        if (tidy != null) {
            out.add(new Suggestion("tidy", "Use " + tidy + "?", tidy, null));
        }
        return out;
    }

    private static String kindLine(Shop shop) {
        return "Kind of business: " + (shop.kind() == null ? "a shop" : shop.kind()) + ".\n";
    }

    private static String categoryQuestion(String typed, Shop shop) {
        return kindLine(shop)
                + "Existing categories: "
                + names(shop.activeCategories().stream().map(Category::name).toList()) + ".\n"
                + "Some items: "
                + names(shop.items().stream().map(NamingRepository.Item::name).toList()) + ".\n"
                + "New category: " + typed + "\n";
    }

    private static String itemQuestion(String typed, Shop shop) {
        return kindLine(shop)
                + "Categories: "
                + names(shop.activeCategories().stream().map(Category::name).toList()) + ".\n"
                + "Units: " + names(shop.units().stream().map(Unit::name).toList()) + ".\n"
                + "New item: " + typed + "\n";
    }

    private static String names(List<String> names) {
        return names.isEmpty() ? "none yet" : String.join("; ", names);
    }

    /**
     * A name of the model's that may be shown: safe characters, at most 60, and only the numbers of the name it came
     * from.
     */
    static String checkedName(JsonNode node, String field, String from) {
        JsonNode v = node.path(field);
        return v.isString() ? checkedName(v.asString(""), from) : null;
    }

    static String checkedName(String given, String from) {
        String s = given.replaceAll("\\s+", " ").strip();
        if (s.isEmpty() || !SAFE_NAME.matcher(s).matches()) {
            return null;
        }
        if (from != null && !numbers(s).equals(numbers(NamingRules.normaliseUnits(from)))) {
            return null;
        }
        return CatalogueNames.display(s);
    }

    private static List<String> numbers(String s) {
        List<String> out = new ArrayList<>();
        java.util.regex.Matcher m = NUMBER.matcher(s);
        while (m.find()) {
            out.add(m.group().replace(',', '.'));
        }
        out.sort(Comparator.naturalOrder());
        return out;
    }

    private static Optional<Category> category(Shop shop, String name) {
        if (name == null) {
            return Optional.empty();
        }
        String key = CatalogueNames.nameKey(name);
        return shop.activeCategories().stream()
                .filter(c -> CatalogueNames.nameKey(c.name()).equals(key)
                        || NamingRules.likeness(c.name(), name) == Likeness.SAME)
                .findFirst();
    }

    /** The model's category answer, checked; null when it is not the object asked for. */
    static List<Suggestion> readCategory(JsonNode node, String typed, List<Category> categories) {
        return readCategory(node, typed, new Shop(categories, List.of(), List.of(), null));
    }

    private static List<Suggestion> readCategory(JsonNode node, String typed, Shop shop) {
        if (!node.path("looks_like_product").isBoolean()
                || !node.path("standard_groups").isArray()) {
            return null;
        }
        List<Suggestion> out = new ArrayList<>();
        String typedDisplay = CatalogueNames.display(typed);
        if (node.path("looks_like_product").asBoolean()) {
            // A group name holds no number at all.
            String parent = checkedName(node, "parent_group", "");
            if (parent != null && !parent.equalsIgnoreCase(typedDisplay)) {
                Optional<Category> existing = category(shop, parent);
                out.add(existing.map(c -> new Suggestion(
                                "parent",
                                typedDisplay + " looks like an item. It belongs in " + c.name() + ".",
                                null,
                                c.id()))
                        .orElse(new Suggestion(
                                "parent",
                                typedDisplay + " looks like an item. Use the group " + parent + "?",
                                parent,
                                null)));
            }
        }
        String corrected = checkedName(node, "corrected_name", typed);
        if (corrected != null && !corrected.equals(typedDisplay) && out.isEmpty()) {
            Optional<Category> existing = category(shop, corrected);
            out.add(existing.map(c -> new Suggestion("existing", c.name() + " already exists.", null, c.id()))
                    .orElse(new Suggestion("name", "Use " + corrected + "?", corrected, null)));
        }
        Set<String> seen = new HashSet<>();
        for (JsonNode g : node.path("standard_groups")) {
            if (seen.size() >= GROUPS_SHOWN) {
                break;
            }
            if (!g.isString()) {
                continue;
            }
            String group = checkedName(g.asString(""), "");
            if (group == null
                    || category(shop, group).isPresent()
                    || NamingRules.likeness(group, typed) == Likeness.SAME
                    || !seen.add(CatalogueNames.nameKey(group))) {
                continue;
            }
            out.add(new Suggestion("group", group, group, null));
        }
        return out;
    }

    /**
     * The model's item answer, checked: a name keeping the typed numbers, an existing unit and an existing category.
     */
    private static List<Suggestion> readItem(JsonNode node, String typed, Shop shop) {
        if (!node.has("name") || !node.has("unit") || !node.has("category")) {
            return null;
        }
        List<Suggestion> out = new ArrayList<>();
        String name = checkedName(node, "name", typed);
        if (name != null && !name.equals(CatalogueNames.display(typed))) {
            out.add(new Suggestion("name", "Use " + name + "?", name, null));
        }
        String unit = checkedName(node, "unit", null);
        if (unit != null) {
            String key = CatalogueNames.unitKey(unit);
            shop.units().stream()
                    .filter(u -> CatalogueNames.unitKey(u.name()).equals(key))
                    .findFirst()
                    .ifPresent(u -> out.add(new Suggestion("unit", "Counted in " + u.name(), null, u.id())));
        }
        category(shop, checkedName(node, "category", null))
                .ifPresent(c -> out.add(new Suggestion("category", "In " + c.name(), null, c.id())));
        return out;
    }

    // ---- Tidy my names ----------------------------------------------------------------------------------------

    private static void requireOwner() {
        Principal p = CurrentPrincipal.require();
        if (!p.hasPermission(OWNER)) {
            throw new ApiException(
                    HttpStatus.FORBIDDEN,
                    "tidy_names_owner_only",
                    "Permission denied",
                    "Only the owner can tidy the names of the business.");
        }
    }

    /** The free checks' rows: duplicate categories merged into the one with most items, and names tidied. */
    TidyList tidy() {
        requireOwner();
        Shop shop = shop(ITEMS_READ);
        List<TidyRow> rows = withBandSets(ruleRows(shop));
        return new TidyList(rows, ai.on() ? batches(shop).size() : 0, ai.on());
    }

    static final String BAND_SETS_DIFFER = "They use different minimum profit sets: give them the same set first";

    /** A merge whose two categories use different minimum profit sets (V163) says so; applying it is refused. */
    private List<TidyRow> withBandSets(List<TidyRow> rows) {
        if (rows.stream().noneMatch(r -> r.action().equals("merge_category"))) {
            return rows;
        }
        return reads.execute(s -> rows.stream()
                .map(r -> r.action().equals("merge_category")
                                && !Objects.equals(repo.bandSet(r.fromId()), repo.bandSet(r.intoId()))
                        ? new TidyRow(
                                r.action(),
                                r.source(),
                                r.fromId(),
                                r.fromName(),
                                r.fromVersion(),
                                r.intoId(),
                                r.intoName(),
                                r.newName(),
                                r.items(),
                                r.why() + ". " + BAND_SETS_DIFFER)
                        : r)
                .toList());
    }

    static List<TidyRow> ruleRows(List<Category> categories, List<NamingRepository.Item> items) {
        return ruleRows(new Shop(categories, List.of(), items, null));
    }

    private static List<TidyRow> ruleRows(Shop shop) {
        List<TidyRow> rows = new ArrayList<>();
        List<Category> active = shop.activeCategories();
        Set<UUID> grouped = new HashSet<>();
        for (Category c : active) {
            if (grouped.contains(c.id())) {
                continue;
            }
            // Only names that are all the same as each other, not each only the same as the first (Cable, Cables,
            // Table).
            List<Category> group = new ArrayList<>(List.of(c));
            for (Category o : active) {
                if (!o.id().equals(c.id())
                        && !grouped.contains(o.id())
                        && group.stream()
                                .allMatch(g -> NamingRules.likeness(g.name(), o.name()) == Likeness.SAME
                                        && NamingRules.likeness(o.name(), g.name()) == Likeness.SAME)) {
                    group.add(o);
                }
            }
            if (group.size() < 2) {
                continue;
            }
            group.forEach(g -> grouped.add(g.id()));
            // The one most items use stays; on a tie the one whose name needs no tidying, then the first by name.
            Category keep = group.stream()
                    .min(Comparator.comparingInt((Category g) -> -g.productCount())
                            .thenComparing(g -> NamingRules.suggestion(g.name()) == null ? 0 : 1)
                            .thenComparing(g -> g.name().toLowerCase(java.util.Locale.ROOT)))
                    .orElseThrow();
            for (Category g : group) {
                if (!g.id().equals(keep.id())) {
                    rows.add(new TidyRow(
                            "merge_category",
                            "rules",
                            g.id(),
                            g.name(),
                            g.version(),
                            keep.id(),
                            keep.name(),
                            null,
                            g.productCount(),
                            "The same as " + keep.name()));
                }
            }
        }
        Set<UUID> merged = new HashSet<>();
        rows.forEach(r -> merged.add(r.fromId()));
        for (Category c : active) {
            String tidy = NamingRules.suggestion(c.name());
            if (tidy != null && !merged.contains(c.id()) && taken(active, tidy, c.id()) == null) {
                rows.add(new TidyRow(
                        "rename_category",
                        "rules",
                        c.id(),
                        c.name(),
                        c.version(),
                        null,
                        null,
                        tidy,
                        null,
                        why(c.name())));
            }
        }
        for (NamingRepository.Item i : shop.items()) {
            String tidy = NamingRules.suggestion(i.name());
            if (tidy != null) {
                rows.add(new TidyRow(
                        "rename_item", "rules", i.id(), i.name(), i.version(), null, null, tidy, null, why(i.name())));
            }
        }
        return rows;
    }

    private static String why(String name) {
        return NamingRules.normaliseUnits(name).equals(name) ? "Capitals tidied" : "Unit written the short way";
    }

    private static Category taken(List<Category> active, String name, UUID self) {
        String key = CatalogueNames.nameKey(name);
        return active.stream()
                .filter(c ->
                        !c.id().equals(self) && CatalogueNames.nameKey(c.name()).equals(key))
                .findFirst()
                .orElse(null);
    }

    private record Batch(String kind, List<String> names) {}

    /**
     * Every name in batches: the categories first, then the items, each by name. Names the free checks already cover
     * stay in, so the batches change only where a name changed, and an answer kept for a batch is still read after
     * Apply; their rows are left out of the answer instead.
     */
    private static List<Batch> batches(Shop shop) {
        List<String> cats = shop.activeCategories().stream()
                .map(Category::name)
                .sorted(String.CASE_INSENSITIVE_ORDER)
                .toList();
        List<String> items =
                shop.items().stream().map(NamingRepository.Item::name).toList();
        List<Batch> out = new ArrayList<>();
        for (int i = 0; i < cats.size(); i += BATCH) {
            out.add(new Batch("tidy_categories", cats.subList(i, Math.min(cats.size(), i + BATCH))));
        }
        for (int i = 0; i < items.size(); i += BATCH) {
            out.add(new Batch("tidy_items", items.subList(i, Math.min(items.size(), i + BATCH))));
        }
        return out;
    }

    /** One AI batch of Tidy my names: one call, or the answer kept for exactly that batch. */
    TidyBatch tidyBatch(int index) {
        requireOwner();
        Shop shop = shop(ITEMS_READ);
        if (!ai.on()) {
            return new TidyBatch(List.of(), index, 0, "off");
        }
        Set<UUID> covered = new HashSet<>();
        ruleRows(shop).forEach(r -> covered.add(r.fromId()));
        List<Batch> batches = batches(shop);
        if (index >= batches.size()) {
            return new TidyBatch(List.of(), index, batches.size(), "skipped");
        }
        Batch batch = batches.get(index);
        boolean cats = batch.kind().equals("tidy_categories");
        String checked = "Check:\n" + String.join("\n", batch.names()) + "\n";
        String question = kindLine(shop)
                + "All categories: "
                + names(shop.activeCategories().stream().map(Category::name).toList()) + ".\n"
                + checked;
        // The business's categories are sent as context but are not part of the key: a kept answer is checked again
        // against the categories as they are now, so it stays good after Apply. A kept answer costs nothing and is read
        // whatever the day's count; a new call is counted by the gateway with its reservation (purpose naming_tidy,
        // every
        // call reserved in 24 hours, pending, answered or failed, under the reservation's lock).
        String key = kindLine(shop) + checked;
        NamingAi.Answer<List<TidyRow>> a = ai.ask(
                batch.kind(),
                cats ? NamingAi.TIDY_CATEGORIES : NamingAi.TIDY_ITEMS,
                question,
                key,
                TIDY_TOKENS,
                CurrentPrincipal.require().userId(),
                node -> tidyRead(node, cats, batch, shop, covered),
                NamingAi.TIDY_PURPOSE,
                TIDY_BATCHES_A_DAY);
        // An AI merge across two minimum profit sets says so, as a free-check one does.
        List<TidyRow> rows = a.value() == null ? List.of() : withBandSets(a.value());
        return new TidyBatch(rows, index, batches.size(), a.status());
    }

    /** A batch's answer checked, without the rows of names the free checks already cover. */
    private static List<TidyRow> tidyRead(JsonNode node, boolean cats, Batch batch, Shop shop, Set<UUID> covered) {
        List<TidyRow> rows =
                cats ? readTidyCategories(node, batch.names(), shop) : readTidyItems(node, batch.names(), shop);
        return rows == null
                ? null
                : rows.stream().filter(r -> !covered.contains(r.fromId())).toList();
    }

    private static List<TidyRow> readTidyCategories(JsonNode node, List<String> asked, Shop shop) {
        if (!node.path("categories").isArray()) {
            return null;
        }
        Map<String, Category> byName = new LinkedHashMap<>();
        shop.activeCategories().forEach(c -> byName.put(c.name(), c));
        List<TidyRow> out = new ArrayList<>();
        Set<UUID> seen = new HashSet<>();
        for (JsonNode row : node.path("categories")) {
            JsonNode n = row.path("name");
            Category from = n.isString() && asked.contains(n.asString()) ? byName.get(n.asString()) : null;
            if (from == null || !seen.add(from.id())) {
                continue;
            }
            String into =
                    row.path("move_into").isString() ? row.path("move_into").asString() : null;
            Category target = into == null ? null : byName.get(into);
            if (target != null && !target.id().equals(from.id())) {
                out.add(new TidyRow(
                        "merge_category",
                        "ai",
                        from.id(),
                        from.name(),
                        from.version(),
                        target.id(),
                        target.name(),
                        null,
                        from.productCount(),
                        "Suggested by the AI assistant"));
                continue;
            }
            String rename = checkedName(row, "rename_to", from.name());
            if (rename != null
                    && !rename.equals(CatalogueNames.display(from.name()))
                    && taken(shop.activeCategories(), rename, from.id()) == null) {
                out.add(new TidyRow(
                        "rename_category",
                        "ai",
                        from.id(),
                        from.name(),
                        from.version(),
                        null,
                        null,
                        rename,
                        null,
                        "Suggested by the AI assistant"));
            }
        }
        return out;
    }

    private static List<TidyRow> readTidyItems(JsonNode node, List<String> asked, Shop shop) {
        if (!node.path("items").isArray()) {
            return null;
        }
        Map<String, NamingRepository.Item> byName = new LinkedHashMap<>();
        shop.items().forEach(i -> byName.putIfAbsent(i.name(), i));
        List<TidyRow> out = new ArrayList<>();
        Set<UUID> seen = new HashSet<>();
        for (JsonNode row : node.path("items")) {
            JsonNode n = row.path("name");
            NamingRepository.Item from = n.isString() && asked.contains(n.asString()) ? byName.get(n.asString()) : null;
            if (from == null || !seen.add(from.id())) {
                continue;
            }
            String rename = checkedName(row, "rename_to", from.name());
            if (rename != null && !rename.equals(CatalogueNames.display(from.name()))) {
                out.add(new TidyRow(
                        "rename_item",
                        "ai",
                        from.id(),
                        from.name(),
                        from.version(),
                        null,
                        null,
                        rename,
                        null,
                        "Suggested by the AI assistant"));
            }
        }
        return out;
    }

    /** Applies the ticked rows, each in its own transaction, so one that cannot be applied leaves the others done. */
    ApplyResult apply(ApplyRequest r) {
        requireOwner();
        List<Applied> results = new ArrayList<>();
        for (TidyAction a : r.actions()) {
            try {
                writes.executeWithoutResult(s -> applyOne(a));
                results.add(new Applied(a.action(), a.fromId(), true, null));
            } catch (ApiException e) {
                results.add(new Applied(a.action(), a.fromId(), false, problem(e)));
            } catch (RuntimeException e) {
                // A race the checks did not catch (a name taken a moment ago, a deadlock): this row only, never a 500
                // after
                // earlier rows were applied. The type only: a message can quote a name.
                log.warn(
                        "tidy row not applied action={} error={}",
                        a.action(),
                        e.getClass().getSimpleName());
                results.add(new Applied(a.action(), a.fromId(), false, "It could not be changed. Try again."));
            }
        }
        return new ApplyResult(results);
    }

    private static String problem(ApiException e) {
        return switch (e.status()) {
            case NOT_FOUND -> "It is no longer there.";
            case PRECONDITION_FAILED, CONFLICT -> "It was changed since the list was made. Check the list again.";
            default -> Objects.requireNonNullElse(e.getMessage(), "It could not be changed.");
        };
    }

    private void applyOne(TidyAction a) {
        switch (a.action()) {
            case "rename_category" ->
                service.updateCategory(
                        a.fromId(), String.valueOf(a.fromVersion()), new UpdateCategoryRequest(newName(a), null, null));
            case "rename_item" -> {
                if (catalogue.find(a.fromId()).map(p -> p.variant() != null).orElse(false)) {
                    throw ApiException.rule("tidy_item_has_sizes", "Rename an item with sizes on its own page.");
                }
                service.update(
                        a.fromId(),
                        String.valueOf(a.fromVersion()),
                        new UpdateProductRequest(null, newName(a), null, null, null, null, null, null));
            }
            case "merge_category" -> merge(a);
            default -> throw ApiException.rule("unknown_action", "This change is not known.");
        }
    }

    private static String newName(TidyAction a) {
        if (a.newName() == null || a.newName().isBlank()) {
            throw ApiException.rule("new_name_required", "Give the new name.");
        }
        return a.newName().strip();
    }

    /** Moves every item of one category into another and switches the first off; history and item codes stay. */
    private void merge(TidyAction a) {
        if (a.intoId() == null || a.intoId().equals(a.fromId())) {
            throw ApiException.rule("merge_into_required", "Choose another category to move the items to.");
        }
        // Locked in id order, so two merges of the same pair the other way round cannot wait on each other.
        UUID first = a.fromId().compareTo(a.intoId()) < 0 ? a.fromId() : a.intoId();
        UUID second = first.equals(a.fromId()) ? a.intoId() : a.fromId();
        Integer firstVersion = repo.lockCategory(first).orElseThrow(ApiException::notFound);
        Integer secondVersion = repo.lockCategory(second).orElseThrow(ApiException::notFound);
        int fromVersion = first.equals(a.fromId()) ? firstVersion : secondVersion;
        if (fromVersion != a.fromVersion()) {
            throw new ApiException(HttpStatus.CONFLICT, "stale_category", "Changed", "The category was changed.");
        }
        Category from = catalogue.category(a.fromId()).orElseThrow(ApiException::notFound);
        Category into = catalogue.category(a.intoId()).orElseThrow(ApiException::notFound);
        if (!from.active() || !into.active()) {
            throw ApiException.rule("merge_category_off", "Both categories must be in use to move items between them.");
        }
        // Moving the items would change the minimum profit their sales must clear (V163): refused, never done quietly.
        if (!Objects.equals(repo.bandSet(from.id()), repo.bandSet(into.id()))) {
            throw ApiException.rule("merge_band_sets_differ", BAND_SETS_DIFFER + ".");
        }
        List<UUID> moved = repo.moveItems(from.id(), into.id());
        if (repo.markMerged(from.id(), into.id(), fromVersion) == 0) {
            throw new ApiException(HttpStatus.CONFLICT, "stale_category", "Changed", "The category was changed.");
        }
        for (UUID item : moved) {
            Map<String, Object> was = new LinkedHashMap<>();
            was.put("category_id", from.id());
            Map<String, Object> now = new LinkedHashMap<>();
            now.put("category_id", into.id());
            now.put("reason", "category_merged");
            audit.record(new AuditLog.Entry("retail.product.updated", CatalogueService.PRODUCT, item, null, was, now));
        }
        Map<String, Object> was = new LinkedHashMap<>();
        was.put("name", from.name());
        was.put("active", true);
        Map<String, Object> now = new LinkedHashMap<>();
        now.put("active", false);
        now.put("merged_into_id", into.id());
        now.put("merged_into_name", into.name());
        now.put("items_moved", moved.size());
        audit.record(new AuditLog.Entry("retail.category.merged", "retail.category", from.id(), null, was, now));
    }
}
