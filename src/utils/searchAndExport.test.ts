import test from 'node:test';
import assert from 'node:assert/strict';
import type { CallRecord, Contact, Lead } from '../types';
import { buildSearchDocument, groupCallsByLead, matchesSearch } from './search';
import { buildGhlCsv, GHL_HEADERS, GHL_UPLOAD_TAG, splitAddress, splitName, toE164 } from './ghlExport';
import { addLeadsToContactsState, removeSampleRecords, restoreContactsState } from './storage';
import { applyLookupToContact, bestEmail } from './websiteLookup';
import { contactPeople, facilitiesByPerson, facilitySearchLinks, isMainConfirmed, mailtoLink, removePerson, savePeople, setMainPerson, sourceLabel, telLink, updatePerson } from './people';
import { applyPeopleToContact } from './npiPeople';
import { parseAddress, streetKey } from '../../server-lib/npiPeople.js';
import { domainFromWebsite, splitPersonName } from '../../server-lib/hunter.js';
import { applyHunterToContact, hunterFacilityEmail } from './hunter';
import { changesSinceSent, markSent, sentBatches, sentState } from './sent';

const lead = (id: string, name: string, category: Lead['category'], address: string, phone: string): Lead => ({
  id, name, category, address, phone, lat: 33.9, lng: -118.1, distanceMiles: 1,
});
const contact = (leadId: string, fields: Partial<Contact>): Contact => ({
  leadId, caseManagerName: '', title: '', directPhone: '', email: '', status: 'New', notes: '', ...fields,
});

const leads = [
  lead('a', 'Harbor View Skilled Nursing', 'SNF', '100 Ocean Ave, Long Beach, CA 90802', '(310) 200-1000'),
  lead('b', 'Valley General Hospital', 'Hospital', '200 Main St, Downey, CA 90241', '(310) 200-2000'),
  lead('c', 'Eastside Rehab', 'Rehabilitation center', '300 Elm St, Norwalk, CA 90650', ''),
];
const contacts = [
  contact('a', { caseManagerName: 'Ana Reyes, MSW', title: 'Social Services Director', directPhone: '(310) 200-1001', email: 'areyes@harborview.test', status: 'Referral source' }),
  contact('b', { caseManagerName: 'Sam Ortiz, RN', title: 'Discharge Planner', status: 'Follow-up', notes: 'Prefers email' }),
  contact('c', { title: 'Case Manager / Discharge Planner' }),
];
const calls: CallRecord[] = [{
  id: 'call-1', contactId: 'b', facilityName: 'Valley General Hospital', dateTime: '2026-12-20T17:00:00.000Z',
  durationSec: 60, audioUrl: '', audioMimeType: '', transcript: 'Contact: we need walker assistance for patients',
  summary: null, nextAction: 'Send intake form', followUpDate: '2026-12-30', status: 'completed',
}];

const callsByLead = groupCallsByLead(calls);
const rows = contacts.map((c) => ({
  contact: c, lead: leads.find((l) => l.id === c.leadId)!, calls: callsByLead.get(c.leadId) ?? [],
}));
const find = (q: string) =>
  rows.filter((r) => matchesSearch(buildSearchDocument(r.lead, r.contact, r.calls), q)).map((r) => r.lead.id);

test('search covers case manager, email, phone, status and call content', () => {
  assert.deepEqual(find('ana'), ['a']); // not "Case Manager"
  assert.deepEqual(find('harbor'), ['a']);
  assert.deepEqual(find('@harborview'), ['a']);
  assert.deepEqual(find('rn'), ['b']); // credentials, not "Eastern"
  assert.deepEqual(find('case manager'), ['c']);
  assert.deepEqual(find('REYES harbor'), ['a']);
  assert.deepEqual(find('ortiz downey'), ['b']);
  assert.deepEqual(find('areyes@'), ['a']);
  assert.deepEqual(find('3102001001'), ['a']);
  assert.deepEqual(find('+1 310-200-1001'), ['a']);
  assert.deepEqual(find('310-200'), ['a', 'b']);
  assert.deepEqual(find('referral source'), ['a']);
  assert.deepEqual(find('walker assistance'), ['b']);
  assert.deepEqual(find('intake form'), ['b']);
  assert.deepEqual(find('norwalk'), ['c']);
  assert.deepEqual(find('nobody-here'), []);
  assert.equal(find('  ').length, rows.length);
});

test('old sample records are removed unless the user edited them', () => {
  const sample = (id: string, updatedAt: string) => contact(id, { updatedAt });
  const result = removeSampleRecords({
    leads: [lead('seed-cerritos-rehab', 'x', 'SNF', '', ''), lead('seed-kaiser-downey', 'y', 'SNF', '', ''), leads[0]],
    contacts: [
      sample('seed-cerritos-rehab', '2026-12-17T09:00:00.000Z'),
      sample('seed-kaiser-downey', '2026-12-23T08:00:00.000Z'),
      contacts[0],
    ],
    calls: [{ ...calls[0], id: 'call-seed-1' }, calls[0]],
  });
  assert.deepEqual(result.contacts.map((c) => c.leadId), ['seed-kaiser-downey', 'a']);
  assert.deepEqual(result.leads.map((l) => l.id), ['seed-kaiser-downey', 'a']);
  assert.deepEqual(result.calls.map((c) => c.id), ['call-1']);
  assert.deepEqual(removeSampleRecords({ leads: [], contacts: [], calls: [] }), { leads: [], contacts: [], calls: [] });
});

test('phone, name and address are split into GHL formats', () => {
  assert.equal(toE164('(562) 555-0145'), '+15625550145');
  assert.equal(toE164('+1-562-555-0145;+1-562-555-0146'), '+15625550145');
  assert.equal(toE164('562-555-0145 ext. 22'), '+15625550145');
  assert.equal(toE164('+63 917 123 4567'), '+639171234567');
  assert.equal(toE164('555-0145'), '');
  assert.deepEqual(splitName('Marcus Chen, RN, CCM'), {
    firstName: 'Marcus', lastName: 'Chen', credentials: 'RN, CCM',
  });
  assert.deepEqual(splitAddress('10025 Alondra Blvd, Bellflower, CA 90706'), {
    street: '10025 Alondra Blvd', city: 'Bellflower', state: 'CA', postalCode: '90706',
  });
  assert.deepEqual(splitAddress('10025 Alondra Blvd, 90706'), {
    street: '10025 Alondra Blvd', city: '', state: '', postalCode: '90706',
  });
  assert.equal(splitAddress('100 Main St NE').street, '100 Main St NE');
});

test('CSV quotes values, blocks formulas and skips contacts GHL would reject', () => {
  const base = rows[0];
  const make = (l: object, c: object) => ({
    calls: [], lead: { ...base.lead, ...l }, contact: { ...base.contact, ...c },
  });
  const result = buildGhlCsv([
    make({ name: '=HYPERLINK("x")' }, { notes: 'Said "hi",\nthen left', directPhone: '562-555-0145 x22' }),
    make({ phone: '' }, { caseManagerName: '', email: '', directPhone: '' }),
  ]);
  assert.equal(result.exportedCount, 1);
  assert.equal(result.skippedCount, 1);
  assert.ok(result.csv.startsWith(GHL_HEADERS.join(',') + '\r\n'));
  assert.ok(result.csv.includes(`"'=HYPERLINK(""x"")"`));
  assert.ok(result.csv.includes('"Said ""hi"",\nthen left\n\nDirect phone as entered: 562-555-0145 x22"'));
  assert.ok(result.csv.includes(',+15625550145,'));
  assert.ok(result.csv.includes(`"${GHL_UPLOAD_TAG}, solvera lead, snf, referral source, case manager to confirm, new contact"`));
});

test('adding many leads keeps their order and skips ones already saved', () => {
  const result = addLeadsToContactsState([leads[1]], [contacts[1]], leads);
  assert.deepEqual(result.addedIds, ['a', 'c']);
  assert.deepEqual(result.contacts.map((c) => c.leadId), ['a', 'c', 'b']);
  assert.deepEqual(result.leads.map((l) => l.id), ['a', 'c', 'b']);
  assert.equal(result.contacts[2], contacts[1]); // existing contact untouched
});

test('website lookup fills empty fields only and records findings in notes', () => {
  const now = new Date('2026-12-24T10:00:00Z');
  const result = {
    pagesChecked: 3,
    emails: [
      { email: 'casemgmt@valleygeneral.org', source: 'https://valleygeneral.org/contact', score: 85 },
      { email: 'someone@other.org', source: 'https://valleygeneral.org/contact', score: 0 },
    ],
    contacts: [{ role: 'Case Management', phone: '(310) 900-8630', email: '', isCaseManagement: true, source: 'https://valleygeneral.org/contact' }],
  };
  const lead = leads[1];
  const filled = applyLookupToContact({ ...contacts[1], directPhone: lead.phone }, lead, result, now);
  assert.equal(filled.email, contacts[1].email); // the case manager's email is left alone
  assert.equal(bestEmail(result), 'casemgmt@valleygeneral.org'); // goes to the facility email
  assert.equal(filled.directPhone, '(310) 900-8630');
  assert.equal(filled.webLookupAt, now.toISOString());
  assert.match(filled.notes, /^Prefers email\n\n\[Website lookup Dec 24, 2026\]\nEmails: casemgmt@valleygeneral.org, someone@other.org\nCase Management: \(310\) 900-8630\nSource: https:\/\/valleygeneral.org\/contact$/);

  const kept = applyLookupToContact({ ...contacts[0] }, leads[0], result, now);
  assert.equal(kept.email, contacts[0].email); // existing email untouched
  assert.equal(kept.directPhone, contacts[0].directPhone); // a real direct line is kept

  const noOwnDomain = applyLookupToContact(contacts[2], leads[2], { ...result, emails: [result.emails[1]], contacts: [] }, now);
  assert.equal(bestEmail({ ...result, emails: [result.emails[1]], contacts: [] }), ''); // other-domain emails are only noted
  assert.equal(noOwnDomain.email, contacts[2].email);

  const again = applyLookupToContact({ ...filled, notes: `${filled.notes}\n\nCall back Friday` }, lead, result, now);
  assert.equal(again.notes.match(/\[Website lookup/g)?.length, 1);
  assert.match(again.notes, /^Prefers email\n\nCall back Friday\n\n\[Website lookup/);

  const personal = (email: string) => ({ email, source: 'https://x.org', score: 50 });
  assert.equal(bestEmail({ ...result, emails: [personal('jdoe@x.org'), personal('asmith@x.org')], contacts: [] }), ''); // two individual addresses: let a person choose
  assert.equal(bestEmail({ ...result, emails: [personal('jdoe@x.org')], contacts: [] }), 'jdoe@x.org');

  const failed = applyLookupToContact(contacts[2], leads[2], { emails: [], contacts: [], pagesChecked: 0, error: 'Timed out' }, now);
  assert.equal(failed.notes, '');
  assert.equal(failed.webLookupAt, now.toISOString());
});

test('NPI people fill an empty case manager with a recent match and list everyone in notes', () => {
  const now = new Date('2026-12-24T10:00:00Z');
  const person = (name: string, lastUpdated: string, credential = '') => ({
    npi: name, name, credential, role: 'Social Worker, Clinical', phone: '(562) 657-8590', lastUpdated, source: 'https://npiregistry.cms.hhs.gov/provider-view/1',
  });
  const result = { people: [person('Old Timer', '2009-02-01'), person('Breanna Rodriguez', '2024-11-13', 'LCSW')] };
  const filled = applyPeopleToContact(contacts[2], result, now);
  assert.equal(filled.caseManagerName, 'Breanna Rodriguez, LCSW'); // skips the stale record
  assert.match(filled.title, /NPI Registry — confirm on call/);
  assert.match(filled.notes, /Old Timer · Social Worker, Clinical · \(562\) 657-8590 · updated 2009-02-01 \(may have left\)/);
  assert.equal(filled.peopleLookupAt, now.toISOString());

  const kept = applyPeopleToContact(contacts[0], result, now);
  assert.equal(kept.caseManagerName, contacts[0].caseManagerName); // never overwrites a name

  const again = applyPeopleToContact(filled, result, now);
  assert.equal(again.notes.match(/\[NPI Registry/g)?.length, 1);

  const none = applyPeopleToContact(contacts[2], { people: [] }, now);
  assert.equal(none.notes, '');
  assert.equal(none.caseManagerName, '');
});

test('facility addresses match NPI addresses despite abbreviations', () => {
  assert.equal(streetKey('3700 E South St'), '3700 SOUTH'); // street name kept after a direction
  assert.equal(streetKey('3700 E. SOUTH STREET STE 2'), '3700 SOUTH');
  assert.equal(streetKey('9333 East Imperial Highway'), streetKey('9333 IMPERIAL HWY'));
  assert.equal(streetKey('Imperial Hwy'), '');
  assert.deepEqual(parseAddress('9333 East Imperial Highway, Downey 90242'), { street: '9333 East Imperial Highway', zip: '90242', city: 'Downey' });
  assert.deepEqual(parseAddress('3700 E South St, Lakewood, CA 90712'), { street: '3700 E South St', zip: '90712', city: 'Lakewood' });
});

test('Hunter results fill only confident emails and replace earlier notes', () => {
  const now = new Date('2026-12-24T10:00:00Z');
  const email = (address: string, confidence: number, status = 'valid') => ({
    email: address, name: '', position: '', type: 'personal', confidence, status, source: '',
  });
  const result = { kind: 'person' as const, domain: 'kp.org', person: 'Breanna Rodriguez, LCSW', emails: [email('breanna.rodriguez@kp.org', 91)] };
  const filled = applyHunterToContact(contacts[2], result, now);
  assert.equal(filled.email, 'breanna.rodriguez@kp.org');
  assert.equal(filled.hunterLookupAt, now.toISOString());
  assert.match(filled.notes, /Email search for Breanna Rodriguez, LCSW at kp.org:\n- breanna.rodriguez@kp.org · 91% confidence · valid/);

  const guess = applyHunterToContact(contacts[2], { ...result, emails: [email('b.rodriguez@kp.org', 40)] }, now);
  assert.equal(guess.email, ''); // low confidence is only noted
  const again = applyHunterToContact(guess, result, now);
  assert.equal(again.notes.match(/\[Hunter\.io/g)?.length, 1);
  assert.equal(applyHunterToContact(contacts[0], result, now).email, contacts[0].email); // keeps existing email

  assert.equal(domainFromWebsite('https://www.KaiserPermanente.org/x'), 'kaiserpermanente.org');
  assert.equal(domainFromWebsite('stfrancismedicalcenter.com'), 'stfrancismedicalcenter.com');
  assert.equal(domainFromWebsite('https://thrive.kaiserpermanente.org/care-near-you/downey'), 'kaiserpermanente.org');
  assert.equal(domainFromWebsite('https://www.dsh.ca.gov/Metropolitan/'), 'dsh.ca.gov');
  assert.equal(domainFromWebsite('not a url'), '');
  assert.deepEqual(splitPersonName('Breanna Rodriguez, LCSW'), { first: 'Breanna', last: 'Rodriguez' });
  assert.deepEqual(splitPersonName('Charmaine Dorsey MSW'), { first: 'Charmaine', last: 'Dorsey' });
  assert.equal(splitPersonName('Madonna'), null);
});

test('restoreContactsState puts reset contacts back without duplicating re-added ones', () => {
  const lead = (id: string) => ({ id, name: id }) as Lead;
  const contact = (id: string) => ({ leadId: id, caseManagerName: `cm-${id}` }) as Contact;
  const removed = { leads: [lead('a'), lead('b')], contacts: [contact('a'), contact('b')] };
  // 'b' was added again after the reset; it must not be duplicated or overwritten
  const current = { leads: [lead('b'), lead('c')], contacts: [{ ...contact('b'), caseManagerName: 'new' }, contact('c')] };
  const next = restoreContactsState(current.leads, current.contacts, removed);
  assert.deepEqual(next.leads.map((l) => l.id), ['a', 'b', 'c']);
  assert.deepEqual(next.contacts.map((c) => c.leadId), ['a', 'b', 'c']);
  assert.equal(next.contacts[1].caseManagerName, 'new');
});

test('saved people: NPI finds are saved, confirmed and exported without losing anyone', () => {
  const now = new Date('2026-12-24T10:00:00Z');
  const base = { ...contacts[2], caseManagerName: '', email: '', people: undefined };
  const npi = (name: string, npiNo: string, lastUpdated: string) => ({
    npi: npiNo, name, credential: 'LCSW', role: 'Clinical Social Worker', phone: '(562) 555-0100', lastUpdated, source: '',
  });
  const found = applyPeopleToContact(base, { people: [npi('Ana Cruz', '1', '2025-05-01'), npi('Old Timer', '2', '2015-01-01'), npi('Ben Lee', '3', '2024-02-02')] }, now);
  assert.deepEqual(found.people?.map((p) => p.name), ['Ana Cruz, LCSW', 'Ben Lee, LCSW']); // stale record not saved
  assert.equal(found.caseManagerName, 'Ana Cruz, LCSW');
  assert.equal(isMainConfirmed(found), false);

  // Searching again does not duplicate, and keeps a confirmation
  const ana = found.people![0];
  const confirmed = updatePerson(found, ana.id, { confirmed: true, email: 'ana.cruz@facility.org' }, now);
  assert.equal(confirmed.email, 'ana.cruz@facility.org'); // main contact fields follow
  assert.ok(!confirmed.title.includes('confirm on call'));
  assert.equal(isMainConfirmed(confirmed), true);
  const again = applyPeopleToContact(confirmed, { people: [npi('Ana Cruz', '1', '2025-05-01')] }, now);
  assert.equal(again.people?.length, 2);
  assert.equal(again.people![0].confirmed, true);

  // Someone found on LinkedIn by hand matches by name
  const linked = savePeople(again, [{ name: 'ben lee', title: 'RN Case Manager', email: '', phone: '', source: 'LinkedIn', profileUrl: 'https://linkedin.com/in/benlee' }], now);
  assert.equal(linked.people?.length, 2);
  assert.equal(linked.people![1].profileUrl, 'https://linkedin.com/in/benlee');

  const csv = buildGhlCsv([{ lead: leads[2], contact: linked, calls: [] }]).csv;
  assert.ok(csv.includes('verified case manager'));
  assert.ok(csv.includes('Ben Lee, LCSW · Clinical Social Worker · (562) 555-0100 · NPI Registry, not confirmed'));

  const benMain = setMainPerson(linked, linked.people![1].id, now);
  assert.equal(benMain.caseManagerName, 'Ben Lee, LCSW');
  assert.match(benMain.title, /confirm on call/);
  const removed = removePerson(benMain, linked.people![1].id, now);
  assert.equal(removed.caseManagerName, '');
  assert.equal(removed.people?.length, 1);

  const links = facilitySearchLinks({ ...leads[2], name: 'Kaiser Permanente Downey Medical Center' });
  assert.ok(links[0].url.startsWith('https://www.linkedin.com/search/results/people/?keywords=case%20manager%20Kaiser'));
});

test('Hunter domain search saves relevant named staff and finds the facility inbox', () => {
  const now = new Date('2026-12-24T10:00:00Z');
  const e = (email: string, name: string, position: string, type: string, confidence = 90) =>
    ({ email, name, position, type, confidence, status: 'valid', source: '' });
  const result = {
    kind: 'domain' as const,
    domain: 'facility.org',
    emails: [
      e('info@facility.org', '', '', 'generic'),
      e('jane.doe@facility.org', 'Jane Doe', 'Discharge Planner', 'personal'),
      e('cfo@facility.org', 'Rich Money', 'Chief Financial Officer', 'personal'),
      e('guess@facility.org', 'Low Conf', 'Case Manager', 'personal', 40),
    ],
  };
  const next = applyHunterToContact({ ...contacts[2], email: '', people: [] }, result, now);
  assert.deepEqual(next.people?.map((p) => `${p.name}|${p.email}|${p.source}`), ['Jane Doe|jane.doe@facility.org|Hunter.io']);
  assert.equal(next.email, ''); // a domain search never sets the case manager's email
  assert.equal(hunterFacilityEmail(result), 'info@facility.org');
});

test('sent tracking: only new contacts and new findings count as unsent', () => {
  const now = new Date('2026-12-24T10:00:00Z');
  const lead = { ...leads[2], email: '' };
  const contact = { ...contacts[2], caseManagerName: '', email: '', people: [] };
  assert.equal(sentState(lead, contact), 'new');

  const sent = markSent(lead, contact, '2026-12-24 10:00', now);
  assert.equal(sentState(lead, sent), 'sent');
  assert.deepEqual(changesSinceSent(lead, sent), []);
  // Notes or status changes are not new information for the client
  assert.equal(sentState(lead, { ...sent, notes: 'called', status: 'Contacted' }), 'sent');

  const withEmail = { ...lead, email: 'info@facility.org' };
  assert.equal(sentState(withEmail, sent), 'updated');
  assert.deepEqual(changesSinceSent(withEmail, sent), ['facility email: info@facility.org']);

  const found = savePeople(sent, [{ name: 'Ana Cruz', title: 'Case Manager', email: '', phone: '', source: 'LinkedIn' }], now);
  assert.deepEqual(changesSinceSent(lead, found), ['1 new case manager: Ana Cruz']);
  const resent = markSent(lead, found, '2026-12-25 09:00', now);
  assert.equal(sentState(lead, resent), 'sent');
  const confirmed = updatePerson(resent, resent.people![0].id, { confirmed: true }, now);
  assert.deepEqual(changesSinceSent(lead, confirmed), ['confirmed: Ana Cruz']);

  const batches = sentBatches([sent, resent, { ...contacts[0] }]);
  assert.deepEqual(batches.map((b) => `${b.batch}:${b.count}`), ['2026-12-24 10:00:1', '2026-12-25 09:00:1']);

  const csv = buildGhlCsv([{ lead: withEmail, contact: sent, calls: [] }], { batch: '2026-12-25 09:00' }).csv;
  assert.ok(csv.includes('updated info, kam batch 2026-12-25 09:00'));
  assert.ok(csv.includes(',Updated,facility email: info@facility.org'));
});

test('each person can be emailed or called directly, with the email source kept', () => {
  const lead = { ...leads[2], name: 'Valley General' };
  const link = mailtoLink({ name: 'Ana Cruz, LCSW', email: 'ana.cruz@vg.org' }, lead);
  assert.ok(link.startsWith('mailto:ana.cruz@vg.org?subject='));
  assert.ok(decodeURIComponent(link).includes('Hi Ana,'));
  assert.ok(decodeURIComponent(mailtoLink({ name: '', email: 'info@vg.org' }, lead)).includes('Hello,'));
  assert.equal(telLink('(562) 657-8590'), 'tel:+15626578590');
  assert.equal(telLink('+1-562-657-9000 ext 12'), 'tel:+15626579000');
  assert.equal(telLink('555'), '');
  assert.equal(sourceLabel('https://www.vg.org/staff/case-management'), 'vg.org');

  const now = new Date('2026-12-24T10:00:00Z');
  const withSource = savePeople({ ...contacts[2], people: [] }, [
    { name: 'Ana Cruz', title: '', email: 'ana.cruz@vg.org', emailSource: 'https://vg.org/staff', phone: '', source: 'Facility website' },
  ], now);
  assert.equal(withSource.people![0].emailSource, 'https://vg.org/staff');

  // A hand-typed main case manager still appears as an individual
  const typed = { ...contacts[0], people: [] };
  assert.equal(contactPeople(typed)[0].name, contacts[0].caseManagerName);

  // The same NPI person at two facilities is flagged
  const p = { name: 'Ben Lee', title: '', email: '', phone: '', source: 'NPI Registry' as const, npi: '42' };
  const a = savePeople({ ...contacts[1], caseManagerName: '', people: [] }, [p], now);
  const b = savePeople({ ...contacts[2], caseManagerName: '', people: [] }, [p], now);
  assert.deepEqual(facilitiesByPerson([a, b]).get('npi:42'), [contacts[1].leadId, contacts[2].leadId]);
});
