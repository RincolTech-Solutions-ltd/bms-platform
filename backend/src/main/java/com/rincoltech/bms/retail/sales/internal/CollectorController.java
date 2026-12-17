package com.rincoltech.bms.retail.sales.internal;

import com.rincoltech.bms.kernel.RequiresPermission;
import com.rincoltech.bms.retail.sales.internal.CollectorApi.Collector;
import com.rincoltech.bms.retail.sales.internal.CollectorApi.Consent;
import com.rincoltech.bms.retail.sales.internal.CollectorApi.ConsentRequest;
import com.rincoltech.bms.retail.sales.internal.CollectorApi.Draft;
import com.rincoltech.bms.retail.sales.internal.CollectorApi.Promise;
import com.rincoltech.bms.retail.sales.internal.CollectorApi.PromiseRequest;
import com.rincoltech.bms.retail.sales.internal.CollectorApi.Reminder;
import com.rincoltech.bms.retail.sales.internal.CollectorApi.ReminderRequest;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.tags.Tag;
import jakarta.validation.Valid;
import java.util.UUID;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;

/**
 * {@code /api/v1/retail/credit-collector} (issue #1151, ADR-179, FR-RET-126; chapter 7 section 7.11.21b): who to chase for
 * credit, the reminder our code writes for the owner to send from their own phone, the buyer's yes or stop, the reminders
 * sent and the promises to pay. The owner's: every route is {@code retail.credit.manage}.
 */
@RestController
@RequestMapping(path = "/api/v1/retail/credit-collector", produces = MediaType.APPLICATION_JSON_VALUE)
@Tag(name = "retail-credit-collector")
class CollectorController {

    private final CollectorService service;

    CollectorController(CollectorService service) {
        this.service = service;
    }

    @GetMapping
    @RequiresPermission("retail.credit.manage")
    @Operation(
            summary =
                    "Who to chase for credit: amount owed times days owing first, with consent, reminders and promises"
                            + " (issue #1151)",
            operationId = "getRetailCreditCollector")
    Collector list() {
        return service.list();
    }

    @GetMapping("/{customer_id}/draft")
    @RequiresPermission("retail.credit.manage")
    @Operation(
            summary = "The reminder written from the buyer's records, only while one may go now; 409 reminder_blocked"
                    + " with the reason otherwise (issue #1151)",
            operationId = "getRetailCollectorDraft")
    Draft draft(@PathVariable("customer_id") UUID customerId) {
        return service.draft(customerId);
    }

    @PutMapping("/{customer_id}/consent")
    @RequiresPermission("retail.credit.manage")
    @Operation(
            summary =
                    "Record the buyer's yes to reminders, for the number on their record, or their stop (issue #1151)",
            operationId = "setRetailCollectorConsent")
    Consent consent(@PathVariable("customer_id") UUID customerId, @Valid @RequestBody ConsentRequest request) {
        return service.consent(customerId, request);
    }

    @PostMapping("/{customer_id}/reminders")
    @RequiresPermission("retail.credit.manage")
    @Operation(
            summary = "Record a reminder sent from the owner's phone; at most one in three days, 08:00 to 20:00, only"
                    + " with the buyer's yes (issue #1151)",
            operationId = "recordRetailCollectorReminder")
    ResponseEntity<Reminder> remind(
            @PathVariable("customer_id") UUID customerId, @Valid @RequestBody ReminderRequest request) {
        return ResponseEntity.status(HttpStatus.CREATED).body(service.remind(customerId, request));
    }

    @PostMapping("/{customer_id}/promises")
    @RequiresPermission("retail.credit.manage")
    @Operation(
            summary = "Record a promise to pay on a day; replaces the buyer's live promise (issue #1151)",
            operationId = "recordRetailCollectorPromise")
    ResponseEntity<Promise> promise(
            @PathVariable("customer_id") UUID customerId, @Valid @RequestBody PromiseRequest request) {
        return ResponseEntity.status(HttpStatus.CREATED).body(service.promise(customerId, request));
    }

    @PostMapping("/{customer_id}/promises/{promise_id}/cancel")
    @RequiresPermission("retail.credit.manage")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    @Operation(summary = "Cancel the buyer's live promise (issue #1151)", operationId = "cancelRetailCollectorPromise")
    void cancel(@PathVariable("customer_id") UUID customerId, @PathVariable("promise_id") UUID promiseId) {
        service.cancel(customerId, promiseId);
    }
}
