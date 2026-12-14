package com.rincoltech.bms.retail.demo.internal;

import com.rincoltech.bms.core.documents.DemoFiles;
import com.rincoltech.bms.core.identity.DemoLogins;
import com.rincoltech.bms.core.jobs.TenantJobs;
import com.rincoltech.bms.core.tenancy.CurrentTenant;
import com.rincoltech.bms.core.tenancy.DemoLogin;
import com.rincoltech.bms.core.tenancy.ModuleSetUp;
import com.rincoltech.bms.core.tenancy.ModuleSettings;
import com.rincoltech.bms.kernel.BusinessClock;
import com.rincoltech.bms.retail.imports.RetailExports;
import java.io.IOException;
import java.io.UncheckedIOException;
import java.math.BigDecimal;
import java.nio.file.Files;
import java.nio.file.Path;
import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.time.LocalDate;
import java.util.Comparator;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.stream.Stream;
import javax.sql.DataSource;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * Puts the demo business back to its seeded state (issue #1106, ADR-163 decision 4). Three steps, each bound to the one
 * business named by its slug: the guarded wipe and the set-up a new retail business gets, in one transaction; the Demo Shop
 * export, through the retail import (one transaction per file, as for a real shop); then the cartons, the price list, the
 * store's role and the demo login, in one transaction. Between the first two, the demo business's files are deleted from
 * object storage. A failure part way leaves the demo business half seeded, never anything else, and the next reset puts it
 * right: every step starts from what the wipe leaves. One reset runs at a time: a PostgreSQL advisory lock is held on a
 * connection of its own for the whole reset, and a second reset (the timer and a run by hand) is refused at once.
 */
@Service
public class DemoShopSeeder {

    /** What a reset did, for the command's output. */
    public record Result(String tenant, int rowsDeleted, int filesDeleted, String importReport, String login) {

        public String render() {
            return "reset-demo: tenant " + tenant + ", " + rowsDeleted + " rows and " + filesDeleted
                    + " files cleared, Demo Shop seeded, sign in as " + login + "\n" + importReport;
        }
    }

    private final TenantJobs tenants;
    private final TransactionTemplate transactions;
    private final JdbcClient jdbc;
    private final CurrentTenant tenant;
    private final ModuleSettings settings;
    private final List<ModuleSetUp> setUps;
    private final RetailExports exports;
    private final DemoLogins logins;
    private final DemoLogin login;
    private final BusinessClock clock;
    private final DemoFiles files;
    private final DataSource dataSource;

    /** The key of the advisory lock one reset holds (issue #1106); no other code takes it. */
    static final long LOCK_KEY = 1_106_000_001L;

    DemoShopSeeder(
            TenantJobs tenants,
            PlatformTransactionManager transactionManager,
            JdbcClient jdbc,
            CurrentTenant tenant,
            ModuleSettings settings,
            List<ModuleSetUp> setUps,
            RetailExports exports,
            DemoLogins logins,
            DemoLogin login,
            BusinessClock clock,
            DemoFiles files,
            DataSource dataSource) {
        this.tenants = tenants;
        this.transactions = new TransactionTemplate(transactionManager);
        this.jdbc = jdbc;
        this.tenant = tenant;
        this.settings = settings;
        this.setUps = setUps;
        this.exports = exports;
        this.logins = logins;
        this.login = login;
        this.clock = clock;
        this.files = files;
        this.dataSource = dataSource;
    }

    /**
     * Resets the business with this slug.
     *
     * @throws IllegalStateException when the business is not the demo business, or the demo login's password is not set;
     *     nothing is written
     * @throws IllegalArgumentException for an unknown or inactive business, or one without retail
     */
    public Result reset(String slug) {
        try (Connection held = dataSource.getConnection()) {
            if (!lock(held, "pg_try_advisory_lock")) {
                throw new IllegalStateException("another reset-demo is running; try again when it ends");
            }
            try {
                return resetLocked(slug);
            } finally {
                lock(held, "pg_advisory_unlock");
            }
        } catch (SQLException e) {
            throw new IllegalStateException("the reset lock could not be taken: " + e.getMessage(), e);
        }
    }

    private static boolean lock(Connection connection, String function) throws SQLException {
        try (PreparedStatement statement = connection.prepareStatement("SELECT " + function + "(?)")) {
            statement.setLong(1, LOCK_KEY);
            try (ResultSet rs = statement.executeQuery()) {
                return rs.next() && rs.getBoolean(1);
            }
        }
    }

    private Result resetLocked(String slug) {
        String password = login.password()
                .orElseThrow(() -> new IllegalStateException(
                        "BMS_DEMO_LOGIN_PASSWORD is not set (" + DemoLogin.MIN_PASSWORD + " characters or more)"));
        // The password is checked and hashed before anything is written, outside any transaction (ADR-059).
        DemoLogins.Prepared prepared = logins.prepare(login.email(), password);
        record Wiped(int rows, LocalDate today) {}
        Wiped wiped = tenants.callAsTenant(
                slug,
                "retail",
                () -> transactions.execute(s -> {
                    CurrentTenant.Profile profile = tenant.profile();
                    if (!profile.demo()) {
                        throw new IllegalStateException("tenant " + slug + " is not the demo business; reset refused");
                    }
                    int rows = jdbc.sql("SELECT app_demo_reset_wipe()")
                            .query(Integer.class)
                            .single();
                    for (ModuleSetUp setUp : setUps) {
                        if (setUp.moduleKey().equals("retail")) {
                            setUp.switchedOn();
                        }
                    }
                    // Every retail tool on, so a visitor sees packs, price lists, customer accounts and the store.
                    settings.change("retail", Map.of("profile", "wholesale_and_shops"), settings.version());
                    return new Wiped(rows, clock.today(profile.timezone()));
                }));

        // Nothing a visitor made stays in object storage: the files of the business go with its rows.
        int filesDeleted = tenants.callAsTenant(slug, "retail", files::deleteAll);

        Path dir = exportDir();
        RetailExports.Result imported;
        try {
            new DemoShopExport(wiped.today()).write(dir);
            imported = exports.importExport(slug, dir, wiped.today());
        } finally {
            delete(dir);
        }
        if (imported.failed()) {
            throw new IllegalStateException("the Demo Shop import failed; run reset-demo again\n" + imported.report());
        }

        tenants.callAsTenant(
                slug,
                "retail",
                () -> transactions.execute(s -> {
                    if (!tenant.profile().demo()) {
                        throw new IllegalStateException("tenant " + slug + " is not the demo business; reset refused");
                    }
                    finish(wiped.today());
                    logins.ensure(prepared, DemoShop.OWNER);
                    return null;
                }));
        return new Result(slug, wiped.rows(), filesDeleted, imported.report(), login.email());
    }

    /** The store holds stock and does not sell; the cartons and the wholesale price list. */
    private void finish(LocalDate today) {
        jdbc.sql("UPDATE branches SET sells_goods = false WHERE code = ?")
                .param(DemoShop.STORE)
                .update();
        UUID carton = jdbc.sql("SELECT id FROM retail_units WHERE lower(name) = 'carton' ORDER BY id LIMIT 1")
                .query(UUID.class)
                .optional()
                .orElseGet(() -> {
                    UUID id = UUID.randomUUID();
                    jdbc.sql("""
                                    INSERT INTO retail_units (id, tenant_id, name)
                                    VALUES (?, current_setting('app.tenant_id')::uuid, 'Carton')
                                    """).param(id).update();
                    return id;
                });
        UUID piece = jdbc.sql("SELECT id FROM retail_units WHERE lower(name) = 'piece' ORDER BY id LIMIT 1")
                .query(UUID.class)
                .single();
        for (DemoShop.Carton c : DemoShop.CARTONS) {
            jdbc.sql("""
                            INSERT INTO retail_product_units (id, tenant_id, product_id, unit_id, factor, purpose, sell_minor)
                            SELECT ?, current_setting('app.tenant_id')::uuid, p.id, ?, ?, 'both', ?
                              FROM retail_products p WHERE p.code = ?
                            """)
                    .params(UUID.randomUUID(), carton, BigDecimal.valueOf(c.pieces()), c.sell(), c.code())
                    .update();
        }
        UUID list = UUID.randomUUID();
        jdbc.sql("""
                        INSERT INTO retail_price_lists (id, tenant_id, name, currency)
                        VALUES (?, current_setting('app.tenant_id')::uuid, ?, 'UGX')
                        """).params(list, DemoShop.PRICE_LIST).update();
        for (DemoShop.ListPrice p : DemoShop.LIST_PRICES) {
            jdbc.sql("""
                            INSERT INTO retail_price_list_items
                                (id, tenant_id, price_list_id, product_id, unit_id, min_qty, price_minor, valid_from)
                            SELECT ?, current_setting('app.tenant_id')::uuid, ?, pr.id, ?, ?, ?, ?
                              FROM retail_products pr WHERE pr.code = ?
                            """)
                    .params(
                            UUID.randomUUID(),
                            list,
                            piece,
                            BigDecimal.valueOf(p.fromQty()),
                            p.price(),
                            today.minusDays(DemoShopExport.BOUGHT_DAYS_AGO),
                            p.code())
                    .update();
        }
    }

    private static Path exportDir() {
        try {
            return Files.createTempDirectory("demo-shop-export");
        } catch (IOException e) {
            throw new UncheckedIOException(e);
        }
    }

    private static void delete(Path dir) {
        try (Stream<Path> files = Files.walk(dir)) {
            files.sorted(Comparator.reverseOrder()).forEach(p -> p.toFile().delete());
        } catch (IOException e) {
            // A temporary folder of fabricated files only; the host's temp clean-up takes what is left.
        }
    }
}
