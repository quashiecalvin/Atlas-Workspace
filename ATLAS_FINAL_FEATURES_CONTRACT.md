# Project Atlas — Final Feature Expansion Contract

Shared boundary for Codex (frontend) and Claude (backend). Preserve the existing `/api/tasks`, `/api/plan`, Gemini/OpenAI provider selection, themes and JSON persistence behavior. No merge/deploy.

## Versioned persistence

Keep the existing atomic JSON-file store and migrate legacy top-level task arrays to `{ version: 2, tasks, goals, projects, dailyPlans, focusSessions, activityEvents }` on load/write. Preserve every existing task ID, title, completion value and timestamp exactly. Add defaults only for missing fields: `description: ""`, `priority: "medium"`, `durationMinutes: null`, `dueAt: null`, `dependsOn: []`, `goalId: null`, `projectId: null`, `completedAt: null`, `postponedCount: 0`. Never infer historical completion, focus, or postpone events for imported tasks. Back up original JSON before first migration; fail closed without overwriting on corrupt/unsupported files. Atomic write and serialization remain.

### Entities

- **Task**: existing fields plus defaults above; `completedAt` set on completion and cleared on reopening; `actualFocusSeconds` derived at read time from sessions, never accepted from client.
- **Goal**: `{id,title,description,status,createdAt,updatedAt,completedAt}`; status is `active | archived | completed`.
- **Project**: `{id,goalId|null,title,description,status,createdAt,updatedAt,completedAt}`; status is `active | archived | completed`.
- **DailyPlan**: `{id,localDate,timeZone,availableMinutes,energyLevel,startTime,breakMinutes,items:[{taskId,startAt,endAt,order}],revision,updatedAt}`.
- **FocusSession**: `{id,taskId|null,mode,plannedSeconds,startedAt,endedAt|null,elapsedSeconds,status,ambientSound,createdAt}`. `mode`: `focus | short-break | long-break | countdown`; `status`: `running | paused | completed | abandoned`. Elapsed values are server-validated; timer calculations use timestamps, not interval tick counts.
- **ActivityEvent**: `{id,taskId,type,occurredAt,metadata}`; `type`: `task.created | task.completed | task.reopened | task.postponed | task.rescheduled | task.edited`. Imported legacy records have no fabricated events.

## API

All API errors remain JSON `{error,code?}`. Additive task fields are optional so existing CRUD callers remain compatible.

- Existing `GET/POST/PATCH/DELETE /api/tasks` retained; create/patch accept description, priority, duration, due date, dependency, goal/project links; PATCH needs any one updatable field; completion/postpone changes append events. `POST /api/tasks/bulk` body `{tasks:[{clientRef?,title,description?,priority?,durationMinutes?,dueAt?,goalId?,projectId?,dependsOn?:string[]}]}` validates everything before one atomic write and returns `{tasks}`. A dependency reference resolves to another batch task's unique `clientRef` (mapped to its new UUID) or to an existing task UUID. Missing references, cycles and self-dependencies reject the entire batch.
- Existing `POST /api/plan` remains goal decomposition. Add `POST /api/brain-dump` `{text,context?}` → `{suggestions:[{id,title,description,priority,durationMinutes,dueAt|null}]}`. `dueAt` is set only when the user explicitly states a date/deadline. Same server-only Gemini provider, output validation, 10 requests/IP/15 min cap, 30s total deadline, no mock/fallback. Both AI features only return proposals; only explicit confirmed bulk-create persists tasks.
- `GET/POST/PATCH /api/goals`; `GET/POST/PATCH /api/projects`. Deletion uses archived status; no cascade deletes.
- `POST /api/daily-plans/propose` `{localDate,timeZone,availableMinutes,startTime,breakMinutes,energyLevel,existingPlanId?}` → ephemeral `{proposal,unscheduled:[{taskId,reason}]}`. Deterministic only: completed/dependency readiness, due dates, priorities, estimates, chosen energy level and break cadence. It must not persist or make AI calls.
- `PUT /api/daily-plans/:localDate` `{proposal,expectedRevision}` → persisted `{plan}`; `expectedRevision:0` creates the first plan; mismatch returns `409 {error,code:"PLAN_REVISION_CONFLICT",currentRevision}` (0 when absent). One saved plan per local date, upserted. Proposing reschedule/replanning does not modify the saved plan until this confirmed save.
- `POST /api/focus-sessions` starts a session; `PATCH /api/focus-sessions/:id` accepts pause/resume/complete/abandon with validated timestamp transitions. `GET /api/focus-sessions?from=&to=` returns history; `from`/`to` are ISO-8601 instants (`from` inclusive, `to` exclusive). Ambient sound default `off`; generated WebAudio only, no external assets.
- `GET /api/insights?from=&to=` accepts ISO-8601 instants (`from` inclusive, `to` exclusive) and aggregates only actual events, plans and sessions. Response includes `status:"ok"|"insufficient_history"`; never synthetic metrics.
- `GET /api/workspace` returns goals/projects/tasks/plans needed by the map and navigation without changing legacy endpoints.

## UX and implementation boundaries

- Brain Dump has review/edit/select/reject and uses the existing Gemini infrastructure; do not fire an AI request on every keystroke.
- Daily scheduling is a pure deterministic service with unit tests and an explicit proposal → confirm/save boundary.
- Focus timing uses an absolute end timestamp plus persisted pause/resume transitions, so a backgrounded tab catches up accurately. User gesture gates audio playback; sound defaults off.
- Goal Map graph edges are `goal→project→task` ownership and `task→task` dependency. SVG graph with pan/zoom and an equivalent keyboard-operable list/details view.
- Insights are derived from migrated v2 data. Legacy tasks remain visible, but old completion/focus trends show as unavailable because the source data never recorded them.
- AI rate limits: separate in-memory bucket per IP and endpoint, 10 requests per 15 minutes for each of `/api/plan` and `/api/brain-dump`; preserve existing failure codes.
- No authentication exists. Bind backend to `127.0.0.1` by default with `HOST` override for local testing; before any public exposure, require auth and per-user storage isolation. Do not deploy in this scope.

## Ownership

Codex owns `frontend/` and integration/visual QA. Claude owns `backend/`, migration, API, AI and scheduling tests. This file is the single shared contract; no agent edits the other agent's source tree. Contract adjustments are communicated and agreed before code depending on them.

## Scheduling and reminders amendment

- Task gains `scheduledDate: YYYY-MM-DD|null` (local calendar date) and `reminderAt: ISO-8601 instant|null`. `dueAt` remains the deadline. Both new task fields default to `null`; existing tasks receive no inferred dates. Stay on persistence version 2 with additive defaults and preserve all other task data.
- Add a `reminders` collection with `{id,taskId,scheduledFor,status,deliveredAt,readAt,dismissedAt,snoozedUntil,snoozeCount,createdAt,updatedAt}`. Status is `pending | delivered | read | snoozed | dismissed`.
- `GET /api/reminders?status=&dueBefore=` returns `{reminders}`. `PATCH /api/reminders/:id` takes `{action:'claim'|'read'|'snooze'|'dismiss',at?,snoozeMinutes?}` and returns `{reminder}`; only `claim` also returns `claimed`. Claim is idempotent and only the first caller gets `claimed:true`. Snooze returns it to pending at the new instant.
- Changing `reminderAt` resets reminder state; clearing it removes the record. Completion dismisses the pending reminder; reopening does not resurrect it; deleting the task deletes the reminder. A schedule-date change uses existing `task.rescheduled` with `metadata.field:'scheduledDate'`.
- Daily plans remain confirmed time blocks only and never write `scheduledDate`. For a plan date, tasks scheduled that date rank with due-today/overdue tasks; tasks scheduled on another date are excluded with `scheduled_for_another_day`; unscheduled tasks keep existing behavior.
- AI plan and Brain Dump output may include nullable `scheduledDate` and `reminderAt`, only when explicitly stated. Extend validation on the backend and let users edit/review before confirmed task creation.
- Reminder delivery is client-driven while Atlas is open. The client may claim due reminders and optionally invoke browser notifications only with granted permission. On reopen, missed due reminders appear in the in-app centre. Do not claim reliable closed-app delivery; no push or external notification service is in scope.
