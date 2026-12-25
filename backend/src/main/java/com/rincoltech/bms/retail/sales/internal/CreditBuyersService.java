package com.rincoltech.bms.retail.sales.internal;

import com.rincoltech.bms.core.tenancy.Branches;
import com.rincoltech.bms.core.tenancy.CurrentTenant;
import com.rincoltech.bms.core.tenancy.FiguresCover;
import com.rincoltech.bms.kernel.ApiException;
import com.rincoltech.bms.kernel.ApiException.FieldProblem;
import com.rincoltech.bms.kernel.BusinessClock;
import com.rincoltech.bms.kernel.CurrentPrincipal;
import com.rincoltech.bms.kernel.Principal;
import com.rincoltech.bms.kernel.Search;
import com.rincoltech.bms.retail.sales.internal.CreditBuyersApi.Buyer;
import com.rincoltech.bms.retail.sales.internal.CreditBuyersApi.Buyers;
import com.rincoltech.bms.retail.sales.internal.CreditBuyersApi.Part;
import com.rincoltech.bms.retail.sales.internal.CreditBuyersRepository.PartRow;
import com.rincoltech.bms.retail.sales.internal.CreditBuyersRepository.Spec;
import java.time.LocalDate;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * Who owes on credit sales, the late first (issue #1509), under the branch scope of the sales list. As in the grouped summary
 * (ADR-055), a caller without {@code retail.sale.all_sellers} in every branch covered gets the debts of their own sales only.
 */
@Service
class CreditBuyersService {

    /** A debt due within this many days is due soon. */
    static final int SOON_DAYS = 7;

    static final int DEFAULT_LIMIT = 50;
    static final int MAX_LIMIT = 100;
    static final Set<String> PARTS = Set.of("late", "soon", "later");

    private static final PartRow NOBODY = new PartRow(new Part(0, 0, 0), 0, 0);

    private final CreditBuyersRepository repo;
    private final CurrentTenant tenant;
    private final BusinessClock clock;
    private final Branches places;

    CreditBuyersService(CreditBuyersRepository repo, CurrentTenant tenant, BusinessClock clock, Branches places) {
        this.repo = repo;
        this.tenant = tenant;
        this.clock = clock;
        this.places = places;
    }

    @Transactional(readOnly = true)
    Buyers buyers(List<UUID> branchIds, String buyer, String due, Integer offset, Integer limit) {
        Principal principal = CurrentPrincipal.require();
        List<UUID> filter = principal.branchFilter("retail.sale.read", branchIds);
        UUID own = SalesSummaryService.ownSellerOnly(principal, filter, null);
        if (due != null && !PARTS.contains(due)) {
            throw ApiException.validation(List.of(new FieldProblem("due", "invalid", "due is late, soon or later.")));
        }
        if (offset != null && offset < 0) {
            throw ApiException.validation(List.of(new FieldProblem("offset", "invalid", "offset is zero or more.")));
        }
        LocalDate today = clock.today(tenant.profile().timezone());
        int from = offset == null ? 0 : offset;
        int size = limit == null ? DEFAULT_LIMIT : Math.clamp(limit, 1, MAX_LIMIT);
        Spec spec = new Spec(filter, Search.parse(buyer), own, today, SOON_DAYS);
        boolean nowhere = filter != null && filter.isEmpty();
        Map<String, PartRow> parts = nowhere ? Map.of() : repo.parts(spec);
        List<Buyer> rows = nowhere ? List.of() : repo.page(spec, due, from, size + 1);
        boolean more = rows.size() > size;
        PartRow late = parts.getOrDefault("late", NOBODY);
        Part soon = parts.getOrDefault("soon", NOBODY).part();
        Part later = parts.getOrDefault("later", NOBODY).part();
        Part all = sum(late.part(), soon, later);
        // The money by its own due date: a late buyer may owe some that is not late yet.
        long soonMinor = parts.values().stream().mapToLong(PartRow::soonMinor).sum();
        return new Buyers(
                today,
                tenant.profile().currency(),
                SOON_DAYS,
                all,
                late.part(),
                soon,
                later,
                late.lateMinor(),
                soonMinor,
                all.owedMinor() - late.lateMinor() - soonMinor,
                more ? rows.subList(0, size) : rows,
                more,
                more ? from + size : null,
                places.cover(filter).people(own == null ? FiguresCover.EVERYONE : FiguresCover.OWN));
    }

    private static Part sum(Part... parts) {
        long buyers = 0;
        long sales = 0;
        long owed = 0;
        for (Part p : parts) {
            buyers += p.buyers();
            sales += p.sales();
            owed = Math.addExact(owed, p.owedMinor());
        }
        return new Part(buyers, sales, owed);
    }
}
