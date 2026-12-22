/**
 * Retail: Where money is leaking, and Explain this for a period's profit (issue #1152, ADR-195). Fixed rules over the
 * shop's own records find the patterns an owner misses: an expense category growing faster than sales, an expense far
 * above its usual size or many small ones, one seller's discounts, late voids, returns, margin or cash short days set
 * against the shop's own normal, own use and damage rising, the same item counted short again and again or going below
 * zero, credit overdue, over its limit or growing faster than collections, and items sold below cost or still priced below
 * their minimum profit after a cost rise. Each finding carries its kind, a plain sentence with its UGX and numbers, a
 * severity and the screen that shows the records; the list is ranked by the money involved. The card on Business
 * evaluation reads it, and a private weekly note tells the Owner how many there are. Optionally the AI assistant writes
 * the top three in plain words through {@code core.ai}'s gate, from the computed facts only, with sellers and shops sent
 * as codes. The profit explainer sets a period's sales, profit, expenses and credit against the period before, in fixed
 * sentences, and optionally in the AI assistant's words through the same gate (purpose {@code profit_explain}). Owner and
 * {@code retail.profit.read} only.
 */
@ApplicationModule(
        id = "retail.leakage",
        displayName = "Retail: Where money is leaking",
        allowedDependencies = {
            "kernel",
            "core.ai",
            "core.jobs",
            "core.notifications",
            "core.tenancy",
            "retail.catalogue",
            "retail.reports"
        })
package com.rincoltech.bms.retail.leakage;

import org.springframework.modulith.ApplicationModule;
