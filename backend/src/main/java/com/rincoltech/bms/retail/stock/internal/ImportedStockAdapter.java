package com.rincoltech.bms.retail.stock.internal;

import com.rincoltech.bms.core.tenancy.CurrentTenant;
import com.rincoltech.bms.kernel.ApiException;
import com.rincoltech.bms.kernel.BusinessClock;
import com.rincoltech.bms.kernel.CurrentPrincipal;
import com.rincoltech.bms.retail.catalogue.ImportedStock;
import com.rincoltech.bms.retail.stock.EntryDates;
import com.rincoltech.bms.retail.stock.OfflineEntry;
import com.rincoltech.bms.retail.stock.QuickAddPurchase;
import com.rincoltech.bms.retail.stock.RetailBranchContext;
import java.math.BigDecimal;
import java.time.Instant;
import java.time.LocalDate;
import java.util.List;
import java.util.UUID;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Component;

/**
 * Stock's side of Import items (issue #870, ADR-101 amendment of 6 Nov 2026): the branch is checked as Quick add checks it
 * ({@code retail.stocktake.commit} there, a place that keeps goods), a list kept on the phone is dated as every entry kept
 * offline is (ADR-067 decision 13), and each quantity goes in through Quick add's own opening stock.
 */
@Component
class ImportedStockAdapter implements ImportedStock {

    static final String ENTITY = "retail.product_import";

    private final QuickAddService quickAdd;
    private final QuickAddPurchase purchases;
    private final RetailBranchContext branches;
    private final EntryDates entryDates;
    private final CurrentTenant tenant;
    private final BusinessClock clock;

    ImportedStockAdapter(
            QuickAddService quickAdd,
            QuickAddPurchase purchases,
            RetailBranchContext branches,
            EntryDates entryDates,
            CurrentTenant tenant,
            BusinessClock clock) {
        this.quickAdd = quickAdd;
        this.purchases = purchases;
        this.branches = branches;
        this.entryDates = entryDates;
        this.tenant = tenant;
        this.clock = clock;
    }

    @Override
    public Opening check(UUID branchId, Instant occurredAt, Instant onlineAsOf) {
        UUID branch = branches.resolveStocking(QuickAddService.COUNT, branchId);
        OfflineEntry offline = occurredAt == null ? null : new OfflineEntry(occurredAt, onlineAsOf, null);
        Instant now = clock.now();
        LocalDate day = OfflineEntry.madeOn(offline, now, tenant.profile().timezone(), List.of(branch));
        return new Opening(
                branch, day, LocalDate.ofInstant(now, tenant.profile().timezone()));
    }

    @Override
    public void add(Opening at, UUID productId, BigDecimal qty, UUID importId) {
        quickAdd.addOpening(at.branchId(), productId, qty, at.day(), importId);
    }

    @Override
    public void mayBuy(Opening at) {
        if (!CurrentPrincipal.require().may(QuickAddService.BUY, at.branchId())) {
            throw new ApiException(
                    HttpStatus.FORBIDDEN,
                    "permission_denied",
                    "Permission denied",
                    "Recording what was bought needs the permission to buy stock at this shop.");
        }
    }

    @Override
    public Paid buy(Opening at, List<Line> lines, String method, UUID supplierId) {
        QuickAddPurchase.Bought bought = purchases.buyAll(
                at.branchId(),
                lines.stream()
                        .map(l -> new QuickAddPurchase.Item(l.productId(), l.qty(), l.costMinor()))
                        .toList(),
                method,
                supplierId);
        return new Paid(bought.purchaseNo(), bought.totalMinor());
    }

    @Override
    public void recordedOffline(Opening at, Instant occurredAt, Instant onlineAsOf, UUID importId) {
        if (occurredAt != null) {
            entryDates.auditOffline(
                    new OfflineEntry(occurredAt, onlineAsOf, null),
                    at.day(),
                    at.today(),
                    ENTITY,
                    importId,
                    at.branchId());
        }
    }
}
