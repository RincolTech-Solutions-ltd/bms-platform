package com.rincoltech.bms.lending.watch.internal;

import com.rincoltech.bms.core.tenancy.CurrentTenant;
import com.rincoltech.bms.kernel.BusinessClock;
import com.rincoltech.bms.kernel.CurrentPrincipal;
import com.rincoltech.bms.kernel.Principal;
import com.rincoltech.bms.lending.watch.internal.WatchApi.LoanWatch;
import com.rincoltech.bms.lending.watch.internal.WatchApi.WatchFinding;
import com.rincoltech.bms.lending.watch.internal.WatchApi.WatchLine;
import com.rincoltech.bms.lending.watch.internal.WatchApi.WatchNote;
import java.time.DayOfWeek;
import java.time.LocalDate;
import java.time.temporal.TemporalAdjusters;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * Loans to watch for the caller (ADR-193 decisions 1 to 3): the checks over the branches of
 * {@code lending.reports.portfolio}, ranked by the money at risk, one finding per loan or member, the first
 * {@link #SHOWN} with their sentences in names; and this week's note in plain words when the caller sees every branch.
 */
@Service
class WatchService {

    /** Who may see Loans to watch: the owner and the administrators, and the readers of the lending reports. */
    static final String PERMISSION = "lending.reports.portfolio";

    /** Findings listed; the rest are counted in {@code more}. */
    static final int SHOWN = 10;

    private final WatchQueries queries;
    private final WatchNotes notes;
    private final CurrentTenant tenant;
    private final BusinessClock clock;

    WatchService(WatchQueries queries, WatchNotes notes, CurrentTenant tenant, BusinessClock clock) {
        this.queries = queries;
        this.notes = notes;
        this.tenant = tenant;
        this.clock = clock;
    }

    /** The scope of the bound business on its business date: {@code branchIds} null for every branch. */
    WatchScope scope(List<UUID> branchIds) {
        CurrentTenant.Profile profile = tenant.profile();
        return new WatchScope(clock.today(profile.timezone()), branchIds, profile.currency(), profile.timezone());
    }

    /** The Monday of the week a day is in: the key of the weekly note. */
    static LocalDate weekOf(LocalDate day) {
        return day.with(TemporalAdjusters.previousOrSame(DayOfWeek.MONDAY));
    }

    /** Ranked, one finding per loan or member (its highest ranked), highest money at risk first. */
    static List<Finding> rank(List<Finding> found) {
        List<Finding> sorted = new ArrayList<>(found);
        sorted.sort(Finding.RANK);
        Set<String> seen = new HashSet<>();
        List<Finding> out = new ArrayList<>();
        for (Finding f : sorted) {
            if (f.linkId() != null && !seen.add(f.linkKind() + ":" + f.linkId())) {
                continue;
            }
            out.add(f);
        }
        return out;
    }

    /** Ranked findings of a scope; call in a transaction. */
    List<Finding> findings(WatchScope s) {
        return rank(queries.all(s));
    }

    /** The neutral word for a token whose name cannot be read. */
    static String unknown(String token) {
        return switch (token.charAt(0)) {
            case 'o' -> "a staff member";
            case 'l' -> "a loan";
            case 'm' -> "a member";
            case 'p' -> "a product";
            default -> "a branch";
        };
    }

    @Transactional(readOnly = true)
    LoanWatch read(List<UUID> requested) {
        Principal principal = CurrentPrincipal.require();
        boolean everyBranch =
                principal.scopeOf(PERMISSION).map(Principal.BranchScope::all).orElse(false)
                        && (requested == null || requested.isEmpty());
        WatchScope s = scope(principal.branchFilter(PERMISSION, requested));
        List<Finding> ranked = findings(s);
        List<Finding> shown = ranked.subList(0, Math.min(SHOWN, ranked.size()));
        Optional<WatchNotes.Note> note = everyBranch
                ? notes.find(weekOf(s.today())).filter(n -> !n.lines().isEmpty())
                : Optional.empty();
        Set<String> tokens = new LinkedHashSet<>();
        shown.forEach(f -> tokens.addAll(f.tokens()));
        note.ifPresent(n -> tokens.addAll(n.codes().values()));
        Map<String, String> names = tokens.isEmpty() ? Map.of() : queries.names(tokens);
        List<WatchFinding> out = shown.stream()
                .map(f -> new WatchFinding(
                        f.kind(),
                        f.check(),
                        f.severity(),
                        WatchWriter.capital(f.render(t -> names.getOrDefault(t, unknown(t)))),
                        f.atRiskMinor(),
                        f.count(),
                        f.linkKind(),
                        f.linkId()))
                .toList();
        WatchNote written = note.map(n -> new WatchNote(
                        n.weekOf(),
                        n.generatedAt(),
                        n.lines().stream()
                                .map(l -> new WatchLine(
                                        WatchWriter.forOwner(l.text(), n.codes(), names), l.linkKind(), l.linkId()))
                                .toList()))
                .orElse(null);
        return new LoanWatch(s.today(), s.currency(), out, ranked.size() - shown.size(), written);
    }
}
