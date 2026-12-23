export type ScreenId = 'find-leads' | 'contacts' | 'call' | 'call-log';

export type FacilityCategory =
  | 'SNF'
  | 'Hospital'
  | 'Rehabilitation center'
  | 'Jail / correctional facility';

export type ContactStatus =
  | 'New'
  | 'Contacted'
  | 'Follow-up'
  | 'Referral source'
  | 'Not a fit';

export interface Coordinates {
  lat: number;
  lng: number;
}

export interface Lead {
  id: string;
  name: string;
  category: FacilityCategory;
  address: string;
  phone: string;
  email?: string;
  /** Page where the facility email was found. */
  emailSource?: string;
  website?: string;
  lat: number;
  lng: number;
  distanceMiles: number;
  osmType?: string;
  osmId?: number;
  isManual?: boolean;
  isSeeded?: boolean;
}

export type PersonSource =
  | 'NPI Registry'
  | 'Hunter.io'
  | 'LinkedIn'
  | 'Facility website'
  | 'Phone call'
  | 'Other';

/** A case manager, social worker or discharge planner saved for a facility. */
export interface SavedPerson {
  id: string;
  name: string;
  title: string;
  email: string;
  /** Page where the email was found (facility site, Hunter.io source, profile). */
  emailSource?: string;
  phone: string;
  source: PersonSource;
  /** LinkedIn profile or other page that shows the person works there. */
  profileUrl?: string;
  npi?: string;
  /** NPI record date (YYYY-MM-DD). */
  lastUpdated?: string;
  /** Confirmed by a call, email reply or profile showing the current job. */
  confirmed: boolean;
  confirmedAt?: string;
  addedAt: string;
}

/** What a contact looked like when it was last exported for the client. */
export interface SentRecord {
  at: string;
  /** Names the export, e.g. "2026-12-24 15:10". */
  batch: string;
  snapshot: {
    name: string;
    email: string;
    facilityEmail: string;
    phone: string;
    confirmed: boolean;
  };
  peopleIds: string[];
  confirmedIds?: string[];
}

export interface Contact {
  leadId: string;
  caseManagerName: string;
  title: string;
  directPhone: string;
  email: string;
  status: ContactStatus;
  notes: string;
  updatedAt?: string;
  /** When the facility website was last checked for emails and phone lines. */
  webLookupAt?: string;
  /** When the NPI Registry was last searched for people at this address. */
  peopleLookupAt?: string;
  /** When Hunter.io was last asked for an email. */
  hunterLookupAt?: string;
  /** Everyone saved for this facility; the main one mirrors caseManagerName. */
  people?: SavedPerson[];
  /** Set when the contact is exported for the client; see utils/sent.ts. */
  sent?: SentRecord;
}

export interface CallSummary {
  threeSentenceSummary: string;
  keyPoints: string[];
  caseManagerName: string;
  caseManagerTitle: string;
  isPotentialReferralSource: 'Yes' | 'No' | 'Unclear';
  referralReason: string;
  nextAction: string;
  followUpDate: string;
}

export type CallTranscriptionStatus =
  | 'recorded'
  | 'queued'
  | 'processing'
  | 'rate-limited'
  | 'completed'
  | 'error';

export interface CallRecord {
  id: string;
  contactId: string; // matches Lead.id / Contact.leadId
  facilityName: string;
  dateTime: string;
  durationSec: number;
  audioUrl: string; // blob URL (ephemeral) or base64 data URL (persisted for small audio)
  audioMimeType: string;
  transcript: string;
  summary: CallSummary | null;
  nextAction: string;
  followUpDate: string;
  status: CallTranscriptionStatus;
  errorMessage?: string;
  retryCount?: number;
}

export interface SolveraLocation {
  address: string;
  lat: number;
  lng: number;
  verifiedByNominatim: boolean;
  verifiedAt?: string;
}
