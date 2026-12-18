/**
 * Core: Ask BMS (issue #20, owner decision D52, ADR-096). A member of staff asks how to do something and gets an answer
 * phrased by a small model from the How do I...? articles alone (ADR-095), citing and linking the article. The articles
 * are read from the same Markdown files the app bundles; PostgreSQL full-text search picks the best ones among those the
 * asker's permissions, modules and locale allow. The question is scrubbed of phone numbers, ID numbers, emails, long
 * figures and names before it leaves the server, and no business record is ever read or sent. Providers are tried
 * cheapest first (Gemini, then Groq, then DeepSeek), each only on its own host from a constant allow-list.
 * Answers are cached per normalised question, roles, permission set, modules, locale, corpus revision and permission
 * matrix version. Off unless the platform names the business in {@code BMS_HELP_ASK_TENANTS}; a daily question cap per
 * business and a per-person hourly limit, both taken before the work, and the spend of every provider call reserved before
 * it ({@code help_ask_spend}, migration V108). With no provider configured, all failing or the cap reached, the best
 * matching articles are shown instead.
 *
 * <p>The setup helper (issue #626, owner decision D62, ADR-102) is the one public API, {@link
 * com.rincoltech.bms.core.help.SetupDrafts}: a vertical's import hands over a list the owner gave (typed, a photo, or a
 * CSV, Excel or PDF file) and gets draft rows back through the same chain, keys and spend log. Unlike a question, the list
 * is business data, so it goes to a provider only for a business named in {@code BMS_SETUP_AI_TENANTS}; nothing is kept
 * of it but a row of counts ({@code help_setup_drafts}, migration V112), and nothing is saved until the owner taps once in
 * the import's own check.
 *
 * <p>When no article matches (issue #1242, ADR-189), Ask BMS answers from the app map ({@code words/app-map.json}, made from
 * the PWA's feature search and help tips): the screens the asker may open that the question names, phrased in one line by
 * Ask BMS's own chain (never Claude) held to the AI assistant's caps through the neutral port {@code LlmClient.Caps}
 * (purpose {@code help_fallback}, ADR-176) when the assistant is on, else listed as links; only the app's own words of the
 * question are sent. Each such question is kept as a help gap ({@code help_gaps}, migration V177) with only the app's own
 * words, the UTC day and no hash, and the public port
 * {@link com.rincoltech.bms.core.help.HelpGaps} gives the platform operator the week's most asked.
 */
@ApplicationModule(
        id = "core.help",
        displayName = "Core: Ask BMS",
        allowedDependencies = {"kernel", "core.tenancy", "core.ai"})
package com.rincoltech.bms.core.help;

import org.springframework.modulith.ApplicationModule;
