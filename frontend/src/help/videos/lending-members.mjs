// The members and collateral screens of the lending-group seed, answered in the browser by its in-memory lending server
// (lending-book.mjs; walkthrough suite slice 3, issue #1197, ADR-185): adding and changing a member, the duplicate check, the
// check of a member's details, next of kin, documents and photos, the text-message choice, and the collateral register with its
// valuations, custody changes and the request to give an item back. Every person, number and figure here is invented.

import { Refusal, addDays } from './lending-book.mjs';
import { pngOf } from './pictures.mjs';

/**
 * A made-up photo of the front of a national ID card for a file input: a plain card with a face, a few grey lines and no text,
 * drawn by the page's own canvas, so no real ID is ever shown.
 */
export async function idCardPhoto(d, name = 'id-front.png') {
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 400" width="400" height="400"><rect width="400" height="400" fill="#eef1f4"/>'
    + '<rect x="30" y="100" width="340" height="210" rx="18" fill="#f6efe1" stroke="#b9a77f" stroke-width="5"/><rect x="30" y="100" width="340" height="34" rx="14" fill="#c8a24a"/>'
    + '<rect x="52" y="152" width="96" height="124" rx="8" fill="#d7dde3"/><circle cx="100" cy="196" r="26" fill="#7a5a43"/><path d="M62 276 Q100 228 138 276 Z" fill="#7a5a43"/>'
    + '<rect x="170" y="160" width="170" height="12" rx="6" fill="#8b9096"/><rect x="170" y="190" width="140" height="12" rx="6" fill="#8b9096"/>'
    + '<rect x="170" y="220" width="160" height="12" rx="6" fill="#8b9096"/><rect x="170" y="250" width="110" height="12" rx="6" fill="#8b9096"/></svg>';
  const base64 = await d.page.evaluate(pngOf, svg);
  return { name, mimeType: 'image/png', buffer: Buffer.from(base64, 'base64') };
}

/** The row of a member on the Members list, by name. */
export const memberRow = (page, name) => page.locator('main a.ln-item').filter({ hasText: name }).first();

/** Searches the Members list for `term` and opens the member called `name`. */
export async function openMember(d, term, name) {
  await d.type(d.page.getByLabel('Member number, name, phone or national ID'), term);
  await d.tap(memberRow(d.page, name));
  await d.see(d.page.getByRole('heading', { name, level: 1 }), `the page of ${name} opens`);
}

const uuid = (prefix, n) => `00000000-0000-4000-8${prefix}-${String(n).padStart(12, '0')}`;

/** A Uganda phone as the server stores it: +256 and nine digits. */
const e164 = (raw) => {
  if (!raw) return undefined;
  const d = String(raw).replace(/[\s-]/g, '').replace(/^\+?256/, '').replace(/^0/, '');
  return `+256${d}`;
};
const mask = (s) => (s ? `***${s.slice(-4)}` : undefined);
const stamp = (book, days = 0) => `${addDays(book.today, days)}T10:00:00Z`;

/** The made-up next of kin, documents, collateral and text-message choices the member and collateral videos start from. */
function seed(book) {
  const m = (no) => book.memberByNo(no);
  let kinNo = 0;
  const kin = (memberNo, full_name, relationship, phone, location, is_primary = true) => book.kin.push({
    id: uuid('0f1', ++kinNo), member_id: m(memberNo).id, full_name, relationship, phone_e164: phone, location, is_primary,
    link_status: 'none', created_at: stamp(book, -300), updated_at: stamp(book, -300), version: 1,
  });
  kin('M000101', 'Mukasa John', 'spouse', '+256799000041', 'Kisaasi');
  kin('M000102', 'Okello Grace', 'spouse', '+256799000042', 'Kyebando');
  kin('M000104', 'Nalwoga Betty', 'spouse', '+256799000043', 'Ntinda');
  kin('M000105', 'Achieng Mary', 'parent', '+256799000044', 'Kiwatule');
  kin('M000106', 'Kobusingye Joan', 'spouse', '+256799000045', 'Kyanja');
  kin('M000110', 'Byaruhanga Tom', 'sibling', '+256799000046', 'Ggaba');
  kin('M000112', 'Nansubuga Agnes', 'spouse', '+256799000047', 'Kyanja');
  let docNo = 0;
  book.nextDocId = () => uuid('0f2', ++docNo);
  for (const no of ['M000101', 'M000102', 'M000104', 'M000105', 'M000106', 'M000110', 'M000112']) {
    book.documents.push({ member_id: m(no).id, document_id: book.nextDocId(), doc_kind: 'id_front', content_type: 'image/jpeg', size_bytes: 412_000, created_at: stamp(book, -300) });
  }
  // Wasswa Isaac joined last week: his details, next of kin and ID photo are in, waiting for a branch manager to check them.
  const isaac = m('M000112');
  Object.assign(isaac, { kyc_status: 'pending_verification', created_at: stamp(book, -6), updated_at: stamp(book, -6) });
  // Mugisha Brian is new too, his details not complete yet.
  m('M000108').kyc_status = 'incomplete';

  let colNo = 0;
  book.nextCollateralId = () => uuid('0f3', ++colNo);
  const item = (memberNo, fields, events = [], valuations = []) => {
    const member = m(memberNo);
    const c = {
      id: book.nextCollateralId(), member_id: member.id, branch_id: member.branch_id, currency: 'UGX', owner_relationship: 'self',
      created_at: stamp(book, -200), updated_at: stamp(book, -200), version: 1, ...fields, events, valuations, documents: [],
    };
    c.collateral_value_minor = valuations[0]?.forced_sale_value_minor ?? valuations[0]?.market_value_minor ?? c.estimated_value_minor;
    book.collateral.push(c);
    return c;
  };
  // Okello Moses's motorcycle logbook, held in the office safe for his boda boda loan.
  item('M000102', { collateral_type: 'vehicle_logbook', description: 'Logbook of a Bajaj Boxer motorcycle, red, 2022', reference_no: 'UXX 000X', estimated_value_minor: 3_800_000, custody_status: 'in_custody', storage_location: 'Hillside office safe' },
    [{ id: uuid('0f4', 1), event_type: 'received_into_custody', from_status: 'pledged', to_status: 'in_custody', location: 'Hillside office safe', occurred_at: stamp(book, -60) }]);
  // Tumusiime Ronald's land title, still in the safe after his school fees loan was paid in full.
  item('M000106', { collateral_type: 'land_title', description: 'Plot of land at Kyanja, 50 by 100 feet', reference_no: 'BLOCK 000 PLOT 001', estimated_value_minor: 18_000_000, custody_status: 'in_custody', storage_location: 'Hillside office safe' },
    [{ id: uuid('0f4', 2), event_type: 'received_into_custody', from_status: 'pledged', to_status: 'in_custody', location: 'Hillside office safe', occurred_at: stamp(book, -410) }],
    [{ id: uuid('0f5', 1), valued_on: addDays(book.today, -412), valuer_name: 'Kyanja Land Valuers', market_value_minor: 20_000_000, forced_sale_value_minor: 15_000_000, created_at: stamp(book, -412) }]);
  // Byaruhanga Fred's fridge, which he keeps at his stall.
  item('M000110', { collateral_type: 'household_item', description: 'Chest freezer, 300 litres', estimated_value_minor: 1_600_000, custody_status: 'pledged' });

  book.sms = {};
}

/** Whether a member's details are ready to be checked: an ID number, where they live, a next of kin and a photo of the ID. */
function refreshKyc(book, member) {
  if (member.kyc_status === 'verified') return;
  const hasId = member.id_type === 'nin' ? !!member.national_id : member.id_type !== 'none' && !!member.other_id_number;
  const lives = !!(member.district || member.village || member.location || member.sub_county);
  const kin = book.kin.some((k) => k.member_id === member.id);
  const front = book.documents.some((d) => d.member_id === member.id && d.doc_kind === 'id_front');
  member.kyc_status = hasId && lives && kin && front ? 'pending_verification' : 'incomplete';
}

/** The field and file of a multipart upload. */
function upload(req) {
  const raw = req.postDataBuffer()?.toString('latin1') ?? '';
  const kind = raw.match(/name="doc_kind"\r\n\r\n([a-z_]+)/)?.[1];
  const type = raw.match(/Content-Type: ([a-z/+.-]+)/i)?.[1] ?? 'image/jpeg';
  return { kind, type, size: raw.length };
}

const MEMBER_FIELDS = ['full_name', 'first_name', 'last_name', 'gender', 'date_of_birth', 'marital_status', 'occupation', 'monthly_income_minor', 'id_type',
  'national_id', 'other_id_number', 'district', 'sub_county', 'village', 'location', 'other_income_source', 'officer_user_id', 'status'];

/** Adds the members and collateral answers to the lending server of one script. */
export function answer(server) {
  const { book, on } = server;
  seed(book);
  const memberOf = (id) => {
    const member = book.member(id);
    if (!member) throw new Refusal(404, 'not_found', 'No such member.');
    return member;
  };

  // Members: add, change, the duplicate check and the check of the details.
  on('POST', /^\/api\/v1\/lending\/members$/, ({ body }) => {
    const phone = e164(body.phone);
    if (book.members.some((x) => x.national_id && x.national_id === body.national_id)) throw new Refusal(409, 'duplicate_nin', 'This national ID number is already registered.');
    const n = book.members.length + 1;
    const member = {
      id: uuid('0a1', n), member_no: `M${String(100 + n).padStart(6, '0')}`, currency: 'UGX', status: 'active', source: 'staff', is_blacklisted: false,
      created_at: stamp(book), updated_at: stamp(book), version: 1, branch_id: body.branch_id, phone_e164: phone, alt_phone_e164: e164(body.alt_phone),
      ...Object.fromEntries(MEMBER_FIELDS.filter((k) => body[k] !== undefined).map((k) => [k, body[k]])),
    };
    book.members.push(member);
    refreshKyc(book, member);
    return { status: 201, json: member };
  });
  on('PATCH', /^\/api\/v1\/lending\/members\/([^/]+)$/, ({ m, body }) => {
    const member = memberOf(m[1]);
    for (const k of MEMBER_FIELDS) if (body[k] !== undefined) member[k] = body[k];
    if (body.phone !== undefined) member.phone_e164 = e164(body.phone);
    if (body.alt_phone !== undefined) member.alt_phone_e164 = e164(body.alt_phone);
    member.version += 1;
    member.updated_at = stamp(book);
    return member;
  });
  on('POST', /^\/api\/v1\/lending\/members\/duplicate-check$/, ({ body }) => {
    const phone = e164(body?.phone);
    const name = (body?.full_name ?? '').trim().toLowerCase();
    const candidates = book.members.flatMap((x) => {
      const reasons = [];
      if (phone && x.phone_e164 === phone) reasons.push('phone');
      if (body?.national_id && x.national_id === body.national_id) reasons.push('nin');
      if (name && x.full_name.toLowerCase() === name) reasons.push('name');
      return reasons.length ? [{ id: x.id, member_no: x.member_no, full_name: x.full_name, branch_id: x.branch_id, in_scope: true, match_reasons: reasons, phone_e164_masked: mask(x.phone_e164), national_id_masked: mask(x.national_id) }] : [];
    });
    return { candidates };
  });
  on('POST', /^\/api\/v1\/lending\/members\/([^/]+)\/kyc\/verify$/, ({ m, body }) => {
    const member = memberOf(m[1]);
    member.kyc_status = body.decision === 'verified' ? 'verified' : 'rejected';
    member.kyc_verified_at = stamp(book);
    member.kyc_verified_by = book.people.owner.id;
    member.version += 1;
    return member;
  });
  on('GET', /^\/api\/v1\/lending\/members\/([^/]+)\/relationships$/, ({ m }) => ({
    member_id: m[1], names_as_kin: book.kin.filter((k) => k.member_id === m[1]), named_as_kin_by: [],
  }));

  // Next of kin.
  on('GET', /^\/api\/v1\/lending\/members\/([^/]+)\/next-of-kin$/, ({ m }) => ({ items: book.kin.filter((k) => k.member_id === m[1]) }));
  on('POST', /^\/api\/v1\/lending\/members\/([^/]+)\/next-of-kin$/, ({ m, body }) => {
    const member = memberOf(m[1]);
    const kin = {
      id: uuid('0f1', 100 + book.kin.length), member_id: member.id, full_name: body.full_name, relationship: body.relationship, phone_e164: e164(body.phone),
      location: body.location, is_primary: !!body.is_primary, link_status: 'none', created_at: stamp(book), updated_at: stamp(book), version: 1,
    };
    book.kin.push(kin);
    refreshKyc(book, member);
    return { status: 201, json: kin };
  });
  const kinOf = (id) => {
    const kin = book.kin.find((k) => k.id === id);
    if (!kin) throw new Refusal(404, 'not_found', 'No such next of kin.');
    return kin;
  };
  on('PATCH', /^\/api\/v1\/lending\/next-of-kin\/([^/]+)$/, ({ m, body }) => {
    const kin = kinOf(m[1]);
    for (const k of ['full_name', 'relationship', 'location', 'is_primary']) if (body[k] !== undefined) kin[k] = body[k];
    if (body.phone !== undefined) kin.phone_e164 = e164(body.phone);
    kin.version += 1;
    return kin;
  });
  on('DELETE', /^\/api\/v1\/lending\/next-of-kin\/([^/]+)$/, ({ m }) => {
    book.kin.splice(book.kin.indexOf(kinOf(m[1])), 1);
    return { status: 204, json: {} };
  });

  // Documents and photos of a member, and the signed address of any stored file.
  on('GET', /^\/api\/v1\/lending\/members\/([^/]+)\/documents$/, ({ m }) => ({ items: book.documents.filter((d) => d.member_id === m[1]) }));
  on('POST', /^\/api\/v1\/lending\/members\/([^/]+)\/documents$/, ({ m, req }) => {
    const member = memberOf(m[1]);
    const file = upload(req);
    const doc = { member_id: member.id, document_id: book.nextDocId(), doc_kind: file.kind ?? 'other', content_type: file.type, size_bytes: file.size, created_at: stamp(book), uploaded_by: book.people.owner.id };
    book.documents.push(doc);
    refreshKyc(book, member);
    return { status: 201, json: doc };
  });
  on('POST', /^\/api\/v1\/documents\/([^/]+)\/download-url$/, () => ({ url: 'about:blank', expires_at: stamp(book, 1) }));

  // The member's text-message choice.
  const smsOf = (id) => book.sms[id] ?? { opted_out: false };
  on('GET', /^\/api\/v1\/lending\/members\/([^/]+)\/sms-opt-out$/, ({ m }) => smsOf(m[1]));
  on('PUT', /^\/api\/v1\/lending\/members\/([^/]+)\/sms-opt-out$/, ({ m, body }) => {
    const member = memberOf(m[1]);
    book.sms[m[1]] = { opted_out: true, scope: body.scope, since: stamp(book), recipient_masked: mask(member.phone_e164) };
    return book.sms[m[1]];
  });
  on('DELETE', /^\/api\/v1\/lending\/members\/([^/]+)\/sms-opt-out$/, ({ m }) => {
    book.sms[m[1]] = { opted_out: false };
    return book.sms[m[1]];
  });

  // The collateral register.
  const plain = (c) => {
    const { events, valuations, documents, ...item } = c;
    void events; void valuations; void documents;
    return item;
  };
  const itemOf = (id) => {
    const c = book.collateral.find((x) => x.id === id);
    if (!c) throw new Refusal(404, 'not_found', 'No such collateral.');
    return c;
  };
  const detail = (c) => ({ item: plain(c), valuations: [...c.valuations].reverse(), events: [...c.events].reverse() });
  on('GET', /^\/api\/v1\/lending\/collateral$/, ({ q }) => {
    const member = q.get('member_id');
    const types = q.getAll('type');
    const custody = q.getAll('custody_status');
    const branches = q.getAll('branch_id');
    const items = book.collateral.filter((c) => (!member || c.member_id === member) && (types.length === 0 || types.includes(c.collateral_type))
      && (custody.length === 0 || custody.includes(c.custody_status)) && (branches.length === 0 || branches.includes(c.branch_id))).map(plain);
    return { items };
  });
  on('GET', /^\/api\/v1\/lending\/collateral\/([^/]+)$/, ({ m }) => detail(itemOf(m[1])));
  on('POST', /^\/api\/v1\/lending\/collateral$/, ({ body }) => {
    const member = memberOf(body.member_id);
    const c = {
      id: book.nextCollateralId(), member_id: member.id, branch_id: member.branch_id, currency: 'UGX', created_at: stamp(book), updated_at: stamp(book), version: 1,
      collateral_type: body.collateral_type, description: body.description, reference_no: body.reference_no, owner_name: body.owner_name,
      owner_relationship: body.owner_relationship ?? 'self', estimated_value_minor: body.estimated_value_minor, collateral_value_minor: body.estimated_value_minor,
      custody_status: body.custody_status ?? 'pledged', storage_location: body.storage_location, events: [], valuations: [], documents: [],
    };
    if (c.custody_status === 'in_custody') c.events.push({ id: uuid('0f4', 100 + book.collateral.length), event_type: 'received_into_custody', from_status: 'pledged', to_status: 'in_custody', location: c.storage_location, occurred_at: stamp(book) });
    book.collateral.push(c);
    return { status: 201, json: plain(c) };
  });
  on('PATCH', /^\/api\/v1\/lending\/collateral\/([^/]+)$/, ({ m, body }) => {
    const c = itemOf(m[1]);
    for (const k of ['description', 'reference_no', 'owner_name', 'owner_relationship', 'estimated_value_minor']) if (body[k] !== undefined) c[k] = body[k];
    if (c.valuations.length === 0) c.collateral_value_minor = c.estimated_value_minor;
    c.version += 1;
    return plain(c);
  });
  on('POST', /^\/api\/v1\/lending\/collateral\/([^/]+)\/valuations$/, ({ m, body }) => {
    const c = itemOf(m[1]);
    const v = { id: uuid('0f5', 100 + c.valuations.length), ...body, created_at: stamp(book), recorded_by: book.people.owner.id };
    c.valuations.push(v);
    c.collateral_value_minor = body.forced_sale_value_minor ?? body.market_value_minor;
    c.version += 1;
    return { status: 201, json: v };
  });
  const NEXT = { received_into_custody: 'in_custody', moved: 'in_custody', seized: 'seized', disposed: 'disposed' };
  on('POST', /^\/api\/v1\/lending\/collateral\/([^/]+)\/events$/, ({ m, body }) => {
    const c = itemOf(m[1]);
    const to = NEXT[body.event_type] ?? c.custody_status;
    c.events.push({ id: uuid('0f4', 200 + c.events.length), ...body, from_status: c.custody_status, to_status: to, occurred_at: stamp(book), recorded_by: book.people.owner.id });
    c.custody_status = to;
    if (body.location) c.storage_location = body.location;
    c.version += 1;
    return detail(c);
  });
  // Giving an item back waits for a second person in the approvals inbox.
  on('POST', /^\/api\/v1\/lending\/collateral\/([^/]+)\/release$/, ({ m, body }) => {
    const c = itemOf(m[1]);
    c.events.push({ id: uuid('0f4', 300 + c.events.length), event_type: 'note', from_status: c.custody_status, to_status: c.custody_status, note: `Asked to give it back to ${body.collected_by}. Waiting for a second person to agree.`, occurred_at: stamp(book) });
    return { status: 202, json: { executed: false, approval_request_id: uuid('0f6', 1) } };
  });
  on('GET', /^\/api\/v1\/lending\/collateral\/([^/]+)\/documents$/, ({ m }) => ({ items: itemOf(m[1]).documents }));
  on('POST', /^\/api\/v1\/lending\/collateral\/([^/]+)\/documents$/, ({ m, req }) => {
    const c = itemOf(m[1]);
    const file = upload(req);
    const doc = { document_id: book.nextDocId(), content_type: file.type, size_bytes: file.size, created_at: stamp(book) };
    c.documents.push(doc);
    return { status: 201, json: doc };
  });
}
