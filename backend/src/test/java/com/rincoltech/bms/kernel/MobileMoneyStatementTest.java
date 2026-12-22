package com.rincoltech.bms.kernel;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.rincoltech.bms.kernel.MobileMoneyStatement.Payment;
import com.rincoltech.bms.kernel.MobileMoneyStatement.Read;
import com.rincoltech.bms.kernel.MobileMoneyStatement.Skipped;
import java.time.Duration;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.List;
import org.junit.jupiter.api.Assertions;
import org.junit.jupiter.api.Test;

/**
 * Issue #1147 (ADR-175, FR-RET-124): {@link MobileMoneyStatement} reads the money that came in from a pasted CSV export or
 * SMS lines by fixed rules, and lists every line it does not read with why, never guessing. Fabricated statements only:
 * invented names, numbers in the +2567000001NN range, made up transaction ids.
 */
class MobileMoneyStatementTest {

    static final LocalDate TODAY = LocalDate.of(2026, 12, 15);

    static final String MTN = "Y'ello. You have received UGX 25,000 from TEST BUYER ONE (256700000101) on 2026-12-15"
            + " 10:31:22. Reason: sugar. Your new balance: UGX 125,000. Financial Transaction Id: 50000000001.";
    static final String AIRTEL = "Received UGX 40,000 from 0700000102, TEST BUYER TWO. TID: MP261215.1104.A00002."
            + " Date: 15/12/2026 11:04. Bal: UGX 90,000. Airtel Money";

    @Test
    void frRet124_readsAnMtnAndAnAirtelSmsSeparatedByABlankLine() {
        Read read = MobileMoneyStatement.read(MTN + "\n\n" + AIRTEL + "\n", 0, TODAY);

        assertThat(read.format()).isEqualTo("sms");
        assertThat(read.skipped()).isEmpty();
        assertThat(read.payments()).hasSize(2);
        Payment mtn = read.payments().get(0);
        assertThat(mtn.line()).isEqualTo(1);
        assertThat(mtn.provider()).isEqualTo("mtn");
        assertThat(mtn.amountMinor()).isEqualTo(25_000);
        assertThat(mtn.paidAt()).isEqualTo(LocalDateTime.of(2026, 12, 15, 10, 31, 22));
        assertThat(mtn.senderName()).isEqualTo("TEST BUYER ONE");
        assertThat(mtn.senderPhone()).isEqualTo("+256700000101");
        assertThat(mtn.transactionId()).isEqualTo("50000000001");
        Payment airtel = read.payments().get(1);
        assertThat(airtel.line()).isEqualTo(3);
        assertThat(airtel.provider()).isEqualTo("airtel");
        assertThat(airtel.amountMinor()).isEqualTo(40_000);
        assertThat(airtel.paidAt()).isEqualTo(LocalDateTime.of(2026, 12, 15, 11, 4));
        assertThat(airtel.senderName()).isEqualTo("TEST BUYER TWO");
        assertThat(airtel.senderPhone()).isEqualTo("+256700000102");
        assertThat(airtel.transactionId()).isEqualTo("MP261215.1104.A00002");
    }

    @Test
    void frRet124_oneMessageALineWhenThereIsNoBlankLineAndEveryOtherLineSaysWhyItWasNotRead() {
        String text = String.join(
                "\n",
                MTN,
                "You have sent UGX 10,000 to TEST SUPPLIER 01 0700000103 on 2026-12-15 12:00. Transaction Id: 50000000003.",
                "You have received UGX 5,000 from TEST BUYER THREE. TID: X1234567.",
                "You have received UGX 6,000 from TEST BUYER FOUR on 2026-12-16 08:00. Transaction Id: 50000000005.",
                MTN.replace("UGX 25,000", "UGX 26,000"),
                "Hello, see you tomorrow");

        Read read = MobileMoneyStatement.read(text, 0, TODAY);

        assertThat(read.payments()).extracting(Payment::line).containsExactly(1);
        assertThat(read.skipped())
                .containsExactly(
                        new Skipped(2, "not_money_in"),
                        new Skipped(3, "no_date"),
                        new Skipped(4, "future_date"),
                        new Skipped(5, "duplicate"),
                        new Skipped(6, "unreadable"));
    }

    @Test
    void frRet124_readsACsvExportByItsHeaderAndSkipsMoneyOutDuplicatesAndBadDates() {
        String csv = """
                Transaction ID,Date,Type,From Name,From Number,Amount,Balance
                50000000011,15/12/2026 09:15,Payment Received,TEST BUYER ONE,256700000101,"15,000","115,000"
                50000000012,15/12/2026 09:40,Transfer Sent,TEST SUPPLIER 01,256700000103,-20000,95000
                50000000011,15/12/2026 09:15,Payment Received,TEST BUYER ONE,256700000101,15000,95000
                50000000013,not a date,Payment Received,TEST BUYER FOUR,,3000,98000
                50000000014,14-Dec-2026 18:05,Payment Received,=TEST BUYER FIVE,,"2,500",100500
                """;

        Read read = MobileMoneyStatement.read(csv, 0, TODAY);

        assertThat(read.format()).isEqualTo("csv");
        assertThat(read.payments()).hasSize(2);
        Payment first = read.payments().get(0);
        assertThat(first.line()).isEqualTo(2);
        assertThat(first.amountMinor()).isEqualTo(15_000);
        assertThat(first.paidAt()).isEqualTo(LocalDateTime.of(2026, 12, 15, 9, 15));
        assertThat(first.senderPhone()).isEqualTo("+256700000101");
        assertThat(first.transactionId()).isEqualTo("50000000011");
        Payment last = read.payments().get(1);
        assertThat(last.paidAt()).isEqualTo(LocalDateTime.of(2026, 12, 14, 18, 5));
        assertThat(last.amountMinor()).isEqualTo(2_500);
        // A name can never carry a spreadsheet formula on to a screen.
        assertThat(last.senderName()).isEqualTo("TEST BUYER FIVE");
        assertThat(last.senderPhone()).isNull();
        assertThat(read.skipped())
                .containsExactly(
                        new Skipped(3, "not_money_in"), new Skipped(4, "duplicate"), new Skipped(5, "no_date"));
    }

    // JUSTIFICATION-A3: one test per must-fix rule of the PR 1175 review (message split, money out, duplicates, CSV
    // lines).
    static String received(long amount, String from, String time, String id) {
        return "You have received UGX " + String.format(java.util.Locale.ROOT, "%,d", amount) + " from " + from
                + " on 2026-12-15 " + time + "." + (id == null ? "" : " Transaction Id: " + id + ".");
    }

    @Test
    void frRet124_tenMessagesOneALineAboveABlankLineAndOneMoreAreElevenPaymentsNotOne() {
        List<String> ten = new ArrayList<>();
        for (int i = 1; i <= 10; i++) {
            ten.add(received(1_000L * i, "TEST BUYER " + i, "08:" + (10 + i), "500000001" + (10 + i)));
        }
        String text = String.join("\n", ten) + "\n\n" + received(11_000, "TEST BUYER 11", "09:00", "50000000121");

        Read read = MobileMoneyStatement.read(text, 0, TODAY);

        assertThat(read.skipped()).isEmpty();
        assertThat(read.payments()).extracting(Payment::line).containsExactly(1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 12);
        assertThat(read.payments().stream().mapToLong(Payment::amountMinor).sum())
                .isEqualTo(66_000);
    }

    @Test
    void frRet124_aMessageWrappedOverLinesStaysOneAndTwoPaymentsRunTogetherAreUnreadableNeverOne() {
        String wrapped = "You have received UGX 4,000\nfrom TEST BUYER ONE on 2026-12-15 08:00.\n"
                + "Your new balance: UGX 9,000. Transaction Id: 50000000131.";
        String together = received(2_000, "TEST BUYER TWO", "08:10", null) + " "
                + received(3_000, "TEST BUYER THREE", "08:20", null);

        Read read = MobileMoneyStatement.read(wrapped + "\n\n" + together, 0, TODAY);

        assertThat(read.payments()).extracting(Payment::line).containsExactly(1);
        assertThat(read.payments().getFirst().amountMinor()).isEqualTo(4_000);
        assertThat(read.skipped()).containsExactly(new Skipped(5, "unreadable"));
    }

    @Test
    void frRet124_aMoneyOutWordWinsOverReceivedSoASentNoticeIsNotMoneyIn() {
        String sent = "You have sent UGX 10,000 to TEST SUPPLIER 01 on 2026-12-15 12:00. The recipient has received it."
                + " Transaction Id: 50000000141.";
        String reversal = "Transfer to TEST SUPPLIER 02 reversed: UGX 5,000 received back on 2026-12-15 12:30.";

        Read read = MobileMoneyStatement.read(sent + "\n" + reversal, 0, TODAY);

        assertThat(read.payments()).isEmpty();
        assertThat(read.skipped()).containsExactly(new Skipped(1, "not_money_in"), new Skipped(2, "not_money_in"));
    }

    @Test
    void frRet124_anSmsWithoutAnIdPastedTwiceIsADuplicateByItsAmountTimeAndSender() {
        String once = received(7_000, "TEST BUYER ONE (256700000101)", "10:00", null);
        String text = String.join(
                "\n",
                once,
                once,
                received(7_000, "TEST BUYER TWO (256700000102)", "10:00", null),
                received(7_000, "TEST BUYER ONE (256700000101)", "10:05", null));

        Read read = MobileMoneyStatement.read(text, 0, TODAY);

        assertThat(read.payments()).extracting(Payment::line).containsExactly(1, 3, 4);
        assertThat(read.skipped()).containsExactly(new Skipped(2, "duplicate"));
    }

    @Test
    void frRet124_aCsvLineIsThePhysicalLineEvenAfterAQuotedCellThatSpansLines() {
        String csv = """
                Transaction ID,Date,Type,From Name,Amount
                50000000151,15/12/2026 09:15,Payment Received,"TEST BUYER ONE
                SHOP 2",15000
                50000000152,15/12/2026 09:40,Transfer Sent,TEST SUPPLIER 01,-20000
                50000000153,15/12/2026 09:50,Payment Received,TEST BUYER TWO,4000
                """;

        Read read = MobileMoneyStatement.read(csv, 0, TODAY);

        assertThat(read.payments()).extracting(Payment::line).containsExactly(2, 5);
        assertThat(read.skipped()).containsExactly(new Skipped(4, "not_money_in"));
    }

    // JUSTIFICATION-A3: one test per must-fix rule of the second PR 1175 review (the typed reason, CSV duplicates).
    @Test
    void frRet124_aMoneyOutWordInTheReasonTheSenderTypedNeverHidesAPayment() {
        String reason = "You have received UGX 20,000 from TEST BUYER ONE on 2026-12-15 09:00. Reason: sent for sugar."
                + " Your new balance: UGX 70,000. Transaction Id: 50000000161.";
        String message = "You have received UGX 8,000 from TEST BUYER TWO on 2026-12-15 09:10. Message: payment to mama"
                + " Transaction Id: 50000000162.";
        String thanks = "You have received UGX 3,000 from TEST BUYER THREE on 2026-12-15 09:20. Reason: received with"
                + " thanks. Transaction Id: 50000000163.";
        String typedAmount = "You have received UGX 5,000 from TEST BUYER FOUR on 2026-12-15 09:30. Reason: UGX 2,000"
                + " for TEST BUYER FIVE. Transaction Id: 50000000164.";
        String sent = "You have sent UGX 10,000 to TEST SUPPLIER 01 on 2026-12-15 12:00. Reason: stock."
                + " Transaction Id: 50000000165.";

        Read read = MobileMoneyStatement.read(String.join("\n", reason, message, thanks, typedAmount, sent), 0, TODAY);

        assertThat(read.payments()).extracting(Payment::line).containsExactly(1, 2, 3);
        assertThat(read.payments()).extracting(Payment::amountMinor).containsExactly(20_000L, 8_000L, 3_000L);
        assertThat(read.payments().getFirst().senderName()).isEqualTo("TEST BUYER ONE");
        // A typed text with an amount and its currency may be a second payment: listed, never read as one.
        assertThat(read.skipped()).containsExactly(new Skipped(4, "unreadable"), new Skipped(5, "not_money_in"));
    }

    @Test
    void frRet124_aCsvRowWithoutAnIdPastedTwiceIsADuplicateByItsAmountTimeAndSender() {
        String csv = """
                Date,Type,From Name,From Number,Amount
                15/12/2026 09:15,Payment Received,TEST BUYER ONE,256700000101,7000
                15/12/2026 09:15,Payment Received,TEST BUYER ONE,256700000101,7000
                15/12/2026 09:15,Payment Received,TEST BUYER TWO,256700000102,7000
                15/12/2026 09:20,Payment Received,TEST BUYER ONE,256700000101,7000
                15/12/2026 09:15,Payment Received,TEST BUYER ONE,256700000101,7500
                """;

        Read read = MobileMoneyStatement.read(csv, 0, TODAY);

        assertThat(read.format()).isEqualTo("csv");
        assertThat(read.payments()).extracting(Payment::line).containsExactly(2, 4, 5, 6);
        assertThat(read.skipped()).containsExactly(new Skipped(3, "duplicate"));
    }

    // JUSTIFICATION-A3: one test per must-fix rule of the third PR 1175 review (the id, the money-out phrase, AM and
    // PM).
    @Test
    void frRet124_anIdTheSenderTypedNeverMakesARealPaymentADuplicate() {
        String idCard = "You have received UGX 20,000 from TEST BUYER ONE on 2026-12-15 09:00. Reason: id card fees."
                + " Your new balance: UGX 70,000.";
        String idCardAgain = "You have received UGX 5,000 from TEST BUYER TWO on 2026-12-15 09:30. Reason: id card.";
        String typedTid =
                "You have received UGX 6,000 from TEST BUYER THREE on 2026-12-15 09:40. Reason: TID 50000000171"
                        + " ref 2026 fees. Financial Transaction Id: 50000000172.";
        String typedOtherId = "You have received UGX 6,500 from TEST BUYER FOUR on 2026-12-15 09:50. Reason: TID"
                + " 50000000172. Financial Transaction Id: 50000000173.";

        Read read = MobileMoneyStatement.read(String.join("\n", idCard, idCardAgain, typedTid, typedOtherId), 0, TODAY);

        assertThat(read.skipped()).isEmpty();
        assertThat(read.payments()).extracting(Payment::line).containsExactly(1, 2, 3, 4);
        assertThat(read.payments())
                .extracting(Payment::transactionId)
                .containsExactly(null, null, "50000000172", "50000000173");
        assertThat(read.payments()).extracting(Payment::amountMinor).containsExactly(20_000L, 5_000L, 6_000L, 6_500L);
    }

    @Test
    void frRet124_onlyAMoneyOutTransactionPhraseSkipsAMessage() {
        String sentYou = "TEST BUYER FIVE has sent you UGX 5,000 on 2026-12-15 10:00. Transaction Id: 50000000181.";
        String laterWord =
                "You have received UGX 9,000 from TEST BUYER SIX on 2026-12-15 10:10. Withdraw charges apply."
                        + " Transaction Id: 50000000182.";
        String sent = "You have sent UGX 4,000 to TEST SUPPLIER 01 on 2026-12-15 10:20. Transaction Id: 50000000183.";

        Read read = MobileMoneyStatement.read(String.join("\n", sentYou, laterWord, sent), 0, TODAY);

        assertThat(read.payments()).extracting(Payment::line).containsExactly(1, 2);
        assertThat(read.payments()).extracting(Payment::amountMinor).containsExactly(5_000L, 9_000L);
        assertThat(read.payments()).extracting(Payment::transactionId).containsExactly("50000000181", "50000000182");
        assertThat(read.skipped()).containsExactly(new Skipped(3, "not_money_in"));
    }

    @Test
    void frRet124_amAndPmAreHonouredInTheTimeAndInTheDuplicateCheck() {
        assertThat(MobileMoneyStatement.dateTime("on 15/12/2026 10:31 PM"))
                .contains(LocalDateTime.of(2026, 12, 15, 22, 31));
        assertThat(MobileMoneyStatement.dateTime("on 15/12/2026 10:31 p.m."))
                .contains(LocalDateTime.of(2026, 12, 15, 22, 31));
        assertThat(MobileMoneyStatement.dateTime("on 15/12/2026 12:05 AM"))
                .contains(LocalDateTime.of(2026, 12, 15, 0, 5));
        assertThat(MobileMoneyStatement.dateTime("on 15/12/2026 12:30pm"))
                .contains(LocalDateTime.of(2026, 12, 15, 12, 30));
        assertThat(MobileMoneyStatement.dateTime("on 15/12/2026 13:10 PM")).isEmpty();
        // A word after the time that starts with "am" is not a time of day.
        assertThat(MobileMoneyStatement.dateTime("on 15/12/2026 09:15 Amount"))
                .contains(LocalDateTime.of(2026, 12, 15, 9, 15));
        String morning = "You have received UGX 7,000 from TEST BUYER ONE (256700000101) on 15/12/2026 10:31 AM.";
        String evening = "You have received UGX 7,000 from TEST BUYER ONE (256700000101) on 15/12/2026 10:31 PM.";

        Read read = MobileMoneyStatement.read(morning + "\n" + evening, 0, TODAY);

        assertThat(read.skipped()).isEmpty();
        assertThat(read.payments())
                .extracting(Payment::paidAt)
                .containsExactly(LocalDateTime.of(2026, 12, 15, 10, 31), LocalDateTime.of(2026, 12, 15, 22, 31));
    }

    // JUSTIFICATION-A3: one test per must-fix rule of the fourth PR 1175 review (the CSV id, the status, the network).
    @Test
    void frRet124_aCsvIdComesOnlyFromTheNetworksIdColumnNeverFromATypedReference() {
        String withBoth = """
                Reference,Transaction ID,Date,Type,From Name,From Number,Amount
                goods,50000000191,15/12/2026 09:15,Payment Received,TEST BUYER ONE,256700000101,4000
                goods,50000000192,15/12/2026 09:40,Payment Received,TEST BUYER TWO,256700000102,4000
                """;
        String referenceOnly = """
                Date,Reference,External ID,From Name,Amount
                15/12/2026 10:00,goods,goods,TEST BUYER THREE,3000
                15/12/2026 10:30,goods,goods,TEST BUYER FOUR,3000
                """;

        Read both = MobileMoneyStatement.read(withBoth, 0, TODAY);
        Read typed = MobileMoneyStatement.read(referenceOnly, 0, TODAY);

        // Two customers who typed "goods" are two payments: the id is the network's own column.
        assertThat(both.skipped()).isEmpty();
        assertThat(both.payments()).extracting(Payment::transactionId).containsExactly("50000000191", "50000000192");
        // With no id column the rows are told apart by amount, time and sender, never by the typed reference.
        assertThat(typed.skipped()).isEmpty();
        assertThat(typed.payments()).extracting(Payment::line).containsExactly(2, 3);
        assertThat(typed.payments()).extracting(Payment::transactionId).containsExactly(null, null);
    }

    @Test
    void frRet124_aFailedPendingOrReversedPaymentIsNotCompletedNeverMoneyIn() {
        String csv = """
                Transaction ID,Date,Type,Status,From Name,Amount
                50000000201,15/12/2026 09:15,Payment Received,Successful,TEST BUYER ONE,50000
                50000000202,15/12/2026 09:20,Payment Received,FAILED,TEST BUYER TWO,50000
                50000000203,15/12/2026 09:25,Payment Received,Pending,TEST BUYER THREE,20000
                50000000204,15/12/2026 09:30,Payment Received,Reversed,TEST BUYER FOUR,10000
                50000000205,15/12/2026 09:35,Payment Received,,TEST BUYER FIVE,5000
                """;
        String reversed = "You have received UGX 5,000 from TEST BUYER ONE on 2026-12-15 11:00. The transaction"
                + " has been reversed. Transaction Id: 50000000211.";
        String failed = "Payment of UGX 6,000 received from TEST BUYER TWO on 2026-12-15 11:10 failed. Transaction"
                + " Id: 50000000212.";
        String typedFailed = "You have received UGX 7,000 from TEST BUYER THREE on 2026-12-15 11:20. Reason: failed"
                + " exam fees. Transaction Id: 50000000213.";

        Read rows = MobileMoneyStatement.read(csv, 0, TODAY);
        Read sms = MobileMoneyStatement.read(String.join("\n", reversed, failed, typedFailed), 0, TODAY);

        assertThat(rows.payments()).extracting(Payment::line).containsExactly(2);
        // A blank status holds no completed word, so it is never read as money in (the seventh PR 1175 review).
        assertThat(rows.skipped())
                .containsExactly(
                        new Skipped(3, "not_completed"),
                        new Skipped(4, "not_completed"),
                        new Skipped(5, "not_completed"),
                        new Skipped(6, "not_completed"));
        // The network's own words decide; what the sender typed ("failed exam fees") never hides a payment.
        assertThat(sms.payments()).extracting(Payment::line).containsExactly(3);
        assertThat(sms.skipped()).containsExactly(new Skipped(1, "not_completed"), new Skipped(2, "not_completed"));
    }

    @Test
    void frRet124_theNetworkIsNeverReadFromTheReasonOrTheSendersName() {
        String reason = "Y'ello. You have received UGX 25,000 from TEST BUYER ONE (256700000101) on 2026-12-15"
                + " 10:31:22. Reason: airtel airtime. Your new balance: UGX 125,000. Financial Transaction Id: 50000000221.";
        String name = "Y'ello. You have received UGX 9,000 from AIRTEL SPARES SHOP on 2026-12-15 10:40. Financial"
                + " Transaction Id: 50000000222.";
        String sentYou = "MOMO SHOP has sent you UGX 3,000 on 2026-12-15 11:00. TID: MP261215.1100.A00004.";
        String nameOnly = """
                Transaction ID,Date,Type,From Name,Amount
                50000000231,15/12/2026 09:15,Payment Received,MOMO SHOP,4000
                """;
        String column = """
                Transaction ID,Date,Network,Type,From Name,Amount
                50000000232,15/12/2026 09:15,Airtel Money,Payment Received,MTN TEST SHOP,4000
                """;
        String header = """
                Financial Transaction Id,Date,Type,From Name,Amount
                50000000233,15/12/2026 09:15,Payment Received,AIRTEL SPARES SHOP,4000
                """;

        Read sms = MobileMoneyStatement.read(String.join("\n", reason, name, sentYou), 0, TODAY);

        assertThat(sms.skipped()).isEmpty();
        assertThat(sms.payments()).extracting(Payment::provider).containsExactly("mtn", "mtn", null);
        assertThat(MobileMoneyStatement.read(nameOnly, 0, TODAY)
                        .payments()
                        .getFirst()
                        .provider())
                .isNull();
        assertThat(MobileMoneyStatement.read(column, 0, TODAY)
                        .payments()
                        .getFirst()
                        .provider())
                .isEqualTo("airtel");
        assertThat(MobileMoneyStatement.read(header, 0, TODAY)
                        .payments()
                        .getFirst()
                        .provider())
                .isEqualTo("mtn");
    }

    // JUSTIFICATION-A3: one test per must-fix rule of the sixth PR 1175 review (hostile text, the status word,
    // credited).
    @Test
    void frRet124_aLongHostileMessageIsUnreadableAndReadsInWellUnderASecond() {
        // One line with no full stop and no "sent you", the shape that made the old name pattern quadratic.
        String oneLine = "You have received UGX 1,000 on 2026-12-15 09:00 " + "a".repeat(490_000);
        // Many messages just under the length cap, each built to make a lazy or backtracking pattern rescan itself: no
        // full stop, a long run of digits, a long run of spaces, many "from" and "reason:" words.
        List<String> many = new ArrayList<>();
        for (int i = 0; i < 200; i++) {
            many.add("You have received UGX 1,000 from TEST BUYER " + i + " " + "1".repeat(1_000) + " "
                    + "from reason: ".repeat(60) + " ".repeat(150));
        }
        String digits = "received " + "9".repeat(400_000) + " UGX";

        Read longRead = Assertions.assertTimeoutPreemptively(
                Duration.ofSeconds(3), () -> MobileMoneyStatement.read(oneLine, 0, TODAY));
        Read manyRead = Assertions.assertTimeoutPreemptively(
                Duration.ofSeconds(3), () -> MobileMoneyStatement.read(String.join("\n", many), 0, TODAY));
        Read digitRead = Assertions.assertTimeoutPreemptively(
                Duration.ofSeconds(3), () -> MobileMoneyStatement.read(digits, 0, TODAY));

        assertThat(longRead.payments()).isEmpty();
        assertThat(longRead.skipped()).containsExactly(new Skipped(1, "unreadable"));
        assertThat(manyRead.payments()).isEmpty();
        assertThat(manyRead.skipped()).hasSize(200);
        assertThat(digitRead.payments()).isEmpty();
        assertThat(digitRead.skipped()).containsExactly(new Skipped(1, "unreadable"));
    }

    @Test
    void frRet124_aHostileCsvCellIsNotReadAndTheFileReadsInWellUnderASecond() {
        String csv = "Transaction ID,Date,Type,Status,From Name,Amount\n"
                + "50000000251,15/12/2026 09:15,Payment Received,Successful,TEST BUYER ONE,4000\n"
                + "50000000252,15/12/2026 09:20,Payment Received,Successful,TEST BUYER TWO,1" + " ".repeat(150_000)
                + "x\n"
                + "50000000253,15/12/2026 09:25,Payment Received," + "s".repeat(150_000) + ",TEST BUYER THREE,3000\n"
                + "50000000254,15/12/2026 09:30,Payment Received,Successful," + ".".repeat(150_000) + "x,2000\n";

        Read read = Assertions.assertTimeoutPreemptively(
                Duration.ofSeconds(3), () -> MobileMoneyStatement.read(csv, 0, TODAY));

        assertThat(read.payments()).extracting(Payment::line).containsExactly(2, 5);
        assertThat(read.skipped()).containsExactly(new Skipped(3, "unreadable"), new Skipped(4, "not_completed"));
    }

    @Test
    void frRet124_thePayersNameBeforeSentYouIsRemovedFromTheStartOfItsSentenceOnly() {
        assertThat(MobileMoneyStatement.withoutPayerBeforeSentYou("Y'ello. MOMO SHOP has sent you UGX 3,000."))
                .isEqualTo("Y'ello. has sent you UGX 3,000.");
        assertThat(MobileMoneyStatement.withoutPayerBeforeSentYou("AIRTEL SPARES sent you UGX 2,000"))
                .isEqualTo(" sent you UGX 2,000");
        assertThat(MobileMoneyStatement.withoutPayerBeforeSentYou("Received UGX 1,000. Airtel Money"))
                .isEqualTo("Received UGX 1,000. Airtel Money");
    }

    @Test
    void frRet124_aCsvStatusIsReadByItsWordsAnyCaseAndANotDoneWordWins() {
        String csv = """
                Transaction ID,Date,Type,Status,From Name,Amount
                50000000261,15/12/2026 09:15,Payment Received,Transaction Successful,TEST BUYER ONE,1000
                50000000262,15/12/2026 09:20,Payment Received,Completed successfully,TEST BUYER TWO,2000
                50000000263,15/12/2026 09:25,Payment Received,SUCCESS,TEST BUYER THREE,3000
                50000000264,15/12/2026 09:30,Payment Received,Not successful,TEST BUYER FOUR,4000
                50000000265,15/12/2026 09:35,Payment Received,Transaction Failed,TEST BUYER FIVE,5000
                50000000266,15/12/2026 09:40,Payment Received,Incomplete,TEST BUYER SIX,6000
                50000000267,15/12/2026 09:45,Payment Received,Queued,TEST BUYER SEVEN,7000
                """;

        Read read = MobileMoneyStatement.read(csv, 0, TODAY);

        assertThat(read.payments()).extracting(Payment::line).containsExactly(2, 3, 4);
        assertThat(read.skipped())
                .containsExactly(
                        new Skipped(5, "not_completed"),
                        new Skipped(6, "not_completed"),
                        new Skipped(7, "not_completed"),
                        new Skipped(8, "not_completed"));
    }

    @Test
    void frRet124_anAccountCreditedWithNoticeIsMoneyIn() {
        String credited = "Your account has been credited with UGX 12,000 from TEST BUYER SIX (256700000106) on"
                + " 2026-12-15 12:15. Transaction Id: 50000000241.";
        String debited = "Your account has been debited with UGX 4,000 to TEST SUPPLIER 01 on 2026-12-15 12:20."
                + " Transaction Id: 50000000242.";

        Read read = MobileMoneyStatement.read(credited + "\n" + debited, 0, TODAY);

        assertThat(read.payments()).hasSize(1);
        Payment payment = read.payments().getFirst();
        assertThat(payment.amountMinor()).isEqualTo(12_000);
        assertThat(payment.senderName()).isEqualTo("TEST BUYER SIX");
        assertThat(payment.senderPhone()).isEqualTo("+256700000106");
        assertThat(payment.paidAt()).isEqualTo(LocalDateTime.of(2026, 12, 15, 12, 15));
        assertThat(payment.transactionId()).isEqualTo("50000000241");
        assertThat(read.skipped()).containsExactly(new Skipped(2, "not_money_in"));
    }

    // JUSTIFICATION-A3: one test per item of the seventh PR 1175 review (blank status, "Shs.", date-only rows,
    // received counts).
    @Test
    void frRet124_aBlankStatusInAFileWithAStatusColumnIsNotCompletedButAFileWithoutOneIsRead() {
        String withColumn = """
                Transaction ID,Date,Status,From Name,Amount
                50000000271,15/12/2026 09:15,,TEST BUYER ONE,5000
                50000000272,15/12/2026 09:20,  ,TEST BUYER TWO,6000
                50000000273,15/12/2026 09:25,Successful,TEST BUYER THREE,7000
                """;
        String withoutColumn = """
                Transaction ID,Date,From Name,Amount
                50000000274,15/12/2026 09:30,TEST BUYER FOUR,8000
                """;

        Read rows = MobileMoneyStatement.read(withColumn, 0, TODAY);

        assertThat(rows.payments()).extracting(Payment::line).containsExactly(4);
        assertThat(rows.skipped()).containsExactly(new Skipped(2, "not_completed"), new Skipped(3, "not_completed"));
        assertThat(MobileMoneyStatement.read(withoutColumn, 0, TODAY).payments())
                .extracting(Payment::amountMinor)
                .containsExactly(8_000L);
    }

    @Test
    void frRet124_aFullStopAfterACurrencyWordNeverCutsItFromItsAmount() {
        String shs =
                "You have received Shs. 5,000 from TEST BUYER ONE on 2026-12-15 13:00. Transaction Id: 50000000281.";
        String ugx =
                "You have received UGX. 6,000 from TEST BUYER TWO on 2026-12-15 13:10. Transaction Id: 50000000282.";
        String sent = "You have sent Shs. 3,000 to TEST SUPPLIER 01 on 2026-12-15 13:20. Transaction Id: 50000000283.";

        Read read = MobileMoneyStatement.read(String.join("\n", shs, ugx, sent), 0, TODAY);

        assertThat(read.payments()).extracting(Payment::line).containsExactly(1, 2);
        assertThat(read.payments()).extracting(Payment::amountMinor).containsExactly(5_000L, 6_000L);
        assertThat(read.payments()).extracting(Payment::senderName).containsExactly("TEST BUYER ONE", "TEST BUYER TWO");
        // The money-out notice is read as money out, not as a line with no amount.
        assertThat(read.skipped()).containsExactly(new Skipped(3, "not_money_in"));
    }

    // JUSTIFICATION-A3: the eighth PR 1175 review: a date-only row with a sender is kept and flagged, never dropped.
    @Test
    void frRet124_aCsvRowWithADateOnlyIsADuplicateOnlyByItsIdAndOtherwiseKeptAndFlagged() {
        String noSender = """
                Date,Type,Amount
                15/12/2026,Payment Received,5000
                15/12/2026,Payment Received,5000
                """;
        String withId = """
                Transaction ID,Date,Amount
                50000000291,15/12/2026,5000
                50000000291,15/12/2026,5000
                50000000292,15/12/2026,5000
                """;
        String withSender = """
                Date,From Name,Amount
                15/12/2026,TEST BUYER ONE,5000
                15/12/2026,TEST BUYER ONE,5000
                """;

        Read none = MobileMoneyStatement.read(noSender, 0, TODAY);
        Read ids = MobileMoneyStatement.read(withId, 0, TODAY);
        Read named = MobileMoneyStatement.read(withSender, 0, TODAY);

        // Two genuine payments of one amount on one day are two payments, never "the same transaction twice": without a
        // time or an id, not even a regular customer's name tells them apart. The second is kept and flagged.
        assertThat(none.skipped()).isEmpty();
        assertThat(none.payments()).extracting(Payment::line).containsExactly(2, 3);
        assertThat(none.payments()).extracting(Payment::possibleDuplicate).containsExactly(false, true);
        assertThat(ids.payments()).extracting(Payment::line).containsExactly(2, 4);
        assertThat(ids.payments()).extracting(Payment::possibleDuplicate).containsExactly(false, false);
        assertThat(ids.skipped()).containsExactly(new Skipped(3, "duplicate"));
        assertThat(ids.payments()).extracting(Payment::hasTime).containsExactly(false, false);
        assertThat(named.skipped()).isEmpty();
        assertThat(named.payments()).extracting(Payment::line).containsExactly(2, 3);
        assertThat(named.payments()).extracting(Payment::possibleDuplicate).containsExactly(false, true);
    }

    // Issue #1360: a screen shows the time only when the statement gave one; a real midnight is a time.
    @Test
    void frSav09_aCsvRowSaysWhetherItHadATimeInItsDateOrItsTimeColumn() {
        String inDate = """
                Transaction ID,Date,Amount
                50000000293,15/12/2026,5000
                50000000294,15/12/2026 00:00,5000
                """;
        String ownColumn = """
                Transaction ID,Date,Time,Amount
                50000000295,15/12/2026,,5000
                50000000296,15/12/2026,09:30,5000
                """;

        assertThat(MobileMoneyStatement.read(inDate, 0, TODAY).payments())
                .extracting(Payment::hasTime)
                .containsExactly(false, true);
        assertThat(MobileMoneyStatement.read(ownColumn, 0, TODAY).payments())
                .extracting(Payment::hasTime)
                .containsExactly(false, true);
    }

    // JUSTIFICATION-A3: one test per item of the eighth PR 1175 review (SMS date-only, "Shs." typed, titles, USHS,
    // debit).
    @Test
    void frRet124_anSmsWithADateOnlyIsADuplicateOnlyByItsIdAndOtherwiseKeptAndFlagged() {
        String dateOnly = "You have received UGX 5,000 on 15/12/2026.";
        String withId = "You have received UGX 4,000 on 15/12/2026. Transaction Id: 50000000321.";
        String timed = "You have received UGX 3,000 on 15/12/2026 09:00.";

        Read read = MobileMoneyStatement.read(
                String.join("\n", dateOnly, dateOnly, withId, withId, timed, timed), 0, TODAY);

        // Without a time or an id two payments of one price look the same: kept, the second flagged. The same id twice,
        // or the same amount and time of day twice, is still the same transaction.
        assertThat(read.payments()).extracting(Payment::line).containsExactly(1, 2, 3, 5);
        assertThat(read.payments()).extracting(Payment::possibleDuplicate).containsExactly(false, true, false, false);
        // Issue #1360: whether each line had a time of day, id or not.
        assertThat(read.payments()).extracting(Payment::hasTime).containsExactly(false, false, false, true);
        assertThat(read.skipped()).containsExactly(new Skipped(4, "duplicate"), new Skipped(6, "duplicate"));
    }

    @Test
    void frRet124_aTypedAmountAfterAnAbbreviatedCurrencyIsUnreadableNeverHiddenInTheTypedText() {
        String shs = "You have received UGX 5,000 from TEST BUYER FOUR on 2026-12-15 09:30. Reason: Shs. 2,000 for TEST"
                + " BUYER FIVE. Transaction Id: 50000000331.";
        String ugx = "You have received UGX 6,000 from TEST BUYER SIX on 2026-12-15 09:40. Message: UGX. 1,000 is for"
                + " TEST BUYER SEVEN. Transaction Id: 50000000332.";
        String plain = "You have received UGX 7,000 from TEST BUYER EIGHT on 2026-12-15 09:50. Reason: Shs. for sugar."
                + " Transaction Id: 50000000333.";

        Read read = MobileMoneyStatement.read(String.join("\n", shs, ugx, plain), 0, TODAY);

        // The typed text runs past the abbreviated currency to its amount, so it may be a second payment: not read.
        assertThat(read.skipped()).containsExactly(new Skipped(1, "unreadable"), new Skipped(2, "unreadable"));
        // "Shs." with no amount next is not an amount: the payment is read.
        assertThat(read.payments()).extracting(Payment::line).containsExactly(3);
        assertThat(read.payments()).extracting(Payment::amountMinor).containsExactly(7_000L);
    }

    @Test
    void frRet124_aTitleBeforeTheSendersNameStaysInTheName() {
        String mr = "You have received UGX 5,000 from Mr. TEST BUYER ONE on 2026-12-15 15:00. Transaction Id:"
                + " 50000000341.";
        String dr = "Your account has been credited with UGX 6,000 from Dr. TEST BUYER TWO. Your new balance: UGX"
                + " 9,000. Date: 15/12/2026 15:10. TID: MP261215.1510.A00007.";

        Read read = MobileMoneyStatement.read(mr + "\n" + dr, 0, TODAY);

        assertThat(read.skipped()).isEmpty();
        assertThat(read.payments())
                .extracting(Payment::senderName)
                .containsExactly("Mr. TEST BUYER ONE", "Dr. TEST BUYER TWO");
        assertThat(read.payments().getFirst().paidAt()).isEqualTo(LocalDateTime.of(2026, 12, 15, 15, 0));
    }

    @Test
    void frRet124_aCsvAmountWithUshsIsReadAndABlankCreditBesideADebitIsMoneyOut() {
        String ushs = """
                Transaction ID,Date,From Name,Amount
                50000000351,15/12/2026 09:15,TEST BUYER ONE,"USHS 5,000"
                50000000352,15/12/2026 09:20,TEST BUYER TWO,Ushs. 4000
                50000000353,15/12/2026 09:25,TEST BUYER THREE,3000 USHS
                """;
        String debitCredit = """
                Transaction ID,Date,Description,Debit,Credit,Balance
                50000000361,15/12/2026 10:00,TEST SUPPLIER 01,"20,000",,80000
                50000000362,15/12/2026 10:10,TEST BUYER FOUR,,"5,000",85000
                50000000363,15/12/2026 10:20,TEST BUYER FIVE,,,85000
                """;

        Read amounts = MobileMoneyStatement.read(ushs, 0, TODAY);
        Read columns = MobileMoneyStatement.read(debitCredit, 0, TODAY);

        assertThat(amounts.skipped()).isEmpty();
        assertThat(amounts.payments()).extracting(Payment::amountMinor).containsExactly(5_000L, 4_000L, 3_000L);
        // Money out in the debit column is money out, not a line that could not be read; a row with neither is.
        assertThat(columns.payments()).extracting(Payment::line).containsExactly(3);
        assertThat(columns.payments()).extracting(Payment::amountMinor).containsExactly(5_000L);
        assertThat(columns.skipped()).containsExactly(new Skipped(2, "not_money_in"), new Skipped(4, "unreadable"));
    }

    // JUSTIFICATION-A3: the ninth PR 1175 review: a payer's free text never decides a CSV row's direction.
    @Test
    void frRet124_aDescriptionThePayerFilledNeverDecidesARowsDirection() {
        String debitCredit = """
                Transaction ID,Date,Details,Debit,Credit
                50000000371,15/12/2026 10:10,Sent by TEST BUYER FOUR,,"5,000"
                50000000372,15/12/2026 10:20,Paid to shop TEST BUYER FIVE,,"6,000"
                50000000373,15/12/2026 10:30,Received from TEST BUYER SIX,"7,000",
                """;
        String typed = """
                Transaction ID,Date,Type,Narration,Amount
                50000000381,15/12/2026 11:10,Payment received,Sent by TEST BUYER SEVEN,"8,000"
                50000000382,15/12/2026 11:20,Transfer to,Received with thanks,"9,000"
                """;
        String textOnly = """
                Transaction ID,Date,Description,Amount
                50000000391,15/12/2026 12:10,Received from TEST BUYER EIGHT,"4,000"
                50000000392,15/12/2026 12:20,Transfer to TEST SUPPLIER 02,"3,000"
                """;

        Read columns = MobileMoneyStatement.read(debitCredit, 0, TODAY);
        Read types = MobileMoneyStatement.read(typed, 0, TODAY);
        Read text = MobileMoneyStatement.read(textOnly, 0, TODAY);

        // Beside a debit column the credit cell decides: "Sent by" or "Paid to" in the details is what the payer typed.
        assertThat(columns.payments()).extracting(Payment::amountMinor).containsExactly(5_000L, 6_000L);
        assertThat(columns.skipped()).containsExactly(new Skipped(4, "not_money_in"));
        // Beside a type column the type decides, whatever the narration says.
        assertThat(types.payments()).extracting(Payment::amountMinor).containsExactly(8_000L);
        assertThat(types.skipped()).containsExactly(new Skipped(3, "not_money_in"));
        // With only a description, a money-out word in it is not guessed either way.
        assertThat(text.payments()).extracting(Payment::amountMinor).containsExactly(4_000L);
        assertThat(text.skipped()).containsExactly(new Skipped(3, "unreadable"));
    }

    @Test
    void frRet124_aNoticeSayingReceivedAndCreditedWithIsOnePaymentButTwoPaymentsRunTogetherAreNot() {
        String both = "You have received UGX 5,000 from TEST BUYER ONE (256700000101) on 2026-12-15 14:00. Your account"
                + " has been credited with UGX 5,000. Transaction Id: 50000000301.";
        String twice = "Payment received. You have received UGX 4,000 from TEST BUYER TWO on 2026-12-15 14:10."
                + " Transaction Id: 50000000302.";
        String sameAmount = received(2_000, "TEST BUYER THREE", "14:20", null) + " "
                + received(2_000, "TEST BUYER FOUR", "14:30", null);
        String otherAmount = received(2_000, "TEST BUYER FIVE", "14:40", null) + " Your account has been credited with"
                + " UGX 3,000.";

        Read read = MobileMoneyStatement.read(String.join("\n", both, twice, sameAmount, otherAmount), 0, TODAY);

        assertThat(read.payments()).extracting(Payment::line).containsExactly(1, 2);
        assertThat(read.payments()).extracting(Payment::amountMinor).containsExactly(5_000L, 4_000L);
        assertThat(read.payments()).extracting(Payment::transactionId).containsExactly("50000000301", "50000000302");
        assertThat(read.skipped()).containsExactly(new Skipped(3, "unreadable"), new Skipped(4, "unreadable"));
    }

    @Test
    void frRet124_aSlashDateIsDayFirstAndAnImpossibleOneIsNotRead() {
        assertThat(MobileMoneyStatement.dateTime("on 03/12/2026 at 07:45"))
                .contains(LocalDateTime.of(2026, 12, 3, 7, 45));
        assertThat(MobileMoneyStatement.dateTime("on 12/31/2026")).isEmpty();
        assertThat(MobileMoneyStatement.dateTime("on 15/12/2026 25:10")).isEmpty();
    }

    @Test
    void frRet124_anEmptyOrHugeTextIsRefused() {
        assertThatThrownBy(() -> MobileMoneyStatement.read("  \n ", 0, TODAY))
                .isInstanceOfSatisfying(
                        ApiException.class, e -> assertThat(e.code()).isEqualTo("statement_empty"));
        String huge = "x".repeat(MobileMoneyStatement.MAX_CHARS + 1);
        assertThatThrownBy(() -> MobileMoneyStatement.read(huge, 0, TODAY))
                .isInstanceOfSatisfying(
                        ApiException.class, e -> assertThat(e.code()).isEqualTo("statement_too_large"));
    }
}
