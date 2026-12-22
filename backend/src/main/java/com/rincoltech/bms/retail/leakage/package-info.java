/**
 * Retail: Where money is leaking, and Explain this for a period's profit (issue #1152, ADR-195). Fixed rules over the
 * shop's own records find the patterns an owner misses: an expense category growing faster than sales, an expense far
 * above its usual size or many small ones, the prices one person changed, the sales they cancelled late and the returns they
 * recorded (a person is named only for what the record says they did, issue #1382), the cash book's own figure of the cash not
 * banked, own use and damage rising, the same item counted short again and again or going below
 * zero, credit overdue, over its limit or growing faster than collections, and items sold below cost or still priced below
 * their minimum profit after a cost rise. Each finding carries its kind, a plain sentence with its UGX and numbers, a
 * severity and the screen that shows the records; the list is ranked by the money involved. The card on Business
 * evaluation reads it, and a private weekly note tells the Owner how many there are. The profit
 * explainer sets a period's sales, profit, expenses and credit against the period before. Every sentence is written by our
 * code and no AI is asked (ADR-212). Owner and
 * {@code retail.profit.read} only.
 */
@ApplicationModule(
        id = "retail.leakage",
        displayName = "Retail: Where money is leaking",
        allowedDependencies = {
            "kernel",
            "core.audit",
            "core.jobs",
            "core.notifications",
            "core.tenancy",
            "retail.catalogue",
            "retail.reports"
        })
package com.rincoltech.bms.retail.leakage;

import org.springframework.modulith.ApplicationModule;
