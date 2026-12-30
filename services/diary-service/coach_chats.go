package main

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
)

type CoachConversation struct {
	ID             string     `json:"id"`
	UserID         string     `json:"user_id"`
	Title          string     `json:"title"`
	RollingSummary string     `json:"rolling_summary,omitempty"`
	MessageCount   int        `json:"message_count"`
	LastMessage    string     `json:"last_message,omitempty"`
	LastInputMode  string     `json:"last_input_mode,omitempty"`
	CreatedAt      time.Time  `json:"created_at"`
	UpdatedAt      time.Time  `json:"updated_at"`
	ArchivedAt     *time.Time `json:"archived_at,omitempty"`
}

type CoachMessage struct {
	ID             string          `json:"id"`
	ConversationID string          `json:"conversation_id"`
	Role           string          `json:"role"`        // user | assistant
	InputMode      string          `json:"input_mode"`  // text | voice_note | voice_live
	OutputMode     string          `json:"output_mode"` // text | voice_live
	Content        string          `json:"content"`
	AudioURL       string          `json:"audio_url,omitempty"`
	AudioMime      string          `json:"audio_mime,omitempty"`
	DurationMs     int             `json:"duration_ms,omitempty"`
	Actions        json.RawMessage `json:"actions,omitempty"`
	CreatedAt      time.Time       `json:"created_at"`
}

func coachAudioDir() string {
	dir := strings.TrimSpace(os.Getenv("COACH_AUDIO_DIR"))
	if dir == "" {
		dir = "/data/coach-audio"
	}
	return dir
}

func (s *Server) ensureCoachChatSchema(ctx context.Context) error {
	if err := os.MkdirAll(coachAudioDir(), 0o755); err != nil {
		log.Printf("warning: failed to create coach audio dir %s: %v", coachAudioDir(), err)
	}
	_, err := s.db.Exec(ctx, `
		CREATE TABLE IF NOT EXISTS coach_conversations (
			id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
			user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
			title TEXT NOT NULL DEFAULT 'Новый чат',
			rolling_summary TEXT NOT NULL DEFAULT '',
			created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
			updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
			archived_at TIMESTAMPTZ
		);

		CREATE INDEX IF NOT EXISTS idx_coach_conversations_user_updated
			ON coach_conversations (user_id, updated_at DESC)
			WHERE archived_at IS NULL;

		CREATE TABLE IF NOT EXISTS coach_messages (
			id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
			conversation_id UUID NOT NULL REFERENCES coach_conversations(id) ON DELETE CASCADE,
			role TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
			input_mode TEXT NOT NULL DEFAULT 'text' CHECK (input_mode IN ('text', 'voice_note', 'voice_live')),
			output_mode TEXT NOT NULL DEFAULT 'text' CHECK (output_mode IN ('text', 'voice_live')),
			content TEXT NOT NULL DEFAULT '',
			audio_url TEXT NOT NULL DEFAULT '',
			audio_mime TEXT NOT NULL DEFAULT '',
			duration_ms INT NOT NULL DEFAULT 0 CHECK (duration_ms >= 0),
			actions JSONB NOT NULL DEFAULT '[]'::jsonb,
			created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
		);

		CREATE INDEX IF NOT EXISTS idx_coach_messages_conv_created
			ON coach_messages (conversation_id, created_at ASC);

		INSERT INTO schema_migrations (version) VALUES ('010_coach_chats')
		ON CONFLICT (version) DO NOTHING;
	`)
	return err
}

// ---- Public (JWT-authenticated) Coach Chat Endpoints ----

// GET /api/coach/conversations — accessible in both Pro and Free (read-only history)
func (s *Server) handleListCoachConversations(w http.ResponseWriter, r *http.Request) {
	userID := r.Header.Get("X-User-ID")
	if userID == "" {
		writeError(w, http.StatusUnauthorized, "missing user context")
		return
	}

	rows, err := s.db.Query(r.Context(), `
		SELECT
			c.id::text,
			c.user_id::text,
			c.title,
			COALESCE(cnt.total, 0) AS message_count,
			COALESCE(lm.content, '') AS last_message,
			COALESCE(lm.input_mode, 'text') AS last_input_mode,
			c.created_at,
			c.updated_at
		FROM coach_conversations c
		LEFT JOIN (
			SELECT conversation_id, COUNT(*)::int AS total
			FROM coach_messages
			GROUP BY conversation_id
		) cnt ON cnt.conversation_id = c.id
		LEFT JOIN LATERAL (
			SELECT content, input_mode
			FROM coach_messages
			WHERE conversation_id = c.id
			ORDER BY created_at DESC
			LIMIT 1
		) lm ON TRUE
		WHERE c.user_id = $1::uuid AND c.archived_at IS NULL
		ORDER BY c.updated_at DESC
		LIMIT 100
	`, userID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to load conversations")
		return
	}
	defer rows.Close()

	list := make([]CoachConversation, 0)
	for rows.Next() {
		var c CoachConversation
		if err := rows.Scan(
			&c.ID, &c.UserID, &c.Title, &c.MessageCount, &c.LastMessage, &c.LastInputMode,
			&c.CreatedAt, &c.UpdatedAt,
		); err != nil {
			continue
		}
		if c.LastInputMode == "voice_note" && c.LastMessage != "" {
			c.LastMessage = "Голосовое сообщение"
		} else if len([]rune(c.LastMessage)) > 90 {
			c.LastMessage = string([]rune(c.LastMessage)[:90]) + "…"
		}
		list = append(list, c)
	}
	writeJSON(w, http.StatusOK, map[string]any{"conversations": list})
}

// POST /api/coach/conversations — requires active Pro
func (s *Server) handleCreateCoachConversation(w http.ResponseWriter, r *http.Request) {
	userID := r.Header.Get("X-User-ID")
	if userID == "" {
		writeError(w, http.StatusUnauthorized, "missing user context")
		return
	}
	ent, err := s.computeEntitlement(r.Context(), userID)
	if err != nil || !ent.IsPro {
		writeError(w, http.StatusForbidden, "AI-Коуч доступен только по подписке Pro")
		return
	}

	var req struct {
		Title string `json:"title"`
	}
	_ = json.NewDecoder(r.Body).Decode(&req)
	title := strings.TrimSpace(req.Title)
	if title == "" {
		title = "Новый чат"
	}
	if len([]rune(title)) > 120 {
		title = string([]rune(title)[:120])
	}

	var c CoachConversation
	err = s.db.QueryRow(r.Context(), `
		INSERT INTO coach_conversations (user_id, title)
		VALUES ($1::uuid, $2)
		RETURNING id::text, user_id::text, title, created_at, updated_at
	`, userID, title).Scan(&c.ID, &c.UserID, &c.Title, &c.CreatedAt, &c.UpdatedAt)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to create conversation")
		return
	}
	writeJSON(w, http.StatusCreated, c)
}

// GET /api/coach/conversations/{id} — accessible in both Pro and Free (read-only history)
func (s *Server) handleGetCoachConversation(w http.ResponseWriter, r *http.Request) {
	userID := r.Header.Get("X-User-ID")
	convID := strings.TrimSpace(r.PathValue("id"))
	if userID == "" || convID == "" {
		writeError(w, http.StatusBadRequest, "missing conversation id")
		return
	}

	var c CoachConversation
	err := s.db.QueryRow(r.Context(), `
		SELECT id::text, user_id::text, title, rolling_summary, created_at, updated_at
		FROM coach_conversations
		WHERE id = $1::uuid AND user_id = $2::uuid AND archived_at IS NULL
	`, convID, userID).Scan(&c.ID, &c.UserID, &c.Title, &c.RollingSummary, &c.CreatedAt, &c.UpdatedAt)
	if err != nil {
		if err == pgx.ErrNoRows {
			writeError(w, http.StatusNotFound, "Чат не найден")
			return
		}
		writeError(w, http.StatusInternalServerError, "failed to load conversation")
		return
	}

	rows, err := s.db.Query(r.Context(), `
		SELECT id::text, conversation_id::text, role, input_mode, output_mode, content,
		       audio_url, audio_mime, duration_ms, actions, created_at
		FROM coach_messages
		WHERE conversation_id = $1::uuid
		ORDER BY created_at ASC
		LIMIT 300
	`, convID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to load messages")
		return
	}
	defer rows.Close()

	msgs := make([]CoachMessage, 0)
	for rows.Next() {
		var m CoachMessage
		if err := rows.Scan(
			&m.ID, &m.ConversationID, &m.Role, &m.InputMode, &m.OutputMode, &m.Content,
			&m.AudioURL, &m.AudioMime, &m.DurationMs, &m.Actions, &m.CreatedAt,
		); err != nil {
			continue
		}
		msgs = append(msgs, m)
	}
	c.MessageCount = len(msgs)
	writeJSON(w, http.StatusOK, map[string]any{
		"conversation": c,
		"messages":     msgs,
	})
}

// PATCH /api/coach/conversations/{id} — rename conversation
func (s *Server) handleUpdateCoachConversation(w http.ResponseWriter, r *http.Request) {
	userID := r.Header.Get("X-User-ID")
	convID := strings.TrimSpace(r.PathValue("id"))
	if userID == "" || convID == "" {
		writeError(w, http.StatusBadRequest, "missing conversation id")
		return
	}
	var req struct {
		Title string `json:"title"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON")
		return
	}
	title := strings.TrimSpace(req.Title)
	if title == "" {
		writeError(w, http.StatusBadRequest, "title is required")
		return
	}
	if len([]rune(title)) > 120 {
		title = string([]rune(title)[:120])
	}

	var updated CoachConversation
	err := s.db.QueryRow(r.Context(), `
		UPDATE coach_conversations
		SET title = $3, updated_at = NOW()
		WHERE id = $1::uuid AND user_id = $2::uuid AND archived_at IS NULL
		RETURNING id::text, user_id::text, title, created_at, updated_at
	`, convID, userID, title).Scan(&updated.ID, &updated.UserID, &updated.Title, &updated.CreatedAt, &updated.UpdatedAt)
	if err != nil {
		if err == pgx.ErrNoRows {
			writeError(w, http.StatusNotFound, "Чат не найден")
			return
		}
		writeError(w, http.StatusInternalServerError, "failed to rename conversation")
		return
	}
	writeJSON(w, http.StatusOK, updated)
}

// DELETE /api/coach/conversations/{id}
func (s *Server) handleDeleteCoachConversation(w http.ResponseWriter, r *http.Request) {
	userID := r.Header.Get("X-User-ID")
	convID := strings.TrimSpace(r.PathValue("id"))
	if userID == "" || convID == "" {
		writeError(w, http.StatusBadRequest, "missing conversation id")
		return
	}
	tag, err := s.db.Exec(r.Context(), `
		UPDATE coach_conversations
		SET archived_at = NOW()
		WHERE id = $1::uuid AND user_id = $2::uuid AND archived_at IS NULL
	`, convID, userID)
	if err != nil || tag.RowsAffected() == 0 {
		writeError(w, http.StatusNotFound, "Чат не найден")
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"deleted": true})
}

// GET /api/coach/audio/{id} — stream saved voice_note audio file (accessible in read-only too)
func (s *Server) handleGetCoachAudio(w http.ResponseWriter, r *http.Request) {
	userID := r.Header.Get("X-User-ID")
	msgID := strings.TrimSpace(r.PathValue("id"))
	if userID == "" || msgID == "" {
		writeError(w, http.StatusBadRequest, "missing message id")
		return
	}

	var audioURL, audioMime string
	err := s.db.QueryRow(r.Context(), `
		SELECT m.audio_url, m.audio_mime
		FROM coach_messages m
		JOIN coach_conversations c ON c.id = m.conversation_id
		WHERE m.id = $1::uuid AND c.user_id = $2::uuid
	`, msgID, userID).Scan(&audioURL, &audioMime)
	if err != nil || audioURL == "" {
		writeError(w, http.StatusNotFound, "Аудиофайл не найден")
		return
	}

	ext := extFromAudioMime(audioMime)
	diskPath := filepath.Join(coachAudioDir(), msgID+ext)
	if _, statErr := os.Stat(diskPath); statErr != nil {
		// Fallback check for common extensions
		for _, tryExt := range []string{".webm", ".m4a", ".mp4", ".ogg", ".opus"} {
			candidate := filepath.Join(coachAudioDir(), msgID+tryExt)
			if _, e := os.Stat(candidate); e == nil {
				diskPath = candidate
				break
			}
		}
	}

	if audioMime == "" {
		audioMime = "audio/webm"
	}
	w.Header().Set("Content-Type", audioMime)
	w.Header().Set("Cache-Control", "private, max-age=86400")
	http.ServeFile(w, r, diskPath)
}

func extFromAudioMime(mime string) string {
	m := strings.ToLower(strings.TrimSpace(mime))
	switch {
	case strings.Contains(m, "mp4"), strings.Contains(m, "m4a"):
		return ".m4a"
	case strings.Contains(m, "ogg"), strings.Contains(m, "opus"):
		return ".ogg"
	case strings.Contains(m, "mpeg"), strings.Contains(m, "mp3"):
		return ".mp3"
	default:
		return ".webm"
	}
}

// ---- Internal Endpoints for ai-orchestrator ----

func (s *Server) handleInternalCoachContext(w http.ResponseWriter, r *http.Request) {
	convID := strings.TrimSpace(r.PathValue("id"))
	userID := strings.TrimSpace(r.URL.Query().Get("user_id"))
	if convID == "" || userID == "" {
		writeError(w, http.StatusBadRequest, "missing conversation_id or user_id")
		return
	}

	var title, summary string
	err := s.db.QueryRow(r.Context(), `
		SELECT title, rolling_summary
		FROM coach_conversations
		WHERE id = $1::uuid AND user_id = $2::uuid AND archived_at IS NULL
	`, convID, userID).Scan(&title, &summary)
	if err != nil {
		if err == pgx.ErrNoRows {
			writeError(w, http.StatusNotFound, "conversation not found")
			return
		}
		writeError(w, http.StatusInternalServerError, "failed to load conversation")
		return
	}

	var totalCount int
	_ = s.db.QueryRow(r.Context(), `SELECT COUNT(*)::int FROM coach_messages WHERE conversation_id = $1::uuid`, convID).Scan(&totalCount)

	// Fetch last 14 messages in chronological order
	rows, err := s.db.Query(r.Context(), `
		SELECT id::text, role, input_mode, output_mode, content, created_at
		FROM (
			SELECT id, role, input_mode, output_mode, content, created_at
			FROM coach_messages
			WHERE conversation_id = $1::uuid
			ORDER BY created_at DESC
			LIMIT 14
		) sub
		ORDER BY created_at ASC
	`, convID)
	msgs := make([]map[string]any, 0)
	if err == nil {
		defer rows.Close()
		for rows.Next() {
			var id, role, inMode, outMode, content string
			var createdAt time.Time
			if err := rows.Scan(&id, &role, &inMode, &outMode, &content, &createdAt); err == nil {
				msgs = append(msgs, map[string]any{
					"id":          id,
					"role":        role,
					"input_mode":  inMode,
					"output_mode": outMode,
					"content":     content,
					"created_at":  createdAt,
				})
			}
		}
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"conversation_id": convID,
		"title":           title,
		"rolling_summary": summary,
		"total_messages":  totalCount,
		"messages":        msgs,
	})
}

func (s *Server) handleInternalCoachAppendMessage(w http.ResponseWriter, r *http.Request) {
	convID := strings.TrimSpace(r.PathValue("id"))
	if convID == "" {
		writeError(w, http.StatusBadRequest, "missing conversation id")
		return
	}

	var req struct {
		UserID      string   `json:"user_id"`
		Role        string   `json:"role"`
		InputMode   string   `json:"input_mode"`
		OutputMode  string   `json:"output_mode"`
		Content     string   `json:"content"`
		AudioBase64 string   `json:"audio_base64,omitempty"`
		AudioMime   string   `json:"audio_mime,omitempty"`
		DurationMs  int      `json:"duration_ms,omitempty"`
		Actions     []string `json:"actions,omitempty"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON")
		return
	}
	if req.Role != "user" && req.Role != "assistant" {
		writeError(w, http.StatusBadRequest, "invalid role")
		return
	}
	if req.InputMode == "" {
		req.InputMode = "text"
	}
	if req.OutputMode == "" {
		req.OutputMode = "text"
	}

	ctx := r.Context()
	// Verify conversation belongs to user
	var owner string
	if err := s.db.QueryRow(ctx, `
		SELECT user_id::text FROM coach_conversations
		WHERE id = $1::uuid AND archived_at IS NULL
	`, convID).Scan(&owner); err != nil || (req.UserID != "" && owner != req.UserID) {
		writeError(w, http.StatusNotFound, "conversation not found")
		return
	}

	actionsJSON, _ := json.Marshal(req.Actions)
	if len(req.Actions) == 0 {
		actionsJSON = []byte("[]")
	}

	var msg CoachMessage
	err := s.db.QueryRow(ctx, `
		INSERT INTO coach_messages (conversation_id, role, input_mode, output_mode, content, audio_mime, duration_ms, actions)
		VALUES ($1::uuid, $2, $3, $4, $5, $6, $7, $8::jsonb)
		RETURNING id::text, conversation_id::text, role, input_mode, output_mode, content, audio_url, audio_mime, duration_ms, actions, created_at
	`, convID, req.Role, req.InputMode, req.OutputMode, req.Content, req.AudioMime, req.DurationMs, actionsJSON).Scan(
		&msg.ID, &msg.ConversationID, &msg.Role, &msg.InputMode, &msg.OutputMode,
		&msg.Content, &msg.AudioURL, &msg.AudioMime, &msg.DurationMs, &msg.Actions, &msg.CreatedAt,
	)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to save message: "+err.Error())
		return
	}

	// If voice_note audio was provided, persist it on disk and update audio_url
	if req.AudioBase64 != "" {
		rawAudio, decErr := base64.StdEncoding.DecodeString(req.AudioBase64)
		if decErr == nil && len(rawAudio) > 0 {
			ext := extFromAudioMime(req.AudioMime)
			diskPath := filepath.Join(coachAudioDir(), msg.ID+ext)
			if writeErr := os.WriteFile(diskPath, rawAudio, 0o644); writeErr == nil {
				audioURL := fmt.Sprintf("/api/coach/audio/%s", msg.ID)
				_, _ = s.db.Exec(ctx, `UPDATE coach_messages SET audio_url = $2 WHERE id = $1::uuid`, msg.ID, audioURL)
				msg.AudioURL = audioURL
			} else {
				log.Printf("warning: failed to write voice_note audio %s: %v", diskPath, writeErr)
			}
		}
	}

	_, _ = s.db.Exec(ctx, `UPDATE coach_conversations SET updated_at = NOW() WHERE id = $1::uuid`, convID)
	writeJSON(w, http.StatusCreated, msg)
}

func (s *Server) handleInternalCoachUpdateMeta(w http.ResponseWriter, r *http.Request) {
	convID := strings.TrimSpace(r.PathValue("id"))
	if convID == "" {
		writeError(w, http.StatusBadRequest, "missing conversation id")
		return
	}
	var req struct {
		Title          *string `json:"title,omitempty"`
		RollingSummary *string `json:"rolling_summary,omitempty"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON")
		return
	}

	if req.Title != nil {
		t := strings.TrimSpace(*req.Title)
		if t != "" {
			if len([]rune(t)) > 120 {
				t = string([]rune(t)[:120])
			}
			_, _ = s.db.Exec(r.Context(), `
				UPDATE coach_conversations SET title = $2, updated_at = NOW() WHERE id = $1::uuid
			`, convID, t)
		}
	}
	if req.RollingSummary != nil {
		_, _ = s.db.Exec(r.Context(), `
			UPDATE coach_conversations SET rolling_summary = $2 WHERE id = $1::uuid
		`, convID, strings.TrimSpace(*req.RollingSummary))
	}
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}
