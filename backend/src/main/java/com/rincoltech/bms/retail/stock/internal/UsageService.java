package com.rincoltech.bms.retail.stock.internal;

import com.rincoltech.bms.core.audit.AuditLog;
import com.rincoltech.bms.core.ledger.LedgerPosting.PostedEntry;
import com.rincoltech.bms.core.operations.Idempotency;
import com.rincoltech.bms.core.operations.Idempotency.Outcome;
import com.rincoltech.bms.core.tenancy.ChangeReasons;
import com.rincoltech.bms.core.tenancy.CurrentTenant;
import com.rincoltech.bms.kernel.ApiException;
import com.rincoltech.bms.kernel.ApiException.FieldProblem;
import com.rincoltech.bms.kernel.BusinessClock;
import com.rincoltech.bms.kernel.CurrentPrincipal;
import com.rincoltech.bms.retail.catalogue.RetailCatalogue;
import com.rincoltech.bms.retail.catalogue.RetailCatalogue.ProductSnapshot;
import com.rincoltech.bms.retail.stock.EntryDates;
import com.rincoltech.bms.retail.stock.EntryLocations;
import com.rincoltech.bms.retail.stock.OfflineEntry;
import com.rincoltech.bms.retail.stock.Quantities;
import com.rincoltech.bms.retail.stock.RetailBooks;
import com.rincoltech.bms.retail.stock.RetailBooks.Leg;
import com.rincoltech.bms.retail.stock.RetailBooks.Posting;
import com.rincoltech.bms.retail.stock.RetailBranchContext;
import com.rincoltech.bms.retail.stock.StockLedger;
import com.rincoltech.bms.retail.stock.StockLedger.Movement;
import com.rincoltech.bms.retail.stock.internal.UsageApi.UsageLine;
import com.rincoltech.bms.retail.stock.internal.UsageApi.UsageLineRequest;
import com.rincoltech.bms.retail.stock.internal.UsageApi.UsageReport;
import com.rincoltech.bms.retail.stock.internal.UsageApi.UsageRequest;
import java.sql.Date;
import java.time.Instant;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * Usage and damage reports (FR-RET-07, FR-RET-11): each line is valued at the product's cost now
 * (a snapshot on the line), stock moves out of the branch, and the total posts to stock shrinkage
 * against inventory, all in one transaction.
 */
@Service
class UsageService {

    static final String USAGE = "retail.usage";
    static final String PATH = "/api/v1/retail/usage";

    private final JdbcClient jdbc;
    private final RetailCatalogue catalogue;
    private final StockLedger stock;
    private final RetailBooks books;
    private final Idempotency idempotency;
    private final RetailBranchContext branches;
    private final CurrentTenant tenant;
    private final BusinessClock clock;
    private final AuditLog audit;
    /** The audit row of usage kept on the phone offline and dated by the phone (issue #812). */
    private final EntryDates entryDates;

    private final EntryLocations locations;
    private final ChangeReasons reasons;

    UsageService(
            JdbcClient jdbc,
            RetailCatalogue catalogue,
            StockLedger stock,
            RetailBooks books,
            Idempotency idempotency,
            RetailBranchContext branches,
            CurrentTenant tenant,
            BusinessClock clock,
            AuditLog audit,
            EntryDates entryDates,
            EntryLocations locations,
            ChangeReasons reasons) {
        this.reasons = reasons;
        this.entryDates = entryDates;
        this.locations = locations;
        this.jdbc = jdbc;
        this.catalogue = catalogue;
        this.stock = stock;
        this.books = books;
        this.idempotency = idempotency;
        this.branches = branches;
        this.tenant = tenant;
        this.clock = clock;
        this.audit = audit;
    }

    @Transactional
    Outcome<UsageReport> report(String idempotencyKey, UsageRequest r) {
        // The key never covers where the phone was (ADR-122: a retry from a phone that has moved is the same request)
        // nor
        // the offline block (ADR-067 decision 13: an online request whose answer was lost, sent again from the phone
        // with
        // when it was made, is still the same usage).
        UsageRequest resolved = withNewItems(r);
        return idempotency.once(
                idempotencyKey, "POST", PATH, resolved.forKey(), UsageReport.class, () -> record(resolved));
    }

    /**
     * Issue #1055 (ADR-154): usage or damage kept on the phone may name an item added there with no network, by its temporary
     * id; each is replaced by the item it became before anything else, as a sale or a delivery is (ADR-151). An id that is
     * neither stays as sent, so the route's own "no such product" check refuses it as before (as ADR-153 does for records).
     */
    private UsageRequest withNewItems(UsageRequest r) {
        if (r.lines() == null || r.lines().isEmpty()) {
            return r;
        }
        Map<UUID, UUID> refs = catalogue.newItemRefs(r.lines().stream()
                .filter(java.util.Objects::nonNull)
                .map(UsageLineRequest::productId)
                .toList());
        if (refs.isEmpty()) {
            return r;
        }
        List<UsageLineRequest> lines = r.lines().stream()
                .map(l ->
                        l == null ? null : new UsageLineRequest(RetailCatalogue.resolved(refs, l.productId()), l.qty()))
                .toList();
        return new UsageRequest(r.branchId(), r.kind(), r.reason(), r.occurredOn(), lines, r.location(), r.offline());
    }

    private UsageReport record(UsageRequest r) {
        // Usage and damage only take stock out, so a branch that keeps no goods may still report them (ADR-041).
        UUID branch = branches.resolve("retail.usage.report", r.branchId());
        // One reading of the clock for every rule of this request (issue #1637).
        Instant now = clock.now();
        LocalDate today = LocalDate.ofInstant(now, tenant.profile().timezone());
        // An entry kept on the phone offline is dated the day it was made (ADR-067 decision 13).
        LocalDate requested = OfflineEntry.day(
                r.offline(), r.occurredOn(), now, tenant.profile().timezone(), List.of(branch));
        LocalDate on = requested == null ? today : requested;
        List<FieldProblem> problems = new ArrayList<>();
        if (on.isAfter(today)) {
            problems.add(new FieldProblem("occurred_on", "invalid", "Usage cannot be dated in the future."));
        }
        // ADR-079: the balance rows are locked in product order before the branch's average is read.
        r.lines().stream()
                .map(UsageLineRequest::productId)
                .filter(java.util.Objects::nonNull)
                .distinct()
                .sorted()
                .filter(id -> catalogue.find(id).isPresent())
                .forEach(id -> stock.lock(branch, id));
        List<UsageLine> lines = new ArrayList<>();
        for (int i = 0; i < r.lines().size(); i++) {
            UsageLineRequest l = r.lines().get(i);
            ProductSnapshot p = catalogue.find(l.productId()).orElse(null);
            if (p == null) {
                problems.add(new FieldProblem("lines[" + i + "].product_id", "unknown_product", "No such product."));
                continue;
            }
            if (!Quantities.exact(l.qty())) {
                problems.add(new FieldProblem("lines[" + i + "].qty", "invalid", "At most three decimal places."));
                continue;
            }
            // ADR-079: used or damaged goods leave at the branch's average cost.
            long cost = stock.averageCost(branch, p.id());
            lines.add(new UsageLine(
                    i + 1,
                    p.id(),
                    p.code(),
                    p.description(),
                    Quantities.format(l.qty()),
                    cost,
                    Quantities.value(l.qty(), cost)));
        }
        if (!problems.isEmpty()) {
            throw ApiException.validation(problems);
        }
        UUID id = UUID.randomUUID();
        UUID by = CurrentPrincipal.require().userId();
        String currency = tenant.profile().currency();
        long total = lines.stream().mapToLong(UsageLine::lineCostMinor).reduce(0, Math::addExact);
        String movementKind = r.kind().equals("used") ? "usage" : "damage";
        // ADR-148: what happened, "Used" or "Damaged" when no reason is asked for. An entry kept on
        // the phone is judged by the setting as it was when it was made: one made before the Owner
        // turned reasons on is never refused for want of one; one made after is checked as any is.
        ChangeReasons.Fixed fixed = r.kind().equals("used") ? ChangeReasons.Fixed.USED : ChangeReasons.Fixed.DAMAGED;
        boolean madeUnasked =
                r.offline() != null && !reasons.requiredAt(r.offline().madeAt(now));
        String reason = madeUnasked ? reasons.kept(r.reason(), fixed) : reasons.need(r.reason(), 1, fixed, "reason");
        List<Movement> movements = new ArrayList<>();
        List<UUID> lineIds = new ArrayList<>();
        for (UsageLine l : lines) {
            UUID lineId = UUID.randomUUID();
            lineIds.add(lineId);
            movements.add(new Movement(
                    branch,
                    l.productId(),
                    movementKind,
                    r.lines().get(l.lineNo() - 1).qty().negate(),
                    l.unitCostMinor(),
                    USAGE,
                    id,
                    lineId,
                    null,
                    reason));
        }
        stock.record(on, movements);
        UUID entry = books.post(new Posting(
                        branch,
                        on,
                        "Usage " + id.toString().substring(0, 8),
                        (r.kind().equals("used") ? "Stock used: " : "Stock damaged: ") + reason,
                        USAGE,
                        id,
                        "retail.usage:" + id,
                        List.of(Leg.debit("stock_shrinkage", total), Leg.credit("inventory", total))))
                .map(PostedEntry::entryId)
                .orElse(null);
        jdbc.sql("""
                        INSERT INTO retail_usage_reports (id, tenant_id, branch_id, kind, reason, occurred_on, currency,
                            cost_total_minor, journal_entry_id, created_by)
                        VALUES (?, current_setting('app.tenant_id')::uuid, ?, ?, ?, ?, ?, ?, ?, ?)
                        """)
                .params(id, branch, r.kind(), reason, Date.valueOf(on), currency, total, entry, by)
                .update();
        for (int i = 0; i < lines.size(); i++) {
            UsageLine l = lines.get(i);
            jdbc.sql("""
                            INSERT INTO retail_usage_lines (id, tenant_id, report_id, line_no, product_id, qty,
                                unit_cost_minor, line_cost_minor)
                            VALUES (?, current_setting('app.tenant_id')::uuid, ?, ?, ?, ?, ?, ?)
                            """)
                    .params(
                            lineIds.get(i),
                            id,
                            l.lineNo(),
                            l.productId(),
                            r.lines().get(l.lineNo() - 1).qty(),
                            l.unitCostMinor(),
                            l.lineCostMinor())
                    .update();
        }
        // ADR-122: where the phone was, when it said; never in the audit entry.
        locations.record(EntryLocations.USAGE, id, branch, r.location());
        Map<String, Object> after = new LinkedHashMap<>();
        after.put("kind", r.kind());
        after.put("reason", reason);
        after.put("lines", lines.size());
        audit.record(AuditLog.Entry.created("retail.usage.reported", USAGE, id, branch, after));
        entryDates.auditOffline(r.offline(), on, today, USAGE, id, branch);
        UsageReport report = new UsageReport(id, branch, r.kind(), reason, on, currency, total, lines, now, by);
        return StockService.mayReadCost(branch) ? report : withoutCost(report);
    }

    static UsageReport withoutCost(UsageReport r) {
        return new UsageReport(
                r.id(),
                r.branchId(),
                r.kind(),
                r.reason(),
                r.occurredOn(),
                r.currency(),
                null,
                r.lines().stream()
                        .map(l -> new UsageLine(
                                l.lineNo(), l.productId(), l.code(), l.description(), l.qty(), null, null))
                        .toList(),
                r.createdAt(),
                r.createdBy());
    }
}
