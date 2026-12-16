import { createGeminiProvider } from './gemini.js';
import { createOpenAiProvider } from './openai.js';

export const SUPPORTED_PROVIDERS = Object.freeze(['gemini', 'openai']);

/**
 * Builds the configured provider, or returns null when the backend cannot talk
 * to one. Returning null is deliberate: the server still boots and keeps
 * serving the task endpoints, and only POST /api/plan reports 503. That lets
 * the frontend be developed without credentials.
 *
 * There is no mock provider and no fallback between providers: if the selected
 * one is unusable the plan endpoint fails rather than silently switching.
 *
 * @returns {{provider: object|null, reason: string|null}}
 */
export function createProvider(config, logger = console) {
  const { aiProvider, geminiApiKey, geminiModel, openaiApiKey, openaiModel } = config;

  if (!SUPPORTED_PROVIDERS.includes(aiProvider)) {
    const reason = `AI_PROVIDER "${aiProvider}" is not supported (expected: ${SUPPORTED_PROVIDERS.join(
      ', ',
    )}).`;
    logger.warn(`[ai] ${reason} POST /api/plan will return 503 until this is corrected.`);
    return { provider: null, reason };
  }

  if (aiProvider === 'gemini') {
    if (!geminiApiKey) {
      const reason = 'GEMINI_API_KEY is not set.';
      logger.warn(
        `[ai] ${reason} POST /api/plan will return 503; task endpoints are unaffected.`,
      );
      return { provider: null, reason };
    }
    return {
      provider: createGeminiProvider({ apiKey: geminiApiKey, model: geminiModel }),
      reason: null,
    };
  }

  if (!openaiApiKey) {
    const reason = 'OPENAI_API_KEY is not set.';
    logger.warn(`[ai] ${reason} POST /api/plan will return 503; task endpoints are unaffected.`);
    return { provider: null, reason };
  }
  return {
    provider: createOpenAiProvider({ apiKey: openaiApiKey, model: openaiModel }),
    reason: null,
  };
}
