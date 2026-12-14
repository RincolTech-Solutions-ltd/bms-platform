/**
 * Retail: the demo business (issue #1106, ADR-163; {@code docs/runbooks/demo-tenant.md}). The {@code reset-demo} command puts
 * the fabricated "Demo Shop" back to its seeded state: it refuses any business not flagged {@code tenants.is_demo}, wipes
 * the demo business's rows through the database's own guarded function ({@code app_demo_reset_wipe}, V168), writes the Demo
 * Shop facts of the help videos (ADR-162) as a fabricated retail export dated from today and loads it through
 * {@link com.rincoltech.bms.retail.imports.RetailExports}, the code a real shop's import uses, then adds the cartons, the
 * price list and the one shared demo login ({@link com.rincoltech.bms.core.identity.DemoLogins}), and deletes the business's
 * files from object storage ({@link com.rincoltech.bms.core.documents.DemoFiles}). Every name, item, price
 * and phone number is invented. It is a command, never part of the application's startup, run each night by the host's
 * timer, and it is refused in production.
 */
@ApplicationModule(
        id = "retail.demo",
        displayName = "Retail: Demo business",
        allowedDependencies = {
            "kernel",
            "core.tenancy",
            "core.identity",
            "core.jobs",
            "core.documents",
            "retail.imports"
        })
package com.rincoltech.bms.retail.demo;

import org.springframework.modulith.ApplicationModule;
