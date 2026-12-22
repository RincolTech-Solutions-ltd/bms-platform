package com.rincoltech.bms.retail.evening.internal;

import com.rincoltech.bms.core.tenancy.PolicyChangeGuard;
import com.rincoltech.bms.kernel.ApiException;
import com.rincoltech.bms.kernel.CurrentPrincipal;
import com.rincoltech.bms.kernel.Principal;
import com.rincoltech.bms.kernel.RequiresPermission;
import com.rincoltech.bms.retail.evening.internal.EveningApi.Report;
import com.rincoltech.bms.retail.evening.internal.EveningApi.Settings;
import com.rincoltech.bms.retail.evening.internal.EveningApi.SettingsRequest;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.Parameter;
import io.swagger.v3.oas.annotations.media.Content;
import io.swagger.v3.oas.annotations.media.Schema;
import io.swagger.v3.oas.annotations.responses.ApiResponse;
import io.swagger.v3.oas.annotations.tags.Tag;
import jakarta.validation.Valid;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Size;
import java.time.LocalDate;
import org.springframework.format.annotation.DateTimeFormat;
import org.springframework.http.CacheControl;
import org.springframework.http.ContentDisposition;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

/**
 * {@code /api/v1/retail/evening-report} (chapter 7 section 7.11.20, issue #1144): the evening close report of a day, its
 * picture and PDF, and the owner's settings. The report shows profit, savings, staff and buyer names for every shop, so it is
 * for a caller holding {@code retail.profit.read} over every branch (the owner and the administrators); anyone else is refused
 * with {@code evening_report_owner_only}, the settings included. Every route but the settings is refused with
 * {@code evening_report_not_open} until the operator lists the business in {@code BMS_EVENING_REPORT_TENANTS}. A change of
 * the WhatsApp numbers needs the step-up of the two-step rule (ADR-046), checked here before the transaction. Responses are
 * never cached.
 */
@RestController
@RequestMapping(path = "/api/v1/retail/evening-report", produces = MediaType.APPLICATION_JSON_VALUE)
@Tag(name = "retail-evening-report")
class EveningController {

    static final String PROFIT_READ = "retail.profit.read";

    private final EveningReportService reports;
    private final EveningSettingsService settings;
    private final EveningLinks links;
    private final PolicyChangeGuard guard;

    EveningController(
            EveningReportService reports,
            EveningSettingsService settings,
            EveningLinks links,
            PolicyChangeGuard guard) {
        this.reports = reports;
        this.settings = settings;
        this.links = links;
        this.guard = guard;
    }

    private void requireOpen() {
        if (!settings.allowed()) {
            throw notOpen();
        }
    }

    @PostMapping(path = "/link", consumes = MediaType.APPLICATION_JSON_VALUE)
    @RequiresPermission(PROFIT_READ)
    @Operation(
            summary =
                    "The day an evening message's link opens (issue #1307, ADR-204): for the owner only, as the report; 404"
                            + " evening_link_unknown for a token this business never made, 410 evening_link_expired for an old one;"
                            + " audited",
            operationId = "openRetailEveningReportLink")
    ResponseEntity<LinkDay> link(@Valid @RequestBody LinkRequest request) {
        requireEveryShop();
        requireOpen();
        return ResponseEntity.ok().cacheControl(CacheControl.noStore()).body(new LinkDay(links.open(request.token())));
    }

    @Schema(name = "RetailEveningLinkRequest")
    record LinkRequest(
            @Schema(description = "The token after #link= in the evening message's address") @NotBlank @Size(max = 64)
            String token) {}

    @Schema(name = "RetailEveningLinkDay")
    record LinkDay(
            @Schema(description = "The business day the link opens, as sent")
            LocalDate businessDate) {}

    static ApiException notOpen() {
        return new ApiException(
                HttpStatus.FORBIDDEN,
                "evening_report_not_open",
                "The evening report is not open for this business",
                "Ask Rincol Tech to open the evening report for your business.");
    }

    static void requireEveryShop() {
        Principal p = CurrentPrincipal.require();
        if (!p.scopeOf(PROFIT_READ).map(Principal.BranchScope::all).orElse(false)) {
            throw new ApiException(
                    HttpStatus.FORBIDDEN,
                    "evening_report_owner_only",
                    "The evening report is for the owner",
                    "The evening report shows the profit of every shop, so it needs profit access in every shop.");
        }
    }

    @GetMapping
    @RequiresPermission(PROFIT_READ)
    @Operation(
            summary =
                    "The evening close report of a day: every shop's sales, profit and cash, the top items, items about to"
                            + " run out, who owes most and who recorded what, read live; with as_sent the copy sent to"
                            + " WhatsApp (issue #1144)",
            operationId = "getRetailEveningReport")
    ResponseEntity<Report> report(
            @Parameter(description = "The business day, today when left out")
                    @RequestParam(name = "date", required = false)
                    @DateTimeFormat(iso = DateTimeFormat.ISO.DATE)
                    LocalDate date,
            @Parameter(description = "The copy sent to WhatsApp instead of the live figures; 404 when none was sent")
                    @RequestParam(name = "as_sent", defaultValue = "false")
                    boolean asSent) {
        requireEveryShop();
        requireOpen();
        return ResponseEntity.ok().cacheControl(CacheControl.noStore()).body(reports.report(date, asSent));
    }

    @GetMapping(
            path = "/picture",
            produces = {MediaType.IMAGE_PNG_VALUE, MediaType.APPLICATION_PDF_VALUE})
    @RequiresPermission(PROFIT_READ)
    @Operation(
            summary = "The evening report of a day as the phone picture (PNG), or the PDF: that picture and then every"
                    + " shop in detail",
            operationId = "getRetailEveningReportPicture")
    @ApiResponse(
            responseCode = "200",
            description = "The picture or its PDF",
            content = {
                @Content(mediaType = "image/png", schema = @Schema(type = "string", format = "binary")),
                @Content(mediaType = "application/pdf", schema = @Schema(type = "string", format = "binary"))
            })
    ResponseEntity<byte[]> picture(
            @RequestParam(name = "date", required = false) @DateTimeFormat(iso = DateTimeFormat.ISO.DATE)
                    LocalDate date,
            @Parameter(description = "png (the default) or pdf") @RequestParam(name = "format", defaultValue = "png")
                    String format,
            @Parameter(description = "The copy sent to WhatsApp instead of the live figures")
                    @RequestParam(name = "as_sent", defaultValue = "false")
                    boolean asSent) {
        requireEveryShop();
        requireOpen();
        boolean pdf = "pdf".equals(format);
        if (!pdf && !"png".equals(format)) {
            throw ApiException.rule("evening_report_format", "The format is png or pdf.");
        }
        EveningReportService.File file = reports.file(date, pdf, asSent);
        String name = "evening-report-" + file.date() + (pdf ? ".pdf" : ".png");
        return ResponseEntity.ok()
                .cacheControl(CacheControl.noStore())
                .contentType(pdf ? MediaType.APPLICATION_PDF : MediaType.IMAGE_PNG)
                .header(
                        HttpHeaders.CONTENT_DISPOSITION,
                        ContentDisposition.inline().filename(name).build().toString())
                .body(file.bytes());
    }

    @GetMapping("/settings")
    @RequiresPermission("core.settings.manage")
    @Operation(
            summary =
                    "The evening report's settings: on or off, the time, the WhatsApp numbers, the shops, the What to look at lines",
            operationId = "getRetailEveningReportSettings")
    ResponseEntity<Settings> settings() {
        requireEveryShop();
        Settings view = settings.view();
        return ResponseEntity.ok()
                .cacheControl(CacheControl.noStore())
                .eTag(String.valueOf(view.version()))
                .body(view);
    }

    @PutMapping(path = "/settings", consumes = MediaType.APPLICATION_JSON_VALUE)
    @RequiresPermission("core.settings.manage")
    @Operation(
            summary =
                    "Change the evening report's settings; switching on needs the platform to have opened it and a number;"
                            + " a changed list of numbers needs the person's authenticator code or password and emails"
                            + " every administrator; audited without the numbers",
            operationId = "updateRetailEveningReportSettings")
    ResponseEntity<Settings> update(
            @RequestHeader(name = "If-Match", required = false) String ifMatch,
            @Valid @RequestBody SettingsRequest request) {
        requireEveryShop();
        // The numbers receive every shop's day, so a change proves the person first, before the transaction (ADR-046);
        // the
        // update decides again on the locked row and refuses, 422 proof_required, a change no proof was checked for.
        boolean proves = settings.changesNumbers(request);
        if (proves) {
            guard.requireProof(request.totpCode(), request.password());
        }
        Settings view = settings.update(ifMatch, request, proves);
        return ResponseEntity.ok()
                .cacheControl(CacheControl.noStore())
                .eTag(String.valueOf(view.version()))
                .body(view);
    }
}
