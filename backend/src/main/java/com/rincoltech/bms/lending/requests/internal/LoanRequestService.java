package com.rincoltech.bms.lending.requests.internal;

import com.rincoltech.bms.core.audit.AuditLog;
import com.rincoltech.bms.core.tenancy.CurrentTenant;
import com.rincoltech.bms.core.tenancy.PlatformHost;
import com.rincoltech.bms.kernel.ApiException;
import com.rincoltech.bms.kernel.ApiException.FieldProblem;
import com.rincoltech.bms.kernel.BusinessClock;
import com.rincoltech.bms.kernel.CurrentPrincipal;
import com.rincoltech.bms.kernel.Cursor;
import com.rincoltech.bms.kernel.Principal;
import com.rincoltech.bms.lending.members.MemberLookup;
import com.rincoltech.bms.lending.members.MemberLookup.MemberSummary;
import com.rincoltech.bms.lending.requests.LoanRequests;
import com.rincoltech.bms.lending.requests.internal.LoanRequestApi.BlockedList;
import com.rincoltech.bms.lending.requests.internal.LoanRequestApi.Detail;
import com.rincoltech.bms.lending.requests.internal.LoanRequestApi.Item;
import com.rincoltech.bms.lending.requests.internal.LoanRequestApi.Match;
import com.rincoltech.bms.lending.requests.internal.LoanRequestApi.Page;
import com.rincoltech.bms.lending.requests.internal.LoanRequestApi.Summary;
import com.rincoltech.bms.lending.requests.internal.LoanRequestRepository.Row;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/** The staff side of the loan requests (ADR-256): the owner's switch, the list, one request, the refusal and the blocked numbers. */
@Service
class LoanRequestService implements LoanRequests {

    static final String SUBJECT = "lending.loan_request";
    static final String BLOCK = "lending.loan_request_block";
    static final String PAGE = "/ask-for-a-loan";
    static final Set<String> STATUSES = Set.of("new", "taken", "refused");
    static final int DEFAULT_LIMIT = 50;
    static final int MAX_LIMIT = 200;

    private final LoanRequestRepository repo;
    private final MemberLookup members;
    private final CurrentTenant tenant;
    private final PlatformHost hosts;
    private final AuditLog audit;
    private final BusinessClock clock;

    LoanRequestService(
            LoanRequestRepository repo,
            MemberLookup members,
            CurrentTenant tenant,
            PlatformHost hosts,
            AuditLog audit,
            BusinessClock clock) {
        this.repo = repo;
        this.members = members;
        this.tenant = tenant;
        this.hosts = hosts;
        this.audit = audit;
        this.clock = clock;
    }

    @Transactional(readOnly = true)
    Summary summary() {
        return new Summary(repo.open(), hosts.tenantOrigin(tenant.profile().slug()) + PAGE, repo.waiting());
    }

    @Transactional
    Summary setOpen(boolean open) {
        boolean before = repo.open();
        if (before != open) {
            repo.setOpen(open, CurrentPrincipal.require().userId(), clock.now());
            audit.record(new AuditLog.Entry(
                    "lending.loan_request_link.changed",
                    "lending.loan_request_link",
                    tenant.profile().id(),
                    null,
                    Map.of("open", before),
                    Map.of("open", open)));
        }
        return summary();
    }

    @Transactional(readOnly = true)
    Page list(String status, Integer limit, String cursor) {
        if (!STATUSES.contains(status)) {
            throw ApiException.rule("invalid_status", "The status is new, taken or refused.");
        }
        int size = limit == null ? DEFAULT_LIMIT : Math.clamp(limit, 1, MAX_LIMIT);
        List<Row> rows = repo.page(status, Cursor.decodeKey(cursor).orElse(null), size + 1);
        boolean more = rows.size() > size;
        List<Row> shown = more ? rows.subList(0, size) : rows;
        return new Page(
                shown.stream().map(LoanRequestService::item).toList(),
                more
                        ? Cursor.encode(shown.getLast().lastSentAt() + "|"
                                + shown.getLast().id())
                        : null);
    }

    @Transactional(readOnly = true)
    Detail get(UUID id) {
        Row r = repo.find(id).orElseThrow(ApiException::notFound);
        Principal caller = CurrentPrincipal.require();
        List<MemberSummary> found = members.findByPhone(r.phone());
        List<Match> readable = found.stream()
                .filter(m -> caller.may("lending.members.read", m.branchId()))
                .map(m -> new Match(m.id(), m.memberNo(), m.fullName(), m.status()))
                .toList();
        return new Detail(
                r.id(),
                r.status(),
                r.fullName(),
                r.phone(),
                r.amountMinor(),
                r.currency(),
                r.purposeCategory(),
                r.purposeText(),
                r.termCount(),
                r.termUnit(),
                r.timesSent(),
                r.firstSentAt(),
                r.lastSentAt(),
                repo.versions(r.id()),
                r.decidedAt(),
                r.decidedByName(),
                r.loanId(),
                r.loanNo(),
                repo.blocked(r.phone()),
                readable,
                readable.size() < found.size());
    }

    @Transactional
    Detail refuse(UUID id, boolean blockPhone) {
        Row r = repo.find(id).orElseThrow(ApiException::notFound);
        answer(id, "refused", null);
        audit.record(AuditLog.Entry.created(
                "lending.loan_request.refused", SUBJECT, id, null, Map.of("blocked", blockPhone)));
        if (blockPhone) {
            repo.block(r.phone(), CurrentPrincipal.require().userId(), clock.now())
                    .ifPresent(block -> audit.record(AuditLog.Entry.created(
                            "lending.loan_request_phone.blocked", BLOCK, block, null, Map.of("loan_request_id", id))));
        }
        return get(id);
    }

    @Override
    @Transactional
    public void taken(UUID requestId, UUID loanId) {
        if (repo.find(requestId).isEmpty()) {
            throw ApiException.validation(
                    List.of(new FieldProblem("loan_request_id", "unknown_loan_request", "No such loan request.")));
        }
        answer(requestId, "taken", loanId);
        audit.record(AuditLog.Entry.created(
                "lending.loan_request.taken", SUBJECT, requestId, null, Map.of("loan_id", loanId)));
    }

    @Transactional(readOnly = true)
    BlockedList blocked() {
        return new BlockedList(repo.blocks());
    }

    @Transactional
    void unblock(UUID id) {
        if (!repo.unblock(id)) {
            throw ApiException.notFound();
        }
        audit.record(AuditLog.Entry.created("lending.loan_request_phone.unblocked", BLOCK, id, null, Map.of()));
    }

    private void answer(UUID id, String status, UUID loanId) {
        if (!repo.decide(id, status, loanId, CurrentPrincipal.require().userId(), clock.now())) {
            throw new ApiException(
                    HttpStatus.CONFLICT,
                    "loan_request_answered",
                    "Already answered",
                    "This request was already taken or refused.");
        }
    }

    private static Item item(Row r) {
        return new Item(
                r.id(),
                r.status(),
                r.fullName(),
                r.amountMinor(),
                r.currency(),
                r.purposeCategory(),
                r.purposeText(),
                r.termCount(),
                r.termUnit(),
                r.timesSent(),
                r.firstSentAt(),
                r.lastSentAt());
    }
}
