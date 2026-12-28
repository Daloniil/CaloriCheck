# AI Orchestrator (`services/ai-orchestrator`)

## Purpose
Voice-to-diary intelligence pipeline: decodes mobile audio, transcribes speech with local `faster-whisper`, runs a LangGraph ReAct agent connected to the standalone `caloricheck-mcp-service` over Streamable HTTP via `qwen3.5-35b-a3b` (LM Studio), applies changes to `diary-service`, sends Web Push notifications, and records step-by-step execution traces for the Admin Observability UI.

## Module Layout
- `app/main.py` — FastAPI server, async voice job queue (`202 Accepted` on `POST /api/ai/parse-voice`, polling on `GET /api/ai/jobs/{job_id}`, SSE on `GET /api/ai/jobs/{job_id}/stream`), 3-layer pipeline orchestration, diary write application, and push notification trigger.
- `app/mcp_client.py` — Streamable HTTP MCP client (`MultiServerMCPClient`) connecting to `http://mcp-service:8084/mcp` with per-request `X-User-ID`.
- `app/stt.py` — `faster-whisper` (`small`, `cpu`, `int8`) using `ffmpeg` subprocess decoding directly to 16kHz float32 PCM (avoids PyAV `metadata_errors` crash).
- `app/pipeline.py` — **Layer 1** (`validate_transcript_layer1`: validates & fixes Whisper speech recognition typos, normalizes quantities, rejects noise) and **Layer 3** (`verify_final_response_layer3`: deterministic Atwater/portion math + Russian naming checks + LLM final audit & auto-correction before DB persistence).
- `app/agent.py` — **Layer 2** LangChain + LangGraph `StateGraph` + `MultiServerMCPClient` with Russian-output prompt, tool-call instrumentation, and JSON extraction.
- `app/telemetry.py` — Non-blocking `TraceRecorder` and `emit_log()` shipping every pipeline step (`audio_received`, `stt_whisper`, `transcript_validate`, `llm_call`, `tool_call`, `llm_parse`, `final_verify`, `diary_apply`, `web_push`) to `diary-service` (`/internal/traces*` and `/internal/logs`).

## Rules for Agents
- Always return `202 Accepted` for `/api/ai/parse-voice` — mobile/Cloudflare requests must never block waiting for local LLM inference.
- All product names (`title`, `items[].name`) must be returned in natural Russian.
- Telemetry calls in `telemetry.py` must be strictly best-effort (short timeout, catch all exceptions) so observability never fails a user request.
- Never use `PyAV` for audio decoding; keep the `ffmpeg` pipe in `stt.py`.
