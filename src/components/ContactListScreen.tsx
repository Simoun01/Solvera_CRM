import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  Download,
  Globe,
  RefreshCw,
  Mail,
  Sparkles,
  Square,
  UserSearch,
  SlidersHorizontal,
  X,
  PhoneCall,
  Plus,
  Search,
  Trash2,
} from 'lucide-react';
import type {
  CallRecord,
  Contact,
  ContactStatus,
  FacilityCategory,
  Lead,
} from '../types';
import { ALL_FACILITY_CATEGORIES } from '../utils/geo';
import { buildGhlCsv, downloadCsv } from '../utils/ghlExport';
import { buildSearchDocument, groupCallsByLead, matchesSearch } from '../utils/search';
import {
  applyLookupToContact,
  bestEmail,
  lookupWebsite,
  type WebsiteLookupResult,
} from '../utils/websiteLookup';
import {
  applyPeopleToContact,
  findPeople,
  isStale,
  personLabel,
  type PeopleLookupResult,
} from '../utils/npiPeople';
import {
  applyHunterToContact,
  getHunterStatus,
  MIN_CONFIDENCE,
  runHunter,
  type HunterResult,
  type HunterStatus,
} from '../utils/hunter';

interface ContactListScreenProps {
  leads: Lead[];
  contacts: Contact[];
  calls: CallRecord[];
  expandedLeadId: string | null;
  onSetExpandedLeadId: (leadId: string | null) => void;
  onUpdateContact: (contact: Contact) => void;
  onPatchContact: (leadId: string, update: (contact: Contact) => Contact) => void;
  onUpdateLead: (lead: Lead) => void;
  onAddManualContact: (lead: Omit<Lead, 'id' | 'distanceMiles'>, contact: Partial<Contact>) => void;
  onDeleteContact: (leadId: string) => void;
  onRemoveContacts: (leadIds: string[]) => void;
  onRestoreContacts: (removed: { leads: Lead[]; contacts: Contact[] }) => void;
  onCallFacility: (leadId: string) => void;
}

const STATUS_OPTIONS: ContactStatus[] = [
  'New',
  'Contacted',
  'Follow-up',
  'Referral source',
  'Not a fit',
];

const STATUS_TEXT_STYLE: Record<ContactStatus, string> = {
  New: 'text-[#5F6F76] font-medium',
  Contacted: 'text-[#0C2E3E] font-medium',
  'Follow-up': 'text-[#B47D12] font-semibold',
  'Referral source': 'text-[#2D6A4F] font-semibold',
  'Not a fit': 'text-[#7A7A7A] line-through',
};

type Presence = 'any' | 'has' | 'missing';

interface ContactFilters {
  category: 'All' | FacilityCategory;
  caseManager: Presence;
  email: Presence;
  phone: Presence;
  website: Presence;
  maxMiles: number; // 0 = any distance
  sort: 'added' | 'distance' | 'name' | 'updated';
}

const DEFAULT_FILTERS: ContactFilters = {
  category: 'All',
  caseManager: 'any',
  email: 'any',
  phone: 'any',
  website: 'any',
  maxMiles: 0,
  sort: 'added',
};

const DISTANCE_OPTIONS = [0, 3, 5, 10, 15, 25, 35, 50];

function matchesPresence(value: string, wanted: Presence): boolean {
  if (wanted === 'any') return true;
  return wanted === 'has' ? Boolean(value.trim()) : !value.trim();
}

function passesFilters(lead: Lead, contact: Contact, f: ContactFilters): boolean {
  return (
    (f.category === 'All' || lead.category === f.category) &&
    matchesPresence(contact.caseManagerName, f.caseManager) &&
    matchesPresence(contact.email || lead.email || '', f.email) &&
    matchesPresence(contact.directPhone || lead.phone, f.phone) &&
    matchesPresence(lead.website ?? '', f.website) &&
    (f.maxMiles === 0 || lead.distanceMiles <= f.maxMiles)
  );
}

type Row = { contact: Contact; lead: Lead; calls: CallRecord[] };

function sortRows(rows: Row[], sort: ContactFilters['sort']): Row[] {
  if (sort === 'added') return rows;
  const sorted = [...rows];
  if (sort === 'distance') sorted.sort((a, b) => a.lead.distanceMiles - b.lead.distanceMiles);
  if (sort === 'name') sorted.sort((a, b) => a.lead.name.localeCompare(b.lead.name));
  if (sort === 'updated') {
    sorted.sort((a, b) => (b.contact.updatedAt ?? '').localeCompare(a.contact.updatedAt ?? ''));
  }
  return sorted;
}

const FILTER_SELECT =
  'w-full px-2.5 py-1.5 text-xs bg-[#FBF8F1] border border-[#E8DED0] rounded-lg focus:outline-none focus:border-[#0C2E3E]';

export function ContactListScreen({
  leads,
  contacts,
  calls,
  expandedLeadId,
  onSetExpandedLeadId,
  onUpdateContact,
  onPatchContact,
  onUpdateLead,
  onAddManualContact,
  onDeleteContact,
  onRemoveContacts,
  onRestoreContacts,
  onCallFacility,
}: ContactListScreenProps) {
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'All' | ContactStatus>('All');
  const [filters, setFilters] = useState<ContactFilters>(DEFAULT_FILTERS);
  const setFilter = <K extends keyof ContactFilters>(key: K, value: ContactFilters[K]) =>
    setFilters((f) => ({ ...f, [key]: value }));
  const activeFilterCount =
    (Object.keys(DEFAULT_FILTERS) as Array<keyof ContactFilters>).filter(
      (k) => k !== 'sort' && filters[k] !== DEFAULT_FILTERS[k],
    ).length + (statusFilter !== 'All' ? 1 : 0) + (search.trim() ? 1 : 0);
  const clearFilters = () => {
    setFilters(DEFAULT_FILTERS);
    setStatusFilter('All');
    setSearch('');
  };
  const [showAddForm, setShowAddForm] = useState(false);
  const [exportMessage, setExportMessage] = useState('');
  const [resetOpen, setResetOpen] = useState(false);
  const [lastReset, setLastReset] = useState<{ leads: Lead[]; contacts: Contact[] } | null>(
    null,
  );
  const resetPanelRef = useRef<HTMLDivElement | null>(null);
  const resetButtonRef = useRef<HTMLButtonElement | null>(null);
  const [bulkLookup, setBulkLookup] = useState<{
    kind: 'website' | 'people' | 'hunter';
    running: boolean;
    done: number;
    total: number;
    emails: number;
    lines: number;
    people: number;
    hunter: number;
    failed: number;
  } | null>(null);
  const [hunter, setHunter] = useState<HunterStatus>({ configured: false, creditsLeft: null });
  const [rowHunter, setRowHunter] = useState<
    Record<string, { loading: boolean; result?: HunterResult; error?: string }>
  >({});
  useEffect(() => {
    void getHunterStatus().then(setHunter);
  }, []);
  const [hunterRefreshing, setHunterRefreshing] = useState(false);
  const refreshHunterCredits = () => void getHunterStatus().then(setHunter);
  const handleRefreshHunter = async () => {
    setHunterRefreshing(true);
    setHunter(await getHunterStatus());
    setHunterRefreshing(false);
  };
  const [rowPeople, setRowPeople] = useState<
    Record<string, { loading: boolean; result?: PeopleLookupResult; error?: string }>
  >({});
  const stopLookupRef = useRef(false);
  const [rowLookup, setRowLookup] = useState<
    Record<string, { loading: boolean; result?: WebsiteLookupResult; error?: string }>
  >({});
  const [saveFeedbackId, setSaveFeedbackId] = useState<string | null>(null);
  const [newEntry, setNewEntry] = useState({
    facilityName: '',
    category: 'SNF' as FacilityCategory,
    address: '',
    phone: '',
    caseManagerName: '',
    title: 'Case Manager / Discharge Planner',
    directPhone: '',
    email: '',
  });

  const rows = useMemo(() => {
    const leadMap = new Map(leads.map((l) => [l.id, l]));
    const callsByLead = groupCallsByLead(calls);

    const filtered = contacts
      .map((contact) => ({
        contact,
        lead: leadMap.get(contact.leadId),
        calls: callsByLead.get(contact.leadId) ?? [],
      }))
      .filter((item): item is { contact: Contact; lead: Lead; calls: CallRecord[] } =>
        Boolean(item.lead),
      )
      .filter(({ contact, lead, calls: leadCalls }) => {
        if (statusFilter !== 'All' && contact.status !== statusFilter) {
          return false;
        }
        if (!passesFilters(lead, contact, filters)) return false;
        if (!search.trim()) return true;
        return matchesSearch(buildSearchDocument(lead, contact, leadCalls), search);
      });
    return sortRows(filtered, filters.sort);
  }, [leads, contacts, calls, search, statusFilter, filters]);

  // New contacts are checked first; once every shown contact has been checked,
  // the same button re-checks them all (results only fill empty fields).
  const websiteRows = rows.filter((r) => r.lead.website?.trim());
  const uncheckedWebsiteRows = websiteRows.filter((r) => !r.contact.webLookupAt);
  const isWebsiteRecheck = uncheckedWebsiteRows.length === 0 && websiteRows.length > 0;
  const lookupTargets = isWebsiteRecheck ? websiteRows : uncheckedWebsiteRows;

  const runLookup = async (lead: Lead) => {
    const result = await lookupWebsite(lead.website ?? '');
    onPatchContact(lead.id, (c) => applyLookupToContact(c, lead, result));
    return result;
  };

  const addressRows = rows.filter((r) => /^\s*\d+\s+\S+/.test(r.lead.address));
  const uncheckedAddressRows = addressRows.filter((r) => !r.contact.peopleLookupAt);
  const isPeopleRecheck = uncheckedAddressRows.length === 0 && addressRows.length > 0;
  const peopleTargets = isPeopleRecheck ? addressRows : uncheckedAddressRows;

  const runPeople = async (lead: Lead) => {
    const result = await findPeople(lead.address);
    onPatchContact(lead.id, (c) => applyPeopleToContact(c, result));
    return result;
  };

  const runBulk = async (
    kind: 'website' | 'people' | 'hunter',
    targets: Row[],
    task: (row: Row, progress: NonNullable<typeof bulkLookup>) => Promise<void>,
    parallel: number,
  ) => {
    const queue = [...targets];
    if (queue.length === 0) return;
    stopLookupRef.current = false;
    const progress = {
      kind, running: true, done: 0, total: queue.length, emails: 0, lines: 0, people: 0, hunter: 0, failed: 0,
    };
    setBulkLookup({ ...progress });
    const worker = async () => {
      for (let item = queue.shift(); item && !stopLookupRef.current; item = queue.shift()) {
        try {
          await task(item, progress);
        } catch (err) {
          progress.failed += 1;
          // Stop on sign-out or when a paid service runs out
          if (err instanceof Error && /sign in|limit reached|not valid|not set up/i.test(err.message)) {
            stopLookupRef.current = true;
          }
        }
        progress.done += 1;
        setBulkLookup({ ...progress });
      }
    };
    await Promise.all(Array.from({ length: parallel }, worker));
    setBulkLookup({ ...progress, running: false });
  };

  // Three websites at a time keeps it quick without hammering anyone
  const handleBulkLookup = () =>
    runBulk('website', lookupTargets, async (row, progress) => {
      const result = await runLookup(row.lead);
      if (result.error && result.pagesChecked === 0) progress.failed += 1;
      if (bestEmail(result)) progress.emails += 1;
      if (result.contacts.some((c) => c.isCaseManagement && c.phone)) progress.lines += 1;
    }, 3);

  // Two at a time: the NPI Registry is a shared public service
  const handleBulkPeople = () =>
    runBulk('people', peopleTargets, async (row, progress) => {
      const result = await runPeople(row.lead);
      if (result.error && result.people.length === 0) progress.failed += 1;
      if (result.people.length > 0) progress.people += 1;
    }, 2);

  // Hunter only for contacts still missing an email: each lookup costs a credit.
  // New ones first; once all were asked, the button re-checks those still missing one.
  const hunterRows = rows.filter(
    (r) => r.lead.website?.trim() && !(r.contact.email || r.lead.email),
  );
  const uncheckedHunterRows = hunterRows.filter((r) => !r.contact.hunterLookupAt);
  const isHunterRecheck = uncheckedHunterRows.length === 0 && hunterRows.length > 0;
  const hunterTargets = isHunterRecheck ? hunterRows : uncheckedHunterRows;

  const runHunterFor = async (lead: Lead, contact: Contact) => {
    const result = await runHunter(lead, contact);
    onPatchContact(lead.id, (c) => applyHunterToContact(c, result));
    return result;
  };

  const handleBulkHunter = async () => {
    const credits = hunter.creditsLeft !== null ? ` You have ${hunter.creditsLeft} left.` : '';
    const ok = window.confirm(
      `${isHunterRecheck ? 'Ask Hunter.io again' : 'Find more emails with Hunter.io'} for ${hunterTargets.length} contact${hunterTargets.length === 1 ? '' : 's'}? This uses up to ${hunterTargets.length} Hunter credit${hunterTargets.length === 1 ? '' : 's'}.${credits}`,
    );
    if (!ok) return;
    await runBulk('hunter', hunterTargets, async (row, progress) => {
      const result = await runHunterFor(row.lead, row.contact);
      if (result.emails.some((e) => e.confidence >= MIN_CONFIDENCE)) progress.hunter += 1;
    }, 2);
    refreshHunterCredits();
  };

  const handleRowHunter = async (lead: Lead, contact: Contact) => {
    setRowHunter((s) => ({ ...s, [lead.id]: { loading: true } }));
    try {
      const result = await runHunterFor(lead, contact);
      setRowHunter((s) => ({ ...s, [lead.id]: { loading: false, result } }));
    } catch (err) {
      setRowHunter((s) => ({
        ...s,
        [lead.id]: { loading: false, error: err instanceof Error ? err.message : 'Lookup failed.' },
      }));
    }
    refreshHunterCredits();
  };

  const handleRowPeople = async (lead: Lead) => {
    setRowPeople((s) => ({ ...s, [lead.id]: { loading: true } }));
    try {
      const result = await runPeople(lead);
      setRowPeople((s) => ({ ...s, [lead.id]: { loading: false, result } }));
    } catch (err) {
      setRowPeople((s) => ({
        ...s,
        [lead.id]: { loading: false, error: err instanceof Error ? err.message : 'Lookup failed.' },
      }));
    }
  };

  const handleRowLookup = async (lead: Lead) => {
    setRowLookup((s) => ({ ...s, [lead.id]: { loading: true } }));
    try {
      const result = await runLookup(lead);
      setRowLookup((s) => ({ ...s, [lead.id]: { loading: false, result } }));
    } catch (err) {
      setRowLookup((s) => ({
        ...s,
        [lead.id]: {
          loading: false,
          error: err instanceof Error ? err.message : 'Lookup failed.',
        },
      }));
    }
  };

  const handleExportGhl = () => {
    const { csv, exportedCount, skippedCount } = buildGhlCsv(rows);
    const skipped =
      skippedCount > 0
        ? ` ${skippedCount} skipped: add a name, email, or valid phone first.`
        : '';
    if (exportedCount > 0) {
      const now = new Date();
      const date = [now.getFullYear(), now.getMonth() + 1, now.getDate()]
        .map((n) => String(n).padStart(2, '0'))
        .join('-');
      downloadCsv(csv, `solvera-ghl-contacts-${date}.csv`);
    }
    setExportMessage(
      `Exported ${exportedCount} contact${exportedCount === 1 ? '' : 's'} for GHL.${skipped}`,
    );
  };

  const handleCreate = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newEntry.facilityName.trim()) return;
    onAddManualContact(
      {
        name: newEntry.facilityName.trim(),
        category: newEntry.category,
        address: newEntry.address.trim(),
        phone: newEntry.phone.trim(),
        lat: 33.888,
        lng: -118.127,
        isManual: true,
      },
      {
        caseManagerName: newEntry.caseManagerName.trim(),
        title: newEntry.title.trim() || 'Case Manager / Discharge Planner',
        directPhone: newEntry.directPhone.trim() || newEntry.phone.trim(),
        email: newEntry.email.trim(),
        status: 'New',
        notes: '',
      },
    );
    setNewEntry({
      facilityName: '',
      category: 'SNF',
      address: '',
      phone: '',
      caseManagerName: '',
      title: 'Case Manager / Discharge Planner',
      directPhone: '',
      email: '',
    });
    setShowAddForm(false);
  };

  const shownCount = rows.length;
  const canResetShown = shownCount > 0 && shownCount < contacts.length;

  useEffect(() => {
    if (resetOpen) {
      resetPanelRef.current?.querySelector<HTMLButtonElement>('button')?.focus();
    }
  }, [resetOpen]);

  const closeResetPanel = () => {
    setResetOpen(false);
    resetButtonRef.current?.focus();
  };

  const handleResetList = (scope: 'all' | 'shown') => {
    const targets = scope === 'all' ? contacts : rows.map((r) => r.contact);
    const ids = new Set(targets.map((c) => c.leadId));
    if (ids.size === 0) return;
    setLastReset({
      leads: leads.filter((l) => ids.has(l.id)),
      contacts: contacts.filter((c) => ids.has(c.leadId)),
    });
    onRemoveContacts([...ids]);
    setResetOpen(false);
    setExportMessage('');
    setBulkLookup(null);
    setRowLookup({});
    setRowPeople({});
    setRowHunter({});
    resetButtonRef.current?.focus();
  };

  const handleUndoReset = () => {
    if (!lastReset) return;
    onRestoreContacts(lastReset);
    setLastReset(null);
  };

  return (
    <section aria-labelledby="crm-heading" className="space-y-5">
      {/* Toolbar */}
      <div className="bg-[#FFFFFF] border border-[#E8DED0] rounded-xl p-5 space-y-4">
        <div className="flex flex-col gap-4">
          <div>
            <h1 id="crm-heading" className="text-2xl font-semibold text-[#0C2E3E]">
              Contact List &amp; Case Managers
            </h1>
            <p className="text-sm text-[#5F6F76] mt-0.5">
              Expand any row to update discharge planner details, outreach status,
              and notes.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            {bulkLookup?.running ? (
              <button
                type="button"
                onClick={() => {
                  stopLookupRef.current = true;
                }}
                className="solvera-secondary-btn inline-flex items-center gap-2 px-3.5 py-2 text-sm rounded-lg whitespace-nowrap shrink-0"
              >
                <Square className="w-3.5 h-3.5" aria-hidden="true" />
                <span>
                  Stop ({bulkLookup.done}/{bulkLookup.total})
                </span>
              </button>
            ) : (
              <>
              <button
                type="button"
                onClick={() => void handleBulkPeople()}
                disabled={peopleTargets.length === 0}
                title="Searches the federal NPI Registry for social workers and case managers registered at each shown facility's street address. New facilities first; when all are done, it re-checks them. Only empty names are filled in."
                className="solvera-secondary-btn inline-flex items-center gap-2 px-3.5 py-2 text-sm rounded-lg whitespace-nowrap shrink-0 disabled:opacity-50 disabled:cursor-not-allowed"
              >
                <UserSearch className="w-4 h-4" aria-hidden="true" />
                <span>
                  {isPeopleRecheck ? 'Re-check case managers' : 'Find case managers'} (
                  {peopleTargets.length})
                </span>
              </button>
              <button
                type="button"
                onClick={() => void handleBulkLookup()}
                disabled={lookupTargets.length === 0}
                title="Checks each shown facility's own website for published emails and case management or social services phone lines. New facilities first; when all are done, it re-checks them. Only empty fields are filled in. Facilities without a website are skipped."
                className="solvera-secondary-btn inline-flex items-center gap-2 px-3.5 py-2 text-sm rounded-lg whitespace-nowrap shrink-0 disabled:opacity-50 disabled:cursor-not-allowed"
              >
                <Mail className="w-4 h-4" aria-hidden="true" />
                <span>
                  {isWebsiteRecheck ? 'Re-check emails' : 'Find emails'} ({lookupTargets.length})
                </span>
              </button>
              {hunter.configured ? (
                <button
                  type="button"
                  onClick={() => void handleBulkHunter()}
                  disabled={hunterTargets.length === 0}
                  title="Asks Hunter.io for shown contacts that still have no email: the case manager's own address when a name is set, otherwise the facility's known addresses. One Hunter credit per contact. New contacts first; when all were asked, it asks again for those still missing an email."
                  className="solvera-secondary-btn inline-flex items-center gap-2 px-3.5 py-2 text-sm rounded-lg whitespace-nowrap shrink-0 disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  <Sparkles className="w-4 h-4" aria-hidden="true" />
                  <span>
                    {isHunterRecheck ? 'Re-check more emails' : 'Find more emails'} (
                    {hunterTargets.length})
                    {hunter.creditsLeft !== null ? ` · ${hunter.creditsLeft} credits` : ''}
                  </span>
                </button>
              ) : null}
              <button
                type="button"
                onClick={() => void handleRefreshHunter()}
                disabled={hunterRefreshing}
                aria-label="Refresh Hunter.io connection and credits"
                title={
                  hunter.configured
                    ? 'Refresh Hunter.io credits'
                    : 'Hunter.io is not connected. Add HUNTER_API_KEY in Vercel, redeploy, then click to check again.'
                }
                className="solvera-secondary-btn inline-flex items-center justify-center w-9 h-9 rounded-lg shrink-0 disabled:opacity-50"
              >
                <RefreshCw
                  className={`w-4 h-4 ${hunterRefreshing ? 'animate-spin' : ''}`}
                  aria-hidden="true"
                />
              </button>
              </>
            )}
            <button
              type="button"
              onClick={handleExportGhl}
              disabled={rows.length === 0}
              title="Exports the contacts shown below, using the current search and status filter"
              className="solvera-secondary-btn inline-flex items-center gap-2 px-3.5 py-2 text-sm rounded-lg whitespace-nowrap shrink-0 disabled:opacity-50 disabled:cursor-not-allowed"
            >
              <Download className="w-4 h-4" aria-hidden="true" />
              <span>Export CSV for GHL ({rows.length})</span>
            </button>
            <button
              type="button"
              onClick={() => setShowAddForm((v) => !v)}
              className="solvera-primary-btn inline-flex items-center gap-2 px-4 py-2 text-sm rounded-lg whitespace-nowrap shrink-0"
            >
              <Plus className="w-4 h-4" aria-hidden="true" />
              <span>Add Contact</span>
            </button>
            <button
              ref={resetButtonRef}
              type="button"
              onClick={() => setResetOpen((v) => !v)}
              disabled={contacts.length === 0 || Boolean(bulkLookup?.running)}
              aria-expanded={resetOpen}
              aria-controls="reset-list-panel"
              title="Clear contacts from this list. You can undo it right after."
              className="inline-flex items-center gap-2 px-3.5 py-2 text-sm rounded-lg whitespace-nowrap shrink-0 border border-[#E8C4BE] text-[#A4372A] bg-[#FFFFFF] hover:bg-[#FBEDEA] disabled:opacity-50 disabled:cursor-not-allowed"
            >
              <Trash2 className="w-4 h-4" aria-hidden="true" />
              <span>Reset list</span>
            </button>
          </div>
        </div>

        {resetOpen ? (
          <div
            id="reset-list-panel"
            ref={resetPanelRef}
            role="alertdialog"
            aria-labelledby="reset-list-title"
            aria-describedby="reset-list-desc"
            onKeyDown={(e) => {
              if (e.key === 'Escape') closeResetPanel();
            }}
            className="border border-[#E8C4BE] bg-[#FBEDEA] rounded-lg p-4 space-y-3"
          >
            <div>
              <p id="reset-list-title" className="text-sm font-semibold text-[#7A2A20]">
                Reset the contact list?
              </p>
              <p id="reset-list-desc" className="text-sm text-[#5F4B47] mt-0.5">
                {canResetShown
                  ? `Remove all ${contacts.length} contacts, or only the ${shownCount} your search and filters show now.`
                  : `This removes all ${contacts.length} contact${contacts.length === 1 ? '' : 's'}.`}{' '}
                Their notes, emails and case manager details go with them. Calls in the Call
                Log and their recordings are kept. You can undo right after.
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={closeResetPanel}
                className="solvera-secondary-btn px-3.5 py-2 text-sm rounded-lg"
              >
                Cancel
              </button>
              {canResetShown ? (
                <button
                  type="button"
                  onClick={() => handleResetList('shown')}
                  className="px-3.5 py-2 text-sm rounded-lg border border-[#A4372A] text-[#A4372A] bg-[#FFFFFF] hover:bg-[#FBEDEA]"
                >
                  Remove only the {shownCount} shown
                </button>
              ) : null}
              <button
                type="button"
                onClick={() => handleResetList('all')}
                className="px-3.5 py-2 text-sm rounded-lg bg-[#A4372A] text-[#FFFFFF] hover:bg-[#8A2D22]"
              >
                Remove all {contacts.length}
              </button>
            </div>
          </div>
        ) : null}

        {lastReset ? (
          <div
            role="status"
            className="flex flex-wrap items-center gap-3 text-sm text-[#0C2E3E] bg-[#FBF8F1] border border-[#E8DED0] rounded-lg px-3 py-2"
          >
            <span>
              Removed {lastReset.contacts.length} contact
              {lastReset.contacts.length === 1 ? '' : 's'} from the list.
            </span>
            <button
              type="button"
              onClick={handleUndoReset}
              className="font-semibold text-[#0C2E3E] underline underline-offset-2"
            >
              Undo
            </button>
            <button
              type="button"
              onClick={() => setLastReset(null)}
              className="text-[#5F6F76] underline underline-offset-2"
            >
              Dismiss
            </button>
          </div>
        ) : null}

        <p role="status" className={exportMessage ? 'text-sm text-[#2D6A4F]' : 'sr-only'}>
          {exportMessage}
        </p>
        <p
          role="status"
          className={bulkLookup ? 'text-sm text-[#0C2E3E]' : 'sr-only'}
        >
          {bulkLookup?.kind === 'website'
            ? `${bulkLookup.running ? 'Checking websites' : 'Website check finished'}: ${bulkLookup.done} of ${bulkLookup.total} done · ${bulkLookup.emails} email${bulkLookup.emails === 1 ? '' : 's'} added · ${bulkLookup.lines} case management line${bulkLookup.lines === 1 ? '' : 's'} added${bulkLookup.failed ? ` · ${bulkLookup.failed} website${bulkLookup.failed === 1 ? '' : 's'} could not be opened` : ''}. Details are in each contact's notes.`
            : bulkLookup?.kind === 'hunter'
              ? `${bulkLookup.running ? 'Asking Hunter.io' : 'Hunter.io search finished'}: ${bulkLookup.done} of ${bulkLookup.total} done · confident emails for ${bulkLookup.hunter}${bulkLookup.failed ? ` · ${bulkLookup.failed} failed` : ''}. Emails were filled in only where none was set (${MIN_CONFIDENCE}%+ confidence); all results are in the notes.`
              : bulkLookup?.kind === 'people'
              ? `${bulkLookup.running ? 'Searching the NPI Registry' : 'NPI Registry search finished'}: ${bulkLookup.done} of ${bulkLookup.total} done · people found at ${bulkLookup.people} facilit${bulkLookup.people === 1 ? 'y' : 'ies'}${bulkLookup.failed ? ` · ${bulkLookup.failed} failed` : ''}. Names were filled in only where none was set; everyone found is listed in the notes.`
              : ''}
        </p>

        {/* Search & Segmented Status Filter */}
        <div className="pt-4 border-t border-[#E8DED0] flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="relative w-full lg:w-80">
            <Search
              className="w-4 h-4 text-[#5F6F76] absolute left-3 top-1/2 -translate-y-1/2"
              aria-hidden="true"
            />
            <input
              type="search"
              aria-label="Search contacts"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search case manager, facility..."
              className="w-full pl-9 pr-3 py-2 text-sm bg-[#FBF8F1] border border-[#E8DED0] rounded-lg focus:outline-none focus:border-[#0C2E3E]"
            />
          </div>

          <div
            role="group"
            aria-label="Filter contacts by status"
            className="flex flex-wrap items-center gap-1 p-1 bg-[#F4EEE4] rounded-lg"
          >
            {(['All', ...STATUS_OPTIONS] as const).map((st) => {
              const active = statusFilter === st;
              return (
                <button
                  key={st}
                  type="button"
                  onClick={() => setStatusFilter(st)}
                  className={`px-3 py-1.5 text-xs font-medium rounded-md whitespace-nowrap transition-colors ${
                    active
                      ? 'bg-[#FFFFFF] text-[#0C2E3E] shadow-xs'
                      : 'text-[#5F6F76] hover:text-[#0C2E3E]'
                  }`}
                >
                  {st}
                </button>
              );
            })}
          </div>
        </div>

        {/* Detailed filters */}
        <div className="pt-4 border-t border-[#E8DED0] space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#0C2E3E]">
              <SlidersHorizontal className="w-3.5 h-3.5 text-[#C78F22]" aria-hidden="true" />
              Filters
            </span>
            <div className="flex items-center gap-3 text-xs text-[#5F6F76] tabular-nums">
              <span>
                Showing {rows.length} of {contacts.length} contact{contacts.length === 1 ? '' : 's'}
              </span>
              {activeFilterCount > 0 ? (
                <button
                  type="button"
                  onClick={clearFilters}
                  className="inline-flex items-center gap-1 font-medium text-[#8C3B32] hover:underline"
                >
                  <X className="w-3.5 h-3.5" aria-hidden="true" />
                  Clear filters ({activeFilterCount})
                </button>
              ) : null}
            </div>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-3">
            <div>
              <label htmlFor="filter-category" className="block text-xs font-medium text-[#0C2E3E] mb-1">
                Facility type
              </label>
              <select
                id="filter-category"
                value={filters.category}
                onChange={(e) => setFilter('category', e.target.value as ContactFilters['category'])}
                className={FILTER_SELECT}
              >
                <option value="All">All types</option>
                {ALL_FACILITY_CATEGORIES.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </div>
            {(
              [
                ['caseManager', 'Case manager', 'Named', 'Unassigned'],
                ['email', 'Email', 'Has email', 'Missing email'],
                ['phone', 'Phone', 'Has phone', 'Missing phone'],
                ['website', 'Website', 'Has website', 'No website'],
              ] as const
            ).map(([key, label, hasLabel, missingLabel]) => (
              <div key={key}>
                <label htmlFor={`filter-${key}`} className="block text-xs font-medium text-[#0C2E3E] mb-1">
                  {label}
                </label>
                <select
                  id={`filter-${key}`}
                  value={filters[key]}
                  onChange={(e) => setFilter(key, e.target.value as Presence)}
                  className={FILTER_SELECT}
                >
                  <option value="any">Any</option>
                  <option value="has">{hasLabel}</option>
                  <option value="missing">{missingLabel}</option>
                </select>
              </div>
            ))}
            <div>
              <label htmlFor="filter-distance" className="block text-xs font-medium text-[#0C2E3E] mb-1">
                Distance
              </label>
              <select
                id="filter-distance"
                value={filters.maxMiles}
                onChange={(e) => setFilter('maxMiles', Number(e.target.value))}
                className={FILTER_SELECT}
              >
                {DISTANCE_OPTIONS.map((m) => (
                  <option key={m} value={m}>
                    {m === 0 ? 'Any distance' : `Within ${m} mi`}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="filter-sort" className="block text-xs font-medium text-[#0C2E3E] mb-1">
                Sort by
              </label>
              <select
                id="filter-sort"
                value={filters.sort}
                onChange={(e) => setFilter('sort', e.target.value as ContactFilters['sort'])}
                className={FILTER_SELECT}
              >
                <option value="added">Recently added</option>
                <option value="distance">Nearest first</option>
                <option value="name">Facility name A–Z</option>
                <option value="updated">Recently updated</option>
              </select>
            </div>
          </div>
        </div>

        {/* Manual Contact Creation Form */}
        {showAddForm ? (
          <form
            onSubmit={handleCreate}
            className="pt-4 border-t border-[#E8DED0] grid grid-cols-1 md:grid-cols-4 gap-3"
          >
            <div>
              <label
                htmlFor="new-crm-facility"
                className="block text-xs font-medium text-[#0C2E3E] mb-1"
              >
                Facility Name *
              </label>
              <input
                id="new-crm-facility"
                type="text"
                required
                value={newEntry.facilityName}
                onChange={(e) =>
                  setNewEntry((d) => ({ ...d, facilityName: e.target.value }))
                }
                placeholder="Facility name"
                className="w-full px-3 py-2 text-sm bg-[#FBF8F1] border border-[#E8DED0] rounded-lg focus:outline-none focus:border-[#0C2E3E]"
              />
            </div>
            <div>
              <label
                htmlFor="new-crm-cat"
                className="block text-xs font-medium text-[#0C2E3E] mb-1"
              >
                Category
              </label>
              <select
                id="new-crm-cat"
                value={newEntry.category}
                onChange={(e) =>
                  setNewEntry((d) => ({
                    ...d,
                    category: e.target.value as FacilityCategory,
                  }))
                }
                className="w-full px-3 py-2 text-sm bg-[#FBF8F1] border border-[#E8DED0] rounded-lg focus:outline-none focus:border-[#0C2E3E]"
              >
                {ALL_FACILITY_CATEGORIES.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label
                htmlFor="new-crm-cm"
                className="block text-xs font-medium text-[#0C2E3E] mb-1"
              >
                Case Manager Name
              </label>
              <input
                id="new-crm-cm"
                type="text"
                value={newEntry.caseManagerName}
                onChange={(e) =>
                  setNewEntry((d) => ({ ...d, caseManagerName: e.target.value }))
                }
                placeholder="e.g. Maria Lopez, RN"
                className="w-full px-3 py-2 text-sm bg-[#FBF8F1] border border-[#E8DED0] rounded-lg focus:outline-none focus:border-[#0C2E3E]"
              />
            </div>
            <div>
              <label
                htmlFor="new-crm-phone"
                className="block text-xs font-medium text-[#0C2E3E] mb-1"
              >
                Direct Phone
              </label>
              <input
                id="new-crm-phone"
                type="tel"
                value={newEntry.directPhone}
                onChange={(e) =>
                  setNewEntry((d) => ({ ...d, directPhone: e.target.value }))
                }
                placeholder="(562) 555-0100"
                className="w-full px-3 py-2 text-sm bg-[#FBF8F1] border border-[#E8DED0] rounded-lg focus:outline-none focus:border-[#0C2E3E]"
              />
            </div>
            <div className="md:col-span-2">
              <label
                htmlFor="new-crm-address"
                className="block text-xs font-medium text-[#0C2E3E] mb-1"
              >
                Facility Address
              </label>
              <input
                id="new-crm-address"
                type="text"
                value={newEntry.address}
                onChange={(e) =>
                  setNewEntry((d) => ({ ...d, address: e.target.value }))
                }
                placeholder="Street, City, CA ZIP"
                className="w-full px-3 py-2 text-sm bg-[#FBF8F1] border border-[#E8DED0] rounded-lg focus:outline-none focus:border-[#0C2E3E]"
              />
            </div>
            <div>
              <label
                htmlFor="new-crm-email"
                className="block text-xs font-medium text-[#0C2E3E] mb-1"
              >
                Email
              </label>
              <input
                id="new-crm-email"
                type="email"
                value={newEntry.email}
                onChange={(e) =>
                  setNewEntry((d) => ({ ...d, email: e.target.value }))
                }
                placeholder="planner@facility.org"
                className="w-full px-3 py-2 text-sm bg-[#FBF8F1] border border-[#E8DED0] rounded-lg focus:outline-none focus:border-[#0C2E3E]"
              />
            </div>
            <div className="flex items-end gap-2">
              <button
                type="submit"
                className="solvera-primary-btn px-4 py-2 text-sm rounded-lg"
              >
                Create Contact
              </button>
              <button
                type="button"
                onClick={() => setShowAddForm(false)}
                className="solvera-secondary-btn px-3 py-2 text-sm rounded-lg"
              >
                Cancel
              </button>
            </div>
          </form>
        ) : null}
      </div>

      {/* Contacts Table */}
      <div className="bg-[#FFFFFF] border border-[#E8DED0] rounded-xl overflow-hidden">
        {rows.length === 0 ? (
          <div className="p-10 text-center space-y-2">
            <p className="text-base font-medium text-[#0C2E3E]">
              {contacts.length === 0 ? 'No contacts yet' : 'No contacts match this view'}
            </p>
            <p className="text-sm text-[#5F6F76]">
              {contacts.length === 0
                ? 'Add facilities from the Find Leads map or create a contact manually.'
                : 'Try a different search or status filter.'}
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-[#E8DED0] bg-[#F4EEE4]/60 text-xs font-semibold text-[#5F6F76]">
                  <th className="py-3 px-4 w-10">
                    <span className="sr-only">Expand</span>
                  </th>
                  <th className="py-3 px-4">Facility</th>
                  <th className="py-3 px-4">Case Manager / Title</th>
                  <th className="py-3 px-4">Phone / Email</th>
                  <th className="py-3 px-4">Status</th>
                  <th className="py-3 px-4 text-right">Distance</th>
                  <th className="py-3 px-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E8DED0] text-sm">
                {rows.map(({ contact, lead, calls: leadCalls }) => {
                  const callCount = leadCalls.length;
                  const isExpanded = expandedLeadId === lead.id;
                  return (
                    <Fragment key={lead.id}>
                      <tr className="hover:bg-[#FBF8F1] transition-colors">
                        <td className="py-3.5 px-4 align-top">
                          <button
                            type="button"
                            aria-expanded={isExpanded}
                            aria-label={`${isExpanded ? 'Collapse' : 'Expand'} ${lead.name}`}
                            onClick={() =>
                              onSetExpandedLeadId(isExpanded ? null : lead.id)
                            }
                            className="p-1 rounded hover:bg-[#E8DED0]/60 text-[#0C2E3E]"
                          >
                            {isExpanded ? (
                              <ChevronDown className="w-4 h-4" />
                            ) : (
                              <ChevronRight className="w-4 h-4" />
                            )}
                          </button>
                        </td>

                        <td className="py-3.5 px-4 align-top">
                          <button
                            type="button"
                            onClick={() =>
                              onSetExpandedLeadId(isExpanded ? null : lead.id)
                            }
                            className="text-left font-medium text-[#0C2E3E] hover:text-[#B47D12]"
                          >
                            {lead.name}
                          </button>
                          <div className="text-xs text-[#5F6F76] mt-0.5">
                            {lead.category}
                            {callCount > 0 ? ` · ${callCount} call${callCount > 1 ? 's' : ''}` : ''}
                          </div>
                        </td>

                        <td className="py-3.5 px-4 align-top">
                          <div className="text-[#26363D]">
                            {contact.caseManagerName || (
                              <span className="italic text-[#5F6F76]">Unassigned</span>
                            )}
                          </div>
                          <div className="text-xs text-[#5F6F76] mt-0.5">
                            {contact.title}
                          </div>
                        </td>

                        <td className="py-3.5 px-4 align-top text-xs text-[#26363D]">
                          <div className="font-mono tabular-nums">
                            {contact.directPhone || lead.phone || (
                              <span className="font-sans italic text-[#5F6F76]">
                                Missing phone
                              </span>
                            )}
                          </div>
                          <div className="mt-0.5 max-w-[220px] truncate">
                            {contact.email || lead.email ? (
                              <a
                                href={`mailto:${contact.email || lead.email}`}
                                className="text-[#0C2E3E] hover:text-[#B47D12] hover:underline"
                              >
                                {contact.email || lead.email}
                              </a>
                            ) : (
                              <span className="italic text-[#5F6F76]">
                                {contact.webLookupAt ? 'No email on website' : 'Missing email'}
                              </span>
                            )}
                          </div>
                        </td>

                        <td className="py-3.5 px-4 align-top">
                          <span className={`text-xs ${STATUS_TEXT_STYLE[contact.status]}`}>
                            {contact.status}
                          </span>
                        </td>

                        <td className="py-3.5 px-4 align-top text-right font-mono text-xs text-[#5F6F76] tabular-nums">
                          {lead.distanceMiles.toFixed(2)} mi
                        </td>

                        <td className="py-3.5 px-4 align-top text-right">
                          <button
                            type="button"
                            aria-label={`Call ${lead.name}`}
                            onClick={() => onCallFacility(lead.id)}
                            className="solvera-primary-btn inline-flex items-center gap-1.5 px-3 py-1.5 text-xs rounded-lg whitespace-nowrap"
                          >
                            <PhoneCall className="w-3.5 h-3.5" aria-hidden="true" />
                            <span>Call</span>
                          </button>
                        </td>
                      </tr>

                      {isExpanded ? (
                        <tr className="bg-[#FBF8F1]">
                          <td colSpan={7} className="p-5 border-t border-[#E8DED0]">
                            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                              <div>
                                <label
                                  htmlFor={`cm-name-${lead.id}`}
                                  className="block text-xs font-medium text-[#0C2E3E] mb-1"
                                >
                                  Case Manager / Discharge Planner Name
                                </label>
                                <input
                                  id={`cm-name-${lead.id}`}
                                  type="text"
                                  value={contact.caseManagerName}
                                  onChange={(e) =>
                                    onUpdateContact({
                                      ...contact,
                                      caseManagerName: e.target.value,
                                      updatedAt: new Date().toISOString(),
                                    })
                                  }
                                  placeholder="Full name & credentials"
                                  className="w-full px-3 py-2 text-sm bg-[#FFFFFF] border border-[#E8DED0] rounded-lg focus:outline-none focus:border-[#0C2E3E]"
                                />
                              </div>

                              <div>
                                <label
                                  htmlFor={`cm-title-${lead.id}`}
                                  className="block text-xs font-medium text-[#0C2E3E] mb-1"
                                >
                                  Title
                                </label>
                                <input
                                  id={`cm-title-${lead.id}`}
                                  type="text"
                                  value={contact.title}
                                  onChange={(e) =>
                                    onUpdateContact({
                                      ...contact,
                                      title: e.target.value,
                                      updatedAt: new Date().toISOString(),
                                    })
                                  }
                                  placeholder="e.g. Lead Discharge Planner"
                                  className="w-full px-3 py-2 text-sm bg-[#FFFFFF] border border-[#E8DED0] rounded-lg focus:outline-none focus:border-[#0C2E3E]"
                                />
                              </div>

                              <div>
                                <label
                                  htmlFor={`cm-status-${lead.id}`}
                                  className="block text-xs font-medium text-[#0C2E3E] mb-1"
                                >
                                  Outreach Status
                                </label>
                                <select
                                  id={`cm-status-${lead.id}`}
                                  value={contact.status}
                                  onChange={(e) =>
                                    onUpdateContact({
                                      ...contact,
                                      status: e.target.value as ContactStatus,
                                      updatedAt: new Date().toISOString(),
                                    })
                                  }
                                  className="w-full px-3 py-2 text-sm bg-[#FFFFFF] border border-[#E8DED0] rounded-lg focus:outline-none focus:border-[#0C2E3E]"
                                >
                                  {STATUS_OPTIONS.map((st) => (
                                    <option key={st} value={st}>
                                      {st}
                                    </option>
                                  ))}
                                </select>
                              </div>

                              <div>
                                <label
                                  htmlFor={`cm-phone-${lead.id}`}
                                  className="block text-xs font-medium text-[#0C2E3E] mb-1"
                                >
                                  Direct Phone
                                </label>
                                <input
                                  id={`cm-phone-${lead.id}`}
                                  type="tel"
                                  value={contact.directPhone}
                                  onChange={(e) =>
                                    onUpdateContact({
                                      ...contact,
                                      directPhone: e.target.value,
                                      updatedAt: new Date().toISOString(),
                                    })
                                  }
                                  placeholder="(562) 555-0100"
                                  className="w-full px-3 py-2 text-sm bg-[#FFFFFF] border border-[#E8DED0] rounded-lg focus:outline-none focus:border-[#0C2E3E]"
                                />
                              </div>

                              <div>
                                <label
                                  htmlFor={`cm-email-${lead.id}`}
                                  className="block text-xs font-medium text-[#0C2E3E] mb-1"
                                >
                                  Email
                                </label>
                                <input
                                  id={`cm-email-${lead.id}`}
                                  type="email"
                                  value={contact.email}
                                  onChange={(e) =>
                                    onUpdateContact({
                                      ...contact,
                                      email: e.target.value,
                                      updatedAt: new Date().toISOString(),
                                    })
                                  }
                                  placeholder="name@facility.org"
                                  className="w-full px-3 py-2 text-sm bg-[#FFFFFF] border border-[#E8DED0] rounded-lg focus:outline-none focus:border-[#0C2E3E]"
                                />
                              </div>

                              <div>
                                <label
                                  htmlFor={`fac-address-${lead.id}`}
                                  className="block text-xs font-medium text-[#0C2E3E] mb-1"
                                >
                                  Facility Address
                                </label>
                                <input
                                  id={`fac-address-${lead.id}`}
                                  type="text"
                                  value={lead.address}
                                  onChange={(e) =>
                                    onUpdateLead({
                                      ...lead,
                                      address: e.target.value,
                                    })
                                  }
                                  placeholder="Street, City, CA ZIP"
                                  className="w-full px-3 py-2 text-sm bg-[#FFFFFF] border border-[#E8DED0] rounded-lg focus:outline-none focus:border-[#0C2E3E]"
                                />
                              </div>

                              <div className="md:col-span-3">
                                <label
                                  htmlFor={`fac-website-${lead.id}`}
                                  className="block text-xs font-medium text-[#0C2E3E] mb-1"
                                >
                                  Facility Website
                                </label>
                                <div className="flex flex-col sm:flex-row gap-2">
                                  <input
                                    id={`fac-website-${lead.id}`}
                                    type="url"
                                    value={lead.website ?? ''}
                                    onChange={(e) =>
                                      onUpdateLead({ ...lead, website: e.target.value })
                                    }
                                    placeholder="https://facility.org"
                                    className="flex-1 px-3 py-2 text-sm bg-[#FFFFFF] border border-[#E8DED0] rounded-lg focus:outline-none focus:border-[#0C2E3E]"
                                  />
                                  <button
                                    type="button"
                                    onClick={() => void handleRowLookup(lead)}
                                    disabled={!lead.website?.trim() || rowLookup[lead.id]?.loading}
                                    className="solvera-secondary-btn inline-flex items-center justify-center gap-1.5 px-3.5 py-2 text-xs rounded-lg whitespace-nowrap disabled:opacity-50 disabled:cursor-not-allowed"
                                  >
                                    <Globe className="w-3.5 h-3.5" aria-hidden="true" />
                                    <span>
                                      {rowLookup[lead.id]?.loading
                                        ? 'Checking website...'
                                        : contact.webLookupAt
                                          ? 'Check website again'
                                          : 'Find emails & case management line'}
                                    </span>
                                  </button>
                                </div>
                                <LookupResults
                                  state={rowLookup[lead.id]}
                                  onUseEmail={(email) =>
                                    onUpdateContact({ ...contact, email, updatedAt: new Date().toISOString() })
                                  }
                                  onUsePhone={(phone) =>
                                    onUpdateContact({ ...contact, directPhone: phone, updatedAt: new Date().toISOString() })
                                  }
                                />
                              </div>

                              <div className="md:col-span-3">
                                <div className="flex flex-wrap items-center gap-2">
                                  <button
                                    type="button"
                                    onClick={() => void handleRowPeople(lead)}
                                    disabled={rowPeople[lead.id]?.loading}
                                    className="solvera-secondary-btn inline-flex items-center gap-1.5 px-3.5 py-2 text-xs rounded-lg disabled:opacity-50"
                                  >
                                    <UserSearch className="w-3.5 h-3.5" aria-hidden="true" />
                                    <span>
                                      {rowPeople[lead.id]?.loading
                                        ? 'Searching NPI Registry...'
                                        : 'Find social workers & case managers (NPI Registry)'}
                                    </span>
                                  </button>
                                  <span className="text-xs text-[#5F6F76]">
                                    Matches people registered at the facility address above.
                                  </span>
                                </div>
                                {hunter.configured ? (
                                  <div className="mt-3 flex flex-wrap items-center gap-2">
                                    <button
                                      type="button"
                                      onClick={() => void handleRowHunter(lead, contact)}
                                      disabled={!lead.website?.trim() || rowHunter[lead.id]?.loading}
                                      className="solvera-secondary-btn inline-flex items-center gap-1.5 px-3.5 py-2 text-xs rounded-lg disabled:opacity-50 disabled:cursor-not-allowed"
                                    >
                                      <Sparkles className="w-3.5 h-3.5" aria-hidden="true" />
                                      <span>
                                        {rowHunter[lead.id]?.loading
                                          ? 'Asking Hunter.io...'
                                          : contact.caseManagerName.trim()
                                            ? `Find ${contact.caseManagerName.split(',')[0]}'s email (Hunter.io)`
                                            : 'Find facility emails (Hunter.io)'}
                                      </span>
                                    </button>
                                    <span className="text-xs text-[#5F6F76]">
                                      {lead.website?.trim()
                                        ? `Uses 1 Hunter credit${hunter.creditsLeft !== null ? ` · ${hunter.creditsLeft} left` : ''}.`
                                        : 'Needs the facility website.'}
                                    </span>
                                  </div>
                                ) : null}
                                <HunterResults
                                  state={rowHunter[lead.id]}
                                  onUse={(email) =>
                                    onUpdateContact({ ...contact, email, updatedAt: new Date().toISOString() })
                                  }
                                />
                                <PeopleResults
                                  state={rowPeople[lead.id]}
                                  onUse={(person) =>
                                    onUpdateContact({
                                      ...contact,
                                      caseManagerName: personLabel(person),
                                      title: `${person.role} (NPI Registry — confirm on call)`,
                                      directPhone: person.phone || contact.directPhone,
                                      updatedAt: new Date().toISOString(),
                                    })
                                  }
                                />
                              </div>

                              <div className="md:col-span-3">
                                <label
                                  htmlFor={`cm-notes-${lead.id}`}
                                  className="block text-xs font-medium text-[#0C2E3E] mb-1"
                                >
                                  Notes &amp; Referral Criteria
                                </label>
                                <textarea
                                  id={`cm-notes-${lead.id}`}
                                  rows={3}
                                  value={contact.notes}
                                  onChange={(e) =>
                                    onUpdateContact({
                                      ...contact,
                                      notes: e.target.value,
                                      updatedAt: new Date().toISOString(),
                                    })
                                  }
                                  placeholder="Capture discharge volume, senior mobility requirements, best time to call..."
                                  className="w-full px-3 py-2 text-sm bg-[#FFFFFF] border border-[#E8DED0] rounded-lg focus:outline-none focus:border-[#0C2E3E]"
                                />
                              </div>
                            </div>

                            <div className="mt-4 pt-3 border-t border-[#E8DED0] flex flex-wrap items-center justify-between gap-3">
                              <div className="flex items-center gap-3">
                                <button
                                  type="button"
                                  onClick={() => {
                                    setSaveFeedbackId(lead.id);
                                    window.setTimeout(() => setSaveFeedbackId(null), 1800);
                                  }}
                                  className="solvera-secondary-btn px-3.5 py-1.5 text-xs rounded-lg"
                                >
                                  {saveFeedbackId === lead.id ? 'Saved' : 'Save Record'}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => onCallFacility(lead.id)}
                                  className="solvera-primary-btn inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs rounded-lg"
                                >
                                  <PhoneCall className="w-3.5 h-3.5" aria-hidden="true" />
                                  <span>Call &amp; Record</span>
                                </button>
                              </div>

                              <button
                                type="button"
                                onClick={() => onDeleteContact(lead.id)}
                                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs text-[#8C3B32] hover:bg-[#8C3B32]/10 rounded-lg transition-colors"
                              >
                                <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                                <span>Remove from list</span>
                              </button>
                            </div>
                          </td>
                        </tr>
                      ) : null}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </section>
  );
}

function LookupResults({
  state,
  onUseEmail,
  onUsePhone,
}: {
  state?: { loading: boolean; result?: WebsiteLookupResult; error?: string };
  onUseEmail: (email: string) => void;
  onUsePhone: (phone: string) => void;
}) {
  if (!state || state.loading) return null;
  if (state.error) {
    return <p className="mt-2 text-xs text-[#8C3B32]">{state.error}</p>;
  }
  const result = state.result;
  if (!result) return null;
  if (result.pagesChecked === 0) {
    return (
      <p className="mt-2 text-xs text-[#8C3B32]">
        Could not open this website{result.error ? ` (${result.error})` : ''}. Try the address in a browser, or call the main line.
      </p>
    );
  }
  if (result.emails.length === 0 && result.contacts.length === 0) {
    return (
      <p className="mt-2 text-xs text-[#5F6F76]">
        Checked {result.pagesChecked} page{result.pagesChecked === 1 ? '' : 's'}; no emails or department phone lines are published.
      </p>
    );
  }
  return (
    <div className="mt-2 p-3 bg-[#FFFFFF] border border-[#E8DED0] rounded-lg space-y-2 text-xs">
      <p className="text-[#5F6F76]">
        Found on the facility website ({result.pagesChecked} page{result.pagesChecked === 1 ? '' : 's'} checked). Best matches were filled in; use another if it fits better.
      </p>
      <ul className="space-y-1.5">
        {result.contacts.map((line) => (
          <li key={`${line.role}-${line.phone}-${line.email}`} className="flex flex-wrap items-center gap-2">
            <span className="font-medium text-[#0C2E3E]">{line.role}</span>
            {line.phone ? <span className="font-mono tabular-nums">{line.phone}</span> : null}
            {line.email ? <span>{line.email}</span> : null}
            {line.phone ? (
              <button type="button" onClick={() => onUsePhone(line.phone)} className="text-[#B47D12] font-semibold hover:underline">
                Use phone
              </button>
            ) : null}
            <a href={line.source} target="_blank" rel="noreferrer noopener" className="text-[#5F6F76] hover:underline">
              source
            </a>
          </li>
        ))}
        {result.emails.map((found) => (
          <li key={found.email} className="flex flex-wrap items-center gap-2">
            <span>{found.email}</span>
            {found.score < 50 ? (
              <span className="text-[#5F6F76]">(different organization domain)</span>
            ) : null}
            <button type="button" onClick={() => onUseEmail(found.email)} className="text-[#B47D12] font-semibold hover:underline">
              Use email
            </button>
            <a href={found.source} target="_blank" rel="noreferrer noopener" className="text-[#5F6F76] hover:underline">
              source
            </a>
          </li>
        ))}
      </ul>
    </div>
  );
}

function PeopleResults({
  state,
  onUse,
}: {
  state?: { loading: boolean; result?: PeopleLookupResult; error?: string };
  onUse: (person: PeopleLookupResult['people'][number]) => void;
}) {
  if (!state || state.loading) return null;
  if (state.error) return <p className="mt-2 text-xs text-[#8C3B32]">{state.error}</p>;
  const result = state.result;
  if (!result) return null;
  if (result.people.length === 0) {
    return (
      <p className="mt-2 text-xs text-[#5F6F76]">
        {result.error ||
          'No social workers or case managers are registered at this address. Check the address, or ask for case management when you call.'}
      </p>
    );
  }
  return (
    <div className="mt-2 p-3 bg-[#FFFFFF] border border-[#E8DED0] rounded-lg space-y-2 text-xs">
      <p className="text-[#5F6F76]">
        Registered at this address in the NPI Registry. Listing a work address does not
        guarantee they handle discharges, so confirm on the call.
      </p>
      <ul className="space-y-1.5">
        {result.people.map((person) => (
          <li key={person.npi} className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
            <span className="font-medium text-[#0C2E3E]">{personLabel(person)}</span>
            <span className="text-[#5F6F76]">{person.role}</span>
            {person.phone ? <span className="font-mono tabular-nums">{person.phone}</span> : null}
            <span className={isStale(person) ? 'text-[#8C3B32]' : 'text-[#5F6F76]'}>
              updated {person.lastUpdated}
              {isStale(person) ? ' (may have left)' : ''}
            </span>
            <button type="button" onClick={() => onUse(person)} className="text-[#B47D12] font-semibold hover:underline">
              Use as case manager
            </button>
            <a href={person.source} target="_blank" rel="noreferrer noopener" className="text-[#5F6F76] hover:underline">
              NPI record
            </a>
          </li>
        ))}
      </ul>
    </div>
  );
}

function HunterResults({
  state,
  onUse,
}: {
  state?: { loading: boolean; result?: HunterResult; error?: string };
  onUse: (email: string) => void;
}) {
  if (!state || state.loading) return null;
  if (state.error) return <p className="mt-2 text-xs text-[#8C3B32]">{state.error}</p>;
  const result = state.result;
  if (!result) return null;
  if (result.emails.length === 0) {
    return (
      <p className="mt-2 text-xs text-[#5F6F76]">
        Hunter.io has no email for {result.kind === 'person' ? `${result.person} at ` : ''}
        {result.domain}.
      </p>
    );
  }
  return (
    <div className="mt-2 p-3 bg-[#FFFFFF] border border-[#E8DED0] rounded-lg space-y-2 text-xs">
      <p className="text-[#5F6F76]">
        From Hunter.io for {result.domain}. Emails below {MIN_CONFIDENCE}% confidence are
        guesses; check them before sending.
      </p>
      <ul className="space-y-1.5">
        {result.emails.map((e) => (
          <li key={e.email} className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
            <span className="font-medium text-[#0C2E3E]">{e.email}</span>
            {e.name ? <span>{e.name}</span> : null}
            {e.position ? <span className="text-[#5F6F76]">{e.position}</span> : null}
            <span className={e.confidence >= MIN_CONFIDENCE ? 'text-[#2D6A4F]' : 'text-[#8C3B32]'}>
              {e.confidence}% confidence{e.status ? ` · ${e.status}` : ''}
            </span>
            <button type="button" onClick={() => onUse(e.email)} className="text-[#B47D12] font-semibold hover:underline">
              Use email
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
