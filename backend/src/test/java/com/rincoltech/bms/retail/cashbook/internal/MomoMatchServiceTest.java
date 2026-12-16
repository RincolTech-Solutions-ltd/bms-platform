package com.rincoltech.bms.retail.cashbook.internal;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import com.rincoltech.bms.core.tenancy.CurrentTenant;
import com.rincoltech.bms.retail.sales.CashSales;
import com.rincoltech.bms.retail.stock.RetailBranchContext;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneId;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.Test;

// JUSTIFICATION-A3: the eighth PR 1175 review: the service, not only the query, keeps a cash payment from being
// offered.
/**
 * Issue #1147 (ADR-175, FR-RET-124): {@link MomoMatchService} offers only a cash sale as a suspected wrong method. Whatever
 * else the sales port returns, a cash payment on a credit sale or on account is never matched, since only a sale can be
 * edited to another way of paying. A fake port, a fixed clock, fabricated values.
 */
class MomoMatchServiceTest {

    static final UUID BRANCH = CashbookSupportTest.BRANCH;
    static final LocalDate DAY = LocalDate.of(2026, 12, 15);
    static final String SMS = "You have received UGX 5,000 from TEST BUYER ONE (256700000101) on 2026-12-15 10:00."
            + " Transaction Id: 50000000401.";

    /** 10:00 on the day in Kampala (UTC+3). */
    static final Instant TEN = Instant.parse("2026-12-15T07:00:00Z");

    static CashSales.Received received(String kind, String ref, String method) {
        UUID id = UUID.nameUUIDFromBytes(ref.getBytes());
        return new CashSales.Received(
                kind,
                id,
                "account_payment".equals(kind) ? null : id,
                ref,
                method,
                5_000,
                DAY,
                TEN,
                "0700000101",
                "Test Buyer One");
    }

    /** A sales port that answers only the statement's read, with what the test gives it. */
    static CashSales port(List<CashSales.Received> rows) {
        return new CashSales() {
            @Override
            public Map<LocalDate, Day> days(UUID branchId, LocalDate from, LocalDate to, ZoneId zone) {
                throw new UnsupportedOperationException();
            }

            @Override
            public List<Sale> cashAndMobileSales(UUID branchId, LocalDate day) {
                throw new UnsupportedOperationException();
            }

            @Override
            public List<Received> receivedBetween(UUID branchId, LocalDate from, LocalDate to) {
                return rows;
            }
        };
    }

    static CashbookApi.MomoMatch match(List<CashSales.Received> rows) {
        RetailBranchContext branches = mock(RetailBranchContext.class);
        when(branches.resolve(CashbookSupport.READ, BRANCH)).thenReturn(BRANCH);
        CurrentTenant tenant = () -> new CurrentTenant.Profile(
                CashbookSupportTest.TENANT, "test", "Test Shop", "UGX", ZoneId.of("Africa/Kampala"));
        CashbookSupport support = CashbookSupportTest.support(Instant.parse("2026-12-15T12:00:00Z"), "test-key");
        return new MomoMatchService(port(rows), support, branches, tenant).match(BRANCH, SMS);
    }

    @Test
    void frRet124_aCashPaymentOnACreditSaleOrOnAccountIsNeverOfferedEvenWhenThePortReturnsIt() {
        List<CashSales.Received> rows = new ArrayList<>(List.of(
                received("credit_payment", "HQ-000101", "cash"), received("account_payment", "RC-000102", "cash")));

        CashbookApi.MomoMatch none = match(rows);

        // The phone, the amount, the day and the time all agree, yet neither can be edited to mobile money.
        assertThat(none.lines()).extracting(CashbookApi.MomoLine::status).containsExactly("unmatched");
        assertThat(none.lines().getFirst().record()).isNull();
        assertThat(none.notOnStatement()).isEmpty();

        rows.add(received("sale", "HQ-000103", "cash"));
        CashbookApi.MomoMatch sale = match(rows);

        assertThat(sale.lines()).extracting(CashbookApi.MomoLine::status).containsExactly("wrong_method");
        CashbookApi.MomoRecord record = sale.lines().getFirst().record();
        assertThat(record.kind()).isEqualTo("sale");
        assertThat(record.ref()).isEqualTo("HQ-000103");
        assertThat(record.saleId()).isEqualTo(record.id());
    }

    @Test
    void frRet124_aMobileMoneyPaymentOnACreditSaleIsStillMatched() {
        CashbookApi.MomoMatch read = match(List.of(received("credit_payment", "HQ-000104", "mobile_money")));

        assertThat(read.lines()).extracting(CashbookApi.MomoLine::status).containsExactly("matched");
        assertThat(read.lines().getFirst().record().kind()).isEqualTo("credit_payment");
        assertThat(read.lines().getFirst().possibleDuplicate()).isFalse();
    }
}
