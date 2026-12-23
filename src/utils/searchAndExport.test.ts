import test from 'node:test';
import assert from 'node:assert/strict';
import type { CallRecord, Contact, Lead } from '../types';
import { buildSearchDocument, groupCallsByLead, matchesSearch } from './search';
import { buildGhlCsv, GHL_HEADERS, GHL_UPLOAD_TAG, splitAddress, splitName, toE164 } from './ghlExport';
import { addLeadsToContactsState, removeSampleRecords } from './storage';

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
  assert.ok(result.csv.includes(`"${GHL_UPLOAD_TAG}, solvera lead, snf, referral source"`));
});

test('adding many leads keeps their order and skips ones already saved', () => {
  const result = addLeadsToContactsState([leads[1]], [contacts[1]], leads);
  assert.deepEqual(result.addedIds, ['a', 'c']);
  assert.deepEqual(result.contacts.map((c) => c.leadId), ['a', 'c', 'b']);
  assert.deepEqual(result.leads.map((l) => l.id), ['a', 'c', 'b']);
  assert.equal(result.contacts[2], contacts[1]); // existing contact untouched
});
