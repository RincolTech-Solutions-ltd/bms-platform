package com.rincoltech.bms.core.tenancy;

import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

/** Branch lookups for the bound tenant (FR-BR-01). Row-level security scopes every call. */
public interface Branches {

    Optional<Branch> findActive(UUID branchId);

    /**
     * The branch whatever its status, read {@code FOR SHARE} in the caller's write transaction (issue #329, ADR-041): a close or a
     * not-stocking change holds the row {@code FOR UPDATE}, so a write that checks the branch here queues behind it and sees the
     * result, and an admin change waits for a write already past its check. Needs a transaction that is not read only.
     */
    Optional<Branch> lockBranch(UUID branchId);

    /** Every branch of the tenant, active and inactive, head office first. */
    List<Branch> all();

    /**
     * What figures read with {@code filter} cover (issue #1401): null for every branch, closed ones too, as
     * {@code Principal.branchFilter} gives it.
     */
    default FiguresCover cover(List<UUID> filter) {
        return FiguresCover.of(all(), filter);
    }

    /**
     * {@code filter} (null for every branch, as {@code Principal.branchFilter} gives it) without the closed branches: what a
     * stock total over all shops counts unless closed ones are asked for (ADR-041 amendment of 2026-12-26, issue #1582).
     */
    default List<UUID> withoutClosed(List<UUID> filter) {
        return all().stream()
                .filter(Branch::active)
                .map(Branch::id)
                .filter(id -> filter == null || filter.contains(id))
                .toList();
    }

    /** The branches closed now that were still open at {@code at}: closed at that moment or later. */
    List<UUID> closedSince(Instant at);

    /**
     * {@link #withoutClosed(List)} for a stock total of a past day (issue #1582): a branch closed at {@code at} or later was
     * open then, so its stock is counted. A closed branch with no closing time on record is left out, and a reopened one
     * is counted, since its earlier closing is not kept on the branch.
     */
    default List<UUID> withoutClosed(List<UUID> filter, Instant at) {
        List<UUID> since = closedSince(at);
        return all().stream()
                .filter(b -> b.active() || since.contains(b.id()))
                .map(Branch::id)
                .filter(id -> filter == null || filter.contains(id))
                .toList();
    }

    /**
     * @param active false for a closed branch (status {@code inactive}, ADR-041)
     * @param stocksGoods false for a branch that keeps no goods, such as a head office that only keeps accounts: the
     *     retail module refuses sales, restocks, transfers and stock adjustments there
     * @param sellsGoods false for a Store, a branch that holds stock and takes transfers and purchases but does not sell: the
     *     retail module refuses a sale, a payment taken and a refund paid there with 422 {@code branch_does_not_sell} (issue
     *     #366, ADR-048)
     * @param logoUrl the same-origin URL of the shop's own logo, versioned by its document id, or null when it has none and
     *     shows the business logo (issue #461, ADR-068)
     */
    record Branch(
            UUID id,
            String code,
            String name,
            boolean headOffice,
            boolean active,
            boolean stocksGoods,
            boolean sellsGoods,
            String logoUrl) {}
}
