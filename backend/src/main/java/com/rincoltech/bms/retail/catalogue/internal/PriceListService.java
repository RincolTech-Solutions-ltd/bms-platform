package com.rincoltech.bms.retail.catalogue.internal;

import com.rincoltech.bms.core.audit.AuditLog;
import com.rincoltech.bms.core.tenancy.CurrentTenant;
import com.rincoltech.bms.core.tenancy.ModuleSettings;
import com.rincoltech.bms.kernel.ApiException;
import com.rincoltech.bms.kernel.ApiException.FieldProblem;
import com.rincoltech.bms.kernel.BusinessClock;
import com.rincoltech.bms.kernel.CurrentPrincipal;
import com.rincoltech.bms.kernel.Cursor;
import com.rincoltech.bms.kernel.Principal;
import com.rincoltech.bms.kernel.Search;
import com.rincoltech.bms.kernel.Versions;
import com.rincoltech.bms.retail.catalogue.RetailCatalogue;
import com.rincoltech.bms.retail.catalogue.RetailPricing;
import com.rincoltech.bms.retail.catalogue.WholesalePrices;
import com.rincoltech.bms.retail.catalogue.internal.CatalogueApi.Product;
import com.rincoltech.bms.retail.catalogue.internal.PriceListApi.EndItemRequest;
import com.rincoltech.bms.retail.catalogue.internal.PriceListApi.Group;
import com.rincoltech.bms.retail.catalogue.internal.PriceListApi.GroupList;
import com.rincoltech.bms.retail.catalogue.internal.PriceListApi.GroupRequest;
import com.rincoltech.bms.retail.catalogue.internal.PriceListApi.Item;
import com.rincoltech.bms.retail.catalogue.internal.PriceListApi.ItemPage;
import com.rincoltech.bms.retail.catalogue.internal.PriceListApi.ItemRequest;
import com.rincoltech.bms.retail.catalogue.internal.PriceListApi.PriceList;
import com.rincoltech.bms.retail.catalogue.internal.PriceListApi.PriceListList;
import com.rincoltech.bms.retail.catalogue.internal.PriceListApi.PriceListRequest;
import com.rincoltech.bms.retail.catalogue.internal.PriceListApi.UpdateGroupRequest;
import com.rincoltech.bms.retail.catalogue.internal.PriceListApi.UpdatePriceListRequest;
import com.rincoltech.bms.retail.catalogue.internal.PriceListRepository.ItemRow;
import com.rincoltech.bms.retail.catalogue.internal.PriceListRepository.Range;
import java.math.BigDecimal;
import java.time.Instant;
import java.time.LocalDate;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.UUID;
import java.util.function.Predicate;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * Price lists, their items and customer groups (ADR-033, issue #195; docs/specs/trade-capabilities.md section 3).
 * Every route is the {@code price_lists} capability: with it off they answer 404 {@code capability_not_enabled}, and the
 * sale ignores any list that exists. Every write is audited in the same transaction. The retail price is never copied
 * into a list: it stays the product's own {@code sell_minor}.
 */
@Service
class PriceListService {

    static final String MANAGE = "retail.pricelist.manage";
    static final String LIST = "retail.price_list";
    static final String ITEM = "retail.price_list_item";
    static final String GROUP = "retail.customer_group";
    static final int DEFAULT_LIMIT = 50;
    static final int MAX_LIMIT = 200;

    private final PriceListRepository repo;
    private final CatalogueRepository catalogue;
    private final CurrentTenant tenant;
    private final BusinessClock clock;
    private final AuditLog audit;
    private final ModuleSettings settings;

    PriceListService(
            PriceListRepository repo,
            CatalogueRepository catalogue,
            CurrentTenant tenant,
            BusinessClock clock,
            AuditLog audit,
            ModuleSettings settings) {
        this.repo = repo;
        this.catalogue = catalogue;
        this.tenant = tenant;
        this.clock = clock;
        this.audit = audit;
        this.settings = settings;
    }

    /** The {@code price_lists} capability; the catalogue reads the group directly because stock depends on it (as {@code units}). */
    void requireCapability() {
        if (!Boolean.TRUE.equals(settings.group("retail").get(RetailPricing.PRICE_LISTS_CAPABILITY))) {
            throw new ApiException(
                    HttpStatus.NOT_FOUND,
                    "capability_not_enabled",
                    "Not switched on",
                    "This feature is not switched on for your business.");
        }
    }

    private LocalDate today() {
        return clock.today(tenant.profile().timezone());
    }

    // ---- Lists ---------------------------------------------------------------------------

    @Transactional(readOnly = true)
    PriceListList lists() {
        // Refused before the capability is looked at, as on every route whose permission is missing.
        Predicate<PriceList> mayRead = mayRead();
        requireCapability();
        return new PriceListList(repo.lists(today()).stream().filter(mayRead).toList());
    }

    /**
     * Which lists the caller may read (issue #1808, ADR-254): every one for whoever manages them, the ones opened to staff for
     * anyone else who sells, and none, which is refused, for the rest.
     */
    private static Predicate<PriceList> mayRead() {
        Principal caller = CurrentPrincipal.require();
        if (caller.hasPermission(MANAGE)) {
            return l -> true;
        }
        if (!caller.hasPermission(RetailPricing.SELL)) {
            throw new ApiException(
                    HttpStatus.FORBIDDEN,
                    "permission_denied",
                    "Permission denied",
                    "You do not have permission to read price lists.");
        }
        return l -> PricingLookup.ref(l).openTo(caller, null);
    }

    @Transactional(readOnly = true)
    PriceList list(UUID id) {
        requireCapability();
        return repo.list(id, today()).orElseThrow(ApiException::notFound);
    }

    @Transactional
    PriceList createList(PriceListRequest r) {
        requireCapability();
        UUID id = UUID.randomUUID();
        String name = r.name().trim();
        if (name.isEmpty()) {
            throw ApiException.validation(List.of(new FieldProblem("name", "invalid", "The name must not be blank.")));
        }
        boolean strict = Boolean.TRUE.equals(r.strict());
        boolean staffMayUse =
                r.staffMayUse() == null ? WholesalePrices.LIST_NAME.equalsIgnoreCase(name) : r.staffMayUse();
        try {
            repo.insertList(
                    id,
                    name,
                    tenant.profile().currency(),
                    strict,
                    staffMayUse,
                    CurrentPrincipal.require().userId());
        } catch (DuplicateKeyException e) {
            throw duplicate("duplicate_price_list", "A price list with this name exists (names ignore case).");
        }
        auditCreated(id, name, strict, staffMayUse);
        return repo.list(id, today()).orElseThrow();
    }

    void auditCreated(UUID id, String name, boolean strict, boolean staffMayUse) {
        Map<String, Object> after = new LinkedHashMap<>();
        after.put("name", name);
        after.put("strict", strict);
        after.put("staff_may_use", staffMayUse);
        audit.record(AuditLog.Entry.created("retail.price_list.created", LIST, id, null, after));
    }

    @Transactional
    PriceList updateList(UUID id, String ifMatch, UpdatePriceListRequest r) {
        requireCapability();
        int expected = Versions.fromIfMatch(ifMatch);
        PriceList before = repo.lockList(id, today()).orElseThrow(ApiException::notFound);
        if (before.version() != expected) {
            throw Versions.conflict(before.version());
        }
        String name = r.name() == null ? before.name() : r.name().trim();
        boolean strict = r.strict() == null ? before.strict() : r.strict();
        boolean active = r.active() == null ? before.active() : r.active();
        boolean staffMayUse = r.staffMayUse() == null ? before.staffMayUse() : r.staffMayUse();
        if (name.isEmpty()) {
            throw ApiException.validation(List.of(new FieldProblem("name", "invalid", "The name must not be blank.")));
        }
        Map<String, Object> was = new LinkedHashMap<>();
        Map<String, Object> now = new LinkedHashMap<>();
        diff(was, now, "name", before.name(), name);
        diff(was, now, "strict", before.strict(), strict);
        diff(was, now, "active", before.active(), active);
        diff(was, now, "staff_may_use", before.staffMayUse(), staffMayUse);
        if (now.isEmpty()) {
            return before;
        }
        try {
            if (repo.updateList(id, name, strict, active, staffMayUse, expected) == 0) {
                throw Versions.conflict(
                        repo.list(id, today()).map(PriceList::version).orElse(expected));
            }
        } catch (DuplicateKeyException e) {
            throw duplicate("duplicate_price_list", "A price list with this name exists (names ignore case).");
        }
        audit.record(new AuditLog.Entry("retail.price_list.updated", LIST, id, null, was, now));
        return repo.list(id, today()).orElseThrow();
    }

    // ---- Items ---------------------------------------------------------------------------

    @Transactional(readOnly = true)
    ItemPage items(UUID listId, UUID productId, String query, Boolean includeEnded, Integer limit, String cursor) {
        Predicate<PriceList> mayRead = mayRead();
        requireCapability();
        LocalDate today = today();
        // A list the caller may not read answers as one that is not there, so its id says nothing.
        repo.list(listId, today).filter(mayRead).orElseThrow(ApiException::notFound);
        // What a price was before is the business of whoever sets it.
        boolean ended =
                Boolean.TRUE.equals(includeEnded) && CurrentPrincipal.require().hasPermission(MANAGE);
        int size = limit == null ? DEFAULT_LIMIT : Math.clamp(limit, 1, MAX_LIMIT);
        Search.Query search = Search.parse(query);
        Search.After position = Search.unwrap(search, cursor);
        Cursor.Key after = Cursor.decodeKey(position.cursor()).orElse(null);
        List<Search.Ranked<ItemRow>> rows = repo.items(
                listId,
                productId,
                search,
                ended,
                today,
                position.rank(),
                after == null ? null : after.sortKey(),
                after == null ? null : after.id(),
                size + 1);
        boolean more = rows.size() > size;
        List<Search.Ranked<ItemRow>> page = more ? rows.subList(0, size) : rows;
        String next = more
                ? Search.wrap(
                        search,
                        page.getLast().rank(),
                        Cursor.encode(page.getLast().row().sortKey() + "|"
                                + page.getLast().row().item().id()))
                : null;
        return new ItemPage(page.stream().map(x -> visible(x.row().item())).toList(), next);
    }

    /**
     * A new item of a list. An open ended item takes over from the current open ended one of the same product, unit
     * and break: the old one is closed the day before, also when it began that same day or ends today, so a wrong price is
     * put right the day it was set (ADR-243). Anything else that overlaps in time is refused with 409
     * {@code price_item_overlap}; the list row is locked first, so two concurrent edits of one list serialise.
     */
    @Transactional
    Item addItem(UUID listId, ItemRequest r) {
        requireCapability();
        LocalDate today = today();
        PriceList list = repo.lockList(listId, today).orElseThrow(ApiException::notFound);
        Product product = catalogue.find(r.productId()).orElse(null);
        if (product == null) {
            throw ApiException.validation(
                    List.of(new FieldProblem("product_id", "unknown_product", "No such product.")));
        }
        if (!product.currency().equals(list.currency())) {
            throw ApiException.validation(List.of(new FieldProblem(
                    "product_id", "currency_mismatch", "The product is priced in " + product.currency())));
        }
        if (!soldIn(product, r.unitId())) {
            throw ApiException.validation(
                    List.of(new FieldProblem("unit_id", "unknown_pack_unit", "This item is not sold in that unit.")));
        }
        BigDecimal minQty = r.minQty() == null ? BigDecimal.ZERO : r.minQty();
        LocalDate from = r.validFrom() == null ? today : r.validFrom();
        if (from.isBefore(today)) {
            throw ApiException.validation(List.of(new FieldProblem(
                    "valid_from",
                    "in_the_past",
                    "A price cannot start in the past; a sale already made keeps its price.")));
        }
        if (r.validTo() != null && r.validTo().isBefore(from)) {
            throw ApiException.validation(
                    List.of(new FieldProblem("valid_to", "invalid", "The last day cannot be before the first day.")));
        }
        List<Range> overlapping = repo.overlapping(listId, product.id(), r.unitId(), minQty, from, r.validTo());
        Range takeOver = null;
        if (!overlapping.isEmpty()) {
            Range only = overlapping.getFirst();
            boolean replaces = r.validTo() == null
                    && overlapping.size() == 1
                    && (only.validTo() == null || !only.validTo().isAfter(today))
                    && !only.validFrom().isAfter(from);
            if (!replaces) {
                throw duplicate(
                        "price_item_overlap",
                        "This list already has a price for the item, unit and quantity in those dates. End it first or choose other dates.");
            }
            if (only.validTo() == null
                    && only.validFrom().equals(from)
                    && repo.item(only.id(), today).orElseThrow().item().priceMinor() == r.priceMinor()) {
                // Sent again after an answer that never came: the price is there.
                return shown(only.id());
            }
            takeOver = only;
        }
        return insert(listId, product.id(), r.unitId(), minQty, r.priceMinor(), from, r.validTo(), takeOver, null);
    }

    /** The item's own unit, or a pack it is sold in while packs are on. */
    boolean soldIn(Product product, UUID unitId) {
        if (unitId.equals(product.unitId())) {
            return true;
        }
        return Boolean.TRUE.equals(settings.group("retail").get(RetailCatalogue.UNITS_CAPABILITY))
                && catalogue
                        .pack(product.id(), unitId)
                        // Issue #624: a pack only for buying is never sold, so a list does not price it.
                        .map(k -> k.active() && k.sells())
                        .orElse(false);
    }

    /** Writes a checked price and its audit entry; {@code takeOver}, the one it replaces, ends the day before. */
    Item insert(
            UUID listId,
            UUID productId,
            UUID unitId,
            BigDecimal minQty,
            long priceMinor,
            LocalDate from,
            LocalDate to,
            Range takeOver,
            Instant decidedAt) {
        UUID id = UUID.randomUUID();
        if (takeOver != null) {
            // One a person had ended already keeps no name of the cause: its last day was chosen.
            repo.closeItem(takeOver.id(), from.minusDays(1), takeOver.validTo() == null ? id : null, decidedAt);
            if (takeOver.validFrom().equals(from)) {
                passLastDayOn(takeOver.id(), id);
            }
        }
        repo.insertItem(
                id,
                listId,
                productId,
                unitId,
                minQty,
                priceMinor,
                from,
                to,
                null,
                CurrentPrincipal.require().userId(),
                decidedAt);
        Map<String, Object> after = new LinkedHashMap<>();
        after.put("price_list_id", listId);
        after.put("product_id", productId);
        after.put("unit_id", unitId);
        after.put("min_qty", minQty.setScale(3).toPlainString());
        after.put("price_minor", priceMinor);
        after.put("valid_from", from.toString());
        if (to != null) {
            after.put("valid_to", to.toString());
        }
        if (takeOver != null) {
            after.put("replaced_item_id", takeOver.id());
        }
        audit.record(AuditLog.Entry.created("retail.price_list_item.created", ITEM, id, null, after));
        return shown(id);
    }

    /**
     * Ends an open item: it applies up to and including {@code valid_to}, never earlier than today. One that starts today or
     * later may end the day before its first, which stops it at once (ADR-243). One that has not started then never will, so the
     * price that ended only because of it goes on with no last day (issue #1624); any other last day was chosen and stays.
     */
    @Transactional
    Item endItem(UUID listId, UUID itemId, EndItemRequest r) {
        requireCapability();
        LocalDate today = today();
        repo.lockList(listId, today).orElseThrow(ApiException::notFound);
        Item item = repo.item(itemId, today)
                .map(ItemRow::item)
                .filter(i -> i.priceListId().equals(listId))
                .orElseThrow(ApiException::notFound);
        if (item.validTo() != null) {
            throw ApiException.rule("price_item_closed", "This price has an end date already.");
        }
        boolean never = !item.validFrom().isBefore(today)
                && r.validTo().equals(item.validFrom().minusDays(1));
        if (!never && (r.validTo().isBefore(today) || r.validTo().isBefore(item.validFrom()))) {
            throw ApiException.validation(List.of(new FieldProblem(
                    "valid_to", "invalid", "The last day cannot be before today or before the first day.")));
        }
        close(itemId, r.validTo(), null);
        if (never && item.validFrom().isAfter(today)) {
            openAgain(itemId, item.validFrom().minusDays(1));
        }
        return shown(itemId);
    }

    /** The last day of the price before stays and has another cause now, which its history says too (issue #1646). */
    private void passLastDayOn(UUID replaced, UUID by) {
        repo.passLastDayOn(replaced, by)
                .ifPresent(earlier -> audit.record(new AuditLog.Entry(
                        "retail.price_list_item.ended_by_changed",
                        ITEM,
                        earlier,
                        null,
                        Map.of("ended_by_item_id", replaced),
                        Map.of("ended_by_item_id", by))));
    }

    private void openAgain(UUID stopped, LocalDate lastDay) {
        repo.openAgain(stopped).ifPresent(earlier -> {
            Map<String, Object> was = new LinkedHashMap<>();
            was.put("valid_to", lastDay.toString());
            Map<String, Object> now = new LinkedHashMap<>();
            now.put("valid_to", null);
            now.put("stopped_item_id", stopped);
            audit.record(new AuditLog.Entry("retail.price_list_item.opened_again", ITEM, earlier, null, was, now));
        });
    }

    /** An item as this caller may read it. */
    Item shown(UUID itemId) {
        return visible(repo.item(itemId, today()).orElseThrow().item());
    }

    /** Ends an item after {@code lastDay}, with its audit entry; {@code decidedAt} as {@link #insert}. */
    void close(UUID itemId, LocalDate lastDay, Instant decidedAt) {
        repo.closeItem(itemId, lastDay, null, decidedAt);
        Map<String, Object> now = new LinkedHashMap<>();
        now.put("valid_to", lastDay.toString());
        audit.record(new AuditLog.Entry("retail.price_list_item.ended", ITEM, itemId, null, Map.of(), now));
    }

    /** The cost flag leaves this service only for a caller who may see profit (ADR-020 decision 10). */
    private static Item visible(Item i) {
        if (CatalogueService.mayReadCost()) {
            return i;
        }
        return new Item(
                i.id(),
                i.priceListId(),
                i.productId(),
                i.code(),
                i.description(),
                i.unitId(),
                i.unit(),
                i.minQty(),
                i.priceMinor(),
                i.validFrom(),
                i.validTo(),
                i.endedByItemId(),
                i.status(),
                null,
                null);
    }

    // ---- Customer groups -----------------------------------------------------------------

    @Transactional(readOnly = true)
    GroupList groups() {
        requireCapability();
        return new GroupList(repo.groups());
    }

    @Transactional
    Group createGroup(GroupRequest r) {
        requireCapability();
        String name = r.name().trim();
        if (name.isEmpty()) {
            throw ApiException.validation(List.of(new FieldProblem("name", "invalid", "The name must not be blank.")));
        }
        requireActiveList(r.priceListId());
        UUID id = UUID.randomUUID();
        try {
            repo.insertGroup(
                    id, name, r.priceListId(), CurrentPrincipal.require().userId());
        } catch (DuplicateKeyException e) {
            throw duplicate("duplicate_customer_group", "A group with this name exists (names ignore case).");
        }
        Map<String, Object> after = new LinkedHashMap<>();
        after.put("name", name);
        if (r.priceListId() != null) {
            after.put("price_list_id", r.priceListId());
        }
        audit.record(AuditLog.Entry.created("retail.customer_group.created", GROUP, id, null, after));
        return repo.group(id).orElseThrow();
    }

    @Transactional
    Group updateGroup(UUID id, String ifMatch, UpdateGroupRequest r) {
        requireCapability();
        int expected = Versions.fromIfMatch(ifMatch);
        Group before = repo.group(id).orElseThrow(ApiException::notFound);
        if (before.version() != expected) {
            throw Versions.conflict(before.version());
        }
        String name = r.name().trim();
        if (name.isEmpty()) {
            throw ApiException.validation(List.of(new FieldProblem("name", "invalid", "The name must not be blank.")));
        }
        // A list that is already the group's may stay even if it was switched off since.
        if (!Objects.equals(r.priceListId(), before.priceListId())) {
            requireActiveList(r.priceListId());
        }
        Map<String, Object> was = new LinkedHashMap<>();
        Map<String, Object> now = new LinkedHashMap<>();
        diff(was, now, "name", before.name(), name);
        diff(was, now, "price_list_id", before.priceListId(), r.priceListId());
        diff(was, now, "active", before.active(), r.active());
        if (now.isEmpty()) {
            return before;
        }
        try {
            if (repo.updateGroup(id, name, r.priceListId(), r.active(), expected) == 0) {
                throw Versions.conflict(repo.group(id).map(Group::version).orElse(expected));
            }
        } catch (DuplicateKeyException e) {
            throw duplicate("duplicate_customer_group", "A group with this name exists (names ignore case).");
        }
        audit.record(new AuditLog.Entry("retail.customer_group.updated", GROUP, id, null, was, now));
        return repo.group(id).orElseThrow();
    }

    private void requireActiveList(UUID priceListId) {
        if (priceListId == null) {
            return;
        }
        PriceList list = repo.list(priceListId, today()).orElse(null);
        if (list == null || !list.active()) {
            throw ApiException.validation(List.of(new FieldProblem(
                    "price_list_id", "unknown_price_list", "Choose a price list that exists and is switched on.")));
        }
    }

    private static void diff(Map<String, Object> was, Map<String, Object> now, String key, Object x, Object y) {
        if (!Objects.equals(x, y)) {
            was.put(key, x);
            now.put(key, y);
        }
    }

    private static ApiException duplicate(String code, String detail) {
        return new ApiException(HttpStatus.CONFLICT, code, "Duplicate", detail);
    }
}
