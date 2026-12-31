package com.rincoltech.bms.retail.catalogue;

import com.rincoltech.bms.kernel.Principal;
import com.rincoltech.bms.retail.catalogue.RetailCatalogue.PackUnit;
import java.math.BigDecimal;
import java.time.Instant;
import java.time.LocalDate;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

/**
 * The price lists as the sale reads them (ADR-033, issue #195; docs/specs/trade-capabilities.md section 3), read in
 * the caller's transaction. A sale decides which list applies (the sale's own, the customer's, the customer
 * group's) and asks here for the price of one product in one unit at a quantity on a date. Whether the
 * capability is on is the caller's check ({@code price_lists} in the tenant's retail.capabilities group).
 */
public interface RetailPricing {

    /** The key of the price-lists capability in the tenant's retail.capabilities settings group (ADR-033). */
    String PRICE_LISTS_CAPABILITY = "price_lists";

    /** Who is meant by "everyone who sells" (issue #1808). */
    String SELL = "retail.sale.create";

    Optional<PriceListRef> priceList(UUID priceListId);

    Optional<GroupRef> customerGroup(UUID groupId);

    /**
     * The price in the list for the product in the unit (its base unit or a pack) at the quantity, among the items
     * valid on the date: the one with the largest {@code min_qty} not above the quantity. A break applies to the whole
     * line, not in tiers. Empty when the list has no such item: that a pack then follows the piece is the sale's rule
     * (issue #1621).
     */
    Optional<ListedPrice> price(UUID priceListId, UUID productId, UUID unitId, BigDecimal qty, LocalDate on);

    /**
     * Whether the list had this price for the product in the unit, at this quantity or a smaller one, on some day from
     * {@code since} to {@code today}, one changed again on its first day included (issue #1613, ADR-243): the check that a price a phone
     * charged with no network was the list's and not typed.
     */
    boolean hadPrice(
            UUID priceListId,
            UUID productId,
            UUID unitId,
            BigDecimal qty,
            long priceMinor,
            LocalDate since,
            LocalDate today);

    /**
     * As {@link #hadPrice} for a pack with no price of its own that followed the piece (issue #1621, ADR-246): whether the
     * piece's price at {@code baseQty} pieces or fewer, times the size the pack has now, came to this price on one of those
     * days. False when the pack had a price of its own all that time.
     */
    boolean hadPriceFromPiece(
            UUID priceListId,
            UUID productId,
            UUID pieceUnitId,
            PackUnit pack,
            BigDecimal qty,
            BigDecimal baseQty,
            long priceMinor,
            LocalDate since,
            LocalDate today);

    /**
     * The minimum price per piece for a cost per piece (issue #1022, ADR-020 decision 5 as amended): the owner's
     * cost plus the minimum profit of the band that cost falls in, or null while no band applies. Null means the
     * caller keeps today's rule (a price strictly above cost, at whatever level it compares: a unit price or a pack's
     * whole line); a value means the caller refuses a price below it and allows the exact floor. Issue #1064: the
     * bands are those of the set the line resolves to: with no price list the item's category's set, else the general
     * bands; on a line priced from a list, the list's own set. Issue #1787: a list with no set of its own is held to no
     * band, and the floor is the cost itself. The one floor every caller reads: the sale rule, the offline
     * clash, the live yes/no check and the price list below_cost flag. Never reveals the cost or the band to a caller
     * who may not read it; the caller does that filtering.
     */
    Long profitFloorMinor(long costMinor, UUID productId, UUID priceListId);

    /**
     * Whether the list has a set of minimum profit bands of its own (issue #1787). Without one its prices are the owner's
     * own decision, held only to the cost. A set whose every amount is 0 is none (issue #1789).
     */
    boolean hasOwnMinimum(UUID priceListId);

    /**
     * The prices of the product, valid on the day, in the lists that limit what staff may type (issue #1787): those switched on
     * and with no minimum profit bands of their own ({@link #hasOwnMinimum}). One read for all lists, units and breaks. With {@code at} not null, a
     * moment of that day, a price changed or taken off later that day counts as it was at that moment, and one first set after it does not count
     * (issue #1790).
     */
    List<LimitingPrice> limitingPrices(UUID productId, LocalDate on, Instant at);

    /** As {@link #limitingPrices} for one list that is on, whether it has minimum profit bands of its own or not (issue #1804). */
    List<LimitingPrice> pricesIn(UUID priceListId, UUID productId, LocalDate on, Instant at);

    /** A list for everybody: never given to a customer or a group, or named Wholesale. */
    int FOR_EVERYBODY = 0;
    /** A list somebody had: no customer and no group that is on has it now. */
    int NOBODYS_NOW = 1;
    /** The list of a customer group that is on. */
    int FOR_A_GROUP = 2;
    /** The list of one customer or more, and of no group that is on. */
    int FOR_A_CUSTOMER = 3;

    /**
     * {@code whose}: who has the list (issue #1789), one of the four steps above; of the lists that price an item the lowest step counts.
     * {@code size}: how many pieces the unit holds, null for the piece. {@code off}: a pack that is switched off, whose price
     * still limits the piece when the list has no other (issue #1790).
     */
    record LimitingPrice(
            UUID listId, int whose, UUID unitId, BigDecimal size, boolean off, BigDecimal minQty, long priceMinor) {}

    /**
     * A list: {@code strict} refuses a product that is not in it instead of falling back to the retail price;
     * {@code staffMayUse} is the owner's switch "Everyone who sells can use these prices" (issue #1808).
     */
    record PriceListRef(UUID id, String name, boolean strict, boolean active, boolean staffMayUse) {

        /**
         * Whether the switch gives this person the list (issue #1808, ADR-254): it is on, the list is in use, and they may
         * sell, at the shop when one is given. Every read of a list's prices and every sale that names a list asks here;
         * whoever may use or manage any list is let in by that permission instead, and a customer's own list by the sale.
         */
        public boolean openTo(Principal caller, UUID branchId) {
            return active
                    && staffMayUse
                    && (branchId == null ? caller.hasPermission(SELL) : caller.may(SELL, branchId));
        }
    }

    /** A customer group and the list it prices from, if any. */
    record GroupRef(UUID id, String name, UUID priceListId, boolean active) {}

    /** The price per unit of the item and the quantity break it applies from. */
    record ListedPrice(long priceMinor, BigDecimal minQty) {}
}
