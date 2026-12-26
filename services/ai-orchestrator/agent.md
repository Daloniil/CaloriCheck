# AI Orchestrator (`services/ai-orchestrator`)

## Purpose
Voice-to-diary intelligence pipeline: decodes mobile audio, transcribes speech with local `faster-whisper`, runs a LangGraph ReAct agent connected to 4 local MCP servers via `qwen3.5-35b-a3b` (LM Studio), applies changes to `diary-service`, sends Web Push notifications, and records step-by-step execution traces for the Admin Observability UI.

## Module Layout
- `app/main.py` — FastAPI server, async voice job queue (`202 Accepted` on `POST /api/ai/parse-voice`, polling on `GET /api/ai/jobs/{job_id}`), diary write application, and push notification trigger.
- `app/stt.py` — `faster-whisper` (`small`, `cpu`, `int8`) using `ffmpeg` subprocess decoding directly to 16kHz float32 PCM (avoids PyAV `metadata_errors` crash).
- `app/agent.py` — LangChain + LangGraph `StateGraph` + `MultiServerMCPClient` with Russian-output prompt, tool-call instrumentation, and JSON extraction.
- `app/telemetry.py` — Non-blocking `TraceRecorder` and `emit_log()` shipping every pipeline step (`audio_received`, `stt_whisper`, `llm_call`, `tool_call`, `llm_parse`, `diary_apply`, `web_push`) to `diary-service` (`/internal/traces*` and `/internal/logs`).

## Rules for Agents
- Always return `202 Accepted` for `/api/ai/parse-voice` — mobile/Cloudflare requests must never block waiting for local LLM inference.
- All product names (`title`, `items[].name`) must be returned in natural Russian.
- Telemetry calls in `telemetry.py` must be strictly best-effort (short timeout, catch all exceptions) so observability never fails a user request.
- Never use `PyAV` for audio decoding; keep the `ffmpeg` pipe in `stt.py`.
