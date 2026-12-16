import { ProviderError } from '../plan/errors.js';
import { LIMITS } from '../plan/validatePlan.js';
import { SUGGESTION_LIMITS } from '../plan/validateSuggestions.js';

export const DEFAULT_OPENAI_MODEL = 'gpt-4o-mini';

const API_URL = 'https://api.openai.com/v1/chat/completions';

/**
 * Structured-output schemas. Deliberately constrained to types and enums only:
 * strict mode does not reliably honour length/range keywords, so every bound is
 * enforced by the validators instead. The schema shapes the response; the
 * validator is what guarantees it.
 */
const PLAN_SCHEMA = {
  name: 'task_plan',
  strict: true,
  schema: {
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
  },
};

const SUGGESTIONS_SCHEMA = {
  name: 'brain_dump_suggestions',
  strict: true,
  schema: {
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
            dueAt: { type: ['string', 'null'] },
            scheduledDate: { type: ['string', 'null'] },
            reminderAt: { type: ['string', 'null'] },
          },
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
 * @param {{apiKey: string, model?: string, fetchImpl?: typeof fetch}} options
 */
export function createOpenAiProvider({ apiKey, model = DEFAULT_OPENAI_MODEL, fetchImpl = fetch }) {
  if (!apiKey) throw new Error('createOpenAiProvider requires an apiKey');

  async function request({ systemPrompt, userContent, schema, signal }) {
    let response;
    try {
      response = await fetchImpl(API_URL, {
        method: 'POST',
        signal,
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          model,
          temperature: 0.2,
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: userContent },
          ],
          response_format: { type: 'json_schema', json_schema: schema },
        }),
      });
    } catch (err) {
      // Let an abort propagate: the service maps it to AI_TIMEOUT.
      if (err?.name === 'AbortError') throw err;
      throw new ProviderError('outage', 'Could not reach the OpenAI API.', { cause: err });
    }

    if (!response.ok) throw httpFailure(response.status);

    let envelope;
    try {
      envelope = await response.json();
    } catch (err) {
      throw new ProviderError('output', 'OpenAI returned a non-JSON response.', { cause: err });
    }

    const message = envelope?.choices?.[0]?.message;
    if (message?.refusal) {
      throw new ProviderError('output', 'OpenAI declined to produce a response.');
    }

    const content = message?.content;
    if (typeof content !== 'string' || content.trim() === '') {
      throw new ProviderError('output', 'OpenAI returned an empty completion.');
    }

    try {
      return JSON.parse(content);
    } catch (err) {
      throw new ProviderError('output', 'OpenAI returned malformed JSON.', { cause: err });
    }
  }

  return {
    name: 'openai',
    model,

    /** @param {{goal: string, context?: string, signal: AbortSignal}} input */
    generatePlan({ goal, context, signal }) {
      return request({
        systemPrompt: PLAN_SYSTEM_PROMPT,
        schema: PLAN_SCHEMA,
        userContent: context
          ? `Goal:\n${goal}\n\nAdditional context:\n${context}`
          : `Goal:\n${goal}`,
        signal,
      });
    },

    /** @param {{text: string, context?: string, signal: AbortSignal}} input */
    generateSuggestions({ text, context, signal }) {
      return request({
        systemPrompt: SUGGESTIONS_SYSTEM_PROMPT,
        schema: SUGGESTIONS_SCHEMA,
        userContent: context
          ? `Brain dump:\n${text}\n\nAdditional context:\n${context}`
          : `Brain dump:\n${text}`,
        signal,
      });
    },
  };
}

function httpFailure(status) {
  if (status === 401 || status === 403) {
    return new ProviderError('auth', 'OpenAI rejected the configured API key.');
  }
  if (status === 429) {
    return new ProviderError('outage', 'OpenAI is rate limiting this API key.');
  }
  if (status >= 500) {
    return new ProviderError('outage', `OpenAI returned ${status}.`);
  }
  // Other 4xx means our request was unacceptable — typically an unknown model
  // or a payload the account cannot use. An operator has to fix that.
  return new ProviderError('config', `OpenAI rejected the request (${status}).`);
}
