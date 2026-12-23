package com.rincoltech.bms.lending.watch.internal;

import com.rincoltech.bms.core.tenancy.Branches;
import com.rincoltech.bms.core.tenancy.CurrentTenant;
import com.rincoltech.bms.kernel.BusinessClock;
import com.rincoltech.bms.kernel.CurrentPrincipal;
import com.rincoltech.bms.kernel.Principal;
import com.rincoltech.bms.lending.watch.LoanWatchFindings;
import com.rincoltech.bms.lending.watch.internal.WatchApi.LoanWatch;
import com.rincoltech.bms.lending.watch.internal.WatchApi.WatchFinding;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * Loans to watch for the caller (ADR-193 decisions 1 to 3): the checks over the branches of
 * {@code lending.reports.portfolio}, ranked by the money at risk, one finding per loan or member, the first
 * {@link #SHOWN} with their sentences in names, the first {@link #STEPS} of them with what to do next. Every word is ours: no
 * AI is asked (ADR-212).
 */
@Service
class WatchService implements LoanWatchFindings {

    /** Who may see Loans to watch: the owner and the administrators, and the readers of the lending reports. */
    static final String PERMISSION = "lending.reports.portfolio";

    /** Findings listed; the rest are counted in {@code more}. */
    static final int SHOWN = 10;

    /** Findings with a next step: the most money at risk. More would read as a list of orders. */
    static final int STEPS = 3;

    private final WatchQueries queries;
    private final CurrentTenant tenant;
    private final BusinessClock clock;

    private final Branches places;

    WatchService(WatchQueries queries, CurrentTenant tenant, BusinessClock clock, Branches places) {
        this.places = places;
        this.queries = queries;
        this.tenant = tenant;
        this.clock = clock;
    }

    /** The scope of the bound business on its business date: {@code branchIds} null for every branch. */
    WatchScope scope(List<UUID> branchIds) {
        CurrentTenant.Profile profile = tenant.profile();
        return new WatchScope(clock.today(profile.timezone()), branchIds, profile.currency(), profile.timezone());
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

    @Override
    @Transactional(readOnly = true)
    public List<Told> forCaller(int most) {
        WatchScope s = scope(CurrentPrincipal.require().branchFilter(PERMISSION, null));
        return findings(s).stream()
                .limit(most)
                .map(f -> new Told(
                        f.kind(), Words.capital(f.template()), Words.nextStep(f.kind()), f.linkKind(), f.linkId()))
                .toList();
    }

    @Transactional(readOnly = true)
    LoanWatch read(List<UUID> requested) {
        Principal principal = CurrentPrincipal.require();
        WatchScope s = scope(principal.branchFilter(PERMISSION, requested));
        List<Finding> ranked = findings(s);
        List<Finding> shown = ranked.subList(0, Math.min(SHOWN, ranked.size()));
        Set<String> tokens = new LinkedHashSet<>();
        shown.forEach(f -> tokens.addAll(f.tokens()));
        Map<String, String> names = tokens.isEmpty() ? Map.of() : queries.names(tokens);
        List<WatchFinding> out = new ArrayList<>();
        for (Finding f : shown) {
            out.add(new WatchFinding(
                    f.kind(),
                    f.check(),
                    f.severity(),
                    Words.capital(f.render(t -> names.getOrDefault(t, unknown(t)))),
                    out.size() < STEPS ? Words.nextStep(f.kind()) : null,
                    f.atRiskMinor(),
                    f.count(),
                    f.linkKind(),
                    f.linkId()));
        }
        return new LoanWatch(s.today(), s.currency(), out, ranked.size() - shown.size(), places.cover(s.branchIds()));
    }
}
