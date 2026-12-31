package com.rincoltech.bms.retail.sales.internal;

import com.rincoltech.bms.core.tenancy.ChangeReasons;
import com.rincoltech.bms.core.tenancy.CurrentTenant;
import com.rincoltech.bms.kernel.ApiException;
import com.rincoltech.bms.kernel.ApiException.FieldProblem;
import com.rincoltech.bms.kernel.BusinessClock;
import com.rincoltech.bms.kernel.CurrentPrincipal;
import com.rincoltech.bms.kernel.Principal;
import com.rincoltech.bms.retail.catalogue.RetailCatalogue.PackUnit;
import com.rincoltech.bms.retail.catalogue.RetailPricing;
import com.rincoltech.bms.retail.catalogue.RetailPricing.GroupRef;
import com.rincoltech.bms.retail.catalogue.RetailPricing.LimitingPrice;
import com.rincoltech.bms.retail.catalogue.RetailPricing.ListedPrice;
import com.rincoltech.bms.retail.catalogue.RetailPricing.PriceListRef;
import com.rincoltech.bms.retail.sales.internal.SalesApi.Customer;
import com.rincoltech.bms.retail.stock.Quantities;
import com.rincoltech.bms.retail.stock.RetailCapabilities;
import java.math.BigDecimal;
import java.math.RoundingMode;
import java.time.Instant;
import java.time.LocalDate;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Optional;
import java.util.OptionalLong;
import java.util.UUID;
import java.util.stream.Collectors;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Component;

/**
 * Which price a sale line takes while the {@code price_lists} capability is on (ADR-033, issue #195;
 * docs/specs/trade-capabilities.md section 3.2). The server decides, in this order: the list the sale names (a list
 * other than the customer's own or the customer group's needs {@code retail.pricelist.use}, or the owner's switch that
 * opens the list to everyone who sells, issue #1808), else the customer's own list, else the customer group's list, else
 * none. In the list, the item for the product and the sale unit with the largest quantity break not above the line's
 * quantity, valid on the sale date. A pack with no such item follows the
 * piece (issue #1621, ADR-246): the piece's price in the list times the size of the pack, never more than the pack's
 * own retail price. Nothing in the list for either: the retail price of that unit, unless the list is strict. A price
 * the seller types that differs from the resolved one is an override. Money here is integer minor units; a price worked
 * out from the piece is rounded half up once ({@link Quantities#packPrice}), and the line total once by the caller.
 */
@Component
class SalesPricing {

    static final String USE = "retail.pricelist.use";
    static final String MANAGE = "retail.pricelist.manage";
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
        PriceListRef asked =
                pricing.priceList(requested).filter(PriceListRef::active).orElse(null);
        if (asked == null) {
            problems.add(new FieldProblem(
                    "price_list_id", "unknown_price_list", "No such price list, or it is switched off."));
            return automatic;
        }
        if (!mayTake(asked, branch)) {
            throw new ApiException(
                    HttpStatus.FORBIDDEN,
                    "permission_denied",
                    "Permission denied",
                    "You do not have permission to price a sale from a list other than the customer's own.");
        }
        return chosen(asked, "request");
    }

    /**
     * Whether the caller may sell at this shop from a list that is not the buyer's: {@code retail.pricelist.use}, or the owner
     * opened the list to everyone who sells (issue #1808, ADR-254).
     */
    private static boolean mayTake(PriceListRef list, UUID branch) {
        Principal caller = CurrentPrincipal.require();
        return caller.may(USE, branch) || list.openTo(caller, branch);
    }

    /**
     * Issue #1073: whether a sale at this branch for this buyer could be priced from this list without a refusal, as
     * {@link #choose} decides it: the list is switched on, and it is the buyer's own or group's list, one opened
     * to staff, or the caller holds {@code retail.pricelist.use} there. The live floor check passes over any other list, as the sale would
     * refuse it, so the check never answers for a band set the sale cannot use.
     */
    boolean usable(UUID branch, UUID listId, Customer customer) {
        PriceListRef asked =
                pricing.priceList(listId).filter(PriceListRef::active).orElse(null);
        if (asked == null) {
            return false;
        }
        if (mayTake(asked, branch)) {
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
        return list.map(l -> chosen(l, origin)).orElse(null);
    }

    private static Chosen chosen(PriceListRef l, String origin) {
        return new Chosen(l.id(), l.name(), l.strict(), origin);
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

    /** The list as it is, for a caller who found it usable. */
    Chosen named(UUID listId) {
        return active(listId, "request");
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
        return hadPrice(
                listId,
                sold,
                charged,
                pricesAsOf == null
                        ? today
                        : pricesAsOf.atZone(tenant.profile().timezone()).toLocalDate(),
                today);
    }

    /**
     * Whether the price of a line that is being corrected, whose quantity changed and whose price did not, was one the owner had
     * for the new quantity on the day of the sale (issue #1787), one it changed that day included: in the list, or the item's own ({@code ownThen}, or the one of
     * now). For a line not priced from a list, any list that limits it.
     */
    boolean stoodThen(Chosen list, Decision d, Sold sold, long price, LocalDate day, long ownThen) {
        return price == ownThen
                || price == sold.retailMinor()
                || list != null && hadPrice(list.id(), sold, price, day, day)
                || (d == null || !"list".equals(d.source()))
                        && on()
                        && counting(sold, day, null).keySet().stream()
                                .anyMatch(id -> hadPrice(id, sold, price, day, day));
    }

    private boolean hadPrice(UUID listId, Sold sold, long charged, LocalDate since, LocalDate today) {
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
        return followed(list, piece.get().priceMinor(), sold);
    }

    /** The price of a pack that follows the piece's {@code each} in the list, held at the pack's own retail price. */
    private static Decision followed(Chosen list, long each, Sold sold) {
        long workedOut = Quantities.packPrice(each, sold.pack().factor());
        return sold.retailMinor() > 0 && workedOut > sold.retailMinor()
                ? new Decision("retail", null, null, sold.retailMinor(), false, each)
                : new Decision("list", list.id(), BigDecimal.ZERO, workedOut, false, each);
    }

    private static Decision retail(Sold sold, boolean refused) {
        return new Decision("retail", null, null, sold.retailMinor(), refused, null);
    }

    /** The price of the line in this list, or its retail price when the list has none for it (issues #1064, #1787). */
    Decision priceIn(UUID listId, Sold sold, LocalDate on) {
        return decide(new Chosen(listId, null, false, "request"), sold, on);
    }

    /**
     * Whether whoever sells may go below a price the owner set in a price list, down to the buying price (issue #1787). It is
     * the one place that says so: staff may not, whoever sets prices may. To let staff go below it too, answer true.
     */
    private static boolean mayGoBelowListPrice(UUID branch) {
        return CurrentPrincipal.require().may("retail.price.edit", branch);
    }

    /** No band applies: a price must be above the cost. */
    static final String ABOVE_COST = "above_cost";
    /** The cost and the minimum profit of the band it falls in. */
    static final String MINIMUM_PROFIT = "minimum_profit";
    /** A price of a list with no bands of its own, for whoever may go below it: the cost, and not above it. */
    static final String AT_COST = "at_cost";
    /** The same for staff: the price in the list for this unit at this quantity. */
    static final String LIST_PRICE = "list_price";

    /** For staff on a line not priced from a list: the lowest price the owner's lists have for it, or the item's own if less. */
    static final String OWNER_PRICE = "owner_price";

    /**
     * What a price is held to: whether it is enough, by which rule, and the least one of what the line is sold in may cost
     * (null when the rule is above_cost). {@code named}: that figure is a price this seller may see. Otherwise it tells the cost, or a
     * price of a list the seller may not open, so the caller names a cost only to someone who may see profit and the other to nobody.
     */
    record Held(boolean ok, String rule, Long lowestMinor, boolean named) {

        /** A rule of the cost: what it comes to is named only to a reader of profit. */
        Held(boolean ok, String rule, Long lowestMinor) {
            this(ok, rule, lowestMinor, false);
        }

        /** Whether the figure may be named to someone who does or does not see profit. */
        boolean mayName(boolean seesProfit) {
            return lowestMinor != null && (named || seesProfit && !OWNER_PRICE.equals(rule));
        }
    }

    /**
     * The one rule of the sale, of an order or a quotation, of an offline sale and of the live check (issues #1022, #1064, #1787).
     * {@code d} is how the line is priced, null for no list. A line priced from a list with bands of its own is held to those. A line
     * not priced from a list is held to the bands and, for staff, to the lowest price the owner's lists have for it
     * ({@link #ownersLowest}), whichever is more. One priced from any other list is held to the price in that list, as resolved
     * for this unit and quantity: a break of the list for this quantity, a pack that follows the piece. That is so for staff
     * and as long as that price is itself not below the cost; otherwise to the cost. A pack that follows a piece priced at the
     * cost can round to less than the cost of its pieces; the owner's price stands then.
     * {@code asSaved}: a phone with no network charged a price it had saved, so it is held to the cost only.
     * {@code on} is the day the line is priced at, and {@code at}, when not null, the moment of a sale made with no network: the
     * owner's prices count as they were then (issue #1790), and {@code d} is that of {@link #decideAt}.
     * {@code costMinor} is the buying price the price is judged by: today's, or that of the moment {@code at}. A price that is kept when
     * a sale is corrected is judged by the one saved on the line as well ({@link #holdKept}).
     */
    Held hold(
            UUID branch,
            Sold sold,
            long priceMinor,
            long costMinor,
            Decision d,
            boolean asSaved,
            LocalDate on,
            Instant at) {
        UUID listId = d != null && "list".equals(d.source()) ? d.listId() : null;
        Long floor = pricing.profitFloorMinor(costMinor, sold.productId(), listId);
        boolean ok = clears(sold, priceMinor, costMinor, floor);
        if (listId == null && !asSaved && !mayGoBelowListPrice(branch)) {
            Long least = ownersLowest(sold, priceMinor, on, at);
            // Where that price is itself under the bands, or not above the cost, those are the higher limit.
            if (least != null && clears(sold, least, costMinor, floor)) {
                Principal who = CurrentPrincipal.require();
                boolean named = least == sold.retailMinor() || who.may(USE, branch) || who.may(MANAGE, branch);
                return new Held(false, OWNER_PRICE, least, named);
            }
        }
        if (listId == null || floor == null || pricing.hasOwnMinimum(listId)) {
            return new Held(
                    ok, floor == null ? ABOVE_COST : MINIMUM_PROFIT, floor == null ? null : lowest(sold, floor));
        }
        boolean stands =
                clears(sold, d.priceMinor(), costMinor, floor) || d.pieceMinor() != null && d.pieceMinor() >= floor;
        if (stands && !asSaved && !mayGoBelowListPrice(branch)) {
            return new Held(priceMinor >= d.priceMinor(), LIST_PRICE, d.priceMinor(), true);
        }
        long lowest = lowest(sold, floor);
        return stands
                ? new Held(ok || priceMinor >= d.priceMinor(), AT_COST, Math.min(lowest, d.priceMinor()))
                : new Held(ok, AT_COST, lowest);
    }

    /**
     * As {@link #hold}, for a price that may be kept from a sale being corrected: it is enough when today's buying price allows it or
     * {@code savedCostMinor}, the one saved on the line, null for none (issues #1790, #1804). Refused by both, by the lower limit.
     */
    Held holdKept(
            UUID branch, Sold sold, long priceMinor, long costMinor, Long savedCostMinor, Decision d, LocalDate on) {
        Held today = hold(branch, sold, priceMinor, costMinor, d, false, on, null);
        if (today.ok() || savedCostMinor == null) {
            return today;
        }
        Held saved = hold(branch, sold, priceMinor, savedCostMinor, d, false, on, null);
        return saved.ok() ? saved : lower(sold, today, costMinor, saved, savedCostMinor);
    }

    /**
     * What a new sale dated on an earlier day is held to besides the rules of that day, for whoever may not set prices: those of today
     * as well, so that naming a day before the owner raised a price is no way to the old one (issue #1789). Null for no such rule.
     */
    Held holdToday(UUID branch, Chosen list, Sold sold, long priceMinor, long costMinor, LocalDate day) {
        LocalDate today = today();
        return day.isBefore(today) && !mayGoBelowListPrice(branch)
                ? hold(branch, sold, priceMinor, costMinor, decide(list, sold, today), false, today, null)
                : null;
    }

    /** As {@link #decide}, by the prices of the list as they were at a moment of the day (issues #1790, #1804). */
    Decision decideAt(Chosen list, Decision now, Sold sold, LocalDate on, Instant at) {
        if (list == null) {
            return now;
        }
        List<LimitingPrice> then = pricing.pricesIn(list.id(), sold.productId(), on, at);
        LimitingPrice own = at(of(then, sold.unitId()), sold.qty());
        if (own != null) {
            return new Decision("list", list.id(), own.minQty(), own.priceMinor(), false, null);
        }
        LimitingPrice piece = sold.pack() == null ? null : at(of(then, sold.pieceUnitId()), sold.baseQty());
        return piece == null ? retail(sold, false) : followed(list, piece.priceMinor(), sold);
    }

    /**
     * Of two refusals of one price, by the rules and buying price of now and of the moment of the sale, the one with the lower
     * limit (issue #1790): what the seller fell short of at least.
     */
    static Held lower(Sold sold, Held now, long costNow, Held then, long costThen) {
        return limit(sold, then, costThen) < limit(sold, now, costNow) ? then : now;
    }

    private static long limit(Sold sold, Held held, long cost) {
        return held.lowestMinor() == null ? lowest(sold, cost) : held.lowestMinor();
    }

    /**
     * The least staff may type for a line that is not priced from a list, when {@code typedMinor} is below it, else null (issue
     * #1787): the lowest price the owner's lists come to for this unit and quantity on the day ({@link #comesTo}), and never
     * more than the item's own selling price, which always sells. Null while price lists are off.
     */
    private Long ownersLowest(Sold sold, long typedMinor, LocalDate on, Instant at) {
        boolean ownSet = sold.retailMinor() > 0;
        if (ownSet && typedMinor >= sold.retailMinor() || !on()) {
            return null;
        }
        OptionalLong lowest = counting(sold, on, at).values().stream()
                .map(prices -> comesTo(prices, sold))
                .filter(Objects::nonNull)
                .mapToLong(Long::longValue)
                .min();
        if (lowest.isEmpty()) {
            return null;
        }
        long least = ownSet ? Math.min(lowest.getAsLong(), sold.retailMinor()) : lowest.getAsLong();
        return typedMinor < least ? least : null;
    }

    /**
     * The prices of the item in each list that limits what staff may type off a list. A special price must not lower the limit
     * for everybody, so of the lists that price the item only those of the first step count: never given or named Wholesale, else
     * given before and nobody's now, else of a group, else of a customer (issues #1787, #1789).
     * The price of a pack that is switched off counts only when neither the first two steps, nor without them the last two, have
     * another for the item (issue #1790).
     */
    private Map<UUID, List<LimitingPrice>> counting(Sold sold, LocalDate on, Instant at) {
        return counting(pricing.limitingPrices(sold.productId(), on, at), sold);
    }

    /**
     * The lists nobody has when there is one, else the others; without the packs switched off unless those have nothing else; and
     * of what is left the lists of the first step that come to a price for this line. In this order what counts is always a part of what
     * the first two alone would count, so the steps never give a lower limit than they do.
     */
    static Map<UUID, List<LimitingPrice>> counting(List<LimitingPrice> all, Sold sold) {
        boolean nobodys = all.stream().anyMatch(SalesPricing::nobodys);
        List<LimitingPrice> half =
                all.stream().filter(p -> !nobodys || nobodys(p)).toList();
        boolean inUse = half.stream().anyMatch(p -> !p.off());
        Map<UUID, List<LimitingPrice>> lists = half.stream()
                .filter(p -> !inUse || !p.off() || p.unitId().equals(sold.unitId()))
                .collect(Collectors.groupingBy(LimitingPrice::listId, LinkedHashMap::new, Collectors.toList()));
        lists.values().removeIf(prices -> comesTo(prices, sold) == null);
        int first = lists.values().stream()
                .mapToInt(prices -> prices.getFirst().whose())
                .min()
                .orElse(RetailPricing.FOR_EVERYBODY);
        lists.values().removeIf(prices -> prices.getFirst().whose() != first);
        return lists;
    }

    private static boolean nobodys(LimitingPrice p) {
        return p.whose() <= RetailPricing.NOBODYS_NOW;
    }

    /**
     * What one unit of the line comes to in a list, so that another unit or a smaller quantity is no way round its prices: its
     * price as {@link #decide} finds it, a pack following the piece included; else its smallest break above the quantity, of the
     * unit and then of the piece; else the lowest of the packs sold, per piece, for as many of them as the line holds, and when
     * every pack is switched off the lowest of those, since the owner's price is still in the list (issue #1790).
     * A share of a pack is rounded down, so a price worked out from the pack is never refused for its rounding.
     */
    static Long comesTo(List<LimitingPrice> list, Sold sold) {
        List<LimitingPrice> own = of(list, sold.unitId());
        List<LimitingPrice> piece = sold.pack() == null ? List.of() : of(list, sold.pieceUnitId());
        LimitingPrice hit = at(own, sold.qty());
        if (hit != null) {
            return hit.priceMinor();
        }
        LimitingPrice each = at(piece, sold.baseQty());
        if (each == null && !own.isEmpty()) {
            return own.getFirst().priceMinor();
        }
        if (each == null && !piece.isEmpty()) {
            each = piece.getFirst();
        }
        BigDecimal holds = sold.pack() == null ? BigDecimal.ONE : sold.pack().factor();
        if (each != null) {
            return Quantities.packPrice(each.priceMinor(), holds);
        }
        Long lowest = null;
        boolean anySold = list.stream().anyMatch(p -> p.size() != null && !p.off());
        for (UUID unit : list.stream()
                .filter(p -> p.size() != null && !(anySold && p.off()))
                .map(LimitingPrice::unitId)
                .distinct()
                .toList()) {
            List<LimitingPrice> pack = of(list, unit);
            BigDecimal size = pack.getFirst().size();
            LimitingPrice p = at(pack, sold.baseQty().divide(size, 3, RoundingMode.DOWN));
            long share = BigDecimal.valueOf((p == null ? pack.getFirst() : p).priceMinor())
                    .multiply(holds)
                    .divide(size, 0, RoundingMode.DOWN)
                    .longValueExact();
            lowest = lowest == null ? share : Math.min(lowest, share);
        }
        return lowest;
    }

    /** The prices of one unit, the smallest break first. */
    private static List<LimitingPrice> of(List<LimitingPrice> list, UUID unit) {
        return list.stream()
                .filter(p -> p.unitId().equals(unit))
                .sorted(Comparator.comparing(LimitingPrice::minQty))
                .toList();
    }

    /** The price of the largest break not above the quantity, or null. */
    private static LimitingPrice at(List<LimitingPrice> breaks, BigDecimal qty) {
        return breaks.stream()
                .filter(p -> p.minQty().compareTo(qty) <= 0)
                .reduce((a, b) -> b)
                .orElse(null);
    }

    /**
     * Issue #1022, ADR-020 decision 5 as amended: a pack line is judged on its line total against the cost of its pieces plus
     * the minimum profit per piece times the pieces, never on the rounded price per base unit (spec 3.3); a plain line on
     * its unit price. A null {@code floor} ({@link RetailPricing#profitFloorMinor}) means that no band applies: a price
     * strictly above cost at whatever level this line compares.
     */
    private static boolean clears(Sold sold, long priceMinor, long costMinor, Long floor) {
        if (sold.pack() == null) {
            return floor != null ? priceMinor >= floor : priceMinor > costMinor;
        }
        long total = Quantities.value(sold.qty(), priceMinor);
        return floor != null
                ? total >= Quantities.value(sold.baseQty(), floor)
                : total > Quantities.value(sold.baseQty(), costMinor);
    }

    private static long lowest(Sold sold, long floor) {
        return sold.pack() == null ? floor : lowestUnitPrice(sold.qty(), Quantities.value(sold.baseQty(), floor));
    }

    /** The smallest price per unit sold whose line total, rounded half up, reaches {@code lineFloorMinor}. */
    static long lowestUnitPrice(BigDecimal qty, long lineFloorMinor) {
        long p = BigDecimal.valueOf(lineFloorMinor)
                .divide(qty, 0, RoundingMode.CEILING)
                .longValueExact();
        while (p > 0 && Quantities.value(qty, p - 1) >= lineFloorMinor) {
            p--;
        }
        while (Quantities.value(qty, p) < lineFloorMinor) {
            p++;
        }
        return p;
    }
}
