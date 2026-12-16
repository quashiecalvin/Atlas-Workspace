# Project Atlas Phase 1 — Goal decomposition contract

## Endpoint
`POST /api/plan` — backend-only provider integration. No credential reaches the browser.

### Request
```json
{ "goal": "Prepare for my first 10K", "context": "Optional constraints or useful details" }
```
`goal` is required, trimmed, 3–1000 chars. `context` is optional, trimmed, max 2000 chars. JSON body max 16 KB. Apply per-IP rate limiting (10 requests / 15 minutes by default, configurable).

### Success (`200`)
```json
{
  "goal": "Prepare for my first 10K",
  "tasks": [
    { "id": "step-1", "title": "Choose a training plan", "description": "Compare beginner plans...", "durationMinutes": 30, "priority": "high", "order": 1, "dependsOn": [] }
  ]
}
```
Return 3–12 ordered tasks; task fields are required, description may be an empty string, duration is a positive integer ≤ 1440, priority is `low | medium | high`, `order` is unique 1-based order, dependencies reference IDs in the same plan, and there are no cycles. Validate provider output server side before returning it.

### Failures
- `400 {error, code:"INVALID_INPUT"}` invalid goal/context.
- `429 {error, code:"RATE_LIMITED"}` throttling.
- `504 {error, code:"AI_TIMEOUT"}` provider timeout (≤30 sec).
- `503 {error, code:"AI_UNAVAILABLE"}` missing credentials/provider outage/invalid provider output; do not return fabricated plans.
- `500 {error, code:"AI_ERROR"}` other unexpected failure.

## Configuration
`AI_PROVIDER` selects the provider, default `openai`; `OPENAI_API_KEY` and optional `OPENAI_MODEL` (default set by backend) configure OpenAI. If another provider is supported, document its credentials and config. No mock mode. Do not log secrets or full goal content. Existing task endpoints and JSON persistence remain unchanged; plans are ephemeral until the user explicitly selects tasks in the UI and confirms Add.

## UI integration
Frontend calls `POST /api/plan`; displays the returned tasks in an editable/selectable preview. It must never create tasks until explicit user confirmation; then creates selected items through the existing `POST /api/tasks` endpoint (descriptions/metadata are only added to task storage if the backend contract is extended separately and agreed first).
