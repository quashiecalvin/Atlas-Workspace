# Atlas | From a loose idea to a day’s work

[Try Atlas](https://atlas-five-phi-11.vercel.app/) · Designed and directed by Calvin Quashie

## The problem

“Publish a photography zine” is a useful goal but a poor item on a daily checklist. It says little about what to do first, how long it will take or whether the work fits into an afternoon. Atlas brings those decisions into one workspace.

My design objective was to keep three choices separate. What am I committing to? When will I work on it? What deserves my attention right now?

## Designing the workflow

**Capture and review.** Brain Dump separates a collection of notes into individual actions. Break down a goal starts with one outcome and proposes an ordered plan. For the zine, selecting images can become a prerequisite for designing the cover. Users can edit estimates, deselect suggestions or regenerate the plan before saving anything.

**Choose a day.** A work date represents intent. A deadline records an obligation. A reminder specifies when to interrupt. The Daily Planner uses deterministic rules to weigh energy, time, priority, dependencies and breaks. A proposed schedule stays separate from a saved plan until the user confirms it.

**Focus and reflect.** Focus Sanctuary pairs a timer with a task and optional sound. Timestamped transitions let the timer recover when a browser throttles background tabs. Goal Map shows how projects and tasks connect, with a list alternative. Insights compares recorded effort with estimates and distinguishes missing history from measured activity.

## What user testing changed

A tester added a task on Today and saw nothing. The database write succeeded, but the task had no work date, so only All tasks displayed it. Atlas now sends the visitor’s local calendar date when creating from Today, respects an explicit future date and announces where the task went. All tasks still supports unscheduled work.

The same review uncovered a second problem. Disabling public AI had also disabled typing. Both modes now accept drafts, explain the limitation and disable only generation. Leaving the screen clears the draft.

## Interaction design

The [CQ Experience Standard](CQ-EXPERIENCE-STANDARD.md) guided spacing, focus visibility, readable feedback and keyboard access. Desktop places progress beside the work. Mobile stacks the content and keeps navigation within thumb reach. Botanical and Dark Sage share the same hierarchy.

Motion springs pull buttons toward the pointer and settle them back. Perspective transforms and pointer lighting give cards depth. The optional six-step tour positions each callout around a shared rounded spotlight. Reduced-motion preferences, explicit controls and the map’s list view keep core actions independent of these effects.

## Engineering decisions

- **Frontend.** React, Vite, CSS and Motion run on Vercel. A browser-generated 256-bit credential stored in IndexedDB identifies the anonymous workspace.
- **API and storage.** Node.js and Express run on Render. PostgreSQL on Supabase stores one JSONB document per workspace, keyed by a hash of the credential. Row locks serialize concurrent changes. Local development can use JSON files. The shared document model simplifies migration but rewrites a whole workspace for each mutation.
- **AI boundary.** The local Gemini integration runs on the server. It validates structured output, including durations, priorities, dates and dependency references. Invalid output can receive one retry within the request deadline. Workspace, IP and global budgets limit provider attempts. The public deployment has no provider key.
- **Production security.** The backend restricts browser origins, requires workspace credentials for data routes and checks effective database permissions at startup. The first deployment rejected the database certificate chain. Mounting the Supabase root certificate in Render kept TLS verification enabled.

## How the work was coordinated

I set the product direction, defined the experience standard and reviewed the deployed workflows. Codex coordinated the release and built the frontend. Claude developed the API, scheduling, storage and AI integration. Separate Git worktrees and agreed request and response formats let both implementations progress in parallel. Review findings became targeted regression checks.

## Verification and limits

The backend regression run passed 343 tests, including real PostgreSQL concurrency, isolation and restart checks. Live browser checks covered task creation, editing, deletion, reload persistence, future scheduling, onboarding and editable AI drafts at desktop and mobile widths. API checks covered duplicate reminder claims and Focus pause, resume and reset. A simulated connection failure exercised the deployed retry flow. Local Gemini returned reviewable suggestions for both modes.

The public demo uses free hosting and can take time to wake. AI generation is available in a configured local environment only. Clearing browser storage loses workspace access. Reminders can catch up when Atlas reopens, but closed-browser delivery is unreliable. Portfolio screenshots use synthetic activity and illustrate the interface, not user outcomes.
