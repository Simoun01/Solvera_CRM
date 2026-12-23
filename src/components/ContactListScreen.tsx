import { Fragment, useMemo, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  Download,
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

interface ContactListScreenProps {
  leads: Lead[];
  contacts: Contact[];
  calls: CallRecord[];
  expandedLeadId: string | null;
  onSetExpandedLeadId: (leadId: string | null) => void;
  onUpdateContact: (contact: Contact) => void;
  onUpdateLead: (lead: Lead) => void;
  onAddManualContact: (lead: Omit<Lead, 'id' | 'distanceMiles'>, contact: Partial<Contact>) => void;
  onDeleteContact: (leadId: string) => void;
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

export function ContactListScreen({
  leads,
  contacts,
  calls,
  expandedLeadId,
  onSetExpandedLeadId,
  onUpdateContact,
  onUpdateLead,
  onAddManualContact,
  onDeleteContact,
  onCallFacility,
}: ContactListScreenProps) {
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'All' | ContactStatus>('All');
  const [showAddForm, setShowAddForm] = useState(false);
  const [exportMessage, setExportMessage] = useState('');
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

    return contacts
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
        if (!search.trim()) return true;
        return matchesSearch(buildSearchDocument(lead, contact, leadCalls), search);
      });
  }, [leads, contacts, calls, search, statusFilter]);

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

  return (
    <section aria-labelledby="crm-heading" className="space-y-5">
      {/* Toolbar */}
      <div className="bg-[#FFFFFF] border border-[#E8DED0] rounded-xl p-5 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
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
          </div>
        </div>

        <p role="status" className={exportMessage ? 'text-sm text-[#2D6A4F]' : 'sr-only'}>
          {exportMessage}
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
                  <th className="py-3 px-4">Direct Phone</th>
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

                        <td className="py-3.5 px-4 align-top font-mono text-xs text-[#26363D] tabular-nums">
                          {contact.directPhone || lead.phone || (
                            <span className="font-sans italic text-[#5F6F76]">
                              Missing phone
                            </span>
                          )}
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
