import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { createOpenAiProvider } from '../src/ai/openai.js';
import { createPlanService } from '../src/plan/service.js';
import { silentLogger } from './helpers.js';

/**
 * Opt-in integration test against the real OpenAI API. Skipped by default:
 * it costs money, needs network, and depends on a live service, so it must
 * never run in an ordinary `npm test`.
 *
 *   RUN_LIVE_AI_TESTS=1 OPENAI_API_KEY=sk-... npm test
 */
const enabled = process.env.RUN_LIVE_AI_TESTS === '1' && Boolean(process.env.OPENAI_API_KEY);

describe('OpenAI provider (live)', { skip: enabled ? false : 'set RUN_LIVE_AI_TESTS=1 and OPENAI_API_KEY' }, () => {
  it('produces a plan that passes server-side validation', async () => {
    const provider = createOpenAiProvider({
      apiKey: process.env.OPENAI_API_KEY,
      model: process.env.OPENAI_MODEL,
    });
    const service = createPlanService({ provider, logger: silentLogger });

    const plan = await service.generatePlan({
      goal: 'Prepare for my first 10K race in three months',
      context: 'I currently run twice a week, about 3km each time.',
    });

    assert.equal(plan.goal, 'Prepare for my first 10K race in three months');
    assert.ok(plan.tasks.length >= 3 && plan.tasks.length <= 12);
    assert.deepEqual(
      plan.tasks.map((t) => t.order),
      plan.tasks.map((unused, i) => i + 1),
    );
    for (const task of plan.tasks) {
      assert.ok(task.title.length > 0);
      assert.ok(['low', 'medium', 'high'].includes(task.priority));
      assert.ok(Number.isInteger(task.durationMinutes));
    }
  });
});
