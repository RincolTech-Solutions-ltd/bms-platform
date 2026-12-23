package com.rincoltech.bms.core.tenancy;

import com.fasterxml.jackson.annotation.JsonInclude;
import com.rincoltech.bms.core.tenancy.Branches.Branch;
import io.swagger.v3.oas.annotations.media.Schema;
import java.util.List;
import java.util.UUID;

/**
 * What the figures of an answer were counted over (issue #1401): the code that read them says it, so a screen prints it and never
 * works it out from the person's rights. Say it with the same branch filter the figures were read with.
 */
@Schema(
        name = "FiguresCover",
        description = "What the figures of this answer cover, as counted (issue #1401). Print it beside a total")
@JsonInclude(JsonInclude.Include.NON_NULL)
public record FiguresCover(
        @Schema(description = "How many branches were counted")
        int count,

        @Schema(description = "Of how many: the open branches, or every branch when a closed one was counted")
        int of,

        @Schema(description = "Every one of them was counted")
        boolean every,

        @Schema(description = "The business has closed branches and none of them was counted")
        boolean openOnly,

        @Schema(description = "The branch's name when one was counted; absent otherwise")
        String branch,

        @Schema(description = "That one branch is closed") boolean branchClosed,

        @Schema(
                allowableValues = {"everyone", "own", "some"},
                description =
                        "Whose records: everyone's; only the caller's own; or some: everyone's in one branch and only the"
                                + " caller's own in another")
        String people) {

    public static final String EVERYONE = "everyone";
    public static final String OWN = "own";
    public static final String SOME = "some";

    /** The branches of {@code filter}, as {@code Principal.branchFilter} gives it: null for every one, empty for none. */
    static FiguresCover of(List<Branch> all, List<UUID> filter) {
        List<Branch> counted = filter == null
                ? all
                : all.stream().filter(b -> filter.contains(b.id())).toList();
        int open = (int) all.stream().filter(Branch::active).count();
        boolean closed = counted.stream().anyMatch(b -> !b.active());
        int of = closed ? all.size() : open;
        Branch one = counted.size() == 1 ? counted.getFirst() : null;
        return new FiguresCover(
                counted.size(),
                of,
                !counted.isEmpty() && counted.size() == of,
                !closed && open < all.size(),
                one == null ? null : one.name(),
                one != null && !one.active(),
                EVERYONE);
    }

    /** The named shops out of {@code of} a report could hold; {@code closedLeftOut}: closed ones it could not. */
    public static FiguresCover named(List<String> names, int of, boolean closedLeftOut) {
        return new FiguresCover(
                names.size(),
                of,
                !names.isEmpty() && names.size() >= of,
                closedLeftOut,
                names.size() == 1 ? names.getFirst() : null,
                false,
                EVERYONE);
    }

    /** The same branches, of these people's records. */
    public FiguresCover people(String whose) {
        return new FiguresCover(count, of, every, openOnly, branch, branchClosed, whose);
    }

    /** In words for a shop's picture or file, as the screens say it (frontend/src/areas/staff/covers-words.ts). */
    public String shopWords() {
        if (branch != null) {
            return branchClosed ? branch + " (closed)" : branch;
        }
        if (every) {
            return openOnly ? "All open shops" : "All shops";
        }
        return count == 0 ? "No shop" : count + " of " + of + " shops";
    }
}
