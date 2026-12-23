import type { CallRecord, Contact, Coordinates, Lead } from '../types';
import { haversineDistanceMiles, SOLVERA_FALLBACK_COORDS } from '../utils/geo';

function withDistance(
  item: Omit<Lead, 'distanceMiles'>,
  origin: Coordinates = SOLVERA_FALLBACK_COORDS,
): Lead {
  return {
    ...item,
    distanceMiles: haversineDistanceMiles(origin, { lat: item.lat, lng: item.lng }),
  };
}

export function getSeededLeads(
  origin: Coordinates = SOLVERA_FALLBACK_COORDS,
): Lead[] {
  return [
    withDistance(
      {
        id: 'seed-bellflower-behavioral',
        name: 'Bellflower Post-Acute & Senior Care',
        category: 'SNF',
        address: '10025 Alondra Blvd, Bellflower, CA 90706',
        phone: '(562) 555-0142',
        lat: 33.8891,
        lng: -118.1208,
        isSeeded: true,
      },
      origin,
    ),
    withDistance(
      {
        id: 'seed-kaiser-downey',
        name: 'Downey Medical Center — Senior Care Unit',
        category: 'Hospital',
        address: '9333 Imperial Hwy, Downey, CA 90242',
        phone: '(562) 555-0188',
        lat: 33.9182,
        lng: -118.1338,
        isSeeded: true,
      },
      origin,
    ),
    withDistance(
      {
        id: 'seed-lakewood-regional',
        name: 'Lakewood Regional Medical Center',
        category: 'Hospital',
        address: '3700 E South St, Lakewood, CA 90712',
        phone: '(562) 555-0164',
        lat: 33.8601,
        lng: -118.1492,
        isSeeded: true,
      },
      origin,
    ),
    withDistance(
      {
        id: 'seed-cerritos-rehab',
        name: 'Cerritos Senior Rehabilitation Center',
        category: 'Rehabilitation center',
        address: '10802 E 183rd St, Cerritos, CA 90703',
        phone: '(562) 555-0119',
        lat: 33.8654,
        lng: -118.1031,
        isSeeded: true,
      },
      origin,
    ),
  ].sort((a, b) => a.distanceMiles - b.distanceMiles);
}

export const SEEDED_CONTACTS: Contact[] = [
  {
    leadId: 'seed-bellflower-behavioral',
    caseManagerName: 'Elena Morales, MSW',
    title: 'Director of Social Services',
    directPhone: '(562) 555-0145',
    email: 'emorales@bellflowerpostacute.example.org',
    status: 'Referral source',
    notes:
      'Handles Medi-Cal and senior step-down discharges; prefers morning fax + phone confirmation for open recuperative beds.',
    updatedAt: '2026-12-15T10:30:00.000Z',
  },
  {
    leadId: 'seed-kaiser-downey',
    caseManagerName: 'Marcus Chen, RN, CCM',
    title: 'Lead Discharge Planner',
    directPhone: '(562) 555-0191',
    email: 'mchen@downeymedical.example.org',
    status: 'Follow-up',
    notes:
      'Requested Solvera recuperative care eligibility criteria for unhoused or unstably housed seniors 60+.',
    updatedAt: '2026-12-16T14:15:00.000Z',
  },
  {
    leadId: 'seed-lakewood-regional',
    caseManagerName: 'Patricia Alvarez',
    title: 'Case Management Supervisor',
    directPhone: '(562) 555-0169',
    email: 'palvarez@lakewoodregional.example.org',
    status: 'Contacted',
    notes: 'Left initial brochure packet at main case management desk; call back Thursday.',
    updatedAt: '2026-12-14T16:40:00.000Z',
  },
  {
    leadId: 'seed-cerritos-rehab',
    caseManagerName: '',
    title: 'Admissions & Discharge Coordinator',
    directPhone: '',
    email: '',
    status: 'New',
    notes: 'Newly added facility near Bellflower corridor; confirm direct discharge desk extension.',
    updatedAt: '2026-12-17T09:00:00.000Z',
  },
];

export const SEEDED_CALLS: CallRecord[] = [
  {
    id: 'call-seed-1',
    contactId: 'seed-kaiser-downey',
    facilityName: 'Downey Medical Center — Senior Care Unit',
    dateTime: '2026-12-16T14:12:00.000Z',
    durationSec: 184,
    audioUrl: '',
    audioMimeType: '',
    transcript:
      '[00:00] Agent: Good afternoon, this is Jordan calling from Solvera Recuperative Care in Bellflower. Before we continue, please note this call may be recorded for quality and care coordination. Is it alright if we proceed?\n' +
      '[00:09] Contact: Yes, that is fine. This is Marcus Chen, Lead Discharge Planner.\n' +
      '[00:14] Agent: Thank you, Marcus. We operate a senior-focused recuperative care facility at 9275 Van Ruiten St right here in Bellflower, and we have immediate openings for medically stable seniors discharging without safe housing.\n' +
      '[00:29] Contact: We actually see three to four senior patients each week who need post-acute wound monitoring and medication support before returning to assisted living. Can you take patients who need walker assistance and daily vitals?\n' +
      '[00:44] Agent: Yes, provided they are medically stable and independent with transfers or minimal cueing. Can I send our intake checklist and schedule a brief bed-coordination intro next Tuesday?\n' +
      '[00:56] Contact: Please email the eligibility sheet to me and follow up on December 22 at 10 AM.',
    summary: {
      threeSentenceSummary:
        'Solvera outreach spoke with Marcus Chen, Lead Discharge Planner at Downey Medical Center Senior Care Unit, regarding senior recuperative care bed availability in Bellflower. Marcus confirmed the hospital discharges three to four seniors weekly who require safe recovery housing, walker support, and daily vitals monitoring. Both parties agreed to share Solvera eligibility criteria and hold a follow-up coordination call on December 22.',
      keyPoints: [
        'Facility discharges 3–4 senior patients per week needing post-acute recuperative housing.',
        'Key clinical needs include wound monitoring, medication support, walker assistance, and daily vitals.',
        'Solvera eligibility criteria and intake checklist requested via email.',
      ],
      caseManagerName: 'Marcus Chen, RN, CCM',
      caseManagerTitle: 'Lead Discharge Planner',
      isPotentialReferralSource: 'Yes',
      referralReason:
        'Consistent weekly volume of medically stable seniors needing post-discharge recovery support.',
      nextAction: 'Email Solvera senior intake checklist and call for bed-coordination review',
      followUpDate: '2026-12-22',
    },
    nextAction: 'Email Solvera senior intake checklist and call for bed-coordination review',
    followUpDate: '2026-12-22',
    status: 'completed',
  },
];

export function getFallbackDirectoryLeads(origin: Coordinates): Lead[] {
  const raw: Array<Omit<Lead, 'distanceMiles'>> = [
    ...getSeededLeads(origin).map(({ distanceMiles: _d, ...rest }) => rest),
    {
      id: 'dir-piho-downey',
      name: 'PIH Health Downey Hospital',
      category: 'Hospital',
      address: '11500 Brookshire Ave, Downey, CA 90241',
      phone: '(562) 904-5000',
      lat: 33.9371,
      lng: -118.1333,
      isSeeded: true,
    },
    {
      id: 'dir-bellflower-convalescent',
      name: 'Bellflower Convalescent Hospital',
      category: 'SNF',
      address: '9710 Artesia Blvd, Bellflower, CA 90706',
      phone: '(562) 866-9091',
      lat: 33.8732,
      lng: -118.1268,
      isSeeded: true,
    },
    {
      id: 'dir-paramount-snf',
      name: 'Paramount Convalescent Hospital',
      category: 'SNF',
      address: '8558 Rosecrans Ave, Paramount, CA 90723',
      phone: '(562) 634-6877',
      lat: 33.9031,
      lng: -118.1516,
      isSeeded: true,
    },
    {
      id: 'dir-rancho-los-amigos',
      name: 'Rancho Los Amigos National Rehabilitation Center',
      category: 'Rehabilitation center',
      address: '7601 Imperial Hwy, Downey, CA 90242',
      phone: '(562) 385-7111',
      lat: 33.9277,
      lng: -118.1573,
      isSeeded: true,
    },
    {
      id: 'dir-norwalk-correctional',
      name: 'Century Regional Detention Facility (Medical Re-entry)',
      category: 'Jail / correctional facility',
      address: '11705 Alameda St, Lynwood, CA 90262',
      phone: '(323) 568-4500',
      lat: 33.9255,
      lng: -118.2212,
      isSeeded: true,
    },
  ];
  return raw
    .map((item) => withDistance(item, origin))
    .sort((a, b) => a.distanceMiles - b.distanceMiles);
}
