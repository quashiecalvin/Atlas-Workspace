import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { createProvider } from '../src/ai/index.js';
import {
  DEFAULT_GEMINI_MODEL,
  buildGenerateContentBody,
  createGeminiProvider,
} from '../src/ai/gemini.js';
import { ProviderError } from '../src/plan/errors.js';
import { createPlanService } from '../src/plan/service.js';
import { samplePlanPayload, silentLogger } from './helpers.js';

const API_KEY = 'test-key-never-logged';

/** Captures the single fetch call and returns a canned response. */
function stubFetch(response) {
  const calls = [];
  const impl = async (url, init) => {
    calls.push({ url, init });
    return typeof response === 'function' ? response({ url, init }) : response;
  };
  impl.calls = calls;
  return impl;
}

/** A Gemini generateContent envelope wrapping the given JSON text. */
function geminiResponse(payload, overrides = {}) {
  return {
    ok: true,
    status: 200,
    async json() {
      return {
        candidates: [
          {
            finishReason: 'STOP',
            content: { parts: [{ text: JSON.stringify(payload) }] },
          },
        ],
        ...overrides,
      };
    },
  };
}

function errorResponse(status) {
  return { ok: false, status, async json() { return { error: { code: status } }; } };
}

const request = { goal: 'Prepare for my first 10K', signal: new AbortController().signal };

describe('buildGenerateContentBody', () => {
  it('asks for JSON via responseFormat.text with the APPLICATION_JSON enum', () => {
    const body = buildGenerateContentBody({ goal: 'Run a 10K' });
    const format = body.generationConfig.responseFormat.text;

    assert.equal(format.mimeType, 'APPLICATION_JSON');
    assert.equal(format.schema.type, 'object');
    assert.deepEqual(format.schema.required, ['tasks']);
    assert.equal(format.schema.properties.tasks.type, 'array');
  });

  it('declares every contract field on each task, with the priority enum', () => {
    const { schema } = buildGenerateContentBody({ goal: 'Run a 10K' }).generationConfig
      .responseFormat.text;
    const item = schema.properties.tasks.items;

    assert.deepEqual(item.required.sort(), [
      'dependsOn',
      'description',
      'durationMinutes',
      'id',
      'order',
      'priority',
      'reminderAt',
      'scheduledDate',
      'title',
    ]);
    assert.deepEqual(item.properties.priority.enum, ['low', 'medium', 'high']);
    assert.equal(item.properties.durationMinutes.type, 'integer');
    assert.equal(item.properties.order.type, 'integer');
    assert.equal(item.properties.dependsOn.items.type, 'string');
  });

  it('sends the goal, and the context only when present', () => {
    const without = buildGenerateContentBody({ goal: 'Run a 10K' });
    assert.match(without.contents[0].parts[0].text, /Goal:\nRun a 10K/);
    assert.doesNotMatch(without.contents[0].parts[0].text, /Additional context/);

    const withContext = buildGenerateContentBody({ goal: 'Run a 10K', context: 'bad knee' });
    assert.match(withContext.contents[0].parts[0].text, /Additional context:\nbad knee/);
  });

  it('carries the decomposition rules as a system instruction', () => {
    const body = buildGenerateContentBody({ goal: 'Run a 10K' });
    assert.match(body.systemInstruction.parts[0].text, /STRICTLY LOWER/);
  });
});

describe('createGeminiProvider — request wiring', () => {
  it('POSTs to the generateContent endpoint for the configured model', async () => {
    const fetchImpl = stubFetch(geminiResponse(samplePlanPayload()));
    const provider = createGeminiProvider({ apiKey: API_KEY, model: 'gemini-3.5-flash-lite', fetchImpl });

    await provider.generatePlan(request);

    const { url, init } = fetchImpl.calls[0];
    assert.equal(
      url,
      'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent',
    );
    assert.equal(init.method, 'POST');
  });

  it('sends the key in the x-goog-api-key header and never in the URL', async () => {
    const fetchImpl = stubFetch(geminiResponse(samplePlanPayload()));
    const provider = createGeminiProvider({ apiKey: API_KEY, fetchImpl });

    await provider.generatePlan(request);

    const { url, init } = fetchImpl.calls[0];
    assert.equal(init.headers['x-goog-api-key'], API_KEY);
    assert.equal(init.headers.Authorization, undefined);
    assert.doesNotMatch(url, /key=/);
    assert.equal(url.includes(API_KEY), false, 'the API key must never reach the URL');
  });

  it('defaults to gemini-3.5-flash-lite', async () => {
    const fetchImpl = stubFetch(geminiResponse(samplePlanPayload()));
    const provider = createGeminiProvider({ apiKey: API_KEY, fetchImpl });

    assert.equal(provider.model, DEFAULT_GEMINI_MODEL);
    assert.equal(DEFAULT_GEMINI_MODEL, 'gemini-3.5-flash-lite');
    await provider.generatePlan(request);
    assert.match(fetchImpl.calls[0].url, /gemini-3\.5-flash-lite:generateContent$/);
  });

  it('forwards the abort signal', async () => {
    const fetchImpl = stubFetch(geminiResponse(samplePlanPayload()));
    const provider = createGeminiProvider({ apiKey: API_KEY, fetchImpl });
    const controller = new AbortController();

    await provider.generatePlan({ goal: 'Run a 10K', signal: controller.signal });
    assert.equal(fetchImpl.calls[0].init.signal, controller.signal);
  });

  it('requires an api key', () => {
    assert.throws(() => createGeminiProvider({ apiKey: '' }), /requires an apiKey/);
  });
});

describe('createGeminiProvider — response handling', () => {
  it('returns the parsed plan payload', async () => {
    const payload = samplePlanPayload();
    const provider = createGeminiProvider({
      apiKey: API_KEY,
      fetchImpl: stubFetch(geminiResponse(payload)),
    });

    assert.deepEqual(await provider.generatePlan(request), payload);
  });

  it('joins multi-part text before parsing', async () => {
    const json = JSON.stringify(samplePlanPayload());
    const split = {
      ok: true,
      status: 200,
      async json() {
        return {
          candidates: [
            {
              finishReason: 'STOP',
              content: {
                parts: [
                  { text: json.slice(0, 20) },
                  { text: json.slice(20) },
                ],
              },
            },
          ],
        };
      },
    };
    const provider = createGeminiProvider({ apiKey: API_KEY, fetchImpl: stubFetch(split) });
    assert.deepEqual(await provider.generatePlan(request), samplePlanPayload());
  });

  it('lets an AbortError propagate untouched', async () => {
    const provider = createGeminiProvider({
      apiKey: API_KEY,
      fetchImpl: stubFetch(() => {
        const err = new Error('aborted');
        err.name = 'AbortError';
        throw err;
      }),
    });

    await assert.rejects(provider.generatePlan(request), (err) => {
      assert.equal(err.name, 'AbortError');
      return true;
    });
  });

  it('maps a transport failure to an outage', async () => {
    const provider = createGeminiProvider({
      apiKey: API_KEY,
      fetchImpl: stubFetch(() => {
        throw new TypeError('network down');
      }),
    });

    await assert.rejects(provider.generatePlan(request), (err) => {
      assert.ok(err instanceof ProviderError);
      assert.equal(err.kind, 'outage');
      return true;
    });
  });

  for (const [status, kind] of [
    [400, 'config'],
    [401, 'auth'],
    [403, 'auth'],
    [404, 'config'],
    [429, 'outage'],
    [500, 'outage'],
    [503, 'outage'],
  ]) {
    it(`maps HTTP ${status} to a ${kind} failure`, async () => {
      const provider = createGeminiProvider({
        apiKey: API_KEY,
        fetchImpl: stubFetch(errorResponse(status)),
      });

      await assert.rejects(provider.generatePlan(request), (err) => {
        assert.ok(err instanceof ProviderError, `expected ProviderError for ${status}`);
        assert.equal(err.kind, kind);
        return true;
      });
    });
  }

  for (const [name, envelope] of [
    ['a blocked prompt', { promptFeedback: { blockReason: 'SAFETY' }, candidates: [] }],
    ['no candidates', { candidates: [] }],
    ['a truncated completion', {
      candidates: [{ finishReason: 'MAX_TOKENS', content: { parts: [{ text: '{"tasks"' }] } }],
    }],
    ['an empty completion', {
      candidates: [{ finishReason: 'STOP', content: { parts: [{ text: '   ' }] } }],
    }],
    ['a missing content block', { candidates: [{ finishReason: 'STOP' }] }],
  ]) {
    it(`treats ${name} as unusable output`, async () => {
      const provider = createGeminiProvider({
        apiKey: API_KEY,
        fetchImpl: stubFetch({ ok: true, status: 200, async json() { return envelope; } }),
      });

      await assert.rejects(provider.generatePlan(request), (err) => {
        assert.ok(err instanceof ProviderError);
        assert.equal(err.kind, 'output');
        return true;
      });
    });
  }

  it('treats malformed JSON text as unusable output', async () => {
    const provider = createGeminiProvider({
      apiKey: API_KEY,
      fetchImpl: stubFetch({
        ok: true,
        status: 200,
        async json() {
          return {
            candidates: [{ finishReason: 'STOP', content: { parts: [{ text: '{"tasks":' }] } }],
          };
        },
      }),
    });

    await assert.rejects(provider.generatePlan(request), (err) => {
      assert.equal(err.kind, 'output');
      return true;
    });
  });
});

describe('Gemini through the plan service', () => {
  it('produces a validated plan end to end', async () => {
    const provider = createGeminiProvider({
      apiKey: API_KEY,
      fetchImpl: stubFetch(geminiResponse(samplePlanPayload())),
    });
    const service = createPlanService({ provider, logger: silentLogger });

    const plan = await service.generatePlan({ goal: 'Prepare for my first 10K' });
    assert.equal(plan.goal, 'Prepare for my first 10K');
    assert.deepEqual(
      plan.tasks.map((t) => t.order),
      [1, 2, 3],
    );
  });

  it('surfaces a rejected key as a non-retryable 503', async () => {
    const provider = createGeminiProvider({
      apiKey: API_KEY,
      fetchImpl: stubFetch(errorResponse(403)),
    });
    const service = createPlanService({ provider, logger: silentLogger });

    await assert.rejects(service.generatePlan({ goal: 'Run a 10K' }), (err) => {
      assert.equal(err.status, 503);
      assert.equal(err.code, 'AI_UNAVAILABLE');
      assert.equal(err.retryable, false);
      return true;
    });
  });

  it('surfaces exhausted quota as a retryable 503', async () => {
    const provider = createGeminiProvider({
      apiKey: API_KEY,
      fetchImpl: stubFetch(errorResponse(429)),
    });
    const service = createPlanService({ provider, logger: silentLogger });

    await assert.rejects(service.generatePlan({ goal: 'Run a 10K' }), (err) => {
      assert.equal(err.status, 503);
      assert.equal(err.retryable, true);
      return true;
    });
  });
});

describe('provider selection', () => {
  const base = { geminiApiKey: '', geminiModel: DEFAULT_GEMINI_MODEL, openaiApiKey: '', openaiModel: 'gpt-4o-mini' };

  it('defaults to gemini and needs no OpenAI configuration', async () => {
    const { loadConfig } = await import('../src/config.js');
    const config = loadConfig({});
    assert.equal(config.aiProvider, 'gemini');
    assert.equal(config.geminiModel, 'gemini-3.5-flash-lite');

    const { provider } = createProvider({ ...config, geminiApiKey: 'k' }, silentLogger);
    assert.equal(provider.name, 'gemini');
  });

  it('builds a gemini provider when a key is present', () => {
    const { provider, reason } = createProvider(
      { ...base, aiProvider: 'gemini', geminiApiKey: 'k' },
      silentLogger,
    );
    assert.equal(provider.name, 'gemini');
    assert.equal(provider.model, DEFAULT_GEMINI_MODEL);
    assert.equal(reason, null);
  });

  it('reports no provider when GEMINI_API_KEY is missing', () => {
    const { provider, reason } = createProvider(
      { ...base, aiProvider: 'gemini' },
      silentLogger,
    );
    assert.equal(provider, null);
    assert.match(reason, /GEMINI_API_KEY/);
  });

  it('still supports openai when selected', () => {
    const { provider } = createProvider(
      { ...base, aiProvider: 'openai', openaiApiKey: 'k' },
      silentLogger,
    );
    assert.equal(provider.name, 'openai');
  });

  it('reports no provider when the selected openai key is missing', () => {
    const { provider, reason } = createProvider(
      { ...base, aiProvider: 'openai' },
      silentLogger,
    );
    assert.equal(provider, null);
    assert.match(reason, /OPENAI_API_KEY/);
  });

  it('never falls back from one provider to the other', () => {
    // Gemini selected, no Gemini key, but an OpenAI key is available.
    const { provider, reason } = createProvider(
      { ...base, aiProvider: 'gemini', openaiApiKey: 'present' },
      silentLogger,
    );
    assert.equal(provider, null, 'must not silently switch providers');
    assert.match(reason, /GEMINI_API_KEY/);
  });

  it('rejects an unsupported provider', () => {
    const { provider, reason } = createProvider(
      { ...base, aiProvider: 'anthropic' },
      silentLogger,
    );
    assert.equal(provider, null);
    assert.match(reason, /not supported/);
  });
});
