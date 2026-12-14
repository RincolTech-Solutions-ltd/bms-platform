package com.rincoltech.bms.retail.demo;

import com.rincoltech.bms.retail.demo.internal.DemoShopSeeder;
import java.io.PrintStream;
import java.util.Map;
import org.springframework.boot.SpringApplication;
import org.springframework.boot.WebApplicationType;
import org.springframework.context.ConfigurableApplicationContext;

/**
 * {@code java -jar bms-api.jar reset-demo --tenant <slug>} (issue #1106, ADR-163; {@code docs/runbooks/demo-tenant.md}). Starts
 * the application without the web server and the job scheduler, connected as {@code bms_app} like the API, and puts the demo
 * business back to its seeded Demo Shop. The host's timer runs it each night at 02:00 Africa/Kampala; an operator may run it
 * by hand at any time, and running it twice gives the same shop. Refused when {@code BMS_ENVIRONMENT} is {@code production},
 * for any business not flagged {@code tenants.is_demo}, and while {@code BMS_DEMO_LOGIN_PASSWORD} is unset.
 *
 * <p>Exit status: 0 when the demo business was reset, 1 when it was refused or failed, 2 for a usage error.
 */
public final class DemoResetCommand {

    public static final String NAME = "reset-demo";

    static final String USAGE = "usage: reset-demo --tenant <slug>";

    private DemoResetCommand() {}

    /** The tenant slug from the arguments after the command name. */
    static String parse(String[] args) {
        String tenant = null;
        for (int i = 1; i < args.length; i++) {
            if (args[i].equals("--tenant") && i + 1 < args.length) {
                tenant = args[++i];
            } else {
                throw new IllegalArgumentException("unknown argument " + args[i]);
            }
        }
        if (tenant == null || tenant.isBlank()) {
            throw new IllegalArgumentException("--tenant is required");
        }
        return tenant;
    }

    /** Runs the command from {@code main}; {@code args[0]} is the command name. */
    public static int run(Class<?> application, String[] args) {
        String tenant;
        try {
            tenant = parse(args);
        } catch (IllegalArgumentException e) {
            System.err.println(e.getMessage());
            System.err.println(USAGE);
            return 2;
        }
        if ("production".equalsIgnoreCase(System.getenv("BMS_ENVIRONMENT"))) {
            System.err.println("reset-demo refused: the demo business lives on staging only");
            return 1;
        }
        SpringApplication app = new SpringApplication(application);
        app.setWebApplicationType(WebApplicationType.NONE);
        app.setDefaultProperties(Map.of(
                "db-scheduler.enabled", "false",
                "logging.level.root", "WARN"));
        try (ConfigurableApplicationContext context = app.run()) {
            return run(context.getBean(DemoShopSeeder.class), tenant, System.out, System.err);
        }
    }

    static int run(DemoShopSeeder seeder, String tenant, PrintStream out, PrintStream err) {
        try {
            out.println(seeder.reset(tenant).render());
            return 0;
        } catch (IllegalArgumentException | IllegalStateException e) {
            err.println("reset-demo refused: " + e.getMessage());
            return 1;
        }
    }
}
