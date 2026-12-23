package com.rincoltech.bms.core.tenancy;

import static org.assertj.core.api.Assertions.assertThat;

import com.rincoltech.bms.core.tenancy.Branches.Branch;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.Test;

/** Issue #1401: what an answer says it counted, from the same branch filter its figures were read with. */
class FiguresCoverTest {

    static final Branch TOWN = branch("Town Shop", true);
    static final Branch MARKET = branch("Market Shop", true);
    static final Branch OLD = branch("Old Shop", false);

    static Branch branch(String name, boolean active) {
        return new Branch(UUID.randomUUID(), name, name, false, active, true, true, null);
    }

    static String words(List<Branch> all, List<UUID> filter) {
        return FiguresCover.of(all, filter).shopWords();
    }

    @Test
    void everyShopIsSaidOnlyWhenEveryShopWasCounted() {
        assertThat(words(List.of(TOWN, MARKET), null)).isEqualTo("All shops");
        assertThat(words(List.of(TOWN, MARKET), List.of(TOWN.id(), MARKET.id())))
                .isEqualTo("All shops");
        assertThat(words(List.of(TOWN, MARKET), List.of(TOWN.id()))).isEqualTo("Town Shop");
        assertThat(words(List.of(TOWN, MARKET), List.of())).isEqualTo("No shop");
    }

    @Test
    void aClosedShopIsNeverHiddenBehindTheOpenOnesName() {
        List<Branch> all = List.of(TOWN, OLD);
        // Read over every branch, the closed one's money is in the sum: the open shop's name alone would be untrue.
        assertThat(words(all, null)).isEqualTo("All shops");
        assertThat(words(all, List.of(TOWN.id()))).isEqualTo("Town Shop");
        assertThat(words(all, List.of(OLD.id()))).isEqualTo("Old Shop (closed)");
        List<Branch> three = List.of(TOWN, MARKET, OLD);
        assertThat(words(three, List.of(TOWN.id(), MARKET.id()))).isEqualTo("All open shops");
        assertThat(words(three, List.of(TOWN.id(), OLD.id()))).isEqualTo("2 of 3 shops");
    }

    @Test
    void theShopsChosenForAReportAreCountedAgainstThoseItCouldHold() {
        assertThat(FiguresCover.named(List.of("Town Shop", "Market Shop"), 3, false)
                        .shopWords())
                .isEqualTo("2 of 3 shops");
        assertThat(FiguresCover.named(List.of("Town Shop"), 3, false).shopWords())
                .isEqualTo("Town Shop");
        assertThat(FiguresCover.named(List.of("Town Shop", "Market Shop"), 2, false)
                        .shopWords())
                .isEqualTo("All shops");
        assertThat(FiguresCover.named(List.of("Town Shop", "Market Shop"), 2, true)
                        .shopWords())
                .as("a shop closed since is left out")
                .isEqualTo("All open shops");
    }
}
