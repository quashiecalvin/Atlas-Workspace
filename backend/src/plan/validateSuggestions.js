/**
 * Server-side validation of brain-dump provider output.
 *
 * Same contract as validatePlanTasks: never throws, never repairs content,
 * and a rejected payload is never partially returned. Suggestions carry no
 * ordering or dependencies — they are independent proposals the user reviews.
 */

import { validateSchedulingFields } from './validatePlan.js';

const PRIORITIES = new Set(['low', 'medium', 'high']);
const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;

export const SUGGESTION_LIMITS = Object.freeze({
  MIN: 1,
  MAX: 25,
  MAX_ID: 64,
  MAX_TITLE: 200,
  MAX_DESCRIPTION: 2000,
  MIN_DURATION: 1,
  MAX_DURATION: 1440,
});

const REQUIRED_FIELDS = ['id', 'title', 'description', 'priority', 'durationMinutes', 'dueAt'];

const reject = (reason) => ({ ok: false, reason });

/**
 * @returns {{ok: true, suggestions: object[]} | {ok: false, reason: string}}
 */
export function validateSuggestions(raw) {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    return reject('response was not a JSON object');
  }
  if (!Array.isArray(raw.suggestions)) {
    return reject('"suggestions" was missing or not an array');
  }

  const { suggestions } = raw;
  if (suggestions.length < SUGGESTION_LIMITS.MIN || suggestions.length > SUGGESTION_LIMITS.MAX) {
    return reject(
      `expected ${SUGGESTION_LIMITS.MIN}-${SUGGESTION_LIMITS.MAX} suggestions, received ${suggestions.length}`,
    );
  }

  const normalized = [];
  const seenIds = new Set();

  for (const [index, item] of suggestions.entries()) {
    const at = `suggestions[${index}]`;

    if (item === null || typeof item !== 'object' || Array.isArray(item)) {
      return reject(`${at} was not an object`);
    }
    for (const field of REQUIRED_FIELDS) {
      if (!Object.hasOwn(item, field)) return reject(`${at} is missing "${field}"`);
    }

    if (typeof item.id !== 'string') return reject(`${at}.id was not a string`);
    const id = item.id.trim();
    if (id === '' || id.length > SUGGESTION_LIMITS.MAX_ID || !ID_PATTERN.test(id)) {
      return reject(`${at}.id is not a valid identifier`);
    }
    if (seenIds.has(id)) return reject(`${at}.id "${id}" is duplicated`);
    seenIds.add(id);

    if (typeof item.title !== 'string') return reject(`${at}.title was not a string`);
    const title = item.title.trim();
    if (title === '') return reject(`${at}.title was empty`);
    if (title.length > SUGGESTION_LIMITS.MAX_TITLE) {
      return reject(`${at}.title exceeded ${SUGGESTION_LIMITS.MAX_TITLE} characters`);
    }

    if (typeof item.description !== 'string') {
      return reject(`${at}.description was not a string`);
    }
    const description = item.description.trim();
    if (description.length > SUGGESTION_LIMITS.MAX_DESCRIPTION) {
      return reject(`${at}.description exceeded ${SUGGESTION_LIMITS.MAX_DESCRIPTION} characters`);
    }

    if (!PRIORITIES.has(item.priority)) {
      return reject(`${at}.priority "${item.priority}" is not low|medium|high`);
    }

    if (!Number.isInteger(item.durationMinutes)) {
      return reject(`${at}.durationMinutes was not an integer`);
    }
    if (
      item.durationMinutes < SUGGESTION_LIMITS.MIN_DURATION ||
      item.durationMinutes > SUGGESTION_LIMITS.MAX_DURATION
    ) {
      return reject(
        `${at}.durationMinutes must be between ${SUGGESTION_LIMITS.MIN_DURATION} and ${SUGGESTION_LIMITS.MAX_DURATION}`,
      );
    }

    // dueAt is set only when the user explicitly stated a date, so null is the
    // expected value for most suggestions. An empty string counts as null.
    let dueAt = null;
    if (item.dueAt !== null && item.dueAt !== '') {
      if (typeof item.dueAt !== 'string') return reject(`${at}.dueAt was not a string or null`);
      const parsed = Date.parse(item.dueAt);
      if (Number.isNaN(parsed)) return reject(`${at}.dueAt is not a valid ISO-8601 instant`);
      dueAt = new Date(parsed).toISOString();
    }

    const scheduling = validateSchedulingFields(item, at);
    if (scheduling.reason) return reject(scheduling.reason);

    normalized.push({
      id,
      title,
      description,
      priority: item.priority,
      durationMinutes: item.durationMinutes,
      dueAt,
      ...scheduling.value,
    });
  }

  return { ok: true, suggestions: normalized };
}
