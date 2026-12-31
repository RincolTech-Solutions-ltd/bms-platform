package com.rincoltech.bms.retail.evening.internal;

import com.rincoltech.bms.retail.evening.internal.EveningApi.Cancel;
import com.rincoltech.bms.retail.evening.internal.EveningApi.Compare;
import com.rincoltech.bms.retail.evening.internal.EveningApi.Expense;
import com.rincoltech.bms.retail.evening.internal.EveningApi.Item;
import com.rincoltech.bms.retail.evening.internal.EveningApi.Owing;
import com.rincoltech.bms.retail.evening.internal.EveningApi.Report;
import com.rincoltech.bms.retail.evening.internal.EveningApi.RunningOut;
import com.rincoltech.bms.retail.evening.internal.EveningApi.Seller;
import com.rincoltech.bms.retail.evening.internal.EveningApi.ShopDay;
import java.time.Instant;
import java.time.LocalDate;
import java.util.List;
import java.util.UUID;

/** A fabricated evening report (issue #1144): two shops, round amounts, invented names. No real business or figure. */
final class EveningSamples {

    static final LocalDate DAY = LocalDate.of(2026, 12, 15);

    private EveningSamples() {}

    static ShopDay shop(
            String name, long sales, long cash, long momo, long credit, long profit, long yesterday, long lastWeek) {
        return new ShopDay(
                UUID.nameUUIDFromBytes(name.getBytes()),
                name,
                sales,
                sales / 25_000,
                cash,
                momo,
                credit,
                sales - cash - momo - credit,
                profit,
                45_000,
                List.of(new Expense("Transport", 30_000), new Expense("Lunch", 15_000)),
                100_000,
                cash - 45_000,
                cash - 45_000 - 100_000,
                cash - 45_000 - 100_000,
                new Compare(DAY.minusDays(1), yesterday, profit - 20_000),
                new Compare(DAY.minusWeeks(1), lastWeek, profit + 50_000));
    }

    static Report report() {
        ShopDay town = shop("Town Shop", 1_250_000, 700_000, 400_000, 150_000, 310_000, 1_115_000, 1_300_000);
        ShopDay market = shop("Market Shop", 480_000, 300_000, 180_000, 0, 96_000, 520_000, 800_000);
        List<ShopDay> shops = List.of(town, market);
        return new Report(
                DAY,
                "Demo Hardware",
                "UGX",
                "Africa/Kampala",
                EveningReportService.total(shops, DAY),
                shops,
                List.of(
                        new Item("Cement 50kg", "bag", "12", 420_000),
                        new Item("Iron sheet 28 gauge", "piece", "8", 320_000),
                        new Item("Cable 2.5mm", "m", "150", 225_000),
                        new Item("Paint white 4L", "tin", "5", 150_000),
                        new Item("Nails 4 inch", "kg", "20", 100_000)),
                List.of(
                        new RunningOut("Town Shop", "Cable 2.5mm", "m", "40", 2),
                        new RunningOut("Market Shop", "Cement 50kg", "bag", "6", 3),
                        new RunningOut("Town Shop", "Switch socket", "piece", "4", 5)),
                List.of(
                        new Owing("Test Buyer 01", 600_000, 250_000, 34),
                        new Owing("Test Buyer 02", 300_000, 0, null),
                        new Owing("Test Buyer 03", 120_000, 120_000, 9)),
                List.of(
                        new Seller("Test Seller A", 900_000, 31),
                        new Seller("Test Seller B", 600_000, 20),
                        new Seller("Test Seller C", 230_000, 18)),
                List.of(
                        new Cancel(
                                "cancelled",
                                "S000412",
                                "Town Shop",
                                Instant.parse("2026-12-15T11:05:00Z"),
                                "Test Seller A",
                                "Test Seller B",
                                "Wrong item",
                                25_000),
                        new Cancel(
                                "returned",
                                "S000398",
                                "Market Shop",
                                Instant.parse("2026-12-15T08:40:00Z"),
                                "Test Seller C",
                                "Test Seller C",
                                "Bag was torn",
                                35_000)),
                List.of(
                        "By 21:30 sales at Market Shop were UGX 480,000, 40% less than by then last Tuesday (UGX 800,000).",
                        "At the usual pace, Cable 2.5mm at Town Shop will last about 2 days.",
                        "UGX 250,000 of the UGX 600,000 Test Buyer 01 owes is past due."),
                null,
                null,
                null,
                List.of());
    }

    /** {@code base} with other shops, the total worked out again and every list kept. */
    static Report with(Report base, List<ShopDay> shops) {
        return new Report(
                base.businessDate(),
                base.businessName(),
                base.currency(),
                base.timezone(),
                EveningReportService.total(shops, base.businessDate()),
                shops,
                shops.isEmpty() ? List.of() : base.topItems(),
                shops.isEmpty() ? List.of() : base.runningOut(),
                shops.isEmpty() ? List.of() : base.owing(),
                shops.isEmpty() ? List.of() : base.sellers(),
                shops.isEmpty() ? List.of() : base.cancels(),
                shops.isEmpty() ? List.of() : base.aiLines(),
                null,
                null,
                null,
                List.of());
    }

    /** {@code n} invented shops, Shop 01 to Shop n. */
    static List<ShopDay> shops(int n) {
        List<ShopDay> out = new java.util.ArrayList<>();
        for (int i = 1; i <= n; i++) {
            long sales = 200_000L + i * 50_000L;
            out.add(shop(
                    String.format("Shop %02d", i), sales, sales / 2, sales / 4, sales / 4, sales / 5, sales, sales));
        }
        return out;
    }
}
