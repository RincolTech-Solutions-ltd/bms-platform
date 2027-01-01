package com.rincoltech.bms.retail.stock.internal;

import com.rincoltech.bms.core.audit.AuditLog;
import com.rincoltech.bms.core.ledger.LedgerPosting.PostedEntry;
import com.rincoltech.bms.core.operations.Idempotency;
import com.rincoltech.bms.core.operations.Idempotency.Kept;
import com.rincoltech.bms.core.operations.Idempotency.Outcome;
import com.rincoltech.bms.core.tenancy.Branches.Branch;
import com.rincoltech.bms.core.tenancy.CurrentTenant;
import com.rincoltech.bms.kernel.ApiException;
import com.rincoltech.bms.kernel.ApiException.FieldProblem;
import com.rincoltech.bms.kernel.BusinessClock;
import com.rincoltech.bms.kernel.CurrentPrincipal;
import com.rincoltech.bms.kernel.Cursor;
import com.rincoltech.bms.kernel.Principal;
import com.rincoltech.bms.kernel.Search;
import com.rincoltech.bms.retail.catalogue.ReceiptPhotos;
import com.rincoltech.bms.retail.catalogue.RetailCatalogue;
import com.rincoltech.bms.retail.stock.EntryDates;
import com.rincoltech.bms.retail.stock.OfflineEntry;
import com.rincoltech.bms.retail.stock.Quantities;
import com.rincoltech.bms.retail.stock.RetailBooks;
import com.rincoltech.bms.retail.stock.RetailBooks.Leg;
import com.rincoltech.bms.retail.stock.RetailBooks.Posting;
import com.rincoltech.bms.retail.stock.RetailBranchContext;
import com.rincoltech.bms.retail.stock.RetailCapabilities;
import com.rincoltech.bms.retail.stock.StockLedger;
import com.rincoltech.bms.retail.stock.StockLedger.Movement;
import com.rincoltech.bms.retail.stock.internal.StockApi.AllBranchesPage;
import com.rincoltech.bms.retail.stock.internal.StockApi.AllBranchesRow;
import com.rincoltech.bms.retail.stock.internal.StockApi.BranchBalance;
import com.rincoltech.bms.retail.stock.internal.StockApi.MovementPage;
import com.rincoltech.bms.retail.stock.internal.StockApi.MovementRow;
import com.rincoltech.bms.retail.stock.internal.StockApi.OpenStocktake;
import com.rincoltech.bms.retail.stock.internal.StockApi.ShopQty;
import com.rincoltech.bms.retail.stock.internal.StockApi.StockBranch;
import com.rincoltech.bms.retail.stock.internal.StockApi.StockPage;
import com.rincoltech.bms.retail.stock.internal.StockApi.StockRow;
import com.rincoltech.bms.retail.stock.internal.StockApi.Stocktake;
import com.rincoltech.bms.retail.stock.internal.StockApi.StocktakeLine;
import com.rincoltech.bms.retail.stock.internal.StockApi.StocktakeLineRequest;
import com.rincoltech.bms.retail.stock.internal.StockApi.StocktakeRequest;
import com.rincoltech.bms.retail.stock.internal.StockRepository.ProductTotal;
import java.math.BigDecimal;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * Stock views and stock-takes (FR-RET-03, FR-RET-08, FR-RET-11, FR-RET-14). Balances are
 * branch-owned, so every read and write applies the route permission's branch scope (ADR-017).
 */
@Service
class StockService {

    static final String STOCKTAKE = "retail.stocktake";
    static final String PROFIT_READ = "retail.profit.read";
    static final String SEE_EXPECTED = "retail.stocktake.see_expected";
    /** Issue #1069 (ADR-158): save a count; without {@link #COMMIT} at the branch it waits for the owner. */
    static final String COUNT = "retail.stocktake.count";
    /** Save a count to stock, and approve or send back a count waiting for the owner (issue #1069). */
    static final String COMMIT = "retail.stocktake.commit";
    /** Issue #1069: a count saved by someone without commit, kept for the owner; stock does not change. */
    static final String WAITING = "waiting";

    static final String LEVEL_OUT = "out";
    static final String LEVEL_LOW = "low";
    static final int DEFAULT_LIMIT = 100;
    static final int MAX_LIMIT = 500;

    private final StockRepository repo;
    private final StockLedger ledger;
    private final RetailCatalogue catalogue;
    private final RetailBooks books;
    private final RetailBranchContext branches;
    private final CurrentTenant tenant;
    private final BusinessClock clock;
    private final AuditLog audit;
    private final RetailCapabilities capabilities;
    private final ReceiptPhotos receiptPhotos;
    private final Idempotency idempotency;
    private final EntryDates entryDates;

    StockService(
            StockRepository repo,
            StockLedger ledger,
            RetailCatalogue catalogue,
            RetailBooks books,
            RetailBranchContext branches,
            CurrentTenant tenant,
            BusinessClock clock,
            AuditLog audit,
            RetailCapabilities capabilities,
            ReceiptPhotos receiptPhotos,
            Idempotency idempotency,
            EntryDates entryDates) {
        this.idempotency = idempotency;
        this.entryDates = entryDates;
        this.receiptPhotos = receiptPhotos;
        this.repo = repo;
        this.ledger = ledger;
        this.catalogue = catalogue;
        this.books = books;
        this.branches = branches;
        this.tenant = tenant;
        this.clock = clock;
        this.audit = audit;
        this.capabilities = capabilities;
    }

    /**
     * FR-RET-03, #144: every product with its balance in each branch the caller may read, a total and
     * the negative flag per branch. Cost shows only when the caller holds {@code retail.profit.read} in
     * every branch of the page, since one cost cannot be shown for some branches and hidden for others.
     */
    @Transactional(readOnly = true)
    AllBranchesPage allBranches(
            String query,
            UUID categoryId,
            boolean negativeOnly,
            String level,
            boolean includeClosed,
            boolean includeInactive,
            Integer limit,
            String cursor) {
        String stockLevel = levelOf(level);
        Principal principal = CurrentPrincipal.require();
        // A closed branch that still holds stock is a column only when asked for (issue #329, ADR-041); the default
        // list
        // is the branches that trade. Its stock stays in the valuation and the stock-by-location report.
        Set<UUID> closedHolding = repo.branchesHoldingBalance(branches.inactiveInScope("retail.stock.read"));
        List<Branch> visible = branches.visible("retail.stock.read", includeClosed ? closedHolding : Set.of());
        List<UUID> ids = visible.stream().map(Branch::id).toList();
        List<StockBranch> columns = visible.stream()
                .map(b -> new StockBranch(b.id(), b.code(), b.name(), b.headOffice(), !b.active()))
                .toList();
        int closedLeftOut = includeClosed ? 0 : closedHolding.size();
        if (ids.isEmpty()) {
            return new AllBranchesPage(columns, List.of(), threshold(), closedLeftOut, null);
        }
        int size = limit == null ? DEFAULT_LIMIT : Math.clamp(limit, 1, MAX_LIMIT);
        Search.Query search = Search.parse(query);
        Search.After position = Search.unwrap(search, cursor);
        Cursor.Key after = Cursor.decodeKey(position.cursor()).orElse(null);
        List<Search.Ranked<ProductTotal>> rows = repo.allBranches(
                ids,
                search,
                categoryId,
                negativeOnly,
                includeInactive,
                false,
                stockLevel,
                position.rank(),
                after == null ? null : after.sortKey(),
                after == null ? null : after.id(),
                size + 1);
        boolean more = rows.size() > size;
        List<Search.Ranked<ProductTotal>> ranked = more ? rows.subList(0, size) : rows;
        List<ProductTotal> page = ranked.stream().map(Search.Ranked::row).toList();
        Map<UUID, Map<UUID, BigDecimal>> held =
                repo.balances(page.stream().map(ProductTotal::id).toList(), ids);
        Map<UUID, Map<UUID, BigDecimal>> kept =
                repo.kept(page.stream().map(ProductTotal::id).toList(), ids);
        boolean cost = ids.stream().allMatch(b -> RetailCatalogue.maySeeCost(principal, b));
        boolean packs = capabilities.enabled(RetailCapabilities.UNITS);
        List<AllBranchesRow> items = page.stream()
                .map(p -> new AllBranchesRow(
                        p.id(),
                        p.code(),
                        p.description(),
                        p.categoryId(),
                        p.category(),
                        p.unit(),
                        Quantities.format(p.total()),
                        p.negative(),
                        RetailCatalogue.maySeePrices(principal) ? p.sellMinor() : null,
                        cost ? p.costMinor() : null,
                        ids.stream()
                                .map(b -> {
                                    BigDecimal q =
                                            held.getOrDefault(p.id(), Map.of()).getOrDefault(b, BigDecimal.ZERO);
                                    BigDecimal r =
                                            kept.getOrDefault(p.id(), Map.of()).get(b);
                                    return new BranchBalance(
                                            b,
                                            Quantities.format(q),
                                            q.signum() < 0,
                                            r == null ? null : Quantities.format(r));
                                })
                                .toList(),
                        packs ? p.standardPack() : null))
                .toList();
        String next = more
                ? Search.wrap(
                        search,
                        ranked.getLast().rank(),
                        Cursor.encode(
                                page.getLast().code() + "|" + page.getLast().id()))
                : null;
        return new AllBranchesPage(columns, items, threshold(), closedLeftOut, next);
    }

    /** FR-RET-03: a branch's balances, negatives flagged. */
    @Transactional(readOnly = true)
    StockPage stock(
            UUID branchId,
            String query,
            UUID categoryId,
            boolean negativeOnly,
            String level,
            boolean includeInactive,
            Integer limit,
            String cursor) {
        String stockLevel = levelOf(level);
        UUID branch = branches.resolve("retail.stock.read", branchId);
        int size = limit == null ? DEFAULT_LIMIT : Math.clamp(limit, 1, MAX_LIMIT);
        Search.Query search = Search.parse(query);
        Search.After position = Search.unwrap(search, cursor);
        Cursor.Key after = Cursor.decodeKey(position.cursor()).orElse(null);
        List<Search.Ranked<StockRow>> rows = repo.stock(
                branch,
                search,
                categoryId,
                negativeOnly,
                includeInactive,
                stockLevel,
                position.rank(),
                after == null ? null : after.sortKey(),
                after == null ? null : after.id(),
                size + 1);
        boolean more = rows.size() > size;
        List<Search.Ranked<StockRow>> ranked = more ? rows.subList(0, size) : rows;
        List<StockRow> items = ranked.stream().map(Search.Ranked::row).toList();
        String next = more
                ? Search.wrap(
                        search,
                        ranked.getLast().rank(),
                        Cursor.encode(
                                items.getLast().code() + "|" + items.getLast().productId()))
                : null;
        boolean cost = RetailCatalogue.maySeeCost(CurrentPrincipal.require(), branch);
        // ADR-055: a storekeeper sees no selling price.
        boolean price = RetailCatalogue.maySeePrices(CurrentPrincipal.require());
        boolean packs = capabilities.enabled(RetailCapabilities.UNITS);
        // Issue #807 (ADR-119): every active shop's quantity, this shop first, read for the whole page in one query.
        List<Branch> shops = shopsListed(branch);
        Map<UUID, Map<UUID, BigDecimal>> held = shops.isEmpty() || items.isEmpty()
                ? Map.of()
                : repo.balances(
                        items.stream().map(StockRow::productId).toList(),
                        shops.stream().map(Branch::id).toList());
        return new StockPage(
                branch,
                items.stream()
                        .map(r -> new StockRow(
                                r.productId(),
                                r.code(),
                                r.description(),
                                r.categoryId(),
                                r.category(),
                                r.unit(),
                                r.qty(),
                                r.negative(),
                                price ? r.sellMinor() : null,
                                cost ? r.costMinor() : null,
                                r.reservedQty(),
                                packs ? r.standardPack() : null,
                                shops.isEmpty()
                                        ? null
                                        : shops.stream()
                                                .map(b -> {
                                                    BigDecimal q = held.getOrDefault(r.productId(), Map.of())
                                                            .getOrDefault(b.id(), BigDecimal.ZERO);
                                                    return new ShopQty(
                                                            b.id(),
                                                            b.name() == null ? b.code() : b.name(),
                                                            Quantities.format(q),
                                                            q.signum() < 0,
                                                            b.id().equals(branch));
                                                })
                                                .toList()))
                        .toList(),
                threshold(),
                next);
    }

    /**
     * Issue #807 (ADR-119): the shops whose quantities My stock lists for {@code here}, here first and then every other active
     * shop that keeps goods; none while the owner has switched it off or the business has only one shop.
     */
    private List<Branch> shopsListed(UUID here) {
        if (!capabilities.showsOtherShopsStock()) {
            return List.of();
        }
        // The listed branch is always in, so its own quantity is never dropped, even when it keeps no goods (a closed
        // one is refused by resolve before this and never listed).
        List<Branch> active = branches.activeStocking(here);
        List<Branch> out =
                new ArrayList<>(active.stream().filter(b -> b.id().equals(here)).toList());
        active.stream().filter(b -> !b.id().equals(here)).forEach(out::add);
        return out.size() > 1 ? out : List.of();
    }

    /** With {@code withBalance}, each row's running balance and a sale's profit (the item page, issue #813). */
    @Transactional(readOnly = true)
    MovementPage movements(
            List<UUID> branchIds,
            UUID productId,
            LocalDate from,
            LocalDate to,
            List<String> kinds,
            boolean newestFirst,
            Integer limit,
            String cursor,
            boolean withBalance) {
        return movements(branchIds, productId, from, to, kinds, newestFirst, limit, cursor, withBalance, false);
    }

    /** As above; {@code foundMissing} keeps only the short lines of committed stock counts (issue #863). */
    @Transactional(readOnly = true)
    MovementPage movements(
            List<UUID> branchIds,
            UUID productId,
            LocalDate from,
            LocalDate to,
            List<String> kinds,
            boolean newestFirst,
            Integer limit,
            String cursor,
            boolean withBalance,
            boolean foundMissing) {
        Principal principal = CurrentPrincipal.require();
        List<UUID> filter = principal.branchFilter("retail.stock.read", branchIds);
        int size = limit == null ? DEFAULT_LIMIT : Math.clamp(limit, 1, MAX_LIMIT);
        Cursor.Key after = Cursor.decodeKey(cursor).orElse(null);
        List<MovementRow> rows = repo.movements(
                filter,
                productId,
                from,
                to,
                kindsOf(kinds),
                tenant.profile().timezone().getId(),
                newestFirst,
                after == null ? null : after.at(),
                after == null ? null : after.id(),
                size + 1,
                withBalance,
                foundMissing);
        boolean more = rows.size() > size;
        List<MovementRow> items = more ? rows.subList(0, size) : rows;
        String next = more
                ? Cursor.encode(items.getLast().at() + "|" + items.getLast().id())
                : null;
        // Issue #819 (ADR-124): which usage and damage entries have a receipt photo, through the catalogue's port.
        Map<UUID, UUID> photos = receiptPhotos.newest(
                ReceiptPhotos.Kind.USAGE,
                items.stream()
                        .filter(m -> m.entryLines() != null)
                        .map(MovementRow::sourceId)
                        .toList());
        return new MovementPage(
                items.stream()
                        .map(m -> {
                            boolean cost = mayReadCost(m.branchId());
                            return new MovementRow(
                                    m.id(),
                                    m.at(),
                                    m.branchId(),
                                    m.productId(),
                                    m.code(),
                                    m.description(),
                                    m.unit(),
                                    m.kind(),
                                    m.qty(),
                                    cost ? m.unitCostMinor() : null,
                                    cost ? m.lineCostMinor() : null,
                                    m.sourceType(),
                                    m.sourceId(),
                                    m.reversesMovementId(),
                                    m.historical(),
                                    m.note(),
                                    m.by(),
                                    m.correction(),
                                    m.balanceAfter(),
                                    cost ? m.profitMinor() : null,
                                    m.undone(),
                                    m.entryLines(),
                                    m.entryLines() == null ? null : photos.containsKey(m.sourceId()));
                        })
                        .toList(),
                next);
    }

    static final String STOCKTAKES_PATH = "/api/v1/retail/stocktakes";

    /** The refusal of a count kept offline whose items someone else moved after it was made (issue #1055, ADR-154). */
    static final String STOCK_CHANGED_SINCE_COUNT = "stock_changed_since_count";

    /**
     * FR-RET-08: records the counts and the balance each is compared with; nothing moves yet. Issue #1055 (ADR-154): with
     * {@code commit} the count is committed in the same transaction, as a count kept on the phone offline is sent; under an
     * Idempotency-Key, which covers the request without its offline block, it is recorded once however often it is sent.
     */
    @Transactional
    Outcome<Stocktake> createStocktake(String key, StocktakeRequest sent) {
        StocktakeRequest r = withNewItems(sent);
        if (key == null || key.isBlank()) {
            return new Outcome<>(createAndCommit(r), false);
        }
        return idempotency.onceForGood(
                key,
                "POST",
                STOCKTAKES_PATH,
                r.forKey(),
                Stocktake.class,
                Kept.record(
                        Stocktake::id, id -> visible(repo.stocktake(id, false).orElseThrow())),
                () -> createAndCommit(r));
    }

    /**
     * Issue #1055 (ADR-154): a count kept on the phone may name an item added there with no network (New item here on Count
     * stock), by its temporary id; each is replaced by the item it became before anything else, as on a sale (ADR-151). An id
     * that is neither stays as sent, and is refused as no such product.
     */
    private StocktakeRequest withNewItems(StocktakeRequest r) {
        if (r.lines() == null || r.lines().isEmpty()) {
            return r;
        }
        Map<UUID, UUID> refs = catalogue.newItemRefs(r.lines().stream()
                .filter(java.util.Objects::nonNull)
                .map(StocktakeLineRequest::productId)
                .toList());
        if (refs.isEmpty()) {
            return r;
        }
        List<StocktakeLineRequest> lines = r.lines().stream()
                .map(l -> l == null
                        ? null
                        : new StocktakeLineRequest(
                                RetailCatalogue.resolved(refs, l.productId()), l.countedQty(), l.since()))
                .toList();
        List<UUID> acknowledged = r.acknowledged() == null
                ? null
                : r.acknowledged().stream()
                        .map(id -> RetailCatalogue.resolved(refs, id))
                        .toList();
        return new StocktakeRequest(r.branchId(), lines, r.note(), r.commit(), acknowledged, r.offline());
    }

    /**
     * Issue #1069 (ADR-158): a count saved by someone who may count at the branch but not commit there waits for the owner,
     * with or without {@code commit}: it keeps the counts and the app's number at the time, and stock does not change.
     */
    private Stocktake createAndCommit(StocktakeRequest r) {
        Stocktake s = record(r);
        if (!r.commitNow() || s.status().equals(WAITING)) {
            return s;
        }
        return commit(s.id(), r.acknowledged() == null ? List.of() : r.acknowledged(), List.of(), r.offline());
    }

    private Stocktake record(StocktakeRequest r) {
        UUID branch = branches.resolveStocking(COUNT, r.branchId());
        String status = CurrentPrincipal.require().may(COMMIT, branch) ? "draft" : WAITING;
        Set<UUID> seen = new HashSet<>();
        List<FieldProblem> problems = new ArrayList<>();
        for (int i = 0; i < r.lines().size(); i++) {
            StocktakeLineRequest line = r.lines().get(i);
            if (!seen.add(line.productId())) {
                problems.add(new FieldProblem("lines[" + i + "].product_id", "duplicate", "Count each product once."));
            } else if (!repo.productExists(line.productId())) {
                problems.add(new FieldProblem("lines[" + i + "].product_id", "unknown_product", "No such product."));
            }
            if (!Quantities.exact(line.countedQty())) {
                problems.add(
                        new FieldProblem("lines[" + i + "].counted_qty", "invalid", "At most three decimal places."));
            }
        }
        if (!problems.isEmpty()) {
            throw ApiException.validation(problems);
        }
        UUID id = UUID.randomUUID();
        UUID by = CurrentPrincipal.require().userId();
        // A line's own window is judged even without the count's offline block (review of #1059, round 6).
        if (r.offline() != null || r.lines().stream().anyMatch(l -> l.since() != null)) {
            refuseIfMovedSince(branch, r, by);
        }
        // Re-review of #1071 (ADR-158): each app's number is read under its balance lock, taken in product order as the
        // commit
        // takes them, so a count recorded while another count of the item is being saved waits for it and reads its
        // result.
        // The count is then dated after the locks (clock_timestamp), so it is never dated before a save it already
        // includes. The ledger's lock makes a zero row for an item the branch never held, so even a first count is
        // ordered.
        Map<UUID, BigDecimal> expected = new HashMap<>();
        r.lines().stream()
                .map(StocktakeLineRequest::productId)
                .sorted()
                .forEach(p -> expected.put(p, ledger.lock(branch, p)));
        repo.insertStocktake(id, branch, status, blankToNull(r.note()), by);
        for (StocktakeLineRequest line : r.lines()) {
            repo.insertStocktakeLine(id, line.productId(), line.countedQty(), expected.get(line.productId()));
        }
        audit.record(AuditLog.Entry.created(
                "retail.stocktake.created",
                STOCKTAKE,
                id,
                branch,
                Map.of("lines", r.lines().size(), "status", status)));
        return visible(repo.stocktake(id, false).orElseThrow());
    }

    /**
     * Issue #1055 (ADR-154): a count kept on the phone describes the shelf when it was made. When someone else recorded a
     * movement of a counted item at the branch after the phone was last online (a sale at the till, a delivery, a move), or
     * the counter's own sale made after the count reached the server first, the count may no longer match the shelf, and
     * committing it would undo what was recorded. It is refused in plain words, naming the items, and
     * nothing is kept, so its maker checks those items and saves the count again.
     */
    private void refuseIfMovedSince(UUID branch, StocktakeRequest r, UUID by) {
        java.time.Instant now = clock.now();
        // Review of #1059, round 5: each line is judged from when it was counted. A line carried over from a refused
        // count by
        // Fix keeps that count's times, so a movement since then, the counter's own online sale or one from another
        // device
        // included, is still a clash; a line counted again is judged from its new count.
        // A line carried over keeps its own window (`since`); every other line is judged from the count's own, when it
        // was
        // kept offline. OfflineEntry is a record, so lines of one window share one query.
        Map<OfflineEntry, List<UUID>> windows = new LinkedHashMap<>();
        Set<OfflineEntry> carried = new HashSet<>();
        for (StocktakeLineRequest l : r.lines()) {
            OfflineEntry w = l.since() == null ? r.offline() : l.since();
            if (w != null) {
                windows.computeIfAbsent(w, k -> new ArrayList<>()).add(l.productId());
            }
            if (l.since() != null && !l.since().equals(r.offline())) {
                carried.add(l.since());
            }
        }
        List<StockRepository.MovedSince> moved = new ArrayList<>();
        for (Map.Entry<OfflineEntry, List<UUID>> w : windows.entrySet()) {
            java.time.Instant made = w.getKey().madeAt(now);
            // Others' movements are judged on the server's clock, from when the phone was last online, never from the
            // phone's own time of the count, which a fast phone clock would put after a colleague's sale (round 2).
            java.time.Instant online =
                    w.getKey().onlineAsOf().isAfter(now) ? now : w.getKey().onlineAsOf();
            // Round 6: a carried window judges every own movement since then too, not only sales; the count's own
            // window
            // keeps the sale-only rule, since the counter's own entries sent first are rightly in the balance.
            moved.addAll(repo.movedSince(branch, w.getValue(), online, made, by, carried.contains(w.getKey())));
        }
        if (moved.isEmpty()) {
            return;
        }
        java.util.function.Function<StockRepository.MovedSince, String> named =
                m -> (m.description() == null ? m.code() : m.description())
                        + (m.qty().signum() == 0
                                ? " (in and out)"
                                : " (" + m.qty().abs().stripTrailingZeros().toPlainString()
                                        + (m.qty().signum() < 0 ? " out)" : " in)"));
        List<String> theirs = moved.stream().filter(m -> !m.own()).map(named).toList();
        // Issue #1874: a carried line is judged against its own first save too, which is a count and no sale.
        List<String> yours = moved.stream()
                .filter(m -> m.own() && m.sales())
                .map(named)
                .toList();
        List<String> countedBefore = moved.stream()
                .filter(m -> m.own() && m.counted())
                .map(named)
                .toList();
        List<String> otherOwn = moved.stream()
                .filter(m -> m.own() && !m.sales() && !m.counted())
                .map(named)
                .toList();
        // Review of #1059: said as it happened, so a counter whose own later sale arrived first knows to count again.
        List<String> what = new ArrayList<>();
        if (!theirs.isEmpty()) {
            what.add("someone else recorded stock of " + firstNames(theirs));
        }
        if (!yours.isEmpty()) {
            what.add("your own sale of " + firstNames(yours) + " made after the count reached the server first");
        }
        if (!countedBefore.isEmpty()) {
            what.add("a count you saved earlier, of " + firstNames(countedBefore) + ", went in first");
        }
        if (!otherOwn.isEmpty()) {
            what.add("your own entry of " + firstNames(otherOwn) + " reached the server first");
        }
        throw new ApiException(
                HttpStatus.CONFLICT,
                STOCK_CHANGED_SINCE_COUNT,
                "Stock changed since the count",
                "After this count was made on the phone, " + String.join(", and ", what)
                        + " at this branch, so the count may no longer match the shelf. It was not saved, so nothing"
                        + " recorded is undone. Tap Fix, count those items again, and save the count.");
    }

    /**
     * Issue #728: the counts started at a branch and neither saved nor thrown away, newest first, for someone who may count
     * there, so My stock and Count stock can offer to finish or throw away each one.
     */
    @Transactional(readOnly = true)
    List<OpenStocktake> openStocktakes(UUID branchId) {
        return repo.openStocktakes(branches.resolve(COMMIT, branchId));
    }

    /**
     * Issue #1069 (ADR-158): the counts waiting for the owner, oldest first, at the branch named or at every branch where the
     * caller may commit, each with its branch's name, for the owner's list on My stock and Count stock (review of #1071).
     */
    @Transactional(readOnly = true)
    List<StockApi.StocktakeSummary> waitingStocktakes(UUID branchId) {
        List<UUID> at = branchId != null
                ? List.of(branches.resolve(COMMIT, branchId))
                : branches.visible(COMMIT).stream().map(Branch::id).toList();
        return repo.waitingStocktakes(at);
    }

    /** Issue #1069: the caller's own counts at the branch waiting for the owner, and any sent back since their last count. */
    @Transactional(readOnly = true)
    List<StockApi.StocktakeSummary> ownStocktakes(UUID branchId) {
        UUID branch = branches.resolve(COUNT, branchId);
        List<StockApi.StocktakeSummary> own =
                repo.ownStocktakes(branch, CurrentPrincipal.require().userId());
        if (mayKnowExpected(branch)) {
            return own;
        }
        // Review of #1071: how many lines differ tells a blind counter which counts were off, so it is left out too.
        return own.stream()
                .map(c -> new StockApi.StocktakeSummary(
                        c.id(),
                        c.branchId(),
                        c.branchName(),
                        c.status(),
                        c.createdAt(),
                        c.createdBy(),
                        c.countedByName(),
                        c.lines(),
                        null,
                        c.sentBackAt(),
                        c.sentBackNote()))
                .toList();
    }

    /**
     * Issue #1069 (ADR-158): a holder of commit at the branch returns a count waiting for the owner to its counter with a
     * note saying what to count again. Stock never changes and the count is final; the counter counts again. Anything but a
     * waiting count is refused with 409 {@code stocktake_not_waiting}.
     */
    @Transactional
    Stocktake sendBack(UUID id, String note) {
        Principal principal = CurrentPrincipal.require();
        Stocktake s = repo.stocktake(id, true)
                .filter(x -> principal.may(COMMIT, x.branchId()))
                .orElseThrow(ApiException::notFound);
        if (!s.status().equals(WAITING)) {
            throw notWaiting();
        }
        repo.markSentBack(id, principal.userId(), note.trim());
        Map<String, Object> after = new LinkedHashMap<>();
        after.put("status", "sent_back");
        after.put("counted_by", s.createdBy());
        after.put("note", note.trim());
        audit.record(new AuditLog.Entry(
                "retail.stocktake.sent_back", STOCKTAKE, id, s.branchId(), Map.of("status", WAITING), after));
        return visible(repo.stocktake(id, false).orElseThrow());
    }

    private static ApiException notWaiting() {
        return new ApiException(
                HttpStatus.CONFLICT,
                "stocktake_not_waiting",
                "Count not waiting",
                "This count is no longer waiting for the owner. It was approved or sent back already.");
    }

    /**
     * Issue #1069 (ADR-157): what the app holds at a branch, for the count sheet of a holder of {@code
     * retail.stocktake.see_expected} there. Anyone else is refused (403 without it, 404 outside their branches), so a blind
     * count stays blind.
     */
    @Transactional(readOnly = true)
    List<StockApi.StocktakeExpected> expected(UUID branchId) {
        return repo.expectedAt(branches.resolve(SEE_EXPECTED, branchId));
    }

    @Transactional(readOnly = true)
    Stocktake stocktake(UUID id) {
        Principal principal = CurrentPrincipal.require();
        return repo.stocktake(id, false)
                .filter(s -> principal.may("retail.stock.read", s.branchId()))
                .map(this::visible)
                .orElseThrow(ApiException::notFound);
    }

    /**
     * FR-RET-08, FR-RET-11: under the stock-take's lock and each balance's lock, the variance measured
     * when the count was taken (counted less {@code expected_qty}) becomes an adjustment movement at
     * the product's cost, so a sale, restock, usage or void recorded between count and commit stays
     * in the balance. The net value posts to stock shrinkage against inventory in one entry for the
     * branch. When later movements mean the adjustment would take a balance below zero, the count no
     * longer describes the shelf: the commit is refused with 409 {@code stock_moved_since_count}.
     *
     * <p>Issue #636: a line that takes an item holding stock to 0, or to less than half of it, is the likely slip of a tap.
     * Review the difference asks a tick for each; the commit names the ticked ones in {@code acknowledged}, and is refused
     * with 409 {@code big_drop_not_acknowledged} while one is missing, so a stale draft from another tab or the API never
     * writes such a drop unasked.
     */
    @Transactional
    Stocktake commit(UUID id, List<UUID> acknowledged) {
        return commit(id, acknowledged, List.of(), null);
    }

    /**
     * As {@link #commit(UUID, List)}, which also approves a count waiting for the owner (issue #1069, ADR-158): each line in
     * {@code kept} is kept at the app's number (Keep the app number), moves nothing and needs no tick; every other line is
     * taken from the count.
     */
    @Transactional
    Stocktake commit(UUID id, List<UUID> acknowledged, List<UUID> kept) {
        return commit(id, acknowledged, kept, null);
    }

    /** As {@link #commit(UUID, List, List)}; a count kept on the phone (issue #1055, ADR-154) is dated the day it was made. */
    private Stocktake commit(UUID id, List<UUID> acknowledged, List<UUID> keptAtApp, OfflineEntry offline) {
        Principal principal = CurrentPrincipal.require();
        Stocktake s = repo.stocktake(id, true)
                .filter(x -> principal.may(COMMIT, x.branchId()))
                .orElseThrow(ApiException::notFound);
        if (s.status().equals("discarded")) {
            throw new ApiException(
                    HttpStatus.CONFLICT,
                    "stocktake_discarded",
                    "Stock count cancelled",
                    "This stock count was cancelled, so it cannot be committed. Count the items again.");
        }
        if (s.status().equals("sent_back")) {
            throw notWaiting();
        }
        if (!s.status().equals("draft") && !s.status().equals(WAITING)) {
            throw new ApiException(
                    HttpStatus.CONFLICT,
                    "stocktake_committed",
                    "Stock count committed",
                    "This stock count has been committed already.");
        }
        Set<UUID> kept = new HashSet<>(keptAtApp);
        // A draft made before the branch was closed or marked as not stocking must not write stock there (issue #329,
        // ADR-041).
        branches.requireStocks(s.branchId(), "branch_id");
        Set<UUID> ticked = new HashSet<>(acknowledged);
        // Issue #656: sorted by item code, so a refusal capped at five names the same five every time.
        List<String> unticked = s.lines().stream()
                .filter(l -> bigDrop(l) && !ticked.contains(l.productId()) && !kept.contains(l.productId()))
                .sorted(Comparator.comparing(StocktakeLine::code, Comparator.nullsLast(Comparator.naturalOrder())))
                .map(l -> l.description() == null ? l.code() : l.description())
                .toList();
        if (!unticked.isEmpty()) {
            throw new ApiException(
                    HttpStatus.CONFLICT,
                    "big_drop_not_acknowledged",
                    "Tick the lines marked before you save",
                    "The count of " + firstNames(unticked)
                            + " removes more than half of what was there. Review the difference again and tick each line marked"
                            + " before you save the count.");
        }
        List<StocktakeLine> lines = new ArrayList<>(s.lines());
        lines.sort(Comparator.comparing(StocktakeLine::productId));
        List<Movement> movements = new ArrayList<>();
        long losses = 0;
        long gains = 0;
        List<String> recount = new ArrayList<>();
        for (StocktakeLine line : lines) {
            BigDecimal balance = ledger.lock(s.branchId(), line.productId());
            if (kept.contains(line.productId())) {
                // Issue #1069: Keep the app number; the line moves nothing, and says it was kept.
                repo.commitLine(
                        id,
                        line.productId(),
                        BigDecimal.ZERO,
                        ledger.averageCost(s.branchId(), line.productId()),
                        true);
                continue;
            }
            BigDecimal variance = new BigDecimal(line.countedQty()).subtract(new BigDecimal(line.expectedQty()));
            if (balance.add(variance).signum() < 0) {
                recount.add(line.code());
                continue;
            }
            // ADR-079: a count's difference is valued at the branch's average, read under the balance lock just taken.
            long cost = ledger.averageCost(s.branchId(), line.productId());
            repo.commitLine(id, line.productId(), variance, cost, false);
            if (variance.signum() == 0) {
                continue;
            }
            movements.add(new Movement(
                    s.branchId(), line.productId(), "adjustment", variance, cost, STOCKTAKE, id, null, null, null));
            long value = Quantities.value(variance.abs(), cost);
            if (variance.signum() < 0) {
                losses += value;
            } else {
                gains += value;
            }
        }
        // Review of #1071 (ADR-158): two counts of one item each measured their difference against the stock of their
        // own
        // time. When the later one was saved first, this one's difference would be taken on top of it, so the item
        // would
        // move twice. Asked under every balance lock just taken, so a count saved at the same moment is seen or waits.
        List<UUID> taken = lines.stream()
                .map(StocktakeLine::productId)
                .filter(p -> !kept.contains(p))
                .toList();
        Set<UUID> countedAgain = new HashSet<>(repo.countedAgainSince(s.branchId(), taken, s.createdAt(), id));
        if (!recount.isEmpty() || !countedAgain.isEmpty()) {
            List<StocktakeLine> moved = lines.stream()
                    .filter(l -> countedAgain.contains(l.productId()) || recount.contains(l.code()))
                    .sorted(Comparator.comparing(StocktakeLine::code, Comparator.nullsLast(Comparator.naturalOrder())))
                    .toList();
            throw new ApiException(
                    HttpStatus.CONFLICT,
                    "stock_moved_since_count",
                    "Stock moved since the count",
                    "Stock of "
                            + firstNames(moved.stream()
                                    .map(l -> l.description() == null ? l.code() : l.description())
                                    .toList())
                            + " has moved or was counted again since this count was made, so the count no longer matches"
                            + " the shelf. Keep the app number for it, or recount it in a new stock count.",
                    List.of(),
                    Map.of(
                            "product_ids",
                            moved.stream().map(l -> l.productId().toString()).toList()));
        }
        // A count kept on the phone moves stock and money on the day it was made, never on the day it arrived
        // (ADR-154).
        LocalDate today = OfflineEntry.day(
                offline,
                clock.today(tenant.profile().timezone()),
                clock.now(),
                tenant.profile().timezone(),
                List.of(s.branchId()));
        ledger.record(today, movements);
        Optional<PostedEntry> entry = books.post(new Posting(
                s.branchId(),
                today,
                "Stock-take " + id.toString().substring(0, 8),
                "Stock-take variance at cost",
                STOCKTAKE,
                id,
                "retail.stocktake:" + id,
                List.of(
                        Leg.debit("stock_shrinkage", losses),
                        Leg.credit("inventory", losses),
                        Leg.debit("inventory", gains),
                        Leg.credit("stock_shrinkage", gains))));
        repo.markCommitted(
                id, principal.userId(), entry.map(PostedEntry::entryId).orElse(null));
        Map<String, Object> after = new LinkedHashMap<>();
        after.put("adjusted_lines", movements.size());
        // Issue #1069: who counted and how many lines were kept at the app's number; the entry's actor is who approved.
        after.put("counted_by", s.createdBy());
        after.put("kept_app_number_lines", (int)
                s.lines().stream().filter(l -> kept.contains(l.productId())).count());
        audit.record(new AuditLog.Entry(
                "retail.stocktake.committed", STOCKTAKE, id, s.branchId(), Map.of("status", s.status()), after));
        entryDates.auditOffline(offline, today, STOCKTAKE, id, s.branchId());
        return visible(repo.stocktake(id, false).orElseThrow());
    }

    /**
     * Issue #656: ends a draft count without writing stock, so it no longer blocks a correction of its items or the closing of
     * its branch. The person who made it, or anyone who may count at its branch, may discard it. Discarding a discarded count
     * again returns it unchanged; a committed count is refused with 409 {@code stocktake_committed}.
     */
    @Transactional
    Stocktake discard(UUID id) {
        Principal principal = CurrentPrincipal.require();
        Stocktake s = repo.stocktake(id, true)
                .filter(x -> principal.userId().equals(x.createdBy())
                        || principal.may("retail.stocktake.commit", x.branchId()))
                .orElseThrow(ApiException::notFound);
        if (s.status().equals("committed")) {
            throw new ApiException(
                    HttpStatus.CONFLICT,
                    "stocktake_committed",
                    "Stock count committed",
                    "This stock count has been committed already, so it cannot be discarded.");
        }
        if (s.status().equals(WAITING)) {
            // Issue #1069: a count waiting for the owner ends only by approval or by being sent back.
            throw new ApiException(
                    HttpStatus.CONFLICT,
                    "stocktake_waiting",
                    "Count waiting for the owner",
                    "This count is waiting for the owner, who approves it or sends it back.");
        }
        if (s.status().equals("draft")) {
            repo.markDiscarded(id, principal.userId());
            audit.record(new AuditLog.Entry(
                    "retail.stocktake.discarded",
                    STOCKTAKE,
                    id,
                    s.branchId(),
                    Map.of("status", "draft"),
                    Map.of("status", "discarded")));
        }
        return visible(repo.stocktake(id, false).orElseThrow());
    }

    /** Issue #656: the most items a refusal names; the rest are counted, so a long count's refusal stays short. */
    static final int NAMED_AT_MOST = 5;

    /** Issue #656: the first {@link #NAMED_AT_MOST} names, then "and N more" for the rest. */
    static String firstNames(List<String> names) {
        if (names.size() <= NAMED_AT_MOST) {
            return String.join(", ", names);
        }
        return String.join(", ", names.subList(0, NAMED_AT_MOST)) + " and " + (names.size() - NAMED_AT_MOST) + " more";
    }

    /** Issue #629, #636: the count takes an item holding stock to 0, or to less than half of what it held. */
    static boolean bigDrop(StocktakeLine l) {
        BigDecimal expected = new BigDecimal(l.expectedQty());
        return expected.signum() > 0
                && new BigDecimal(l.countedQty()).multiply(BigDecimal.TWO).compareTo(expected) < 0;
    }

    /**
     * Cost needs {@code retail.profit.read} at the count's branch. The app's number and the difference need {@code
     * retail.stocktake.see_expected} or {@code retail.stocktake.commit} there (review of #1071, ADR-158), so a blind count
     * stays blind on every count route, not only on the count sheet.
     */
    private Stocktake visible(Stocktake s) {
        boolean cost = mayReadCost(s.branchId());
        boolean expected = mayKnowExpected(s.branchId());
        if (cost && expected) {
            return s;
        }
        return new Stocktake(
                s.id(),
                s.branchId(),
                s.status(),
                s.note(),
                s.lines().stream()
                        .map(l -> new StocktakeLine(
                                l.productId(),
                                l.code(),
                                l.description(),
                                l.countedQty(),
                                expected ? l.expectedQty() : null,
                                expected ? l.varianceQty() : null,
                                expected ? l.committedVarianceQty() : null,
                                cost ? l.unitCostMinor() : null,
                                l.keptAppNumber()))
                        .toList(),
                s.createdAt(),
                s.createdBy(),
                s.countedByName(),
                s.committedAt(),
                s.committedBy(),
                s.adjustmentEntryId(),
                s.sentBackAt(),
                s.sentBackBy(),
                s.sentBackNote(),
                s.version());
    }

    /**
     * The low_stock_threshold of the stock lists: the business's low stock level (issue #1125, ADR-165), 10 unless the
     * owner chose; at 0 an item with no level of its own is low only when out.
     */
    private String threshold() {
        return Quantities.format(BigDecimal.valueOf(capabilities.lowStockLevel()));
    }

    /**
     * The level filter, {@code out} or {@code low}; null for none (#145). Either keeps only the items a branch has
     * held, low at or below the branch's minimum, else the business's low stock level (issue #490, {@link
     * com.rincoltech.bms.retail.stock.LowStockRule#atBranchSql}).
     */
    static String levelOf(String level) {
        if (level == null || level.isBlank()) {
            return null;
        }
        return switch (level) {
            case LEVEL_OUT, LEVEL_LOW -> level;
            default ->
                throw ApiException.validation(
                        List.of(new FieldProblem("stock_level", "invalid", "stock_level is out or low.")));
        };
    }

    /**
     * The kind filter (#145): no {@code kind} parameter is every kind. A blank {@code kind=} (bound as an empty list), a null
     * element or a kind the movements table cannot hold is refused with 422, never a 500 and never read as every kind.
     */
    static List<String> kindsOf(List<String> kinds) {
        if (kinds != null
                && (kinds.isEmpty() || kinds.stream().anyMatch(k -> k == null || !JdbcStockLedger.KINDS.contains(k)))) {
            throw ApiException.validation(List.of(new FieldProblem("kind", "invalid", "kind is not a movement kind.")));
        }
        return kinds;
    }

    /** Review of #1071 (ADR-158): who may know what the app holds while counting, or approves what was counted. */
    static boolean mayKnowExpected(UUID branchId) {
        Principal principal = CurrentPrincipal.require();
        return principal.may(SEE_EXPECTED, branchId) || principal.may(COMMIT, branchId);
    }

    static boolean mayReadCost(UUID branchId) {
        return CurrentPrincipal.require().may(PROFIT_READ, branchId);
    }

    private static String blankToNull(String s) {
        return s == null || s.isBlank() ? null : s.trim();
    }
}
