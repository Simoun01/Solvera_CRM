import { GoogleGenAI } from '@google/genai';
import { requireAuth } from './auth.js';

// Combined Gemini Flash audio transcription + referral summary endpoint (1 request per call to conserve free-tier quota)
export const analyzeHandler = requireAuth('POST', async (req, res) => {
  if (!process.env.GEMINI_API_KEY) {
    res.status(500).json({
      error:
        'GEMINI_API_KEY is not configured on the server. Add it as an environment variable to enable AI transcription and summarization.',
    });
    return;
  }

  const audioBase64 =
    typeof req.body?.audioBase64 === 'string' ? req.body.audioBase64.trim() : '';
  const mimeType =
    typeof req.body?.mimeType === 'string' && req.body.mimeType.trim()
      ? req.body.mimeType.trim()
      : 'audio/webm';
  const facilityName =
    typeof req.body?.facilityName === 'string'
      ? req.body.facilityName.trim()
      : 'Facility';

  if (!audioBase64) {
    res.status(400).json({ error: 'Audio payload is required.' });
    return;
  }

  const combinedPrompt = [
    `You are assisting Solvera Recuperative Care (9275 Van Ruiten St, Bellflower, CA 90706), a recuperative care facility focused on senior patients.`,
    `Facility called: ${facilityName}.`,
    '',
    'Perform BOTH tasks in one response based strictly on the provided audio:',
    '1) Transcribe this call. Label speakers as Agent and Contact. Return clean, timestamped turns (e.g. "[00:00] Agent: ...").',
    '2) From this call transcript, produce:',
    '   (1) a 3-sentence summary,',
    '   (2) key points as bullets,',
    "   (3) the case manager's name/title if stated (or 'Not stated'),",
    '   (4) whether they are a potential referral source for recuperative care ("Yes", "No", or "Unclear") with a brief reason,',
    '   (5) the agreed next action and any follow-up date (YYYY-MM-DD if stated, or "Not specified").',
  ].join('\n');

  try {
    const ai = new GoogleGenAI({
      apiKey: process.env.GEMINI_API_KEY,
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    });
    const interaction = await ai.interactions.create({
      model: 'gemini-4-hydrogen',
      input: [
        {
          type: 'audio',
          mime_type: mimeType,
          data: audioBase64,
        },
        {
          type: 'text',
          text: combinedPrompt,
        },
      ],
      system_instruction:
        'You transcribe and summarize healthcare referral outreach calls accurately and concisely. Never invent details that were not spoken in the audio.',
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: {
          type: 'object',
          properties: {
            transcript: {
              type: 'string',
              description:
                'Clean timestamped transcript with speakers labeled Agent and Contact.',
            },
            threeSentenceSummary: {
              type: 'string',
              description: 'Exactly a 3-sentence summary of the call.',
            },
            keyPoints: {
              type: 'array',
              items: { type: 'string' },
              description: 'Concise bullet key points from the call.',
            },
            caseManagerName: {
              type: 'string',
              description: 'Case manager name if stated, otherwise "Not stated".',
            },
            caseManagerTitle: {
              type: 'string',
              description: 'Case manager title if stated, otherwise "Not stated".',
            },
            isPotentialReferralSource: {
              type: 'string',
              description: 'One of "Yes", "No", or "Unclear".',
            },
            referralReason: {
              type: 'string',
              description:
                'Brief explanation for referral source assessment.',
            },
            nextAction: {
              type: 'string',
              description: 'Agreed next step after the call.',
            },
            followUpDate: {
              type: 'string',
              description: 'Agreed follow-up date (YYYY-MM-DD) or "Not specified".',
            },
          },
          required: [
            'transcript',
            'threeSentenceSummary',
            'keyPoints',
            'caseManagerName',
            'caseManagerTitle',
            'isPotentialReferralSource',
            'referralReason',
            'nextAction',
            'followUpDate',
          ],
        },
      },
      store: false,
    });

    const rawText = interaction.output_text?.trim();
    if (!rawText) {
      res.status(502).json({
        error: 'Gemini returned an empty response for this audio recording.',
      });
      return;
    }

    const parsed = JSON.parse(rawText);

    const refLower = (parsed.isPotentialReferralSource || '').toLowerCase();
    const referralStatus = refLower.startsWith('yes')
      ? 'Yes'
      : refLower.startsWith('no')
        ? 'No'
        : 'Unclear';

    res.json({
      transcript: parsed.transcript?.trim() || 'No speech detected.',
      summary: {
        threeSentenceSummary:
          parsed.threeSentenceSummary?.trim() || 'Summary unavailable.',
        keyPoints: Array.isArray(parsed.keyPoints)
          ? parsed.keyPoints.filter(Boolean)
          : [],
        caseManagerName: parsed.caseManagerName?.trim() || 'Not stated',
        caseManagerTitle: parsed.caseManagerTitle?.trim() || 'Not stated',
        isPotentialReferralSource: referralStatus,
        referralReason: parsed.referralReason?.trim() || 'Not specified',
        nextAction: parsed.nextAction?.trim() || 'Follow up with facility',
        followUpDate: parsed.followUpDate?.trim() || 'Not specified',
      },
    });
  } catch (err) {
    const message = err?.message || 'Gemini call analysis failed.';
    // A Gemini 401 is a server key problem; our own 401 means "sign in again"
    const status =
      typeof err?.status === 'number'
        ? err.status === 401
          ? 500
          : err.status
        : message.includes('RESOURCE_EXHAUSTED') || message.includes('429')
          ? 429
          : message.includes('PERMISSION_DENIED') || message.includes('403')
            ? 403
            : message.includes('API_KEY_INVALID')
              ? 400
              : 500;

    res.status(status).json({
      error: message,
      retryAfterSec: status === 429 ? 10 : undefined,
    });
  }
});
