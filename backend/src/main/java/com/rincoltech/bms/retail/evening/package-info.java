/**
 * Retail: the evening close report (issue #1144, ADR-170). Every evening at the owner's time, one phone-size picture of every
 * shop's day, with its PDF, goes to the owner's own WhatsApp number through the notification outbox's {@code whatsapp} channel
 * and the relay our business line's sender polls; the same report is the Evening report page of the app, for any past day, so
 * the picture and the page always agree. The figures come from {@link com.rincoltech.bms.retail.reports.EveningFigures}, the
 * queries the shop screens run. Up to three "What to look at" lines are written by Ask BMS's free tier chain through
 * {@link com.rincoltech.bms.core.help.FigureNotes} (never Claude), and every number in them is checked against the figures
 * sent: a line that fails is dropped, and with no provider the report goes without lines. Off for every business until the
 * operator names it in {@code BMS_EVENING_REPORT_TENANTS}; then the owner switches it on and picks the time, the numbers and
 * the shops. A day is made once and stored ({@code retail_evening_reports}), so a resend or a download costs no second call.
 * The message carries a link that opens the day in the app for the owner only ({@code retail_evening_links}, ADR-204), and
 * the page's Export makes the day an Excel workbook or a PDF through {@code core.reporting} (issue #1307, ADR-196).
 */
@ApplicationModule(
        id = "retail.evening",
        displayName = "Retail: Evening report",
        allowedDependencies = {
            "kernel",
            "core.ai",
            "core.audit",
            "core.help",
            "core.identity",
            "core.jobs",
            "core.notifications",
            "core.reporting",
            "core.tenancy",
            "retail.reports"
        })
package com.rincoltech.bms.retail.evening;

import org.springframework.modulith.ApplicationModule;
