import test from 'node:test';
import assert from 'node:assert/strict';
import {
  calculateBackoffMs,
  friendlyAnalysisError,
  CallAnalysisQueue,
  normalizeAnalyzedCallPayload,
  parseGeminiError,
} from './callQueue';

test('calculateBackoffMs respects retryAfterSec and caps exponential backoff', () => {
  assert.equal(calculateBackoffMs(0, 5), 5000);
  assert.equal(calculateBackoffMs(0, undefined, 2000), 2000);
  assert.equal(calculateBackoffMs(2, undefined, 2000), 8000);
  assert.equal(calculateBackoffMs(10, 90), 60_000);
});

test('parseGeminiError identifies 429 rate-limit and 503 busy errors cleanly', () => {
  const rateErr = parseGeminiError(
    429,
    JSON.stringify({ error: 'RESOURCE_EXHAUSTED: quota exceeded', retryAfterSec: 12 }),
  );
  assert.equal(rateErr.isRateLimited, true);
  assert.equal(rateErr.retryAfterSec, 12);

  const serverErr = parseGeminiError(400, JSON.stringify({ error: 'Bad audio format' }));
  assert.equal(serverErr.isRateLimited, false);
  assert.equal(serverErr.message, 'Bad audio format');

  const tooLarge = parseGeminiError(413, 'FUNCTION_PAYLOAD_TOO_LARGE');
  assert.equal(tooLarge.isRateLimited, false);
  assert.match(tooLarge.message, /too large/);
});

test('normalizeAnalyzedCallPayload provides clean defaults for missing fields', () => {
  const normalized = normalizeAnalyzedCallPayload({
    transcript: '[00:00] Agent: Hello',
    threeSentenceSummary: 'Brief call summary.',
    keyPoints: ['Bullet one', ''],
    isPotentialReferralSource: 'yes - high volume',
  });
  assert.equal(normalized.summary.isPotentialReferralSource, 'Yes');
  assert.deepEqual(normalized.summary.keyPoints, ['Bullet one']);
  assert.equal(normalized.summary.caseManagerName, 'Not stated');
});

test('CallAnalysisQueue retries rate-limited calls with backoff and completes sequentially', async () => {
  const statuses: string[] = [];
  let completedId = '';
  let attempts = 0;

  const queue = new CallAnalysisQueue({
    sleep: async () => {},
    analyzeRequest: async () => {
      attempts += 1;
      if (attempts === 1) {
        return new Response(
          JSON.stringify({ error: 'RESOURCE_EXHAUSTED', retryAfterSec: 1 }),
          { status: 429 },
        );
      }
      return new Response(
        JSON.stringify({
          transcript: '[00:00] Agent: Hi\n[00:03] Contact: Hello',
          summary: {
            threeSentenceSummary: 'Summary here.',
            keyPoints: ['Point A'],
            caseManagerName: 'Jane Doe',
            caseManagerTitle: 'Discharge Planner',
            isPotentialReferralSource: 'Yes',
            referralReason: 'Discharges seniors weekly',
            nextAction: 'Send brochure',
            followUpDate: '2026-12-24',
          },
        }),
        { status: 200 },
      );
    },
    onStatus: (_callId, status) => {
      statuses.push(status);
    },
    onComplete: (callId) => {
      completedId = callId;
    },
  });

  queue.enqueue({
    callId: 'call-test-1',
    facilityName: 'Test SNF',
    audioBase64: 'ZmFrZQ==',
    mimeType: 'audio/webm',
    maxRetries: 2,
  });

  // Allow async queue loop to finish
  await new Promise((r) => setTimeout(r, 30));

  assert.equal(attempts, 2);
  assert.equal(completedId, 'call-test-1');
  assert.deepEqual(statuses, ['queued', 'processing', 'rate-limited', 'processing', 'completed']);
});

test('Gemini billing and key errors become plain next steps', () => {
  const billing = parseGeminiError(403, JSON.stringify({ error: '403 The Gemini API free tier is not available for this project. To use the Gemini API, please set up billing to upgrade to the paid tier at https://aistudio.google.com/billing.' }));
  assert.equal(billing.isRateLimited, false);
  assert.match(billing.message, /needs billing turned on/);
  assert.match(billing.message, /Your recording is saved/);
  assert.match(friendlyAnalysisError('API_KEY_INVALID: API key not valid'), /not valid/);
  assert.match(friendlyAnalysisError('400 API error occurred: {"httpMeta":{}}'), /error 400/);
  assert.equal(friendlyAnalysisError('Something else'), 'Something else');
});
