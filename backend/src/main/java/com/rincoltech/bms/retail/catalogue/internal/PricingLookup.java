package com.rincoltech.bms.retail.catalogue.internal;

import com.rincoltech.bms.retail.catalogue.RetailCatalogue.PackUnit;
import com.rincoltech.bms.retail.catalogue.RetailPricing;
import com.rincoltech.bms.retail.catalogue.WholesalePrices;
import com.rincoltech.bms.retail.catalogue.internal.PriceListApi.PriceList;
import java.math.BigDecimal;
import java.time.Instant;
import java.time.LocalDate;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/** The sale's read of the price lists (ADR-033, issue #195): the catalogue's public {@link RetailPricing}. */
@Service
class PricingLookup implements RetailPricing {

    private final PriceListRepository repo;
    private final JdbcClient jdbc;

    PricingLookup(PriceListRepository repo, JdbcClient jdbc) {
        this.repo = repo;
        this.jdbc = jdbc;
    }

    @Override
    @Transactional(readOnly = true)
    public Optional<PriceListRef> priceList(UUID priceListId) {
        return repo.list(priceListId, LocalDate.EPOCH).map(PricingLookup::ref);
    }

    static PriceListRef ref(PriceList l) {
        return new PriceListRef(l.id(), l.name(), l.strict(), l.active(), l.staffMayUse());
    }

    @Override
    @Transactional(readOnly = true)
    public Optional<GroupRef> customerGroup(UUID groupId) {
        return repo.group(groupId).map(g -> new GroupRef(g.id(), g.name(), g.priceListId(), g.active()));
    }

    @Override
    @Transactional(readOnly = true)
    public Optional<ListedPrice> price(UUID priceListId, UUID productId, UUID unitId, BigDecimal qty, LocalDate on) {
        return repo.price(priceListId, productId, unitId, qty, on);
    }

    @Override
    @Transactional(readOnly = true)
    public boolean hadPrice(
            UUID priceListId,
            UUID productId,
            UUID unitId,
            BigDecimal qty,
            long priceMinor,
            LocalDate since,
            LocalDate today) {
        return repo.hadPrice(priceListId, productId, unitId, qty, priceMinor, since, today);
    }

    @Override
    @Transactional(readOnly = true)
    public boolean hadPriceFromPiece(
            UUID priceListId,
            UUID productId,
            UUID pieceUnitId,
            PackUnit pack,
            BigDecimal qty,
            BigDecimal baseQty,
            long priceMinor,
            LocalDate since,
            LocalDate today) {
        return repo.hadPriceFromPiece(
                priceListId, productId, pieceUnitId, pack, qty, baseQty, priceMinor, since, today);
    }

    @Override
    @Transactional(readOnly = true)
    public Long profitFloorMinor(long costMinor, UUID productId, UUID priceListId) {
        // The function itself answers null for a tenant with no band for this cost (an empty table): this query
        // still reads exactly one row, that row's one column simply holding null.
        return jdbc.sql("SELECT bms_retail_profit_floor(?::bigint, ?::uuid, ?::uuid)")
                .params(costMinor, productId, priceListId)
                .query(Long.class)
                .optional()
                .orElse(null);
    }

    @Override
    @Transactional(readOnly = true)
    public boolean hasOwnMinimum(UUID priceListId) {
        return repo.hasOwnMinimum(priceListId);
    }

    @Override
    @Transactional(readOnly = true)
    public List<LimitingPrice> limitingPrices(UUID productId, LocalDate on, Instant at) {
        return repo.limitingPrices(null, productId, on, at, WholesalePrices.LIST_NAME);
    }

    @Override
    @Transactional(readOnly = true)
    public List<LimitingPrice> pricesIn(UUID priceListId, UUID productId, LocalDate on, Instant at) {
        return repo.limitingPrices(priceListId, productId, on, at, WholesalePrices.LIST_NAME);
    }
}
