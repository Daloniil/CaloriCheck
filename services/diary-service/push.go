package main

import (
	"context"
	"encoding/json"
	"log"
	"net/http"
	"time"

	webpush "github.com/SherClockHolmes/webpush-go"
)

type PushSubscriptionReq struct {
	Endpoint string `json:"endpoint"`
	Keys     struct {
		P256dh string `json:"p256dh"`
		Auth   string `json:"auth"`
	} `json:"keys"`
}

type PushNotifyReq struct {
	Title string `json:"title"`
	Body  string `json:"body"`
	URL   string `json:"url,omitempty"`
	Tag   string `json:"tag,omitempty"`
}

func (s *Server) ensureVAPIDKeys(ctx context.Context) error {
	// Ensure tables exist even on pre-initialized volumes
	_, err := s.db.Exec(ctx, `
		CREATE TABLE IF NOT EXISTS app_kv (
			key TEXT PRIMARY KEY,
			value TEXT NOT NULL,
			updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
		);
		CREATE TABLE IF NOT EXISTS push_subscriptions (
			id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
			user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
			endpoint TEXT NOT NULL UNIQUE,
			p256dh TEXT NOT NULL,
			auth TEXT NOT NULL,
			last_reminder_date DATE,
			created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
		);
		CREATE INDEX IF NOT EXISTS idx_push_subs_user ON push_subscriptions (user_id);
	`)
	if err != nil {
		return err
	}

	var pub, priv string
	err1 := s.db.QueryRow(ctx, `SELECT value FROM app_kv WHERE key = 'vapid_public_key'`).Scan(&pub)
	err2 := s.db.QueryRow(ctx, `SELECT value FROM app_kv WHERE key = 'vapid_private_key'`).Scan(&priv)
	if err1 == nil && err2 == nil && pub != "" && priv != "" {
		s.vapidPublic = pub
		s.vapidPrivate = priv
		return nil
	}

	privKey, pubKey, err := webpush.GenerateVAPIDKeys()
	if err != nil {
		return err
	}
	_, err = s.db.Exec(ctx, `
		INSERT INTO app_kv (key, value) VALUES ('vapid_public_key', $1), ('vapid_private_key', $2)
		ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()
	`, pubKey, privKey)
	if err != nil {
		return err
	}
	s.vapidPublic = pubKey
	s.vapidPrivate = privKey
	log.Printf("generated new VAPID keypair for Web Push")
	return nil
}

func (s *Server) sendPushToUser(ctx context.Context, userID, title, body, urlPath, tag string) int {
	if s.vapidPublic == "" || s.vapidPrivate == "" {
		return 0
	}
	rows, err := s.db.Query(ctx, `
		SELECT id::text, endpoint, p256dh, auth FROM push_subscriptions WHERE user_id = $1::uuid
	`, userID)
	if err != nil {
		return 0
	}
	defer rows.Close()

	payloadBytes, _ := json.Marshal(map[string]string{
		"title": title,
		"body":  body,
		"url":   urlPath,
		"tag":   tag,
	})

	sent := 0
	var staleIDs []string
	for rows.Next() {
		var id, endpoint, p256dh, auth string
		if err := rows.Scan(&id, &endpoint, &p256dh, &auth); err != nil {
			continue
		}
		sub := &webpush.Subscription{
			Endpoint: endpoint,
			Keys: webpush.Keys{
				P256dh: p256dh,
				Auth:   auth,
			},
		}
		resp, err := webpush.SendNotification(payloadBytes, sub, &webpush.Options{
			Subscriber:      "hello@calorivoice.uk",
			VAPIDPublicKey:  s.vapidPublic,
			VAPIDPrivateKey: s.vapidPrivate,
			TTL:             3600,
			Urgency:         webpush.UrgencyHigh,
		})
		if err != nil {
			log.Printf("webpush error for user=%s: %v", userID, err)
			continue
		}
		_ = resp.Body.Close()
		log.Printf("webpush sent user=%s status=%d", userID, resp.StatusCode)
		if resp.StatusCode == http.StatusGone || resp.StatusCode == http.StatusNotFound {
			staleIDs = append(staleIDs, id)
			continue
		}
		if resp.StatusCode >= 200 && resp.StatusCode < 300 {
			sent++
		}
	}

	for _, stale := range staleIDs {
		_, _ = s.db.Exec(ctx, `DELETE FROM push_subscriptions WHERE id = $1::uuid`, stale)
	}
	return sent
}

func (s *Server) handleGetVapidKey(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]string{"public_key": s.vapidPublic})
}

func (s *Server) handlePushSubscribe(w http.ResponseWriter, r *http.Request) {
	userID := r.Header.Get("X-User-ID")
	if userID == "" {
		writeError(w, http.StatusUnauthorized, "missing user context")
		return
	}
	var req PushSubscriptionReq
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil || req.Endpoint == "" || req.Keys.P256dh == "" || req.Keys.Auth == "" {
		writeError(w, http.StatusBadRequest, "invalid push subscription")
		return
	}
	_, err := s.db.Exec(r.Context(), `
		INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth)
		VALUES ($1::uuid, $2, $3, $4)
		ON CONFLICT (endpoint) DO UPDATE SET
			user_id = EXCLUDED.user_id,
			p256dh = EXCLUDED.p256dh,
			auth = EXCLUDED.auth
	`, userID, req.Endpoint, req.Keys.P256dh, req.Keys.Auth)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to save subscription")
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"status": "subscribed"})
}

func (s *Server) handlePushNotify(w http.ResponseWriter, r *http.Request) {
	userID := r.Header.Get("X-User-ID")
	if userID == "" {
		writeError(w, http.StatusUnauthorized, "missing user context")
		return
	}
	var req PushNotifyReq
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON")
		return
	}
	if req.Title == "" {
		req.Title = "CaloriCheck"
	}
	if req.URL == "" {
		req.URL = "/"
	}
	if req.Tag == "" {
		req.Tag = "caloricheck-push"
	}
	sent := s.sendPushToUser(r.Context(), userID, req.Title, req.Body, req.URL, req.Tag)
	writeJSON(w, http.StatusOK, map[string]int{"sent": sent})
}

func (s *Server) notifyAllUsersOfRelease(ctx context.Context, releaseID string) {
	if releaseID == "" || s.vapidPublic == "" || s.vapidPrivate == "" {
		return
	}
	var lastRelease string
	_ = s.db.QueryRow(ctx, `SELECT value FROM app_kv WHERE key = 'last_notified_release'`).Scan(&lastRelease)
	if lastRelease == releaseID {
		return
	}
	_, _ = s.db.Exec(ctx, `
		INSERT INTO app_kv (key, value) VALUES ('last_notified_release', $1)
		ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()
	`, releaseID)

	rows, err := s.db.Query(ctx, `SELECT DISTINCT user_id::text FROM push_subscriptions`)
	if err != nil {
		return
	}
	defer rows.Close()

	var userIDs []string
	for rows.Next() {
		var uid string
		if err := rows.Scan(&uid); err == nil {
			userIDs = append(userIDs, uid)
		}
	}
	for _, uid := range userIDs {
		s.sendPushToUser(
			ctx,
			uid,
			"CaloriCheck · Вышло обновление",
			"Открой приложение — новая версия установится автоматически.",
			"/",
			"caloricheck-app-update",
		)
	}
}

// startEveningReminderLoop checks every minute whether any subscribed user is at 22:00 local time
// with 0 meals and 0 workouts logged today, and sends a gentle Web Push reminder once per day.
func (s *Server) startEveningReminderLoop() {
	ticker := time.NewTicker(1 * time.Minute)
	go func() {
		defer ticker.Stop()
		for range ticker.C {
			ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
			s.checkAndSendEveningReminders(ctx)
			cancel()
		}
	}()
}

func (s *Server) checkAndSendEveningReminders(ctx context.Context) {
	rows, err := s.db.Query(ctx, `
		SELECT DISTINCT ps.user_id::text, COALESCE(up.timezone, 'Europe/Kyiv')
		FROM push_subscriptions ps
		LEFT JOIN user_profiles up ON up.user_id = ps.user_id
	`)
	if err != nil {
		return
	}
	defer rows.Close()

	type candidate struct {
		userID string
		tz     string
	}
	var candidates []candidate
	for rows.Next() {
		var c candidate
		if err := rows.Scan(&c.userID, &c.tz); err == nil {
			candidates = append(candidates, c)
		}
	}

	for _, c := range candidates {
		loc, err := time.LoadLocation(c.tz)
		if err != nil {
			loc = time.UTC
		}
		nowLocal := time.Now().In(loc)
		if nowLocal.Hour() != 22 || nowLocal.Minute() > 10 {
			continue
		}
		todayStr := nowLocal.Format("2006-01-02")

		// Skip if already reminded today
		var already int
		_ = s.db.QueryRow(ctx, `
			SELECT COUNT(*) FROM push_subscriptions
			WHERE user_id = $1::uuid AND last_reminder_date = $2::date
		`, c.userID, todayStr).Scan(&already)
		if already > 0 {
			continue
		}

		// Skip if user already logged any meal or workout today
		var entriesCount int
		_ = s.db.QueryRow(ctx, `
			SELECT (SELECT COUNT(*) FROM meal_entries WHERE user_id = $1::uuid AND entry_date = $2::date)
			     + (SELECT COUNT(*) FROM workout_entries WHERE user_id = $1::uuid AND entry_date = $2::date)
		`, c.userID, todayStr).Scan(&entriesCount)
		if entriesCount > 0 {
			continue
		}

		sent := s.sendPushToUser(
			ctx,
			c.userID,
			"CaloriCheck · Не забудь затрекать день",
			"Сегодня ещё нет записей — продиктуй голосом за 5 секунд.",
			"/",
			"caloricheck-daily-reminder",
		)
		if sent > 0 {
			_, _ = s.db.Exec(ctx, `
				UPDATE push_subscriptions SET last_reminder_date = $2::date WHERE user_id = $1::uuid
			`, c.userID, todayStr)
		}
	}
}
