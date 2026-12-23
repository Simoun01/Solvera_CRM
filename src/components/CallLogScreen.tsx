import { useMemo, useState } from 'react';
import {
  Download,
  ExternalLink,
  RefreshCw,
  Sparkles,
} from 'lucide-react';
import type { CallRecord, Contact, Lead } from '../types';
import { buildSearchDocument, matchesSearch } from '../utils/search';
import { friendlyAnalysisError } from '../utils/callQueue';
import { RecordingPlayer } from './RecordingPlayer';

interface CallLogScreenProps {
  calls: CallRecord[];
  leads: Lead[];
  contacts: Contact[];
  onRetryAnalyze: (callId: string) => void;
  onOpenContactInCrm: (leadId: string) => void;
}

const STATUS_LABEL: Record<CallRecord['status'], string> = {
  recorded: 'Recorded (pending analysis)',
  queued: 'Queued for AI transcription...',
  processing: 'Transcribing & summarizing...',
  'rate-limited': 'Free-tier rate limit — waiting to retry',
  completed: 'Transcribed & summarized',
  error: 'Analysis failed',
};

function formatDuration(sec: number): string {
  if (!sec || sec <= 0) return '—';
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}m ${String(s).padStart(2, '0')}s`;
}

export function CallLogScreen({
  calls,
  leads,
  contacts,
  onRetryAnalyze,
  onOpenContactInCrm,
}: CallLogScreenProps) {
  const [filterText, setFilterText] = useState('');

  const leadMap = useMemo(() => new Map(leads.map((l) => [l.id, l])), [leads]);
  const contactMap = useMemo(
    () => new Map(contacts.map((c) => [c.leadId, c])),
    [contacts],
  );

  const filteredCalls = useMemo(() => {
    if (!filterText.trim()) return calls;
    return calls.filter((c) =>
      matchesSearch(
        buildSearchDocument(leadMap.get(c.contactId), contactMap.get(c.contactId), [c]),
        filterText,
      ),
    );
  }, [calls, filterText, leadMap, contactMap]);

  return (
    <section aria-labelledby="call-log-heading" className="space-y-5">
      <div className="bg-[#FFFFFF] border border-[#E8DED0] rounded-xl p-5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1
            id="call-log-heading"
            className="text-2xl font-semibold text-[#0C2E3E]"
          >
            Call Log &amp; AI Summaries
          </h1>
          <p className="text-sm text-[#5F6F76] mt-0.5">
            Each recording is transcribed and summarized by AI, one at a time, and the
            results are added to the facility's contact record.
          </p>
        </div>

        <input
          type="search"
          aria-label="Search call log"
          value={filterText}
          onChange={(e) => setFilterText(e.target.value)}
          placeholder="Search case manager, facility, transcript..."
          className="w-full sm:w-72 px-3 py-2 text-sm bg-[#FBF8F1] border border-[#E8DED0] rounded-lg focus:outline-none focus:border-[#0C2E3E]"
        />
      </div>

      {filteredCalls.length === 0 ? (
        <div className="bg-[#FFFFFF] border border-[#E8DED0] rounded-xl p-10 text-center space-y-2">
          <p className="text-base font-medium text-[#0C2E3E]">
            {calls.length > 0 ? 'No calls match your search' : 'No calls recorded yet'}
          </p>
          <p className="text-sm text-[#5F6F76]">
            {calls.length > 0
              ? 'Try a case manager, facility, phone number, or a word from the call.'
              : 'Record a call or upload audio on the Call & Record screen to generate a timestamped transcript and referral summary.'}
          </p>
        </div>
      ) : (
        <div className="space-y-5">
          {filteredCalls.map((call) => {
            const lead = leadMap.get(call.contactId);
            const contact = contactMap.get(call.contactId);
            const formattedDate = new Date(call.dateTime).toLocaleString(
              undefined,
              {
                dateStyle: 'medium',
                timeStyle: 'short',
              },
            );

            return (
              <article
                key={call.id}
                className="bg-[#FFFFFF] border border-[#E8DED0] rounded-xl p-5 space-y-5"
              >
                {/* Header Row */}
                <div className="flex flex-col md:flex-row md:items-start md:justify-between gap-3 pb-4 border-b border-[#E8DED0]">
                  <div>
                    <div className="flex flex-wrap items-center gap-2 text-xs text-[#5F6F76]">
                      <span className="tabular-nums">{formattedDate}</span>
                      <span aria-hidden="true">·</span>
                      <span className="tabular-nums">
                        Duration {formatDuration(call.durationSec)}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span
                        className={
                          call.status === 'error'
                            ? 'text-[#8C3B32] font-medium'
                            : call.status === 'rate-limited'
                              ? 'text-[#B47D12] font-medium'
                              : call.status === 'completed'
                                ? 'text-[#2D6A4F] font-medium'
                                : 'text-[#0C2E3E] font-medium'
                        }
                      >
                        {STATUS_LABEL[call.status]}
                      </span>
                    </div>
                    <h2 className="text-xl font-semibold text-[#0C2E3E] mt-1">
                      {call.facilityName || lead?.name || 'Facility Call'}
                    </h2>
                    {contact?.caseManagerName ? (
                      <p className="text-xs text-[#5F6F76] mt-0.5">
                        Contact: {contact.caseManagerName}
                        {contact.title ? ` · ${contact.title}` : ''}
                      </p>
                    ) : null}
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    {call.audioUrl ? (
                      <a
                        href={call.audioUrl}
                        download={`solvera-call-${call.id}.webm`}
                        className="solvera-secondary-btn inline-flex items-center gap-1.5 px-3 py-1.5 text-xs rounded-lg"
                      >
                        <Download className="w-3.5 h-3.5" aria-hidden="true" />
                        <span>Download Audio</span>
                      </a>
                    ) : null}

                    {call.audioUrl &&
                    (call.status === 'error' || call.status === 'recorded') ? (
                      <button
                        type="button"
                        onClick={() => onRetryAnalyze(call.id)}
                        className="solvera-primary-btn inline-flex items-center gap-1.5 px-3 py-1.5 text-xs rounded-lg"
                      >
                        <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
                        <span>Retry AI Analysis</span>
                      </button>
                    ) : null}

                    <button
                      type="button"
                      onClick={() => onOpenContactInCrm(call.contactId)}
                      className="solvera-secondary-btn inline-flex items-center gap-1.5 px-3 py-1.5 text-xs rounded-lg"
                    >
                      <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>Open Contact</span>
                    </button>
                  </div>
                </div>

                {/* Audio Player */}
                {call.audioUrl ? (
                  <div>
                    <RecordingPlayer src={call.audioUrl} />
                  </div>
                ) : null}

                {/* Queue / Rate Limit / Error Banner */}
                {call.status === 'queued' || call.status === 'processing' ? (
                  <div className="p-4 rounded-lg bg-[#F4EEE4] border border-[#E8DED0] flex items-center gap-3 text-sm text-[#0C2E3E]">
                    <Sparkles
                      className="w-4 h-4 text-[#C78F22] animate-pulse shrink-0"
                      aria-hidden="true"
                    />
                    <span>
                      {call.status === 'queued'
                        ? 'Waiting in line for AI transcription...'
                        : 'Transcribing the call and writing the referral summary...'}
                    </span>
                  </div>
                ) : null}

                {call.status === 'rate-limited' || call.status === 'error' ? (
                  <div className="p-4 rounded-lg bg-[#8C3B32]/8 border border-[#8C3B32]/25 text-sm text-[#8C3B32]">
                    {(call.errorMessage && friendlyAnalysisError(call.errorMessage)) ||
                      'Could not analyze audio. Click Retry AI Analysis when ready.'}
                  </div>
                ) : null}

                {/* 5-Part Summary + Timestamped Transcript */}
                {call.summary ? (
                  <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
                    {/* Summary */}
                    <div className="lg:col-span-6 space-y-4">
                      <div>
                        <h3 className="text-sm font-semibold text-[#0C2E3E] mb-1.5">
                          1. Three-Sentence Call Summary
                        </h3>
                        <p className="text-sm text-[#26363D] leading-relaxed">
                          {call.summary.threeSentenceSummary}
                        </p>
                      </div>

                      <div>
                        <h3 className="text-sm font-semibold text-[#0C2E3E] mb-1.5">
                          2. Key Points
                        </h3>
                        {call.summary.keyPoints.length > 0 ? (
                          <ul className="list-disc list-inside space-y-1 text-sm text-[#26363D]">
                            {call.summary.keyPoints.map((pt, i) => (
                              <li key={i}>{pt}</li>
                            ))}
                          </ul>
                        ) : (
                          <p className="text-sm text-[#5F6F76]">No key points extracted.</p>
                        )}
                      </div>

                      <dl className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-3 border-t border-[#E8DED0] text-sm">
                        <div>
                          <dt className="text-xs text-[#5F6F76]">
                            3. Case Manager Name / Title
                          </dt>
                          <dd className="font-medium text-[#0C2E3E] mt-0.5">
                            {call.summary.caseManagerName}
                            {call.summary.caseManagerTitle !== 'Not stated'
                              ? ` · ${call.summary.caseManagerTitle}`
                              : ''}
                          </dd>
                        </div>
                        <div>
                          <dt className="text-xs text-[#5F6F76]">
                            4. Potential Referral Source?
                          </dt>
                          <dd className="font-medium text-[#0C2E3E] mt-0.5">
                            {call.summary.isPotentialReferralSource} —{' '}
                            <span className="font-normal text-[#26363D]">
                              {call.summary.referralReason}
                            </span>
                          </dd>
                        </div>
                        <div className="sm:col-span-2">
                          <dt className="text-xs text-[#5F6F76]">
                            5. Agreed Next Action &amp; Follow-Up Date
                          </dt>
                          <dd className="font-medium text-[#0C2E3E] mt-0.5">
                            {call.nextAction || call.summary.nextAction}
                            {call.followUpDate &&
                            call.followUpDate !== 'Not specified' ? (
                              <span className="ml-2 font-mono text-xs text-[#B47D12] tabular-nums">
                                ({call.followUpDate})
                              </span>
                            ) : null}
                          </dd>
                        </div>
                      </dl>
                    </div>

                    {/* Transcript */}
                    <div className="lg:col-span-6">
                      <h3 className="text-sm font-semibold text-[#0C2E3E] mb-2">
                        Timestamped Call Transcript (Agent / Contact)
                      </h3>
                      <div className="p-4 bg-[#FBF8F1] border border-[#E8DED0] rounded-lg max-h-80 overflow-y-auto whitespace-pre-wrap text-xs leading-relaxed text-[#26363D] font-mono">
                        {call.transcript}
                      </div>
                    </div>
                  </div>
                ) : null}
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}
