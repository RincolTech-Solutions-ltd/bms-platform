/**
 * Retail: purchasing (FR-RET-06, FR-RET-11, FR-RET-14; chapter 6 tables {@code retail_suppliers},
 * {@code retail_purchases}, {@code retail_purchase_lines}; chapter 7 section 7.11.20). A restock
 * sets each product's cost and sell price, with a history row, in the same transaction as its
 * stock movements and its journal entries (ADR-020 decision 5): the price can no longer fail to
 * reach the product, the bug class ADR-020 was written to prevent.
 *
 * <p>The reorder brain (issue #1150, ADR-177) reads the selling pace through {@code retail.reports.SalesPace}, the run-out
 * calculation of the evening report, and the purchase order PDF is laid out by {@code core.documents}.
 */
@ApplicationModule(
        id = "retail.purchasing",
        displayName = "Retail: Purchasing",
        allowedDependencies = {
            "kernel",
            "core.tenancy",
            "core.approvals",
            "core.audit",
            "core.documents",
            "core.ledger",
            "core.operations",
            "core.reporting",
            "retail.catalogue",
            "retail.reports",
            "retail.stock"
        })
package com.rincoltech.bms.retail.purchasing;

import org.springframework.modulith.ApplicationModule;
