package com.rincoltech.bms.retail.catalogue.internal;

import com.rincoltech.bms.kernel.Search;
import com.rincoltech.bms.retail.catalogue.RetailCatalogue.PackUnit;
import com.rincoltech.bms.retail.catalogue.RetailPricing.LimitingPrice;
import com.rincoltech.bms.retail.catalogue.RetailPricing.ListedPrice;
import com.rincoltech.bms.retail.catalogue.internal.PriceListApi.Group;
import com.rincoltech.bms.retail.catalogue.internal.PriceListApi.Item;
import com.rincoltech.bms.retail.catalogue.internal.PriceListApi.PriceList;
import java.math.BigDecimal;
import java.sql.Date;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Timestamp;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneOffset;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Repository;

/** SQL for price lists, their items and customer groups. Row-level security supplies the tenant predicate (ADR-003). */
@Repository
class PriceListRepository {

    private final JdbcClient jdbc;

    PriceListRepository(JdbcClient jdbc) {
        this.jdbc = jdbc;
    }

    /** An item's range, for the overlap rule. */
    record Range(UUID id, LocalDate validFrom, LocalDate validTo) {}

    // ---- Lists -------------------------------------------------------------------------------

    private static final String SELECT_LIST = """
            SELECT l.id, l.name, l.currency, l.strict, l.active, l.staff_may_use, l.version,
                   (SELECT count(*) FROM retail_price_list_items i
                     WHERE i.price_list_id = l.id
                       AND (i.valid_to IS NULL OR i.valid_to >= :today AND i.valid_to >= i.valid_from)) AS current_items,
                   (SELECT count(DISTINCT i.product_id) FROM retail_price_list_items i
                     WHERE i.price_list_id = l.id
                       AND (i.valid_to IS NULL OR i.valid_to >= :today AND i.valid_to >= i.valid_from)) AS current_products,
                   (SELECT count(*) FROM retail_price_list_items i
                     WHERE i.price_list_id = l.id AND i.valid_from <= :today
                       AND (i.valid_to IS NULL OR i.valid_to >= :today)) AS prices_today
              FROM retail_price_lists l
            """;

    private static PriceList list(ResultSet rs, int n) throws SQLException {
        return new PriceList(
                rs.getObject("id", UUID.class),
                rs.getString("name"),
                rs.getString("currency").strip(),
                rs.getBoolean("strict"),
                rs.getBoolean("active"),
                rs.getBoolean("staff_may_use"),
                rs.getInt("current_items"),
                rs.getInt("current_products"),
                rs.getInt("prices_today"),
                rs.getInt("version"));
    }

    List<PriceList> lists(LocalDate today) {
        return jdbc.sql(SELECT_LIST + " ORDER BY lower(l.name), l.id")
                .param("today", Date.valueOf(today))
                .query(PriceListRepository::list)
                .list();
    }

    Optional<PriceList> list(UUID id, LocalDate today) {
        return jdbc.sql(SELECT_LIST + " WHERE l.id = :id")
                .param("today", Date.valueOf(today))
                .param("id", id)
                .query(PriceListRepository::list)
                .optional();
    }

    /** The list row, locked for the rest of the transaction: item writes of one list serialise on it. */
    Optional<PriceList> lockList(UUID id, LocalDate today) {
        return jdbc.sql(SELECT_LIST + " WHERE l.id = :id FOR UPDATE OF l")
                .param("today", Date.valueOf(today))
                .param("id", id)
                .query(PriceListRepository::list)
                .optional();
    }

    void insertList(UUID id, String name, String currency, boolean strict, boolean staffMayUse, UUID by) {
        jdbc.sql("""
                        INSERT INTO retail_price_lists (id, tenant_id, name, currency, strict, staff_may_use, created_by)
                        VALUES (?, current_setting('app.tenant_id')::uuid, ?, ?, ?, ?, ?)
                        """).params(id, name, currency, strict, staffMayUse, by).update();
    }

    /**
     * The list Wholesale, opened to everyone who sells (issue #1808), unless one of its name exists (names ignore case): two
     * saves that both make the first list make one.
     */
    boolean insertListIfNew(UUID id, String name, String currency, UUID by) {
        return jdbc.sql("""
                        INSERT INTO retail_price_lists (id, tenant_id, name, currency, strict, staff_may_use, created_by)
                        VALUES (?, current_setting('app.tenant_id')::uuid, ?, ?, false, true, ?)
                        ON CONFLICT DO NOTHING
                        """).params(id, name, currency, by).update() == 1;
    }

    /** Rows changed: 0 when the version moved since it was read. */
    int updateList(UUID id, String name, boolean strict, boolean active, boolean staffMayUse, int expectedVersion) {
        return jdbc.sql("""
                        UPDATE retail_price_lists SET name = ?, strict = ?, active = ?, staff_may_use = ?,
                               updated_at = now(), version = version + 1
                         WHERE id = ? AND version = ?
                        """)
                .params(name, strict, active, staffMayUse, id, expectedVersion)
                .update();
    }

    // ---- Items -------------------------------------------------------------------------------

    /**
     * How a list's price is judged (issues #1022, #1064, #1077, #1081): one rule for the prices saved and for one still being
     * typed (issue #1628). {@code factor} is how many base units one of the unit holds, 1 for the item's own; {@code floor}
     * is bms_retail_profit_floor per piece, null for a tenant with no band for this cost, and then the comparison is null
     * too and the outer coalesce falls back to the old rule (strictly above cost).
     */
    private static String belowCost(String price, String lowest, String factor, String cost) {
        return "coalesce(" + price + " < " + lowest + ", " + price + " <= round(" + factor + " * " + cost + "))";
    }

    /**
     * The lowest price a sale from the list allows in the unit. Issue #1081: a pack's is the ceiling of factor times the
     * floor per piece, never rounded half down: the sale compares the line total of any quantity of packs against the
     * unrounded floor of its pieces, so only a price at or above the ceiling passes at every quantity.
     */
    private static String lowest(String factor, String floor) {
        return "ceil(" + factor + " * " + floor + ")";
    }

    /**
     * The floor is of the list's own set, or the cost itself when it has none (issue #1787), and is worked out on the
     * catalogue cost; a sale uses the branch's average cost (ADR-079), so the two part when a branch bought at another
     * price (docs/sdd/03, FR-RET-04).
     */
    private static final String SELECT_ITEM = """
            SELECT i.id, i.price_list_id, i.product_id, p.code, p.description, i.unit_id, u.name AS unit, i.min_qty,
                   i.price_minor, i.valid_from, i.valid_to, i.ended_by_item_id,
                   %s AS below_cost,
                   f.lowest_minor,
                   lower(p.description) AS sort_key
              FROM retail_price_list_items i
              JOIN retail_products p ON p.id = i.product_id
              JOIN retail_units u ON u.id = i.unit_id
              LEFT JOIN retail_product_units k ON k.product_id = i.product_id AND k.unit_id = i.unit_id
              CROSS JOIN LATERAL (SELECT CASE WHEN i.unit_id = p.unit_id THEN 1 ELSE k.factor END AS factor) q
              CROSS JOIN LATERAL (
                  SELECT %s::bigint AS lowest_minor
                    FROM (SELECT bms_retail_profit_floor(p.cost_minor, i.product_id, i.price_list_id) AS floor_minor) g
              ) f
            """.formatted(
                    belowCost("i.price_minor", "f.lowest_minor", "q.factor", "p.cost_minor"),
                    lowest("q.factor", "g.floor_minor"));

    /**
     * What the rule says of a price: too low or not, and the lowest one allowed, null while no band applies. The factor is
     * the caller's own here, so the lowest price can be more than any amount we keep.
     */
    record Judged(boolean below, BigDecimal lowestMinor) {}

    /** A price not saved yet, judged as {@link #SELECT_ITEM} judges a saved one (issue #1628). */
    Judged judge(long priceMinor, BigDecimal factor, long costMinor, UUID categoryId, UUID listId) {
        return jdbc.sql("""
                        SELECT %s AS below_cost, f.lowest_minor
                          FROM (SELECT ?::bigint AS price_minor, ?::numeric AS factor, ?::bigint AS cost_minor) x
                          CROSS JOIN LATERAL (
                              SELECT %s AS lowest_minor
                                FROM (SELECT bms_retail_profit_floor_in(x.cost_minor, ?::uuid, ?::uuid) AS floor_minor) g
                          ) f
                        """.formatted(
                                belowCost("x.price_minor", "f.lowest_minor", "x.factor", "x.cost_minor"),
                                lowest("x.factor", "g.floor_minor")))
                .params(priceMinor, factor, costMinor, categoryId, listId)
                .query((rs, n) -> new Judged(rs.getBoolean("below_cost"), rs.getBigDecimal("lowest_minor")))
                .single();
    }

    /** Whether the list has a set of bands of its own (issue #1787), by the function that picks the set. */
    boolean hasOwnMinimum(UUID listId) {
        return jdbc.sql("SELECT bms_retail_profit_band_set_in(NULL::uuid, ?::uuid) IS NOT NULL")
                .param(listId)
                .query(Boolean.class)
                .single();
    }

    /**
     * As {@link com.rincoltech.bms.retail.catalogue.RetailPricing#limitingPrices}, or for the one list {@code only} as its
     * {@code pricesIn}; {@code everybodys} is for everybody whoever has it, and any other list given once stays behind those never given (V207). A
     * price changed or taken off within its day ends the day before (V199), at {@code decided_at}: of those that ended so after
     * {@code at}, the first to end is the one that stood at that moment, before the price of the day itself. A price set after {@code at} is
     * left out: it was set at {@code created_at}, when it reached the server, or before that by the time of the phone it was kept
     * on, which {@code decided_at} says until the price ends. So one set on a phone and ended since counts only from when it
     * reached the server, which can leave a sale without a mark and never gives it a wrong one.
     */
    List<LimitingPrice> limitingPrices(UUID only, UUID productId, LocalDate on, Instant at, String everybodys) {
        return jdbc.sql("""
                        SELECT DISTINCT ON (l.id, i.unit_id, i.min_qty) l.id,
                               CASE WHEN lower(l.name) = lower(:everybodys) OR l.given_at IS NULL THEN 0
                                    WHEN EXISTS (SELECT 1 FROM retail_customer_groups g WHERE g.price_list_id = l.id AND g.active) THEN 2
                                    WHEN EXISTS (SELECT 1 FROM retail_customers c WHERE c.price_list_id = l.id) THEN 3
                                    ELSE 1 END AS whose,
                               i.unit_id, u.factor, u.active IS FALSE AS off, i.min_qty, i.price_minor
                          FROM retail_price_list_items i
                          JOIN retail_price_lists l ON l.id = i.price_list_id AND l.active
                          LEFT JOIN retail_product_units u ON u.product_id = i.product_id AND u.unit_id = i.unit_id
                         WHERE i.product_id = :product
                           AND i.valid_from <= :on
                           AND (i.valid_to IS NULL OR i.valid_to >= :on OR i.valid_to = CAST(:on AS date) - 1 AND i.decided_at > :at)
                           AND (CAST(:at AS timestamptz) IS NULL OR least(i.created_at, i.decided_at) <= :at)
                           AND CASE WHEN CAST(:only AS uuid) IS NULL THEN bms_retail_profit_band_set_in(NULL::uuid, l.id) IS NULL
                                    ELSE l.id = :only END
                         ORDER BY l.id, i.unit_id, i.min_qty, (i.valid_to >= :on) IS NOT FALSE, i.decided_at
                        """)
                .param("only", only, java.sql.Types.OTHER)
                .param("everybodys", everybodys)
                .param("product", productId)
                .param("on", Date.valueOf(on), java.sql.Types.DATE)
                .param("at", at == null ? null : at.atOffset(ZoneOffset.UTC), java.sql.Types.TIMESTAMP_WITH_TIMEZONE)
                .query((rs, n) -> new LimitingPrice(
                        rs.getObject("id", UUID.class),
                        rs.getInt("whose"),
                        rs.getObject("unit_id", UUID.class),
                        rs.getBigDecimal("factor"),
                        rs.getBoolean("off"),
                        rs.getBigDecimal("min_qty"),
                        rs.getLong("price_minor")))
                .list();
    }

    /** The cost flag is computed here and removed by the service for a caller who may not see profit. */
    record ItemRow(Item item, String sortKey) {}

    private static ItemRow itemRow(ResultSet rs, LocalDate today) throws SQLException {
        Date to = rs.getDate("valid_to");
        LocalDate from = rs.getDate("valid_from").toLocalDate();
        LocalDate end = to == null ? null : to.toLocalDate();
        // A price changed or taken off by its first day applied on no day (V199, ADR-243).
        boolean over = end != null && (end.isBefore(today) || end.isBefore(from));
        String status = over ? "ended" : from.isAfter(today) ? "scheduled" : "current";
        return new ItemRow(
                new Item(
                        rs.getObject("id", UUID.class),
                        rs.getObject("price_list_id", UUID.class),
                        rs.getObject("product_id", UUID.class),
                        rs.getString("code"),
                        rs.getString("description"),
                        rs.getObject("unit_id", UUID.class),
                        rs.getString("unit"),
                        rs.getBigDecimal("min_qty").setScale(3).toPlainString(),
                        rs.getLong("price_minor"),
                        from,
                        end,
                        rs.getObject("ended_by_item_id", UUID.class),
                        status,
                        rs.getBoolean("below_cost"),
                        // Named only for a price under a band's floor: a price that is allowed needs no figure.
                        rs.getBoolean("below_cost") ? rs.getObject("lowest_minor", Long.class) : null),
                rs.getString("sort_key"));
    }

    Optional<ItemRow> item(UUID id, LocalDate today) {
        return jdbc.sql(SELECT_ITEM + " WHERE i.id = ?")
                .param(id)
                .query((rs, n) -> itemRow(rs, today))
                .optional();
    }

    /** What an item search matches (ADR-039): the product's code and description, by the item rule (issue #1548). */
    static final Search.Fields ITEM_SEARCH =
            Search.Fields.of().names("p.description").codes("p.code").wordStart();

    /**
     * By product description, then id, or by match rank and then description when {@code query} is given; ended
     * items only when asked for.
     */
    List<Search.Ranked<ItemRow>> items(
            UUID listId,
            UUID productId,
            Search.Query query,
            boolean includeEnded,
            LocalDate today,
            int afterRank,
            String afterKey,
            UUID afterId,
            int limit) {
        Search.Match match = query == null ? null : query.match(ITEM_SEARCH);
        String select = match == null
                ? SELECT_ITEM
                : SELECT_ITEM.replace("SELECT i.id,", "SELECT " + match.rank() + " AS search_rank, i.id,");
        StringBuilder sql = new StringBuilder(select + " WHERE i.price_list_id = :list");
        Map<String, Object> params = new LinkedHashMap<>();
        params.put("list", listId);
        if (productId != null) {
            sql.append(" AND i.product_id = :product");
            params.put("product", productId);
        }
        if (match != null) {
            sql.append(" AND ").append(match.where());
            params.putAll(match.params());
        }
        if (!includeEnded) {
            sql.append(" AND (i.valid_to IS NULL OR i.valid_to >= :today AND i.valid_to >= i.valid_from)");
            params.put("today", Date.valueOf(today));
        }
        String statement;
        if (match == null) {
            if (afterKey != null) {
                sql.append(" AND (lower(p.description), i.id) > (:afterKey, :afterId)");
                params.put("afterKey", afterKey);
                params.put("afterId", afterId);
            }
            statement = sql + " ORDER BY lower(p.description), i.id LIMIT :limit";
        } else {
            String keyset = null;
            if (afterKey != null) {
                keyset = "(search_rank, sort_key, id) > (:afterRank, :afterKey, :afterId)";
                params.put("afterRank", afterRank);
                params.put("afterKey", afterKey);
                params.put("afterId", afterId);
            }
            statement = Search.page(sql.toString(), keyset, "search_rank, sort_key, id");
        }
        params.put("limit", limit);
        return jdbc.sql(statement)
                .params(params)
                .query(Search.ranked((rs, n) -> itemRow(rs, today), match != null))
                .list();
    }

    /** Items of the same list, product, unit and break whose range meets [from, to] (to null: open ended). */
    List<Range> overlapping(UUID listId, UUID productId, UUID unitId, BigDecimal minQty, LocalDate from, LocalDate to) {
        return jdbc.sql("""
                        SELECT id, valid_from, valid_to FROM retail_price_list_items
                         WHERE price_list_id = :list AND product_id = :product AND unit_id = :unit AND min_qty = :min
                           AND (valid_to IS NULL OR valid_to >= :from AND valid_to >= valid_from)
                           AND (CAST(:to AS date) IS NULL OR valid_from <= CAST(:to AS date))
                         ORDER BY valid_from, id
                        """)
                .param("list", listId)
                .param("product", productId)
                .param("unit", unitId)
                .param("min", minQty)
                .param("from", Date.valueOf(from))
                .param("to", to == null ? null : Date.valueOf(to), java.sql.Types.DATE)
                .query((rs, n) -> {
                    Date to2 = rs.getDate("valid_to");
                    return new Range(
                            rs.getObject("id", UUID.class),
                            rs.getDate("valid_from").toLocalDate(),
                            to2 == null ? null : to2.toLocalDate());
                })
                .list();
    }

    void insertItem(
            UUID id,
            UUID listId,
            UUID productId,
            UUID unitId,
            BigDecimal minQty,
            long priceMinor,
            LocalDate validFrom,
            LocalDate validTo,
            UUID endedBy,
            UUID by,
            Instant decidedAt) {
        jdbc.sql("""
                        INSERT INTO retail_price_list_items (id, tenant_id, price_list_id, product_id, unit_id, min_qty,
                            price_minor, valid_from, valid_to, ended_by_item_id, created_by, decided_at)
                        VALUES (?, current_setting('app.tenant_id')::uuid, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                        """)
                .params(
                        id,
                        listId,
                        productId,
                        unitId,
                        minQty,
                        priceMinor,
                        Date.valueOf(validFrom),
                        validTo == null ? null : Date.valueOf(validTo),
                        endedBy,
                        by,
                        decidedAt == null ? null : Timestamp.from(decidedAt))
                .update();
    }

    /**
     * Sets the last day of an item, or brings it forward; besides {@link #openAgain} the only change an item ever takes (a guard
     * trigger enforces it). {@code endedBy} is the later price that sets the day, null when a person chose it;
     * {@code decidedAt} is when the person did it, null for now.
     */
    void closeItem(UUID id, LocalDate validTo, UUID endedBy, Instant decidedAt) {
        jdbc.sql("""
                        UPDATE retail_price_list_items SET valid_to = :to, ended_by_item_id = :by,
                               decided_at = coalesce(:at, now())
                         WHERE id = :id AND (valid_to IS NULL OR valid_to > :to)
                        """)
                .param("to", Date.valueOf(validTo))
                .param("by", endedBy, java.sql.Types.OTHER)
                .param(
                        "at",
                        decidedAt == null ? null : decidedAt.atOffset(ZoneOffset.UTC),
                        java.sql.Types.TIMESTAMP_WITH_TIMEZONE)
                .param("id", id)
                .update();
    }

    /** The price that ended because of {@code replaced} ends because of the one that took its place on its first day; its id. */
    Optional<UUID> passLastDayOn(UUID replaced, UUID by) {
        return jdbc.sql("""
                        UPDATE retail_price_list_items SET ended_by_item_id = ?
                         WHERE ended_by_item_id = ? AND valid_to >= valid_from
                        RETURNING id
                        """).params(by, replaced).query(UUID.class).optional();
    }

    /** Takes the last day off the price that had one only because of {@code stopped}, a price that never started; its id. */
    Optional<UUID> openAgain(UUID stopped) {
        return jdbc.sql("""
                        UPDATE retail_price_list_items SET valid_to = NULL, ended_by_item_id = NULL, decided_at = now()
                         WHERE ended_by_item_id = ? AND valid_to >= valid_from
                        RETURNING id
                        """).param(stopped).query(UUID.class).optional();
    }

    /** Whether the price from any quantity was set or taken off after {@code at} (issue #1613, ADR-243). */
    boolean decidedAfter(UUID listId, UUID productId, UUID unitId, Instant at) {
        return jdbc.sql("""
                        SELECT EXISTS (SELECT 1 FROM retail_price_list_items
                         WHERE price_list_id = ? AND product_id = ? AND unit_id = ? AND min_qty = 0
                           AND coalesce(decided_at, created_at) > ?)
                        """)
                .params(listId, productId, unitId, Timestamp.from(at))
                .query(Boolean.class)
                .single();
    }

    /** The price a sale line takes, for the sale path. */
    Optional<ListedPrice> price(UUID listId, UUID productId, UUID unitId, BigDecimal qty, LocalDate on) {
        return jdbc.sql("""
                        SELECT price_minor, min_qty FROM retail_price_list_items
                         WHERE price_list_id = ? AND product_id = ? AND unit_id = ? AND min_qty <= ?
                           AND valid_from <= ? AND (valid_to IS NULL OR valid_to >= ?)
                         ORDER BY min_qty DESC, valid_from DESC, id LIMIT 1
                        """)
                .params(listId, productId, unitId, qty, Date.valueOf(on), Date.valueOf(on))
                .query((rs, n) -> new ListedPrice(rs.getLong("price_minor"), rs.getBigDecimal("min_qty")))
                .optional();
    }

    /** Whether the list had the price since that day; a price changed on its first day has a last day before it (V199). */
    boolean hadPrice(
            UUID listId,
            UUID productId,
            UUID unitId,
            BigDecimal qty,
            long priceMinor,
            LocalDate since,
            LocalDate today) {
        return jdbc.sql("""
                        SELECT EXISTS (SELECT 1 FROM retail_price_list_items
                         WHERE price_list_id = ? AND product_id = ? AND unit_id = ? AND min_qty <= ? AND price_minor = ?
                           AND valid_from <= ? AND (valid_to IS NULL OR valid_to >= ?))
                        """)
                .params(
                        listId,
                        productId,
                        unitId,
                        qty,
                        priceMinor,
                        Date.valueOf(today),
                        Date.valueOf(since.minusDays(1)))
                .query(Boolean.class)
                .single();
    }

    /**
     * As {@link #hadPrice} for a pack that followed the piece (issue #1621): round() is half up here, as Quantities.packPrice
     * is. A pack that had a price of its own from before {@code since} until today never followed it.
     */
    boolean hadPriceFromPiece(
            UUID listId,
            UUID productId,
            UUID pieceUnitId,
            PackUnit pack,
            BigDecimal qty,
            BigDecimal baseQty,
            long priceMinor,
            LocalDate since,
            LocalDate today) {
        return jdbc.sql("""
                        SELECT EXISTS (SELECT 1 FROM retail_price_list_items
                                        WHERE price_list_id = :list AND product_id = :product AND unit_id = :piece
                                          AND min_qty <= :pieces AND round(:factor * price_minor) = :price
                                          AND valid_from <= :today AND (valid_to IS NULL OR valid_to >= :before))
                           AND NOT EXISTS (SELECT 1 FROM retail_price_list_items
                                            WHERE price_list_id = :list AND product_id = :product AND unit_id = :pack
                                              AND min_qty <= :qty AND valid_from < :since
                                              AND (valid_to IS NULL OR valid_to >= :today))
                        """)
                .param("list", listId)
                .param("product", productId)
                .param("piece", pieceUnitId)
                .param("pieces", baseQty)
                .param("factor", pack.factor())
                .param("price", priceMinor)
                .param("today", Date.valueOf(today))
                .param("before", Date.valueOf(since.minusDays(1)))
                .param("pack", pack.unitId())
                .param("qty", qty)
                .param("since", Date.valueOf(since))
                .query(Boolean.class)
                .single();
    }

    // ---- Customer groups ---------------------------------------------------------------------

    private static final String SELECT_GROUP = """
            SELECT g.id, g.name, g.price_list_id, l.name AS price_list, g.active, g.version,
                   (SELECT count(*) FROM retail_customers c WHERE c.customer_group_id = g.id) AS customers
              FROM retail_customer_groups g LEFT JOIN retail_price_lists l ON l.id = g.price_list_id
            """;

    private static Group group(ResultSet rs, int n) throws SQLException {
        return new Group(
                rs.getObject("id", UUID.class),
                rs.getString("name"),
                rs.getObject("price_list_id", UUID.class),
                rs.getString("price_list"),
                rs.getBoolean("active"),
                rs.getInt("customers"),
                rs.getInt("version"));
    }

    List<Group> groups() {
        return jdbc.sql(SELECT_GROUP + " ORDER BY lower(g.name), g.id")
                .query(PriceListRepository::group)
                .list();
    }

    Optional<Group> group(UUID id) {
        return jdbc.sql(SELECT_GROUP + " WHERE g.id = ?")
                .param(id)
                .query(PriceListRepository::group)
                .optional();
    }

    void insertGroup(UUID id, String name, UUID priceListId, UUID by) {
        jdbc.sql("""
                        INSERT INTO retail_customer_groups (id, tenant_id, name, price_list_id, created_by)
                        VALUES (?, current_setting('app.tenant_id')::uuid, ?, ?, ?)
                        """).params(id, name, priceListId, by).update();
    }

    /** Rows changed: 0 when the version moved since it was read. */
    int updateGroup(UUID id, String name, UUID priceListId, boolean active, int expectedVersion) {
        return jdbc.sql("""
                        UPDATE retail_customer_groups SET name = ?, price_list_id = ?, active = ?, updated_at = now(),
                               version = version + 1
                         WHERE id = ? AND version = ?
                        """)
                .params(name, priceListId, active, id, expectedVersion)
                .update();
    }
}
