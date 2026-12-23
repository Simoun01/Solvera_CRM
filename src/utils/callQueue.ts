import type { CallSummary } from '../types';
import { apiFetch } from './api';

export interface AnalyzedCallResult {
  transcript: string;
  summary: CallSummary;
}

export interface ParsedApiError {
  isRateLimited: boolean;
  retryAfterSec?: number;
  message: string;
}

export function calculateBackoffMs(
  attempt: number,
  retryAfterSec?: number,
  baseMs = 2500,
): number {
  if (typeof retryAfterSec === 'number' && retryAfterSec > 0) {
    return Math.min(retryAfterSec * 1000, 60_000);
  }
  const exponential = baseMs * Math.pow(2, Math.max(0, attempt));
  return Math.min(exponential, 30_000);
}

export function parseGeminiError(
  httpStatus: number,
  rawBody: string,
): ParsedApiError {
  if (httpStatus === 413) {
    return {
      isRateLimited: false,
      message:
        'This recording is too large to analyze (the limit on Vercel is about 3.3 MB). Download the audio, then upload a shorter or compressed copy.',
    };
  }

  let parsedMessage = '';
  let retryAfterSec: number | undefined;

  try {
    const json = JSON.parse(rawBody) as {
      error?: string;
      retryAfterSec?: number;
    };
    if (json.error) parsedMessage = json.error;
    if (typeof json.retryAfterSec === 'number') {
      retryAfterSec = json.retryAfterSec;
    }
  } catch {
    parsedMessage = rawBody.trim();
  }

  const lower = parsedMessage.toLowerCase();
  const isRateLimited =
    httpStatus === 429 ||
    lower.includes('resource_exhausted') ||
    lower.includes('rate limit') ||
    lower.includes('quota');

  if (isRateLimited) {
    return {
      isRateLimited: true,
      retryAfterSec: retryAfterSec ?? 8,
      message:
        'Gemini rate limit reached. Waiting a moment, then retrying automatically.',
    };
  }

  if (httpStatus === 503 || httpStatus === 502) {
    return {
      isRateLimited: true,
      retryAfterSec: 4,
      message: 'Gemini service is temporarily busy. Retrying automatically.',
    };
  }

  return {
    isRateLimited: false,
    message: friendlyAnalysisError(parsedMessage || `Analysis request failed (HTTP ${httpStatus}).`),
  };
}

/** Turns Google's error text into a plain explanation of what to do next. */
export function friendlyAnalysisError(message: string): string {
  const lower = message.toLowerCase();
  if (lower.includes('free tier is not available') || lower.includes('billing')) {
    return 'The AI summary needs billing turned on for the Google Gemini account behind GEMINI_API_KEY (Google does not allow free use for that project). Your recording is saved. Turn on billing at aistudio.google.com/billing, or put a different GEMINI_API_KEY in Vercel and redeploy, then click Retry AI Analysis.';
  }
  if (lower.includes('api_key_invalid') || lower.includes('api key not valid')) {
    return 'The GEMINI_API_KEY in Vercel is not valid. Create a new key at aistudio.google.com/apikey, update it in Vercel, redeploy, then click Retry AI Analysis. Your recording is saved.';
  }
  const sdkError = message.match(/^(4\d\d) API error occurred/);
  if (sdkError) {
    return `Google Gemini refused the request (error ${sdkError[1]}). This usually means the GEMINI_API_KEY in Vercel is wrong or has no access. Check the key at aistudio.google.com/apikey, update it in Vercel, redeploy, then click Retry AI Analysis. Your recording is saved.`;
  }
  if (lower.includes('gemini_api_key is not configured')) {
    return 'AI summaries are not set up yet: add GEMINI_API_KEY in Vercel (Settings → Environment Variables), redeploy, then click Retry AI Analysis. Your recording is saved.';
  }
  return message;
}

export function normalizeAnalyzedCallPayload(
  raw: Partial<{
    transcript: string;
    threeSentenceSummary: string;
    keyPoints: string[];
    caseManagerName: string;
    caseManagerTitle: string;
    isPotentialReferralSource: string;
    referralReason: string;
    nextAction: string;
    followUpDate: string;
  }>,
): AnalyzedCallResult {
  const refStatus = (raw.isPotentialReferralSource || '').trim().toLowerCase();
  let normalizedStatus: 'Yes' | 'No' | 'Unclear' = 'Unclear';
  if (refStatus === 'yes' || refStatus.startsWith('yes')) {
    normalizedStatus = 'Yes';
  } else if (refStatus === 'no' || refStatus.startsWith('no')) {
    normalizedStatus = 'No';
  }

  const keyPoints = Array.isArray(raw.keyPoints)
    ? raw.keyPoints.map((b) => String(b).trim()).filter(Boolean)
    : [];

  return {
    transcript: (raw.transcript || '').trim() || 'No speech detected in recording.',
    summary: {
      threeSentenceSummary:
        (raw.threeSentenceSummary || '').trim() ||
        'Call analyzed, but a summary could not be extracted.',
      keyPoints,
      caseManagerName: (raw.caseManagerName || '').trim() || 'Not stated',
      caseManagerTitle: (raw.caseManagerTitle || '').trim() || 'Not stated',
      isPotentialReferralSource: normalizedStatus,
      referralReason: (raw.referralReason || '').trim() || 'Not specified',
      nextAction: (raw.nextAction || '').trim() || 'Follow up with facility',
      followUpDate: (raw.followUpDate || '').trim() || 'Not specified',
    },
  };
}

export interface QueuedCallJob {
  callId: string;
  facilityName: string;
  audioBase64: string;
  mimeType: string;
  maxRetries?: number;
}

export interface QueueCallbacks {
  onStatus: (
    callId: string,
    status: 'queued' | 'processing' | 'rate-limited' | 'completed' | 'error',
    info?: { errorMessage?: string; retryCount?: number },
  ) => void;
  onComplete: (callId: string, result: AnalyzedCallResult) => void;
  sleep?: (ms: number) => Promise<void>;
  analyzeRequest?: (job: QueuedCallJob) => Promise<Response>;
}

export class CallAnalysisQueue {
  private queue: QueuedCallJob[] = [];
  private running = false;
  private callbacks: QueueCallbacks;

  constructor(callbacks: QueueCallbacks) {
    this.callbacks = callbacks;
  }

  enqueue(job: QueuedCallJob): void {
    this.queue.push(job);
    this.callbacks.onStatus(job.callId, 'queued');
    void this.processNext();
  }

  get pendingCount(): number {
    return this.queue.length + (this.running ? 1 : 0);
  }

  private async processNext(): Promise<void> {
    if (this.running || this.queue.length === 0) return;
    this.running = true;

    const job = this.queue.shift()!;
    const maxRetries = job.maxRetries ?? 3;
    const sleep =
      this.callbacks.sleep ??
      ((ms: number) => new Promise((r) => setTimeout(r, ms)));

    let attempt = 0;
    let finished = false;

    while (!finished) {
      this.callbacks.onStatus(job.callId, 'processing', { retryCount: attempt });
      try {
        const res = this.callbacks.analyzeRequest
          ? await this.callbacks.analyzeRequest(job)
          : await apiFetch('/api/calls/analyze', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                facilityName: job.facilityName,
                audioBase64: job.audioBase64,
                mimeType: job.mimeType,
              }),
            });

        if (!res.ok) {
          const text = await res.text();
          const parsed = parseGeminiError(res.status, text);
          if (parsed.isRateLimited && attempt < maxRetries) {
            const waitMs = calculateBackoffMs(attempt, parsed.retryAfterSec);
            attempt += 1;
            this.callbacks.onStatus(job.callId, 'rate-limited', {
              errorMessage: `${parsed.message} Retry ${attempt}/${maxRetries} in ${Math.ceil(waitMs / 1000)}s.`,
              retryCount: attempt,
            });
            await sleep(waitMs);
            continue;
          }
          this.callbacks.onStatus(job.callId, 'error', {
            errorMessage: parsed.message,
            retryCount: attempt,
          });
          finished = true;
          break;
        }

        const data = (await res.json()) as AnalyzedCallResult;
        this.callbacks.onComplete(job.callId, data);
        this.callbacks.onStatus(job.callId, 'completed', { retryCount: attempt });
        finished = true;
      } catch (err) {
        if (attempt < maxRetries) {
          const waitMs = calculateBackoffMs(attempt);
          attempt += 1;
          this.callbacks.onStatus(job.callId, 'rate-limited', {
            errorMessage: `Network interruption. Retrying (${attempt}/${maxRetries})...`,
            retryCount: attempt,
          });
          await sleep(waitMs);
          continue;
        }
        this.callbacks.onStatus(job.callId, 'error', {
          errorMessage:
            err instanceof Error ? err.message : 'Unexpected transcription error.',
          retryCount: attempt,
        });
        finished = true;
      }
    }

    this.running = false;
    void this.processNext();
  }
}
