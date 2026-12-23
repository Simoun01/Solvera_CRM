import type { CallRecord, Contact, Lead } from '../types';
import { describePerson, isMainConfirmed, otherPeople } from './people';
import { changesSinceSent, sentState } from './sent';

/** Added to every exported contact, so GHL can gather them in a Smart List. */
export const GHL_UPLOAD_TAG = 'Uploaded by KAM Team';

export interface GhlExportRow {
  lead: Lead;
  contact: Contact;
  calls: CallRecord[];
}

export interface GhlCsvResult {
  csv: string;
  exportedCount: number;
  /** Lead ids of the rows that made it into the file. */
  exportedIds: string[];
  /** Rows without a name, email, or valid phone, which GHL would reject. */
  skippedCount: number;
}

// The first 14 are standard contact details; the rest map to GHL custom fields.
export const GHL_HEADERS = [
  'First Name',
  'Last Name',
  'Email',
  'Phone',
  'Business Name',
  'Website',
  'Street Address',
  'City',
  'State',
  'Postal Code',
  'Country',
  'Tags',
  'Source',
  'Notes',
  'Job Title',
  'Credentials',
  'Facility Category',
  'Outreach Status',
  'Last Call Date',
  'Next Action',
  'Follow-up Date',
  'Facility Email',
  'Case Manager Confirmed',
  'Other Case Managers',
  'Upload Batch',
  'New Or Updated',
  'What Is New',
] as const;

/** Converts a US number (or an explicit +international one) to E.164. */
export function toE164(raw: string): string {
  // OSM can list several numbers separated by semicolons; also drop extensions.
  const first = raw.split(/[;,/]|\s*(?:ext\.?|x|#)\s*\d+/i)[0].trim();
  const digits = first.replace(/\D/g, '');
  if (first.startsWith('+') && !digits.startsWith('1')) {
    return digits.length >= 8 && digits.length <= 15 ? `+${digits}` : '';
  }
  if (digits.length === 10) return `+1${digits}`;
  if (digits.length === 11 && digits.startsWith('1')) return `+${digits}`;
  return '';
}

export function splitName(raw: string): {
  firstName: string;
  lastName: string;
  credentials: string;
} {
  const [name, ...credentials] = raw.split(',').map((s) => s.trim());
  const words = name.split(/\s+/).filter(Boolean);
  return {
    firstName: words[0] ?? '',
    lastName: words.slice(1).join(' '),
    credentials: credentials.filter(Boolean).join(', '),
  };
}

export function splitAddress(raw: string): {
  street: string;
  city: string;
  state: string;
  postalCode: string;
} {
  let rest = raw.trim().replace(/,\s*(?:USA|US|United States)$/i, '');
  let postalCode = '';
  let state = '';

  const zip = rest.match(/(?:^|[\s,]+)(\d{5}(?:-\d{4})?)$/);
  if (zip && zip.index) {
    postalCode = zip[1];
    rest = rest.slice(0, zip.index);
  }
  const st = rest.match(/[\s,]+([A-Z]{2}|California)$/);
  // A bare "123 Main NE" is a street direction, so require a comma or ZIP.
  if (st && (postalCode || st[0].includes(','))) {
    state = st[1] === 'California' ? 'CA' : st[1];
    rest = rest.slice(0, st.index);
  }
  const parts = rest.split(',').map((s) => s.trim()).filter(Boolean);
  const city = parts.length > 1 ? parts.pop()! : '';
  return { street: parts.join(', '), city, state, postalCode };
}

function csvCell(value: string, isPhone = false): string {
  // Stop spreadsheet apps from running text as a formula (OSM data is public).
  const safe = !isPhone && /^\s*[=@]|^\s*[+-]\S/.test(value)
    ? `'${value}`
    : value;
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

export function buildGhlCsv(rows: GhlExportRow[], options: { batch?: string } = {}): GhlCsvResult {
  const lines: string[] = [GHL_HEADERS.join(',')];
  let skippedCount = 0;
  const exportedIds: string[] = [];

  for (const { lead, contact, calls } of rows) {
    const { firstName, lastName, credentials } = splitName(contact.caseManagerName);
    const email = contact.email.trim() || lead.email?.trim() || '';
    const phone = toE164(contact.directPhone) || toE164(lead.phone);
    if (!firstName && !email && !phone) {
      skippedCount += 1;
      continue;
    }

    const address = splitAddress(lead.address);
    const latestCall = [...calls].sort((a, b) =>
      b.dateTime.localeCompare(a.dateTime),
    )[0];
    const followUp = latestCall?.followUpDate ?? '';

    // GHL's phone field cannot hold an extension, so keep the original in notes.
    const typedPhone = contact.directPhone.trim();
    const typedDigits = typedPhone.replace(/\D/g, '');
    const phoneNote =
      typedPhone && `+${typedDigits}` !== phone && `+1${typedDigits}` !== phone
        ? `Direct phone as entered: ${typedPhone}`
        : '';

    const state = sentState(lead, contact);
    const values: Record<(typeof GHL_HEADERS)[number], string> = {
      'First Name': firstName,
      'Last Name': lastName,
      Email: email,
      Phone: phone,
      'Business Name': lead.name,
      Website: lead.website ?? '',
      'Street Address': address.street,
      City: address.city,
      State: address.state,
      'Postal Code': address.postalCode,
      Country: 'US',
      Tags: [
        GHL_UPLOAD_TAG,
        ...['solvera lead', lead.category, contact.status].map((t) => t.toLowerCase()),
        ...(firstName ? [isMainConfirmed(contact) ? 'verified case manager' : 'case manager to confirm'] : []),
        state === 'new' ? 'new contact' : state === 'updated' ? 'updated info' : '',
        options.batch ? `kam batch ${options.batch}` : '',
      ]
        .filter(Boolean)
        .join(', '),
      Source: 'Solvera Lead Console',
      Notes: [contact.notes.trim(), phoneNote].filter(Boolean).join('\n\n'),
      'Job Title': contact.title,
      Credentials: credentials,
      'Facility Category': lead.category,
      'Outreach Status': contact.status,
      'Last Call Date': latestCall?.dateTime.slice(0, 10) ?? '',
      'Next Action': latestCall?.nextAction ?? '',
      'Follow-up Date': /^\d{4}-\d{2}-\d{2}$/.test(followUp) ? followUp : '',
      'Facility Email': lead.email?.trim() ?? '',
      'Case Manager Confirmed': firstName ? (isMainConfirmed(contact) ? 'Yes' : 'No') : '',
      'Other Case Managers': otherPeople(contact).map(describePerson).join(' | '),
      'Upload Batch': options.batch ?? '',
      'New Or Updated': state === 'new' ? 'New' : state === 'updated' ? 'Updated' : 'Sent before',
      'What Is New': state === 'updated' ? changesSinceSent(lead, contact).join('; ') : '',
    };
    exportedIds.push(lead.id);
    lines.push(GHL_HEADERS.map((h) => csvCell(values[h], h === 'Phone')).join(','));
  }

  return {
    csv: lines.join('\r\n') + '\r\n',
    exportedCount: lines.length - 1,
    exportedIds,
    skippedCount,
  };
}

export function downloadCsv(csv: string, filename: string): void {
  // The BOM makes Excel read accents and dashes as UTF-8.
  const url = URL.createObjectURL(
    new Blob(['\uFEFF', csv], { type: 'text/csv;charset=utf-8' }),
  );
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
