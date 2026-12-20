import { api } from './client';
import { unwrap } from './retail';
import type { components } from './schema';

// The evening close report (issue #1144, ADR-170): the day's figures of every shop as the WhatsApp picture shows them, the
// picture and its PDF, and the owner's settings. Its own module, not the RetailApi adapter, so the fabricated retail mock needs
// no copy of it; a screen under the mock shows the server's refusal as any failed read.

type S = components['schemas'];

export type EveningReport = S['RetailEveningReport'];
export type EveningShopDay = S['RetailEveningShopDay'];
export type EveningSettings = S['RetailEveningSettings'];
export type EveningSettingsChange = S['RetailEveningSettingsRequest'];

export const evening = {
  /** The report of `date` (today when left out), read live; with `asSent` the copy sent to WhatsApp (404 when none was). */
  async report(date?: string, asSent = false): Promise<EveningReport> {
    return unwrap(await api.GET('/api/v1/retail/evening-report', { params: { query: { date, as_sent: asSent } } }));
  },

  /** The phone picture (png) or the PDF (that picture and every shop in detail), as a file to save or share. */
  async picture(date: string, format: 'png' | 'pdf', asSent = false): Promise<Blob> {
    const result = await api.GET('/api/v1/retail/evening-report/picture', { params: { query: { date, format, as_sent: asSent } }, parseAs: 'blob' });
    return unwrap(result as { data?: Blob; error?: unknown; response: Response });
  },

  /**
   * The day an evening message's link opens (issue #1307, ADR-204), for the owner only; 404 evening_link_unknown, 410
   * evening_link_expired.
   */
  async openLink(token: string): Promise<string> {
    const day = unwrap(await api.POST('/api/v1/retail/evening-report/link', { body: { token } }));
    if (!day.business_date) throw new Error('The link did not name a day.');
    return day.business_date;
  },

  async settings(): Promise<EveningSettings> {
    return unwrap(await api.GET('/api/v1/retail/evening-report/settings'));
  },

  /** Replaces the settings under If-Match on `version`; 403 evening_report_not_open, 422 evening_report_needs_number. */
  async changeSettings(version: number, body: EveningSettingsChange): Promise<EveningSettings> {
    return unwrap(await api.PUT('/api/v1/retail/evening-report/settings', { params: { header: { 'If-Match': `"${version}"` } }, body }));
  },
};
