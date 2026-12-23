import { useEffect, useMemo, useRef, useState } from 'react';
import type { CallRecord, Contact, Lead, ScreenId, SolveraLocation } from './types';
import {
  addLeadToContactsState,
  addLeadsToContactsState,
  applyCallSummaryToContact,
  blobToBase64Payload,
  blobToPersistableAudioUrl,
  loadSavedData,
  loadSolveraLocation,
  restoreContactsState,
  saveCalls,
  saveContacts,
  saveLeads,
  saveSolveraLocation,
} from './utils/storage';
import {
  haversineDistanceMiles,
  SOLVERA_ADDRESS,
  SOLVERA_FALLBACK_COORDS,
} from './utils/geo';
import { apiFetch } from './utils/api';
import { CallAnalysisQueue } from './utils/callQueue';
import { TopNav } from './components/TopNav';
import { FindLeadsScreen } from './components/FindLeadsScreen';
import { ContactListScreen } from './components/ContactListScreen';
import { CallRecordScreen } from './components/CallRecordScreen';
import { CallLogScreen } from './components/CallLogScreen';

export default function App() {
  const [activeScreen, setActiveScreen] = useState<ScreenId>('find-leads');
  const [initialData] = useState(loadSavedData);
  const [leads, setLeads] = useState<Lead[]>(initialData.leads);
  const [contacts, setContacts] = useState<Contact[]>(initialData.contacts);
  const [calls, setCalls] = useState<CallRecord[]>(initialData.calls);
  const [solveraLocation, setSolveraLocation] = useState<SolveraLocation>(() =>
    loadSolveraLocation(),
  );
  const [expandedLeadId, setExpandedLeadId] = useState<string | null>(null);
  const [selectedCallLeadId, setSelectedCallLeadId] = useState<string | null>(null);
  const [pendingJobsCount, setPendingJobsCount] = useState<number>(0);

  // Persist leads, contacts, and calls automatically in localStorage
  useEffect(() => {
    saveLeads(leads);
  }, [leads]);

  useEffect(() => {
    saveContacts(contacts);
  }, [contacts]);

  useEffect(() => {
    saveCalls(calls);
  }, [calls]);

  // Geocode Solvera's Bellflower address via Nominatim once on load (cached locally)
  useEffect(() => {
    if (solveraLocation.verifiedByNominatim) return;
    let cancelled = false;

    apiFetch(`/api/osm/geocode?q=${encodeURIComponent(SOLVERA_ADDRESS)}`)
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { lat?: number; lng?: number; verifiedByNominatim?: boolean } | null) => {
        if (cancelled || !data || typeof data.lat !== 'number' || typeof data.lng !== 'number') {
          return;
        }
        const nextLoc: SolveraLocation = {
          address: SOLVERA_ADDRESS,
          lat: data.lat,
          lng: data.lng,
          verifiedByNominatim: Boolean(data.verifiedByNominatim),
          verifiedAt: new Date().toISOString(),
        };
        setSolveraLocation(nextLoc);
        saveSolveraLocation(nextLoc);
      })
      .catch(() => {
        // Keep fallback coordinates (33.888, -118.127)
      });

    return () => {
      cancelled = true;
    };
  }, [solveraLocation.verifiedByNominatim]);

  // Sequential Gemini Flash queue to respect free-tier limits
  const queueRef = useRef<CallAnalysisQueue | null>(null);
  if (!queueRef.current) {
    queueRef.current = new CallAnalysisQueue({
      onStatus: (callId, status, info) => {
        setCalls((prev) =>
          prev.map((c) =>
            c.id === callId
              ? {
                  ...c,
                  status,
                  errorMessage: info?.errorMessage ?? (status === 'completed' ? '' : c.errorMessage),
                  retryCount: info?.retryCount ?? c.retryCount,
                }
              : c,
          ),
        );
        setPendingJobsCount(queueRef.current?.pendingCount ?? 0);
      },
      onComplete: (callId, result) => {
        let targetContactId = '';
        setCalls((prev) =>
          prev.map((c) => {
            if (c.id !== callId) return c;
            targetContactId = c.contactId;
            return {
              ...c,
              transcript: result.transcript,
              summary: result.summary,
              nextAction: result.summary.nextAction,
              followUpDate: result.summary.followUpDate,
              status: 'completed',
            };
          }),
        );

        if (targetContactId) {
          setContacts((prev) =>
            applyCallSummaryToContact(prev, targetContactId, result.summary),
          );
        }
        setPendingJobsCount(queueRef.current?.pendingCount ?? 0);
      },
    });
  }

  const savedLeadIds = useMemo(
    () => new Set(contacts.map((c) => c.leadId)),
    [contacts],
  );

  const handleAddLeadToContacts = (lead: Lead) => {
    const next = addLeadToContactsState(leads, contacts, lead);
    setLeads(next.leads);
    setContacts(next.contacts);
  };

  const handleAddLeadsToContacts = (newLeads: Lead[]): string[] => {
    const next = addLeadsToContactsState(leads, contacts, newLeads);
    setLeads(next.leads);
    setContacts(next.contacts);
    return next.addedIds;
  };

  const handleRemoveContacts = (leadIds: string[]) => {
    const ids = new Set(leadIds);
    setContacts((prev) => prev.filter((c) => !ids.has(c.leadId)));
    setLeads((prev) => prev.filter((l) => !ids.has(l.id)));
    if (expandedLeadId && ids.has(expandedLeadId)) setExpandedLeadId(null);
  };

  const handleRestoreContacts = (removed: { leads: Lead[]; contacts: Contact[] }) => {
    setLeads((prev) => restoreContactsState(prev, [], { leads: removed.leads, contacts: [] }).leads);
    setContacts(
      (prev) => restoreContactsState([], prev, { leads: [], contacts: removed.contacts }).contacts,
    );
  };

  const handleOpenContactInCrm = (leadId: string) => {
    setExpandedLeadId(leadId);
    setActiveScreen('contacts');
  };

  const handleCallLead = (lead: Lead) => {
    const next = addLeadToContactsState(leads, contacts, lead);
    setLeads(next.leads);
    setContacts(next.contacts);
    setSelectedCallLeadId(lead.id);
    setActiveScreen('call');
  };

  const handleAddManualContact = (
    leadFields: Omit<Lead, 'id' | 'distanceMiles'>,
    contactFields: Partial<Contact>,
  ) => {
    const id = `manual-${Date.now()}`;
    const newLead: Lead = {
      ...leadFields,
      id,
      distanceMiles: haversineDistanceMiles(solveraLocation ?? SOLVERA_FALLBACK_COORDS, {
        lat: leadFields.lat,
        lng: leadFields.lng,
      }),
    };
    const newContact: Contact = {
      leadId: id,
      caseManagerName: contactFields.caseManagerName || '',
      title: contactFields.title || 'Case Manager / Discharge Planner',
      directPhone: contactFields.directPhone || newLead.phone || '',
      email: contactFields.email || '',
      status: contactFields.status || 'New',
      notes: contactFields.notes || '',
      updatedAt: new Date().toISOString(),
    };
    setLeads((prev) => [newLead, ...prev]);
    setContacts((prev) => [newContact, ...prev]);
    setExpandedLeadId(id);
  };

  const handleUpdateContact = (updated: Contact) => {
    setContacts((prev) =>
      prev.map((c) => (c.leadId === updated.leadId ? updated : c)),
    );
  };

  const handlePatchContact = (leadId: string, update: (contact: Contact) => Contact) => {
    setContacts((prev) => prev.map((c) => (c.leadId === leadId ? update(c) : c)));
  };

  const handleUpdateLead = (updated: Lead) => {
    setLeads((prev) => prev.map((l) => (l.id === updated.id ? updated : l)));
  };

  const handlePatchLead = (leadId: string, update: (lead: Lead) => Lead) => {
    setLeads((prev) => prev.map((l) => (l.id === leadId ? update(l) : l)));
  };

  const handleDeleteContact = (leadId: string) => {
    setContacts((prev) => prev.filter((c) => c.leadId !== leadId));
    setLeads((prev) => prev.filter((l) => l.id !== leadId));
    if (expandedLeadId === leadId) setExpandedLeadId(null);
  };

  const enqueueAudioAnalysis = async (
    callId: string,
    facilityName: string,
    blob: Blob,
  ) => {
    const audioBase64 = await blobToBase64Payload(blob);
    const mimeType = blob.type || 'audio/webm';
    queueRef.current?.enqueue({
      callId,
      facilityName,
      audioBase64,
      mimeType,
    });
    setPendingJobsCount(queueRef.current?.pendingCount ?? 0);
  };

  const handleSaveAudioAndAnalyze = async ({
    contactId,
    facilityName,
    blob,
    durationSec,
  }: {
    contactId: string;
    facilityName: string;
    blob: Blob;
    durationSec: number;
  }) => {
    const audioUrl = await blobToPersistableAudioUrl(blob);
    const callId = `call-${Date.now()}`;
    const newCall: CallRecord = {
      id: callId,
      contactId,
      facilityName,
      dateTime: new Date().toISOString(),
      durationSec,
      audioUrl,
      audioMimeType: blob.type || 'audio/webm',
      transcript: '',
      summary: null,
      nextAction: '',
      followUpDate: '',
      status: 'recorded',
    };

    setCalls((prev) => [newCall, ...prev]);
    await enqueueAudioAnalysis(callId, facilityName, blob);
  };

  const handleRetryAnalyze = async (callId: string) => {
    const call = calls.find((c) => c.id === callId);
    if (!call || !call.audioUrl) return;
    const response = await fetch(call.audioUrl);
    const blob = await response.blob();
    await enqueueAudioAnalysis(call.id, call.facilityName, blob);
  };

  const latestCallForSelected = useMemo(
    () => calls.find((c) => c.contactId === selectedCallLeadId),
    [calls, selectedCallLeadId],
  );

  return (
    <div className="min-h-screen flex flex-col bg-[#FBF8F1] text-[#26363D]">
      <TopNav
        activeScreen={activeScreen}
        onNavigate={setActiveScreen}
        contactsCount={contacts.length}
        callsCount={calls.length}
        pendingJobsCount={pendingJobsCount}
      />

      <main className="flex-1 w-full max-w-[1440px] mx-auto px-4 sm:px-6 lg:px-8 py-6 space-y-6">
        {/* Quiet brand subheader with Solvera tagline & pipeline overview */}
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 pb-4 border-b border-[#E8DED0]">
          <p className="font-display text-sm sm:text-base text-[#0C2E3E]">
            A Safe Place to Recover.{' '}
            <span className="text-[#B47D12]">A Clearer Path Forward.</span>
          </p>
          <div className="text-xs text-[#5F6F76] flex flex-wrap items-center gap-2 tabular-nums">
            <span>Solvera Recuperative Care · Bellflower, CA</span>
            <span aria-hidden="true">·</span>
            <span>{contacts.length} saved contacts</span>
            <span aria-hidden="true">·</span>
            <span>{calls.length} logged calls</span>
          </div>
        </div>

        {activeScreen === 'find-leads' ? (
          <FindLeadsScreen
            solveraLocation={solveraLocation}
            savedLeadIds={savedLeadIds}
            savedLeads={leads}
            contacts={contacts}
            calls={calls}
            onUpdateLead={handleUpdateLead}
            onAddLeadToContacts={handleAddLeadToContacts}
            onAddLeadsToContacts={handleAddLeadsToContacts}
            onRemoveContacts={handleRemoveContacts}
            onOpenContactInCrm={handleOpenContactInCrm}
            onCallLead={handleCallLead}
          />
        ) : null}

        {activeScreen === 'contacts' ? (
          <ContactListScreen
            leads={leads}
            contacts={contacts}
            calls={calls}
            expandedLeadId={expandedLeadId}
            onSetExpandedLeadId={setExpandedLeadId}
            onUpdateContact={handleUpdateContact}
            onPatchContact={handlePatchContact}
            onUpdateLead={handleUpdateLead}
            onPatchLead={handlePatchLead}
            onAddManualContact={handleAddManualContact}
            onDeleteContact={handleDeleteContact}
            onRemoveContacts={handleRemoveContacts}
            onRestoreContacts={handleRestoreContacts}
            onCallFacility={(leadId) => {
              setSelectedCallLeadId(leadId);
              setActiveScreen('call');
            }}
          />
        ) : null}

        {activeScreen === 'call' ? (
          <CallRecordScreen
            leads={leads}
            contacts={contacts}
            selectedLeadId={selectedCallLeadId}
            onSelectLeadId={setSelectedCallLeadId}
            onSaveAudioAndAnalyze={handleSaveAudioAndAnalyze}
            onNavigateToLog={() => setActiveScreen('call-log')}
            latestCallForSelected={latestCallForSelected}
          />
        ) : null}

        {activeScreen === 'call-log' ? (
          <CallLogScreen
            calls={calls}
            leads={leads}
            contacts={contacts}
            onRetryAnalyze={handleRetryAnalyze}
            onOpenContactInCrm={handleOpenContactInCrm}
          />
        ) : null}
      </main>
    </div>
  );
}
