# User PWA Frontend (`frontend/`)

## Purpose
Mobile-first Progressive Web App for voice-first calorie and workout tracking (`https://calorivoice.uk`).

## Architecture (FSD)
- `src/app/` — `App.tsx`, `ErrorBoundary.tsx`, global dark theme tokens (`styles/index.css`).
- `src/pages/` — `DashboardPage`, `HistoryPage`, `NotificationsPage`, `ProfilePage`, `AuthPage`.
- `src/widgets/` — `CalorieTelemetryCard`, `DayEntriesList`, `VoiceDock`, `BackgroundStatusBar`, `PwaOnboardingBanner`.
- `src/features/` — `voice-capture` (`useVoiceCapture.ts`), `confirm-ai-entry`.
- `src/entities/` — Zustand stores (`session`, `diary`, `voiceQueue`).
- `src/shared/` — API client (`apiRequest`), date helpers, Web Push helpers, shadcn/ui primitives (`WheelPicker`, `Card`, `Button`, `Badge`).
- `src/sw.ts` — Custom Service Worker (`injectManifest`) with auto-update and Web Push click handling.

## Rules for Agents
- Keep dark obsidian palette (`#090b0f` / `#10141c`), emerald `#22e58b`, amber `#f59e0b`, cyan `#38bdf8`, `tabular-nums`.
- Voice-first UX: never add manual text input for the AI agent.
- Never allow future dates in calendar tape or history range picker.
- Always render modals from transformed/swiped containers via `createPortal(..., document.body)`.
