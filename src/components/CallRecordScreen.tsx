import { useEffect, useMemo, useRef, useState } from 'react';
import {
  FileAudio,
  Mic,
  MonitorSpeaker,
  PhoneCall,
  ShieldAlert,
  Square,
  Upload,
} from 'lucide-react';
import type { CallRecord, Contact, Lead } from '../types';
import { friendlyAnalysisError } from '../utils/callQueue';
import { RecordingPlayer } from './RecordingPlayer';

interface CallRecordScreenProps {
  leads: Lead[];
  contacts: Contact[];
  selectedLeadId: string | null;
  onSelectLeadId: (leadId: string) => void;
  onSaveAudioAndAnalyze: (params: {
    contactId: string;
    facilityName: string;
    blob: Blob;
    durationSec: number;
  }) => Promise<void>;
  onNavigateToLog: () => void;
  latestCallForSelected?: CallRecord;
}

function formatTimer(seconds: number): string {
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

/**
 * TWILIO_VOICE_HOOK:
 * Future v2 click-to-call integration point.
 * When upgrading from manual phone/softphone dialing to Twilio Voice SDK:
 * 1. Fetch a short-lived capability token from POST /api/twilio/token.
 * 2. Initialize Twilio `Device` with the token and call `device.connect({ params: { To: phoneNumber } })`.
 * 3. Pipe the active Call MediaStream directly into the MediaRecorder / Gemini pipeline.
 */
function initiateTwilioClickToCall(phoneNumber: string): void {
  void phoneNumber;
}

export function CallRecordScreen({
  leads,
  contacts,
  selectedLeadId,
  onSelectLeadId,
  onSaveAudioAndAnalyze,
  onNavigateToLog,
  latestCallForSelected,
}: CallRecordScreenProps) {
  const [consentConfirmed, setConsentConfirmed] = useState(false);
  const [captureMode, setCaptureMode] = useState<'mic' | 'mic-and-system'>('mic');
  const [isRecording, setIsRecording] = useState(false);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [errorMsg, setErrorMsg] = useState('');
  const [statusMsg, setStatusMsg] = useState('');
  const [isSubmittingAudio, setIsSubmittingAudio] = useState(false);

  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const activeStreamsRef = useRef<MediaStream[]>([]);
  const audioContextRef = useRef<AudioContext | null>(null);
  const timerIntervalRef = useRef<number | null>(null);
  const startedAtRef = useRef<number>(0);

  const contactPairs = useMemo(() => {
    const leadMap = new Map(leads.map((l) => [l.id, l]));
    return contacts
      .map((contact) => ({ contact, lead: leadMap.get(contact.leadId) }))
      .filter((pair): pair is { contact: Contact; lead: Lead } => Boolean(pair.lead));
  }, [leads, contacts]);

  const activePair = useMemo(() => {
    if (selectedLeadId) {
      const found = contactPairs.find((p) => p.lead.id === selectedLeadId);
      if (found) return found;
    }
    return contactPairs[0] ?? null;
  }, [contactPairs, selectedLeadId]);

  useEffect(() => {
    if (!selectedLeadId && activePair) {
      onSelectLeadId(activePair.lead.id);
    }
  }, [selectedLeadId, activePair, onSelectLeadId]);

  // Cleanup active streams on unmount
  useEffect(() => {
    return () => {
      if (timerIntervalRef.current) {
        window.clearInterval(timerIntervalRef.current);
      }
      for (const stream of activeStreamsRef.current) {
        stream.getTracks().forEach((t) => t.stop());
      }
      void audioContextRef.current?.close();
    };
  }, []);

  const stopStreams = () => {
    for (const stream of activeStreamsRef.current) {
      stream.getTracks().forEach((t) => t.stop());
    }
    activeStreamsRef.current = [];
    if (audioContextRef.current) {
      void audioContextRef.current.close();
      audioContextRef.current = null;
    }
  };

  const handleStartRecording = async () => {
    if (!consentConfirmed || !activePair) return;
    setErrorMsg('');
    setStatusMsg('');

    try {
      const micStream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const streamsToClean: MediaStream[] = [micStream];
      let streamToRecord: MediaStream = micStream;

      if (captureMode === 'mic-and-system' && navigator.mediaDevices.getDisplayMedia) {
        try {
          const displayStream = await navigator.mediaDevices.getDisplayMedia({
            audio: true,
            video: true,
          });
          streamsToClean.push(displayStream);
          // Stop video track immediately since we only want audio
          displayStream.getVideoTracks().forEach((t) => t.stop());

          if (displayStream.getAudioTracks().length > 0) {
            const ctx = new AudioContext();
            audioContextRef.current = ctx;
            const dest = ctx.createMediaStreamDestination();
            ctx.createMediaStreamSource(micStream).connect(dest);
            ctx.createMediaStreamSource(displayStream).connect(dest);
            streamToRecord = dest.stream;
          } else {
            setStatusMsg(
              'System tab audio was not shared; recording microphone input only.',
            );
          }
        } catch {
          setStatusMsg(
            'System audio capture cancelled; recording microphone input only.',
          );
        }
      }

      activeStreamsRef.current = streamsToClean;
      chunksRef.current = [];

      const preferredTypes = [
        'audio/webm;codecs=opus',
        'audio/webm',
        'audio/mp4',
        'audio/ogg',
      ];
      const mimeType =
        preferredTypes.find((t) => MediaRecorder.isTypeSupported(t)) || '';

      // Speech stays clear at 24 kbps, and ~15 min fits Vercel's 4.5 MB request limit
      const recorder = new MediaRecorder(streamToRecord, {
        audioBitsPerSecond: 24_000,
        ...(mimeType ? { mimeType } : {}),
      });

      mediaRecorderRef.current = recorder;

      recorder.ondataavailable = (event) => {
        if (event.data && event.data.size > 0) {
          chunksRef.current.push(event.data);
        }
      };

      recorder.onstop = async () => {
        if (timerIntervalRef.current) {
          window.clearInterval(timerIntervalRef.current);
          timerIntervalRef.current = null;
        }
        stopStreams();

        const durationSec = Math.max(
          1,
          Math.round((Date.now() - startedAtRef.current) / 1000),
        );
        const finalType = recorder.mimeType || 'audio/webm';
        const blob = new Blob(chunksRef.current, { type: finalType });
        chunksRef.current = [];

        setIsRecording(false);
        setIsSubmittingAudio(true);
        setStatusMsg('Saving recording and queuing Gemini transcription...');
        try {
          await onSaveAudioAndAnalyze({
            contactId: activePair.lead.id,
            facilityName: activePair.lead.name,
            blob,
            durationSec,
          });
          setStatusMsg(
            'Recording saved and queued for AI transcription & summary.',
          );
        } catch (err) {
          setErrorMsg(
            err instanceof Error ? err.message : 'Failed to save recording.',
          );
        } finally {
          setIsSubmittingAudio(false);
        }
      };

      startedAtRef.current = Date.now();
      setElapsedSec(0);
      recorder.start(1000);
      setIsRecording(true);
      timerIntervalRef.current = window.setInterval(() => {
        setElapsedSec(Math.round((Date.now() - startedAtRef.current) / 1000));
      }, 500);
    } catch (err) {
      stopStreams();
      setErrorMsg(
        err instanceof Error
          ? `Microphone access unavailable: ${err.message}. You can upload an existing audio file below.`
          : 'Microphone access unavailable. You can upload an existing audio file below.',
      );
    }
  };

  const handleStopRecording = () => {
    const recorder = mediaRecorderRef.current;
    if (recorder && recorder.state !== 'inactive') {
      recorder.stop();
    }
  };

  const handleUploadAudio = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !activePair) return;

    setErrorMsg('');
    setIsSubmittingAudio(true);
    setStatusMsg(`Uploading "${file.name}" and queuing Gemini transcription...`);

    try {
      const durationSec = await new Promise<number>((resolve) => {
        const audioEl = document.createElement('audio');
        const tempUrl = URL.createObjectURL(file);
        audioEl.preload = 'metadata';
        audioEl.onloadedmetadata = () => {
          URL.revokeObjectURL(tempUrl);
          resolve(
            Number.isFinite(audioEl.duration)
              ? Math.max(1, Math.round(audioEl.duration))
              : 0,
          );
        };
        audioEl.onerror = () => {
          URL.revokeObjectURL(tempUrl);
          resolve(0);
        };
        audioEl.src = tempUrl;
      });

      await onSaveAudioAndAnalyze({
        contactId: activePair.lead.id,
        facilityName: activePair.lead.name,
        blob: file,
        durationSec,
      });

      setStatusMsg(
        `"${file.name}" saved and queued for AI transcription & summary.`,
      );
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'Could not process uploaded audio.',
      );
    } finally {
      setIsSubmittingAudio(false);
    }
  };

  const targetPhone =
    activePair?.contact.directPhone || activePair?.lead.phone || '';

  return (
    <section aria-labelledby="call-record-heading" className="space-y-6">
      {/* Header + Facility Selector */}
      <div className="bg-[#FFFFFF] border border-[#E8DED0] rounded-xl p-5 flex flex-col md:flex-row md:items-center md:justify-between gap-4">
        <div>
          <h1
            id="call-record-heading"
            className="text-2xl font-semibold text-[#0C2E3E]"
          >
            Call &amp; Record Outreach
          </h1>
          <p className="text-sm text-[#5F6F76] mt-0.5">
            Manual dialing (v1): Dial on your phone or softphone, confirm consent,
            and capture audio for transcription.
          </p>
        </div>

        <div className="w-full md:w-80">
          <label
            htmlFor="call-facility-select"
            className="block text-xs font-medium text-[#0C2E3E] mb-1"
          >
            Active Facility
          </label>
          <select
            id="call-facility-select"
            value={activePair?.lead.id || ''}
            onChange={(e) => onSelectLeadId(e.target.value)}
            disabled={isRecording}
            className="w-full px-3 py-2 text-sm bg-[#FBF8F1] border border-[#E8DED0] rounded-lg focus:outline-none focus:border-[#0C2E3E]"
          >
            {contactPairs.length === 0 ? (
              <option value="">No saved contacts yet</option>
            ) : (
              contactPairs.map(({ lead }) => (
                <option key={lead.id} value={lead.id}>
                  {lead.name} ({lead.category})
                </option>
              ))
            )}
          </select>
        </div>
      </div>

      {!activePair ? (
        <div className="bg-[#FFFFFF] border border-[#E8DED0] rounded-xl p-8 text-center">
          <p className="text-base font-medium text-[#0C2E3E]">
            No contacts available to call yet
          </p>
          <p className="text-sm text-[#5F6F76] mt-1">
            Add a facility from Find Leads or Contact List first.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Left Column: Consent Gate + Recorder + Upload */}
          <div className="lg:col-span-7 space-y-6">
            {/* California Two-Party Consent Banner */}
            <div
              role="region"
              aria-labelledby="consent-gate-title"
              className="bg-[#F4EEE4] border border-[#C78F22] rounded-xl p-5 space-y-3"
            >
              <div className="flex items-start gap-3">
                <ShieldAlert
                  className="w-5 h-5 text-[#B47D12] mt-0.5 shrink-0"
                  aria-hidden="true"
                />
                <div className="space-y-1.5">
                  <h2
                    id="consent-gate-title"
                    className="text-base font-semibold text-[#0C2E3E]"
                  >
                    This call may be recorded (California Two-Party Consent)
                  </h2>
                  <p className="text-sm text-[#26363D]">
                    California requires all parties to consent before recording.
                    Read this disclosure aloud when the call connects:
                  </p>
                  <blockquote className="p-3 bg-[#FFFFFF] border border-[#E8DED0] rounded-lg text-sm italic text-[#0C2E3E]">
                    &ldquo;Hello, this is Solvera Recuperative Care calling. This
                    call may be recorded for care coordination and quality
                    assurance. Is it alright if I record our conversation?&rdquo;
                  </blockquote>
                </div>
              </div>

              <label className="flex items-start gap-2.5 pt-2 cursor-pointer select-none">
                <input
                  id="recording-consent-checkbox"
                  type="checkbox"
                  checked={consentConfirmed}
                  disabled={isRecording}
                  onChange={(e) => setConsentConfirmed(e.target.checked)}
                  className="mt-0.5 w-4 h-4 rounded accent-[#0C2E3E] cursor-pointer"
                />
                <span className="text-sm font-medium text-[#0C2E3E]">
                  I confirm I read &ldquo;This call may be recorded&rdquo; to the
                  other party and received verbal consent.
                </span>
              </label>
            </div>

            {/* Recorder Controls */}
            <div className="bg-[#FFFFFF] border border-[#E8DED0] rounded-xl p-5 space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-4">
                <div>
                  <h2 className="text-lg font-semibold text-[#0C2E3E]">
                    Audio Recorder
                  </h2>
                  <p className="text-xs text-[#5F6F76] mt-0.5">
                    {consentConfirmed
                      ? 'Consent confirmed — ready to record.'
                      : 'Tick the recording consent checkbox above to unlock recording.'}
                  </p>
                </div>

                <div className="text-right">
                  <div
                    data-testid="recording-timer"
                    className="font-mono text-2xl font-semibold text-[#0C2E3E] tabular-nums"
                  >
                    {formatTimer(elapsedSec)}
                  </div>
                  <div className="text-xs text-[#5F6F76]">
                    {isRecording ? 'Recording in progress' : 'Elapsed duration'}
                  </div>
                </div>
              </div>

              {/* Audio Input Source Toggle */}
              <div className="flex flex-wrap items-center gap-3 pt-2 border-t border-[#E8DED0]">
                <span className="text-xs font-medium text-[#5F6F76]">
                  Audio source:
                </span>
                <button
                  type="button"
                  disabled={isRecording}
                  onClick={() => setCaptureMode('mic')}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border transition-colors ${
                    captureMode === 'mic'
                      ? 'bg-[#0C2E3E] text-[#FFFFFF] border-[#0C2E3E]'
                      : 'bg-[#FFFFFF] text-[#26363D] border-[#E8DED0] hover:bg-[#FBF8F1]'
                  }`}
                >
                  <Mic className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Microphone</span>
                </button>
                <button
                  type="button"
                  disabled={isRecording}
                  onClick={() => setCaptureMode('mic-and-system')}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border transition-colors ${
                    captureMode === 'mic-and-system'
                      ? 'bg-[#0C2E3E] text-[#FFFFFF] border-[#0C2E3E]'
                      : 'bg-[#FFFFFF] text-[#26363D] border-[#E8DED0] hover:bg-[#FBF8F1]'
                  }`}
                >
                  <MonitorSpeaker className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Mic + Softphone Speaker Audio</span>
                </button>
              </div>

              {/* Record / Stop / Upload Action Row */}
              <div className="flex flex-wrap items-center gap-3">
                {!isRecording ? (
                  <button
                    type="button"
                    disabled={!consentConfirmed || isSubmittingAudio}
                    onClick={handleStartRecording}
                    className={`inline-flex items-center gap-2 px-5 py-2.5 text-sm rounded-lg transition-colors ${
                      !consentConfirmed || isSubmittingAudio
                        ? 'bg-[#E8DED0] text-[#5F6F76] font-medium cursor-not-allowed'
                        : 'solvera-primary-btn'
                    }`}
                  >
                    <Mic className="w-4 h-4" aria-hidden="true" />
                    <span>Start Recording</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={handleStopRecording}
                    className="inline-flex items-center gap-2 px-5 py-2.5 text-sm font-semibold rounded-lg bg-[#8C3B32] text-[#FFFFFF] hover:bg-[#742F28] transition-colors"
                  >
                    <Square className="w-4 h-4" aria-hidden="true" />
                    <span>Stop &amp; Save Recording</span>
                  </button>
                )}

                <label
                  htmlFor="upload-audio-input"
                  className={`solvera-secondary-btn inline-flex items-center gap-2 px-4 py-2.5 text-sm rounded-lg cursor-pointer ${
                    isRecording || isSubmittingAudio
                      ? 'opacity-50 pointer-events-none'
                      : ''
                  }`}
                >
                  <Upload className="w-4 h-4" aria-hidden="true" />
                  <span>Upload audio</span>
                </label>
                <input
                  id="upload-audio-input"
                  type="file"
                  accept="audio/*,.webm,.mp3,.wav,.m4a,.ogg"
                  disabled={isRecording || isSubmittingAudio}
                  onChange={handleUploadAudio}
                  className="sr-only"
                />

                {targetPhone ? (
                  <a
                    href={`tel:${targetPhone.replace(/[^+\d]/g, '')}`}
                    onClick={() => initiateTwilioClickToCall(targetPhone)}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2.5 text-sm text-[#0C2E3E] hover:text-[#B47D12] font-medium"
                  >
                    <PhoneCall className="w-4 h-4" aria-hidden="true" />
                    <span className="tabular-nums">Dial {targetPhone}</span>
                  </a>
                ) : null}
              </div>

              {errorMsg ? (
                <div
                  role="alert"
                  className="p-3 rounded-lg bg-[#8C3B32]/10 border border-[#8C3B32]/30 text-xs text-[#8C3B32]"
                >
                  {errorMsg}
                </div>
              ) : null}

              {statusMsg ? (
                <div className="p-3 rounded-lg bg-[#F4EEE4] border border-[#E8DED0] flex flex-wrap items-center justify-between gap-2 text-xs text-[#0C2E3E]">
                  <span>{statusMsg}</span>
                  <button
                    type="button"
                    onClick={onNavigateToLog}
                    className="font-semibold text-[#B47D12] hover:underline"
                  >
                    View in Call Log →
                  </button>
                </div>
              ) : null}

              {latestCallForSelected ? (
                <div className="pt-4 border-t border-[#E8DED0] space-y-2">
                  <div className="flex items-center justify-between text-xs text-[#5F6F76]">
                    <span className="inline-flex items-center gap-1.5 font-medium text-[#0C2E3E]">
                      <FileAudio className="w-3.5 h-3.5 text-[#C78F22]" aria-hidden="true" />
                      Latest recording for this facility
                    </span>
                    <span className="tabular-nums">
                      Status: {latestCallForSelected.status}
                    </span>
                  </div>
                  {(latestCallForSelected.status === 'error' ||
                    latestCallForSelected.status === 'rate-limited') &&
                  latestCallForSelected.errorMessage ? (
                    <p className="text-xs text-[#8C3B32]">
                      {friendlyAnalysisError(latestCallForSelected.errorMessage)}{' '}
                      <button
                        type="button"
                        onClick={onNavigateToLog}
                        className="font-semibold text-[#B47D12] hover:underline"
                      >
                        Retry in Call Log →
                      </button>
                    </p>
                  ) : null}
                  {latestCallForSelected.audioUrl ? (
                    <RecordingPlayer src={latestCallForSelected.audioUrl} />
                  ) : null}
                </div>
              ) : null}
            </div>
          </div>

          {/* Right Column: Facility Details + Senior-Care Call Script */}
          <div className="lg:col-span-5 space-y-6">
            <div className="bg-[#FFFFFF] border border-[#E8DED0] rounded-xl p-5 space-y-3">
              <div className="text-xs font-medium text-[#B47D12]">
                {activePair.lead.category} · {activePair.lead.distanceMiles.toFixed(2)} mi from Solvera
              </div>
              <h2 className="text-xl font-semibold text-[#0C2E3E]">
                {activePair.lead.name}
              </h2>
              <dl className="grid grid-cols-1 gap-2.5 pt-2 border-t border-[#E8DED0] text-sm">
                <div>
                  <dt className="text-xs text-[#5F6F76]">Case Manager / Contact</dt>
                  <dd className="font-medium text-[#0C2E3E]">
                    {activePair.contact.caseManagerName || 'Unassigned'} —{' '}
                    {activePair.contact.title}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs text-[#5F6F76]">Phone</dt>
                  <dd className="font-mono text-xs text-[#26363D] tabular-nums">
                    {targetPhone || 'No phone saved'}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs text-[#5F6F76]">Address</dt>
                  <dd className="text-[#26363D]">
                    {activePair.lead.address || 'No address saved'}
                  </dd>
                </div>
                {activePair.contact.notes ? (
                  <div>
                    <dt className="text-xs text-[#5F6F76]">CRM Notes</dt>
                    <dd className="text-xs text-[#26363D] whitespace-pre-line">
                      {activePair.contact.notes}
                    </dd>
                  </div>
                ) : null}
              </dl>
            </div>

            {/* Senior Recuperative Care Call Script */}
            <div className="bg-[#FFFFFF] border border-[#E8DED0] rounded-xl p-5 space-y-3">
              <h2 className="text-lg font-semibold text-[#0C2E3E]">
                Senior Referral Call Script
              </h2>
              <ol className="space-y-3 text-sm text-[#26363D] list-decimal list-inside">
                <li>
                  <strong className="text-[#0C2E3E]">Consent &amp; Intro:</strong>{' '}
                  Read the recording disclosure above, then introduce Solvera
                  Recuperative Care at 9275 Van Ruiten St in Bellflower.
                </li>
                <li>
                  <strong className="text-[#0C2E3E]">Senior Focus:</strong>{' '}
                  Highlight safe post-discharge recovery beds for medically
                  stable seniors (60+) facing housing instability, medication
                  coordination, or follow-up care needs.
                </li>
                <li>
                  <strong className="text-[#0C2E3E]">Qualify Volume:</strong>{' '}
                  Ask how many senior patients each month need a safe step-down
                  place to recover before returning home or to assisted living.
                </li>
                <li>
                  <strong className="text-[#0C2E3E]">Next Step:</strong>{' '}
                  Confirm the case manager&rsquo;s direct email/fax for bed
                  availability updates and agree on a follow-up date.
                </li>
              </ol>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
