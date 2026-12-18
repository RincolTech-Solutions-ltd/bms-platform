package com.rincoltech.bms.retail.stock;

/**
 * Who sold an imported sale (issue #1252, ADR-190): the SQL every report that groups or labels sales by their seller shares.
 * An imported sale's {@code created_by} is the import ({@link RetailHistory#IMPORT_ACTOR}), not a user of the business; the
 * old system's seller is kept in {@code retail_import_refs.source_user}, as entered. A sale's seller is its user when
 * {@code created_by} is a user of the business; otherwise the source name of its import record when there is one (a sale
 * made from several source rows takes the first name, as the data export does); otherwise its {@code created_by}, which a
 * report labels Unknown. No user account is made for an old seller.
 *
 * <p>An old seller's key is a stable uuid made from the name ({@code md5('import-seller:' || name)}), so the {@code
 * seller_id} a report hands back to drill down stays a uuid and finds exactly that name's sales. Every fragment reads the
 * import records of the bound tenant only: by the tenant of the sale it joins, or by {@code app.tenant_id}, on top of the
 * table's row-level security (ADR-003).
 *
 * <p>The fragments are constants and aliases chosen by the caller, never caller text.
 */
public final class ImportedSellers {

    private ImportedSellers() {}

    /** One source name per imported sale of the bound tenant: {@code (tenant_id, target_id, source_user)}. */
    public static final String NAMES = "(SELECT tenant_id, target_id, min(source_user) AS source_user"
            + " FROM retail_import_refs WHERE target_type = 'retail.sale' AND source_user IS NOT NULL"
            + " AND target_id IS NOT NULL GROUP BY tenant_id, target_id)";

    /** The key of an old seller's name: a uuid made from the name alone. */
    static String nameKey(String name) {
        return "md5('import-seller:' || " + name + ")::uuid";
    }

    /**
     * The two joins a grouped query adds: the user {@code <alias>u} of the sale's {@code created_by} and the source name
     * {@code <alias>n} of the sale. Then {@link #key} and {@link #name} read them.
     *
     * @param alias a short prefix for the two join aliases
     * @param tenant the sale's tenant column
     * @param saleId the sale's id column (on a return line, the id of the sale it returns)
     * @param createdBy the sale's {@code created_by} column
     */
    public static String join(String alias, String tenant, String saleId, String createdBy) {
        return " LEFT JOIN users " + alias + "u ON " + alias + "u.tenant_id = " + tenant + " AND " + alias + "u.id = "
                + createdBy + " LEFT JOIN " + NAMES + " " + alias + "n ON " + alias + "n.tenant_id = " + tenant
                + " AND "
                + alias + "n.target_id = " + saleId;
    }

    /** The seller's key after {@link #join}: the user, else the old seller's name key, else {@code created_by}. */
    public static String key(String alias, String createdBy) {
        return "(CASE WHEN " + alias + "u.id IS NULL AND " + alias + "n.source_user IS NOT NULL THEN "
                + nameKey(alias + "n.source_user") + " ELSE " + createdBy + " END)";
    }

    /** The seller's name after {@link #join}: the user's name, else the source name, else NULL (a report says Unknown). */
    public static String name(String alias) {
        return "coalesce(" + alias + "u.full_name, " + alias + "n.source_user)";
    }

    /**
     * A condition true for the sales whose seller key ({@link #key}) is the parameter: the drill-down's and the own-sales
     * filter's {@code seller_id}. A user's id finds the sales that user made; an old seller's key the sales imported under
     * that name; the import's own id only the imported sales with no source name. The import record lookups are
     * uncorrelated, so the planner reads them once per statement.
     *
     * @param tenant the sale's tenant column
     * @param saleId the sale's id column
     * @param createdBy the sale's {@code created_by} column
     * @param param the named parameter, without the colon
     */
    public static String matches(String tenant, String saleId, String createdBy, String param) {
        String named =
                "SELECT ir.target_id FROM " + NAMES + " ir WHERE ir.tenant_id = current_setting('app.tenant_id')::uuid";
        return "(CASE WHEN EXISTS (SELECT 1 FROM users iu WHERE iu.tenant_id = " + tenant + " AND iu.id = " + createdBy
                + ") OR " + saleId + " NOT IN (" + named + ") THEN " + createdBy + " = :" + param + " ELSE " + saleId
                + " IN (" + named + " AND " + nameKey("ir.source_user") + " = :" + param + ") END)";
    }
}
