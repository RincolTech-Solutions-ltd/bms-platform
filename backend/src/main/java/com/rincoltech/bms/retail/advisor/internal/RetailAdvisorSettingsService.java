package com.rincoltech.bms.retail.advisor.internal;

import com.rincoltech.bms.core.ai.AiNotice;
import com.rincoltech.bms.core.ai.AiSettings;
import com.rincoltech.bms.core.ai.AiSettings.Status;
import com.rincoltech.bms.core.tenancy.TenantModules;
import com.rincoltech.bms.kernel.ApiException;
import com.rincoltech.bms.kernel.CurrentPrincipal;
import com.rincoltech.bms.kernel.Versions;
import com.rincoltech.bms.retail.advisor.internal.RetailAdvisorApi.Acknowledgement;
import com.rincoltech.bms.retail.advisor.internal.RetailAdvisorApi.SettingsView;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * The AI assistant's settings for a shop or wholesale business (issue #422) over {@link AiSettings}: the same tenant settings
 * group {@code ai}, so one switch, one acknowledgement record and one pair of daily caps serve the lending and the retail brief
 * alike. Reading and the caps need {@code retail.advisor.configure}; switching on or off needs {@code core.settings.manage} as
 * well, and switching on needs the acknowledgement of the text shown ({@link AiNotice}), stored with the user, the time and the
 * text version; a newer text is accepted the same way while the assistant is on.
 */
@Service
class RetailAdvisorSettingsService {

    static final String MANAGE = "core.settings.manage";

    record Change(Boolean enabled, String acknowledgedTextVersion, Long dailyTokenCap, Long dailyCostCapMicro) {}

    private final AiSettings settings;
    private final TenantModules modules;

    RetailAdvisorSettingsService(AiSettings settings, TenantModules modules) {
        this.settings = settings;
        this.modules = modules;
    }

    @Transactional(readOnly = true)
    SettingsView view() {
        return view(settings.status());
    }

    @Transactional
    SettingsView update(String ifMatch, Change change) {
        int expected = Versions.fromIfMatch(ifMatch);
        Status before = settings.status();
        if (before.version() != expected) {
            throw Versions.conflict(before.version());
        }
        if (change.enabled() != null && !CurrentPrincipal.require().hasPermission(MANAGE)) {
            throw new ApiException(
                    HttpStatus.FORBIDDEN,
                    "permission_denied",
                    "Permission denied",
                    "You do not have permission to perform this action.");
        }
        if (change.acknowledgedTextVersion() != null && !Boolean.TRUE.equals(change.enabled())) {
            throw ApiException.rule(
                    "acknowledgement_only_when_switching_on",
                    "The acknowledgement is taken only with the assistant switched on.");
        }
        int version = expected;
        // Switching on needs the notice accepted. While on, an acceptance sent with it records a newer notice
        // (ADR-210); the
        // assistant is never stopped for want of one.
        if (Boolean.TRUE.equals(change.enabled()) && (!before.enabled() || change.acknowledgedTextVersion() != null)) {
            AiNotice notice = notice();
            if (!notice.version().equals(change.acknowledgedTextVersion())) {
                throw new ApiException(
                        HttpStatus.UNPROCESSABLE_CONTENT,
                        "acknowledgement_required",
                        "Acknowledgement required",
                        "The AI assistant needs the acknowledgement of the text that is shown now.");
            }
            version = before.enabled()
                    ? settings.acceptNotice(notice.acceptedAs(), version).version()
                    : settings.enable(notice.acceptedAs(), version).version();
        } else if (Boolean.FALSE.equals(change.enabled()) && before.enabled()) {
            version = settings.disable(version).version();
        }
        if (change.dailyTokenCap() != null || change.dailyCostCapMicro() != null) {
            version = settings.setCaps(change.dailyTokenCap(), change.dailyCostCapMicro(), version)
                    .version();
        }
        return view(settings.status());
    }

    /** The notice of the modules the business uses now: one switch serves them all, so the text covers them all (ADR-210). */
    private AiNotice notice() {
        return AiNotice.forModules(modules.isEnabled("lending"), modules.isEnabled("retail"));
    }

    private SettingsView view(Status s) {
        AiNotice notice = notice();
        return new SettingsView(
                s.enabled(),
                s.allowed(),
                s.providerConfigured(),
                s.dailyTokenCap(),
                s.dailyCostCapMicro(),
                s.costCurrency(),
                s.tokensUsedToday(),
                s.costUsedTodayMicro(),
                s.acknowledgedBy(),
                s.acknowledgedAt(),
                s.acknowledgedTextVersion(),
                new Acknowledgement(notice.version(), notice.shortText(), notice.text()),
                s.version());
    }
}
