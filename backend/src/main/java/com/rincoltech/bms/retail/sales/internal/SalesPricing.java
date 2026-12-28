package com.rincoltech.bms.retail.sales.internal;

import com.rincoltech.bms.core.tenancy.ChangeReasons;
import com.rincoltech.bms.core.tenancy.CurrentTenant;
import com.rincoltech.bms.kernel.ApiException;
import com.rincoltech.bms.kernel.ApiException.FieldProblem;
import com.rincoltech.bms.kernel.BusinessClock;
import com.rincoltech.bms.kernel.CurrentPrincipal;
import com.rincoltech.bms.retail.catalogue.RetailCatalogue.PackUnit;
import com.rincoltech.bms.retail.catalogue.RetailPricing;
import com.rincoltech.bms.retail.catalogue.RetailPricing.GroupRef;
import com.rincoltech.bms.retail.catalogue.RetailPricing.ListedPrice;
import com.rincoltech.bms.retail.catalogue.RetailPricing.PriceListRef;
import com.rincoltech.bms.retail.sales.internal.SalesApi.Customer;
import com.rincoltech.bms.retail.stock.Quantities;
import com.rincoltech.bms.retail.stock.RetailCapabilities;
import java.math.BigDecimal;
import java.time.Instant;
import java.time.LocalDate;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Component;

/**
 * Which price a sale line takes while the {@code price_lists} capability is on (ADR-033, issue #195;
 * docs/specs/trade-capabilities.md section 3.2). The server decides, in this order: the list the sale names (a list
 * other than the customer's own or the customer group's needs {@code retail.pricelist.use}), else the customer's own
 * list, else the customer group's list, else none. In the list, the item for the product and the sale unit with the
 * largest quantity break not above the line's quantity, valid on the sale date. A pack with no such item follows the
 * piece (issue #1621, ADR-246): the piece's price in the list times the size of the pack, never more than the pack's
 * own retail price. Nothing in the list for either: the retail price of that unit, unless the list is strict. A price
 * the seller types that differs from the resolved one is an override. Money here is integer minor units; a price worked
 * out from the piece is rounded half up once ({@link Quantities#packPrice}), and the line total once by the caller.
 */
@Component
class SalesPricing {

    static final String USE = "retail.pricelist.use";
    static final String OVERRIDE = "retail.price.override";
    static final int MIN_REASON = 5;

    private final RetailCapabilities capabilities;
    private final RetailPricing pricing;
    private final ChangeReasons reasons;
    private final CurrentTenant tenant;
    private final BusinessClock clock;

    SalesPricing(
            RetailCapabilities capabilities,
            RetailPricing pricing,
            ChangeReasons reasons,
            CurrentTenant tenant,
            BusinessClock clock) {
        this.tenant = tenant;
        this.clock = clock;
        this.capabilities = capabilities;
        this.pricing = pricing;
        this.reasons = reasons;
    }

    /**
     * The reason a changed price keeps (ADR-148): what was typed when it is a full reason; with the Owner's
     * {@code require_change_reasons} off, what was typed however short or else "Sold at another price"; {@code null} when
     * a reason is asked for and was not given. Who may change a price and the minimum profit are not touched by it.
     */
    String overrideReason(String typed) {
        return reasons.keep(typed, MIN_REASON, ChangeReasons.Fixed.SOLD_AT_ANOTHER_PRICE);
    }

    /** True while the capability is on; off means the sale takes the path it took before price lists existed. */
    boolean on() {
        return capabilities.enabled(RetailCapabilities.PRICE_LISTS);
    }

    /** The list in force for a sale and why: {@code origin} is request, customer or customer_group. */
    record Chosen(UUID id, String name, boolean strict, String origin) {}

    /**
     * What a line is sold in: the item's own unit ({@code pack} null) or a pack of it, how many of that unit and how many of
     * the item's own unit that is, and the retail price of one.
     */
    record Sold(UUID productId, UUID pieceUnitId, PackUnit pack, BigDecimal qty, BigDecimal baseQty, long retailMinor) {

        UUID unitId() {
            return pack == null ? pieceUnitId : pack.unitId();
        }
    }

    /**
     * The price of one line: where it came from and, for a price of a list, the list and the break that applied.
     * {@code pieceMinor} is the piece's price in the list that a pack goes by (issue #1621), also when the pack is held at its
     * lower retail price (source retail), null for any other. Its break is a number of pieces, not of packs, so the line then
     * keeps the break "from any quantity".
     */
    record Decision(
            String source, UUID listId, BigDecimal breakMinQty, long priceMinor, boolean refused, Long pieceMinor) {}

    /**
     * The list that applies, or null for none. A list that is switched off is passed over (the next level applies);
     * a requested list that is off or unknown is a field problem.
     */
    Chosen choose(UUID branch, UUID requested, Customer customer, List<FieldProblem> problems) {
        Chosen own = own(customer);
        Chosen group = group(customer);
        Chosen automatic = own != null ? own : group;
        if (requested == null) {
            return automatic;
        }
        if (own != null && own.id().equals(requested)) {
            return own;
        }
        if (group != null && group.id().equals(requested)) {
            return group;
        }
        Chosen asked = active(requested, "request");
        if (asked == null) {
            problems.add(new FieldProblem(
                    "price_list_id", "unknown_price_list", "No such price list, or it is switched off."));
            return automatic;
        }
        if (!CurrentPrincipal.require().may(USE, branch)) {
            throw new ApiException(
                    HttpStatus.FORBIDDEN,
                    "permission_denied",
                    "Permission denied",
                    "You do not have permission to price a sale from a list other than the customer's own.");
        }
        return asked;
    }

    /**
     * Issue #1073: whether a sale at this branch for this buyer could be priced from this list without a refusal, as
     * {@link #choose} decides it: the list is switched on, and it is the buyer's own or group's list or the caller
     * holds {@code retail.pricelist.use} there. The live floor check passes over any other list, as the sale would
     * refuse it, so the check never answers for a band set the sale cannot use.
     */
    boolean usable(UUID branch, UUID listId, Customer customer) {
        Chosen asked = active(listId, "request");
        if (asked == null) {
            return false;
        }
        if (CurrentPrincipal.require().may(USE, branch)) {
            return true;
        }
        Chosen own = own(customer);
        Chosen group = group(customer);
        return own != null && own.id().equals(listId)
                || group != null && group.id().equals(listId);
    }

    /** The buyer's own list while it is switched on, else null. */
    private Chosen own(Customer customer) {
        return customer == null ? null : active(customer.priceListId(), "customer");
    }

    /** The list of the buyer's group while the group and the list are switched on, else null. */
    private Chosen group(Customer customer) {
        if (customer == null || customer.customerGroupId() == null) {
            return null;
        }
        return pricing.customerGroup(customer.customerGroupId())
                .filter(GroupRef::active)
                .map(g -> active(g.priceListId(), "customer_group"))
                .orElse(null);
    }

    private Chosen active(UUID listId, String origin) {
        if (listId == null) {
            return null;
        }
        Optional<PriceListRef> list = pricing.priceList(listId).filter(PriceListRef::active);
        return list.map(l -> new Chosen(l.id(), l.name(), l.strict(), origin)).orElse(null);
    }

    /**
     * The price of a line sold with no network (issue #1613, ADR-243): as {@link #decide}, or the list's price of today when
     * that is what the phone charged, since a price set on the phone counts there at once but in the list only from the day
     * it arrives.
     */
    Decision decideOffline(Chosen list, Sold sold, LocalDate on, long charged) {
        Decision onTheDay = decide(list, sold, on);
        if (list == null || !onTheDay.refused() && onTheDay.priceMinor() == charged) {
            return onTheDay;
        }
        Decision now = decide(list, sold, today());
        return "list".equals(now.source()) && now.priceMinor() == charged ? now : onTheDay;
    }

    /** Whether this business has the list, switched on or off, for this seller or not (issue #1613). */
    boolean known(UUID listId) {
        return pricing.priceList(listId).isPresent();
    }

    /**
     * Whether the list had the price a phone charged, on the day its prices were saved or since (issue #1613): its own, or for a
     * pack the one that followed from the piece (issue #1621).
     */
    boolean hadPrice(UUID listId, Sold sold, long charged, Instant pricesAsOf) {
        if (listId == null) {
            return false;
        }
        LocalDate today = today();
        LocalDate since = pricesAsOf == null
                ? today
                : pricesAsOf.atZone(tenant.profile().timezone()).toLocalDate();
        return pricing.hadPrice(listId, sold.productId(), sold.unitId(), sold.qty(), charged, since, today)
                || sold.pack() != null
                        && pricing.hadPriceFromPiece(
                                listId,
                                sold.productId(),
                                sold.pieceUnitId(),
                                sold.pack(),
                                sold.qty(),
                                sold.baseQty(),
                                charged,
                                since,
                                today);
    }

    private LocalDate today() {
        return clock.today(tenant.profile().timezone());
    }

    /**
     * The price per sale unit: the list item when there is one; for a pack without, the one worked out from the piece's item
     * (issue #1621, ADR-246), looked up at the pieces of this line; else the retail price of that unit, or a refusal when the
     * list is strict and prices neither. A pack that costs less at its own retail price takes that one, from a strict list too;
     * a retail price of 0 means that nobody has set one yet, so it holds nothing down.
     */
    Decision decide(Chosen list, Sold sold, LocalDate on) {
        if (list == null) {
            return retail(sold, false);
        }
        Optional<ListedPrice> own = pricing.price(list.id(), sold.productId(), sold.unitId(), sold.qty(), on);
        if (own.isPresent()) {
            return new Decision("list", list.id(), own.get().minQty(), own.get().priceMinor(), false, null);
        }
        Optional<ListedPrice> piece = sold.pack() == null
                ? Optional.empty()
                : pricing.price(list.id(), sold.productId(), sold.pieceUnitId(), sold.baseQty(), on);
        if (piece.isEmpty()) {
            return retail(sold, list.strict());
        }
        long each = piece.get().priceMinor();
        long workedOut = Quantities.packPrice(each, sold.pack().factor());
        return sold.retailMinor() > 0 && workedOut > sold.retailMinor()
                ? new Decision("retail", null, null, sold.retailMinor(), false, each)
                : new Decision("list", list.id(), BigDecimal.ZERO, workedOut, false, each);
    }

    private static Decision retail(Sold sold, boolean refused) {
        return new Decision("retail", null, null, sold.retailMinor(), refused, null);
    }

    /** Whether the line is priced from this list, so the list's own minimum profit applies to it (issue #1064). */
    boolean pricedFrom(UUID listId, Sold sold, LocalDate on) {
        return "list"
                .equals(decide(new Chosen(listId, null, false, "request"), sold, on)
                        .source());
    }
}
