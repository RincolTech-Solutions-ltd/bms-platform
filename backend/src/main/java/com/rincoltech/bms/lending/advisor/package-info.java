/**
 * Lending: the AI assistant (extras slice C, issue #223 and later; ADR-037). Advisory only: it changes no record and sends
 * nothing to anyone.
 *
 * <ul>
 *   <li>The morning brief (issue #1377, ADR-215): at most three things to do today, ranked and written by our code over
 *       {@link com.rincoltech.bms.lending.insights.MorningFigures} each time it is opened. No AI is asked.
 *   <li>Explain this (ADR-199, ADR-212): the model chooses by code among points that are true of a period; our code writes
 *       every sentence.
 *   <li>Ask about my portfolio (issues #230 and #1148, ADR-176): a plain question is mapped through {@code
 *       core.help.FigureQuestions} (Ask BMS's chain, never Claude) to one of four read-only insights queries, run under the
 *       asker's own scope; the model only chooses and never sees a figure, and our code writes the answer and its link.
 *   <li>The assistant's switch, notice and daily caps.
 * </ul>
 */
@ApplicationModule(
        id = "lending.advisor",
        displayName = "Lending: AI advisor",
        allowedDependencies = {"kernel", "core.ai", "core.help", "core.tenancy", "lending.insights", "lending.watch"})
package com.rincoltech.bms.lending.advisor;

import org.springframework.modulith.ApplicationModule;
