import { ProviderError } from '../plan/errors.js';
import { LIMITS } from '../plan/validatePlan.js';
import { SUGGESTION_LIMITS } from '../plan/validateSuggestions.js';

export const DEFAULT_GEMINI_MODEL = 'gemini-3.5-flash-lite';

const API_BASE = 'https://generativelanguage.googleapis.com/v1beta/models';

/**
 * Structured-output schemas.
 *
 * Only types, enums and object shape are declared. Google's docs advise
 * leaving bounds (minItems/maxItems, numeric ranges) out of the schema and
 * validating them in application code, which the validators already do for
 * every field — the schema shapes the response, the validator guarantees it.
 */
const PLAN_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['tasks'],
  properties: {
    tasks: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: [
          'id',
          'title',
          'description',
          'durationMinutes',
          'priority',
          'order',
          'dependsOn',
          'scheduledDate',
          'reminderAt',
        ],
        properties: {
          id: { type: 'string' },
          title: { type: 'string' },
          description: { type: 'string' },
          durationMinutes: { type: 'integer' },
          priority: { type: 'string', enum: ['low', 'medium', 'high'] },
          order: { type: 'integer' },
          dependsOn: { type: 'array', items: { type: 'string' } },
          // Nullable: set only when the goal text states a day or a time.
          scheduledDate: { type: ['string', 'null'] },
          reminderAt: { type: ['string', 'null'] },
        },
      },
    },
  },
};

const SUGGESTIONS_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['suggestions'],
  properties: {
    suggestions: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: [
          'id',
          'title',
          'description',
          'priority',
          'durationMinutes',
          'dueAt',
          'scheduledDate',
          'reminderAt',
        ],
        properties: {
          id: { type: 'string' },
          title: { type: 'string' },
          description: { type: 'string' },
          priority: { type: 'string', enum: ['low', 'medium', 'high'] },
          durationMinutes: { type: 'integer' },
          // Nullable: a due date is set only when the user states one.
          dueAt: { type: ['string', 'null'] },
          scheduledDate: { type: ['string', 'null'] },
          reminderAt: { type: ['string', 'null'] },
        },
      },
    },
  },
};

const PLAN_SYSTEM_PROMPT = [
  'You decompose a goal into a short, concrete, ordered plan of actionable tasks.',
  '',
  'Rules:',
  `- Produce between ${LIMITS.MIN_TASKS} and ${LIMITS.MAX_TASKS} tasks. Fewer is better than padding.`,
  '- "id" is a short slug, lowercase letters, digits and hyphens only, e.g. "step-1". Unique within the plan.',
  `- "title" is an imperative phrase of at most ${LIMITS.MAX_TITLE} characters.`,
  `- "description" adds useful specifics in at most ${LIMITS.MAX_DESCRIPTION} characters. Use "" if the title says enough.`,
  `- "durationMinutes" is a realistic positive whole number of minutes, at most ${LIMITS.MAX_DURATION}.`,
  '- "priority" is exactly one of low, medium, high.',
  '- "order" numbers the tasks 1, 2, 3, ... in the sequence they should be done, with no gaps or repeats.',
  '- "dependsOn" lists the ids of tasks that must be finished first. It may be empty.',
  '  Every id listed must belong to a task with a STRICTLY LOWER "order" than this task.',
  '  Never list a task itself, a later task, or an id that is not in the plan.',
  '- "scheduledDate" MUST be null unless the text names the day the work should happen.',
  '  When it does, give a YYYY-MM-DD calendar date. It is the intended work day, not a deadline.',
  '- "reminderAt" MUST be null unless the text asks to be reminded at a specific time.',
  '  When it does, give a full ISO-8601 instant in the future. Never guess either field.',
].join('\n');

const SUGGESTIONS_SYSTEM_PROMPT = [
  'You turn an unstructured brain dump into a list of distinct, actionable tasks.',
  '',
  'Rules:',
  `- Produce between ${SUGGESTION_LIMITS.MIN} and ${SUGGESTION_LIMITS.MAX} suggestions, one per distinct intent.`,
  '- Do not invent work the text does not mention, and do not merge unrelated items.',
  '- "id" is a short slug, lowercase letters, digits and hyphens only, e.g. "item-1". Unique within the list.',
  `- "title" is an imperative phrase of at most ${SUGGESTION_LIMITS.MAX_TITLE} characters.`,
  `- "description" captures remaining detail from the text in at most ${SUGGESTION_LIMITS.MAX_DESCRIPTION} characters. Use "" if the title says enough.`,
  `- "durationMinutes" is a realistic positive whole number of minutes, at most ${SUGGESTION_LIMITS.MAX_DURATION}.`,
  '- "priority" is exactly one of low, medium, high, inferred from how the text describes urgency.',
  '- "dueAt" MUST be null unless the text explicitly states a date or deadline.',
  '  When it does, give a full ISO-8601 instant. Never guess, and never infer one from vague words like "soon".',
  '- "scheduledDate" MUST be null unless the text names the day the work should happen.',
  '  When it does, give a YYYY-MM-DD calendar date. It is the intended work day, not a deadline.',
  '- "reminderAt" MUST be null unless the text asks to be reminded at a specific time.',
  '  When it does, give a full ISO-8601 instant in the future. Never guess either field.',
].join('\n');

/**
 * Builds a generateContent request body.
 *
 * The REST reference documents the schema under `responseFormat.text`, with
 * `mimeType` as the enum `APPLICATION_JSON`. (`responseJsonSchema` is the
 * client-SDK spelling and is marked an internal detail in the REST docs.)
 */
function buildBody({ systemPrompt, userContent, schema }) {
  return {
    systemInstruction: { parts: [{ text: systemPrompt }] },
    contents: [{ role: 'user', parts: [{ text: userContent }] }],
    generationConfig: {
      temperature: 0.2,
      responseFormat: {
        text: { mimeType: 'APPLICATION_JSON', schema },
      },
    },
  };
}

/** Exported so the plan wire format can be asserted without a network call. */
export function buildGenerateContentBody({ goal, context }) {
  return buildBody({
    systemPrompt: PLAN_SYSTEM_PROMPT,
    schema: PLAN_SCHEMA,
    userContent: context
      ? `Goal:\n${goal}\n\nAdditional context:\n${context}`
      : `Goal:\n${goal}`,
  });
}

/** Exported so the brain-dump wire format can be asserted without a network call. */
export function buildBrainDumpBody({ text, context }) {
  return buildBody({
    systemPrompt: SUGGESTIONS_SYSTEM_PROMPT,
    schema: SUGGESTIONS_SCHEMA,
    userContent: context
      ? `Brain dump:\n${text}\n\nAdditional context:\n${context}`
      : `Brain dump:\n${text}`,
  });
}

/**
 * Minimal Gemini provider over the REST generateContent endpoint.
 *
 * The API key travels in the x-goog-api-key header, never in the query string,
 * and is never logged.
 *
 * @param {{apiKey: string, model?: string, fetchImpl?: typeof fetch}} options
 */
export function createGeminiProvider({
  apiKey,
  model = DEFAULT_GEMINI_MODEL,
  fetchImpl = fetch,
}) {
  if (!apiKey) throw new Error('createGeminiProvider requires an apiKey');

  const url = `${API_BASE}/${encodeURIComponent(model)}:generateContent`;

  async function request(body, signal) {
    let response;
    try {
      response = await fetchImpl(url, {
        method: 'POST',
        signal,
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': apiKey,
        },
        body: JSON.stringify(body),
      });
    } catch (err) {
      // Let an abort propagate: the service maps it to AI_TIMEOUT.
      if (err?.name === 'AbortError') throw err;
      throw new ProviderError('outage', 'Could not reach the Gemini API.', { cause: err });
    }

    if (!response.ok) throw httpFailure(response.status);

    let envelope;
    try {
      envelope = await response.json();
    } catch (err) {
      throw new ProviderError('output', 'Gemini returned a non-JSON response.', { cause: err });
    }

    const blockReason = envelope?.promptFeedback?.blockReason;
    if (blockReason) {
      throw new ProviderError('output', `Gemini blocked the prompt (${blockReason}).`);
    }

    const candidate = envelope?.candidates?.[0];
    if (!candidate) {
      throw new ProviderError('output', 'Gemini returned no candidates.');
    }
    // STOP is the normal completion. Anything else means the response was cut
    // short or filtered, so the payload cannot be trusted.
    if (candidate.finishReason && candidate.finishReason !== 'STOP') {
      throw new ProviderError('output', `Gemini stopped early (${candidate.finishReason}).`);
    }

    const text = candidate.content?.parts?.map((part) => part?.text ?? '').join('');
    if (typeof text !== 'string' || text.trim() === '') {
      throw new ProviderError('output', 'Gemini returned an empty completion.');
    }

    try {
      return JSON.parse(text);
    } catch (err) {
      throw new ProviderError('output', 'Gemini returned malformed JSON.', { cause: err });
    }
  }

  return {
    name: 'gemini',
    model,

    /** @param {{goal: string, context?: string, signal: AbortSignal}} input */
    generatePlan({ goal, context, signal }) {
      return request(buildGenerateContentBody({ goal, context }), signal);
    },

    /** @param {{text: string, context?: string, signal: AbortSignal}} input */
    generateSuggestions({ text, context, signal }) {
      return request(buildBrainDumpBody({ text, context }), signal);
    },
  };
}

function httpFailure(status) {
  if (status === 401 || status === 403) {
    return new ProviderError('auth', 'Gemini rejected the configured API key.');
  }
  if (status === 429) {
    // Free-tier quota exhaustion lands here; it resets, so it is transient.
    return new ProviderError('outage', 'Gemini quota or rate limit exceeded.');
  }
  if (status >= 500) {
    return new ProviderError('outage', `Gemini returned ${status}.`);
  }
  // 400 INVALID_ARGUMENT covers an invalid key, an unknown model and a schema
  // the API will not accept — all of which an operator has to fix.
  return new ProviderError('config', `Gemini rejected the request (${status}).`);
}
