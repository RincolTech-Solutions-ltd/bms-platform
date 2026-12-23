package com.rincoltech.bms.lending.loans.internal;

import static org.assertj.core.api.Assertions.assertThat;

import com.rincoltech.bms.core.tenancy.FiguresCover;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.Test;

/** Issue #1401: Home's Lending card says whose loans it counts, as the rule of ADR-064 decided them branch by branch. */
class LoanHomeScopeTest {

    static final UUID A = UUID.randomUUID();
    static final UUID B = UUID.randomUUID();

    @Test
    void aLoanOfficerIsToldTheLoansAreTheirOwn() {
        assertThat(LoanService.whose(null, null)).isEqualTo(FiguresCover.EVERYONE);
        assertThat(LoanService.whose(List.of(A), null)).isEqualTo(FiguresCover.EVERYONE);
        assertThat(LoanService.whose(null, List.of())).isEqualTo(FiguresCover.OWN);
        assertThat(LoanService.whose(List.of(A), List.of())).isEqualTo(FiguresCover.OWN);
    }

    @Test
    void aManagerOfOneBranchWhoIsAnOfficerInAnotherIsToldBoth() {
        assertThat(LoanService.whose(List.of(A, B), List.of(A))).isEqualTo(FiguresCover.SOME);
        assertThat(LoanService.whose(null, List.of(A))).isEqualTo(FiguresCover.SOME);
        assertThat(LoanService.whose(List.of(A), List.of(A))).isEqualTo(FiguresCover.EVERYONE);
        assertThat(LoanService.whose(List.of(B), List.of(A))).isEqualTo(FiguresCover.OWN);
    }
}
