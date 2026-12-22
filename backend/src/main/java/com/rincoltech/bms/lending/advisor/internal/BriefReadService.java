package com.rincoltech.bms.lending.advisor.internal;

import com.rincoltech.bms.core.ai.AiSettings;
import com.rincoltech.bms.core.tenancy.Branches;
import com.rincoltech.bms.core.tenancy.FiguresCover;
import com.rincoltech.bms.kernel.ApiException;
import com.rincoltech.bms.kernel.BusinessClock;
import com.rincoltech.bms.kernel.CurrentPrincipal;
import com.rincoltech.bms.kernel.Principal;
import com.rincoltech.bms.lending.advisor.internal.AdvisorApi.BriefView;
import com.rincoltech.bms.lending.advisor.internal.AdvisorApi.LinkView;
import com.rincoltech.bms.lending.advisor.internal.AdvisorApi.PointView;
import com.rincoltech.bms.lending.advisor.internal.MorningBrief.Brief;
import com.rincoltech.bms.lending.advisor.internal.MorningBrief.Link;
import com.rincoltech.bms.lending.advisor.internal.MorningBrief.May;
import com.rincoltech.bms.lending.insights.MorningFigures;
import com.rincoltech.bms.lending.insights.MorningFigures.Morning;
import java.time.LocalDate;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;

/**
 * What {@code GET /lending/advisor/brief} answers (issue #1377, ADR-215): the morning brief of the signed-in person, written
 * now from the loans they may see on the Insights page. No AI is asked, nothing is stored and nothing is sent, so the brief is
 * there whenever the page opens. It belongs to the assistant: a business with the assistant off gets nothing.
 */
@Service
class BriefReadService {

    static final String LABEL = "Your morning brief";
    static final String NOTE =
            "Written by BMS from your loan records, penalties not counted. Check before you act. It changes no record.";

    private static final String INSIGHTS_READ = "lending.insights.read";
    private static final String INVESTMENTS_READ = "lending.investments.read";

    private static final Logger log = LoggerFactory.getLogger(BriefReadService.class);

    private final AiSettings settings;
    private final MorningFigures figures;
    private final BusinessClock clock;

    private final Branches places;

    BriefReadService(AiSettings settings, MorningFigures figures, BusinessClock clock, Branches places) {
        this.places = places;
        this.settings = settings;
        this.figures = figures;
        this.clock = clock;
    }

    /**
     * Empty when the assistant is not active for the business: no figure is read and no card is drawn. {@code branchIds} is the
     * branch chosen on the screen (issue #1401), so the brief and the figures beside it cover the same loans; null for all.
     */
    Optional<BriefView> today(List<UUID> branchIds) {
        if (!settings.active()) {
            return Optional.empty();
        }
        Principal principal = CurrentPrincipal.require();
        May may = new May(principal.hasPermission(INVESTMENTS_READ));
        try {
            Morning morning = figures.forCaller(branchIds);
            FiguresCover covers = places.cover(principal.branchFilter(INSIGHTS_READ, branchIds))
                    .people(
                            morning.coverage() == MorningFigures.Coverage.OWN_LOANS
                                    ? FiguresCover.OWN
                                    : FiguresCover.EVERYONE);
            Brief brief = MorningBrief.of(morning, may);
            return Optional.of(view(
                    morning.today(),
                    java.util.stream.Stream.of(brief.quiet(), brief.besides())
                            .filter(java.util.Objects::nonNull)
                            .collect(java.util.stream.Collectors.joining(" ")),
                    brief.points().stream().map(BriefReadService::point).toList(),
                    NOTE + MorningBrief.covers(morning.coverage()),
                    covers));
        } catch (ApiException e) {
            if (e.status() == HttpStatus.FORBIDDEN) {
                throw e;
            }
            log.warn("morning brief figures unavailable code={}", e.code());
        } catch (RuntimeException e) {
            // The type only: a message can hold a figure or a name.
            log.error("morning brief failed error={}", e.getClass().getSimpleName());
        }
        // The brief never breaks the page it stands on.
        return Optional.of(
                view(null, "The brief cannot be made right now. Open it again in a moment.", List.of(), "", null));
    }

    private BriefView view(LocalDate today, String summary, List<PointView> points, String note, FiguresCover covers) {
        return new BriefView(true, LABEL, clock.now(), today, summary, points, List.of(), note, covers);
    }

    private static PointView point(MorningBrief.Point p) {
        Link l = p.link();
        return new PointView(
                p.code(),
                p.happening(),
                p.why(),
                p.action(),
                l == null
                        ? null
                        : new LinkView(l.screen(), l.loanId(), l.table(), l.params(), l.title(), l.from(), l.to()),
                p.happening() + " " + p.why() + " " + p.action() + ".");
    }
}
