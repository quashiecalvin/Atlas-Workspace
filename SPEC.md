# TaskFlow shared specification

## Product
Responsive, minimal to-do app. Users can create, edit, delete, and toggle tasks; filter All/Pending/Completed; see completion progress. Persist across refreshes. No account/auth or extra features.

## Stack and layout
- Frontend: React + Vite + CSS, all app code in `frontend/`.
- Backend: Node.js + Express + JSON file storage, all app code in `backend/`.
- Task shape: `{ id: string, title: string, completed: boolean, createdAt: string, updatedAt: string }`.
- Empty/whitespace titles are invalid; trim titles. IDs generated server side.

## REST API (JSON)
- `GET /api/tasks` → `200 { tasks: Task[] }` sorted newest-created first.
- `POST /api/tasks` body `{ title }` → `201 { task }`; `400 { error }` invalid title.
- `PATCH /api/tasks/:id` body `{ title?, completed? }` → `200 { task }`; `400 { error }`, `404 { error }`.
- `DELETE /api/tasks/:id` → `204`; `404 { error }`.
- `GET /api/health` → `200 { status: "ok" }`.
- JSON file persistence; create storage file if absent. Enable CORS for Vite dev server.

## Integration
Frontend uses `VITE_API_URL` as optional API origin (default `http://localhost:3001`). Filter and progress derive from fetched tasks; progress is completed/total, zero when empty. Show loading/error states, clear empty states, keyboard-friendly task form, responsive layout, and subtle interaction transitions.
