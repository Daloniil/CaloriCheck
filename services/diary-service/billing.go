package main

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"math/big"
	"net/http"
	"os"
	"strings"
	"sync"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
)

const giftCodeAlphabet = "23456789ABCDEFGHJKMNPQRSTUVWXYZ"

// ---- Domain Models ----

type SubscriptionRecord struct {
	ID                string     `json:"id"`
	UserID            string     `json:"user_id"`
	Provider          string     `json:"provider"`
	ExternalID        string     `json:"external_id"`
	Status            string     `json:"status"`
	TrialEnd          *time.Time `json:"trial_end,omitempty"`
	CurrentPeriodEnd  time.Time  `json:"current_period_end"`
	CancelAtPeriodEnd bool       `json:"cancel_at_period_end"`
	CreatedAt         time.Time  `json:"created_at"`
	UpdatedAt         time.Time  `json:"updated_at"`
}

type EntitlementStatus struct {
	IsPro             bool       `json:"is_pro"`
	Source            string     `json:"source"`   // admin | subscription | gift | none
	Provider          string     `json:"provider"` // mock | stripe | gift | admin | none
	Status            string     `json:"status"`   // trialing | active | past_due | canceled | expired | lifetime | free
	EndsAt            *time.Time `json:"ends_at,omitempty"`
	TrialEnd          *time.Time `json:"trial_end,omitempty"`
	IsLifetime        bool       `json:"is_lifetime"`
	CancelAtPeriodEnd bool       `json:"cancel_at_period_end"`
	CanStartTrial     bool       `json:"can_start_trial"`
	HasUsedTrial      bool       `json:"has_used_trial"`
	HasUsedGiftCode   bool       `json:"has_used_gift_code"`
	HasActiveStripe   bool       `json:"has_active_stripe"`
	AdminGrantReason  string     `json:"admin_grant_reason,omitempty"`
}

type EntitlementHistoryItem struct {
	ID             string     `json:"id"`
	Source         string     `json:"source"`
	StartsAt       time.Time  `json:"starts_at"`
	EndsAt         *time.Time `json:"ends_at,omitempty"`
	IsLifetime     bool       `json:"is_lifetime"`
	GrantedByAdmin string     `json:"granted_by_admin"`
	Reason         string     `json:"reason"`
	RevokedAt      *time.Time `json:"revoked_at,omitempty"`
	CreatedAt      time.Time  `json:"created_at"`
}

type GiftCodeItem struct {
	ID             string     `json:"id"`
	Code           string     `json:"code"`
	DurationDays   int        `json:"duration_days"`
	MaxUses        int        `json:"max_uses"`
	UsedCount      int        `json:"used_count"`
	CampaignTag    string     `json:"campaign_tag"`
	ExpiresAt      *time.Time `json:"expires_at,omitempty"`
	IsRevoked      bool       `json:"is_revoked"`
	Status         string     `json:"status"` // active | redeemed | expired | revoked
	CreatedByAdmin string     `json:"created_by_admin"`
	CreatedAt      time.Time  `json:"created_at"`
	RedeemedBy     string     `json:"redeemed_by,omitempty"`
	RedeemedAt     *time.Time `json:"redeemed_at,omitempty"`
}

type AdminAuditLogItem struct {
	ID           int64           `json:"id"`
	AdminActor   string          `json:"admin_actor"`
	Action       string          `json:"action"`
	TargetUserID *string         `json:"target_user_id,omitempty"`
	TargetLabel  string          `json:"target_label"`
	Details      json.RawMessage `json:"details"`
	CreatedAt    time.Time       `json:"created_at"`
}

// ---- BillingProvider Interface (Stage 1: Mock, Stage 5: Stripe drop-in) ----

type BillingProvider interface {
	Name() string
	StartSubscription(ctx context.Context, userID string, hasUsedTrial bool) (*SubscriptionRecord, error)
	CancelSubscription(ctx context.Context, userID string) (*SubscriptionRecord, error)
	ResumeSubscription(ctx context.Context, userID string) (*SubscriptionRecord, error)
	SyncExpiredSubscriptions(ctx context.Context) error
}

type MockBillingProvider struct {
	db *pgxpool.Pool
}

func NewMockBillingProvider(db *pgxpool.Pool) *MockBillingProvider {
	return &MockBillingProvider{db: db}
}

func (m *MockBillingProvider) Name() string { return "mock" }

func (m *MockBillingProvider) StartSubscription(ctx context.Context, userID string, hasUsedTrial bool) (*SubscriptionRecord, error) {
	now := time.Now().UTC()
	status := "trialing"
	var trialEnd *time.Time
	periodEnd := now.Add(7 * 24 * time.Hour)
	if hasUsedTrial {
		status = "active"
		periodEnd = now.Add(30 * 24 * time.Hour)
	} else {
		t := periodEnd
		trialEnd = &t
	}

	tx, err := m.db.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	// Ensure no active/trialing subscription already exists
	var existingCount int
	if err := tx.QueryRow(ctx, `
		SELECT COUNT(*) FROM subscriptions
		WHERE user_id = $1::uuid AND status IN ('trialing', 'active', 'past_due') AND current_period_end > NOW()
	`, userID).Scan(&existingCount); err != nil {
		return nil, err
	}
	if existingCount > 0 {
		return nil, errors.New("already_subscribed")
	}

	// Expire any stale rows so partial unique index stays clean
	_, _ = tx.Exec(ctx, `
		UPDATE subscriptions
		SET status = 'expired', updated_at = NOW()
		WHERE user_id = $1::uuid AND status IN ('trialing', 'active', 'past_due') AND current_period_end <= NOW()
	`, userID)

	extID := fmt.Sprintf("mock_sub_%d", now.UnixNano())
	var rec SubscriptionRecord
	err = tx.QueryRow(ctx, `
		INSERT INTO subscriptions (user_id, provider, external_id, status, trial_end, current_period_end, cancel_at_period_end)
		VALUES ($1::uuid, 'mock', $2, $3, $4, $5, FALSE)
		RETURNING id::text, user_id::text, provider, external_id, status, trial_end, current_period_end, cancel_at_period_end, created_at, updated_at
	`, userID, extID, status, trialEnd, periodEnd).Scan(
		&rec.ID, &rec.UserID, &rec.Provider, &rec.ExternalID, &rec.Status,
		&rec.TrialEnd, &rec.CurrentPeriodEnd, &rec.CancelAtPeriodEnd, &rec.CreatedAt, &rec.UpdatedAt,
	)
	if err != nil {
		return nil, err
	}

	if !hasUsedTrial {
		if _, err := tx.Exec(ctx, `UPDATE users SET has_used_trial = TRUE WHERE id = $1::uuid`, userID); err != nil {
			return nil, err
		}
	}

	if err := tx.Commit(ctx); err != nil {
		return nil, err
	}
	return &rec, nil
}

func (m *MockBillingProvider) CancelSubscription(ctx context.Context, userID string) (*SubscriptionRecord, error) {
	var rec SubscriptionRecord
	err := m.db.QueryRow(ctx, `
		UPDATE subscriptions
		SET cancel_at_period_end = TRUE, updated_at = NOW()
		WHERE id = (
			SELECT id FROM subscriptions
			WHERE user_id = $1::uuid AND status IN ('trialing', 'active') AND current_period_end > NOW()
			ORDER BY current_period_end DESC
			LIMIT 1
		)
		RETURNING id::text, user_id::text, provider, external_id, status, trial_end, current_period_end, cancel_at_period_end, created_at, updated_at
	`, userID).Scan(
		&rec.ID, &rec.UserID, &rec.Provider, &rec.ExternalID, &rec.Status,
		&rec.TrialEnd, &rec.CurrentPeriodEnd, &rec.CancelAtPeriodEnd, &rec.CreatedAt, &rec.UpdatedAt,
	)
	if err != nil {
		return nil, err
	}
	return &rec, nil
}

func (m *MockBillingProvider) ResumeSubscription(ctx context.Context, userID string) (*SubscriptionRecord, error) {
	var rec SubscriptionRecord
	err := m.db.QueryRow(ctx, `
		UPDATE subscriptions
		SET cancel_at_period_end = FALSE, updated_at = NOW()
		WHERE id = (
			SELECT id FROM subscriptions
			WHERE user_id = $1::uuid AND status IN ('trialing', 'active') AND current_period_end > NOW()
			ORDER BY current_period_end DESC
			LIMIT 1
		)
		RETURNING id::text, user_id::text, provider, external_id, status, trial_end, current_period_end, cancel_at_period_end, created_at, updated_at
	`, userID).Scan(
		&rec.ID, &rec.UserID, &rec.Provider, &rec.ExternalID, &rec.Status,
		&rec.TrialEnd, &rec.CurrentPeriodEnd, &rec.CancelAtPeriodEnd, &rec.CreatedAt, &rec.UpdatedAt,
	)
	if err != nil {
		return nil, err
	}
	return &rec, nil
}

func (m *MockBillingProvider) SyncExpiredSubscriptions(ctx context.Context) error {
	// 1. Expire any canceled / cancel_at_period_end subscriptions past current_period_end
	_, err := m.db.Exec(ctx, `
		UPDATE subscriptions
		SET status = 'expired', updated_at = NOW()
		WHERE current_period_end <= NOW()
		  AND (
			status = 'canceled'
			OR (status IN ('trialing', 'active') AND cancel_at_period_end = TRUE)
		  )
	`)
	if err != nil {
		return err
	}

	// 2. Auto-convert mock trialing -> active (30d) when trial ends and not canceled
	_, err = m.db.Exec(ctx, `
		UPDATE subscriptions
		SET status = 'active',
		    current_period_end = current_period_end + INTERVAL '30 days',
		    updated_at = NOW()
		WHERE provider = 'mock'
		  AND status = 'trialing'
		  AND cancel_at_period_end = FALSE
		  AND current_period_end <= NOW()
	`)
	if err != nil {
		return err
	}

	// 3. Auto-renew mock active -> active (+30d) when period ends and not canceled
	_, err = m.db.Exec(ctx, `
		UPDATE subscriptions
		SET current_period_end = current_period_end + INTERVAL '30 days',
		    updated_at = NOW()
		WHERE provider = 'mock'
		  AND status = 'active'
		  AND cancel_at_period_end = FALSE
		  AND current_period_end <= NOW()
	`)
	return err
}

// ---- Per-User Gift Code Rate Limiter (5 attempts / minute) ----

type giftRateLimiter struct {
	mu      sync.Mutex
	buckets map[string][]time.Time
}

func newGiftRateLimiter() *giftRateLimiter {
	return &giftRateLimiter{buckets: make(map[string][]time.Time)}
}

func (g *giftRateLimiter) allow(userID string, limit int, window time.Duration) bool {
	now := time.Now()
	cutoff := now.Add(-window)
	g.mu.Lock()
	defer g.mu.Unlock()
	prev := g.buckets[userID]
	kept := prev[:0]
	for _, ts := range prev {
		if ts.After(cutoff) {
			kept = append(kept, ts)
		}
	}
	if len(kept) >= limit {
		g.buckets[userID] = kept
		return false
	}
	kept = append(kept, now)
	g.buckets[userID] = kept
	return true
}

// ---- Schema Initialization & Background Loop ----

func (s *Server) ensureBillingSchema(ctx context.Context) error {
	_, err := s.db.Exec(ctx, `
		ALTER TABLE users
			ADD COLUMN IF NOT EXISTS stripe_customer_id TEXT NOT NULL DEFAULT '',
			ADD COLUMN IF NOT EXISTS has_used_trial BOOLEAN NOT NULL DEFAULT FALSE,
			ADD COLUMN IF NOT EXISTS has_used_gift_code BOOLEAN NOT NULL DEFAULT FALSE,
			ADD COLUMN IF NOT EXISTS last_upsell_push_at TIMESTAMPTZ;

		CREATE TABLE IF NOT EXISTS subscriptions (
			id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
			user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
			provider TEXT NOT NULL DEFAULT 'mock' CHECK (provider IN ('mock', 'stripe')),
			external_id TEXT NOT NULL DEFAULT '',
			status TEXT NOT NULL CHECK (status IN ('trialing', 'active', 'past_due', 'canceled', 'expired')),
			trial_end TIMESTAMPTZ,
			current_period_end TIMESTAMPTZ NOT NULL,
			cancel_at_period_end BOOLEAN NOT NULL DEFAULT FALSE,
			created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
			updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
		);

		CREATE INDEX IF NOT EXISTS idx_subscriptions_user_status
			ON subscriptions (user_id, status, current_period_end DESC);

		CREATE UNIQUE INDEX IF NOT EXISTS idx_subscriptions_one_live_per_user
			ON subscriptions (user_id)
			WHERE status IN ('trialing', 'active', 'past_due');

		CREATE TABLE IF NOT EXISTS entitlements (
			id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
			user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
			source TEXT NOT NULL CHECK (source IN ('admin', 'gift')),
			starts_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
			ends_at TIMESTAMPTZ,
			is_lifetime BOOLEAN NOT NULL DEFAULT FALSE,
			granted_by_admin TEXT NOT NULL DEFAULT '',
			reason TEXT NOT NULL DEFAULT '',
			revoked_at TIMESTAMPTZ,
			created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
		);

		CREATE INDEX IF NOT EXISTS idx_entitlements_user_active
			ON entitlements (user_id, revoked_at, ends_at DESC);

		CREATE TABLE IF NOT EXISTS gift_codes (
			id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
			code TEXT NOT NULL UNIQUE,
			duration_days INT NOT NULL DEFAULT 7 CHECK (duration_days > 0 AND duration_days <= 3650),
			max_uses INT NOT NULL DEFAULT 1 CHECK (max_uses > 0),
			used_count INT NOT NULL DEFAULT 0 CHECK (used_count >= 0),
			campaign_tag TEXT NOT NULL DEFAULT '',
			expires_at TIMESTAMPTZ,
			is_revoked BOOLEAN NOT NULL DEFAULT FALSE,
			created_by_admin TEXT NOT NULL DEFAULT '',
			created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
		);

		CREATE INDEX IF NOT EXISTS idx_gift_codes_created_at
			ON gift_codes (created_at DESC);

		CREATE TABLE IF NOT EXISTS gift_redemptions (
			id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
			gift_code_id UUID NOT NULL REFERENCES gift_codes(id) ON DELETE CASCADE,
			user_id UUID NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
			redeemed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
		);

		CREATE INDEX IF NOT EXISTS idx_gift_redemptions_code
			ON gift_redemptions (gift_code_id);

		CREATE TABLE IF NOT EXISTS admin_audit_logs (
			id BIGSERIAL PRIMARY KEY,
			admin_actor TEXT NOT NULL DEFAULT 'admin',
			action TEXT NOT NULL,
			target_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
			target_label TEXT NOT NULL DEFAULT '',
			details JSONB NOT NULL DEFAULT '{}'::jsonb,
			created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
		);

		CREATE INDEX IF NOT EXISTS idx_admin_audit_logs_created
			ON admin_audit_logs (created_at DESC);
		CREATE INDEX IF NOT EXISTS idx_admin_audit_logs_user
			ON admin_audit_logs (target_user_id, created_at DESC);

		INSERT INTO schema_migrations (version) VALUES ('009_subscriptions_and_gifts')
		ON CONFLICT (version) DO NOTHING;
	`)
	return err
}

func (s *Server) startBillingSyncLoop() {
	ticker := time.NewTicker(1 * time.Minute)
	go func() {
		defer ticker.Stop()
		for range ticker.C {
			if s.billing == nil {
				continue
			}
			ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
			if err := s.billing.SyncExpiredSubscriptions(ctx); err != nil {
				log.Printf("billing sync error: %v", err)
			}
			cancel()
		}
	}()
}

// ---- Unified Entitlement Service (hasActivePro) ----

func (s *Server) computeEntitlement(ctx context.Context, userID string) (EntitlementStatus, error) {
	if s.billing != nil {
		_ = s.billing.SyncExpiredSubscriptions(ctx)
	}

	res := EntitlementStatus{
		IsPro:    false,
		Source:   "none",
		Provider: "none",
		Status:   "free",
	}

	var hasUsedTrial, hasUsedGift bool
	err := s.db.QueryRow(ctx, `
		SELECT has_used_trial, has_used_gift_code
		FROM users
		WHERE id = $1::uuid
	`, userID).Scan(&hasUsedTrial, &hasUsedGift)
	if err != nil {
		return res, err
	}
	res.HasUsedTrial = hasUsedTrial
	res.HasUsedGiftCode = hasUsedGift
	res.CanStartTrial = !hasUsedTrial

	// Check if user has an active Stripe subscription (useful for admin warning on revoke)
	var stripeCount int
	_ = s.db.QueryRow(ctx, `
		SELECT COUNT(*) FROM subscriptions
		WHERE user_id = $1::uuid AND provider = 'stripe' AND status IN ('trialing', 'active') AND current_period_end > NOW()
	`, userID).Scan(&stripeCount)
	res.HasActiveStripe = stripeCount > 0

	// Priority 1: Active Admin Grant (lifetime or ends_at > NOW())
	var adminEnds *time.Time
	var adminLifetime bool
	var adminReason string
	err = s.db.QueryRow(ctx, `
		SELECT ends_at, is_lifetime, reason
		FROM entitlements
		WHERE user_id = $1::uuid
		  AND source = 'admin'
		  AND revoked_at IS NULL
		  AND (is_lifetime = TRUE OR (ends_at IS NOT NULL AND ends_at > NOW()))
		ORDER BY is_lifetime DESC, ends_at DESC NULLS FIRST
		LIMIT 1
	`, userID).Scan(&adminEnds, &adminLifetime, &adminReason)
	if err == nil {
		res.IsPro = true
		res.Source = "admin"
		res.Provider = "admin"
		res.IsLifetime = adminLifetime
		res.EndsAt = adminEnds
		res.AdminGrantReason = adminReason
		if adminLifetime {
			res.Status = "lifetime"
		} else {
			res.Status = "active"
		}
		res.CanStartTrial = false
		return res, nil
	}

	// Priority 2: Active Subscription (trialing or active with current_period_end > NOW())
	var subProvider, subStatus string
	var subTrialEnd *time.Time
	var subPeriodEnd time.Time
	var subCancelAtEnd bool
	err = s.db.QueryRow(ctx, `
		SELECT provider, status, trial_end, current_period_end, cancel_at_period_end
		FROM subscriptions
		WHERE user_id = $1::uuid
		  AND status IN ('trialing', 'active')
		  AND current_period_end > NOW()
		ORDER BY current_period_end DESC
		LIMIT 1
	`, userID).Scan(&subProvider, &subStatus, &subTrialEnd, &subPeriodEnd, &subCancelAtEnd)
	if err == nil {
		res.IsPro = true
		res.Source = "subscription"
		res.Provider = subProvider
		res.Status = subStatus
		res.TrialEnd = subTrialEnd
		res.EndsAt = &subPeriodEnd
		res.CancelAtPeriodEnd = subCancelAtEnd
		res.CanStartTrial = false
		return res, nil
	}

	// Priority 3: Active Gift Entitlement (ends_at > NOW())
	var giftEnds time.Time
	err = s.db.QueryRow(ctx, `
		SELECT ends_at
		FROM entitlements
		WHERE user_id = $1::uuid
		  AND source = 'gift'
		  AND revoked_at IS NULL
		  AND ends_at IS NOT NULL
		  AND ends_at > NOW()
		ORDER BY ends_at DESC
		LIMIT 1
	`, userID).Scan(&giftEnds)
	if err == nil {
		res.IsPro = true
		res.Source = "gift"
		res.Provider = "gift"
		res.Status = "active"
		res.EndsAt = &giftEnds
		res.CanStartTrial = false
		return res, nil
	}

	// Check if user had a past subscription that expired (for informational status)
	var lastSubStatus string
	if err := s.db.QueryRow(ctx, `
		SELECT status FROM subscriptions
		WHERE user_id = $1::uuid
		ORDER BY updated_at DESC
		LIMIT 1
	`, userID).Scan(&lastSubStatus); err == nil && lastSubStatus == "expired" {
		res.Status = "expired"
	}

	return res, nil
}

// ---- User Subscription & Billing Handlers ----

func (s *Server) handleGetMySubscription(w http.ResponseWriter, r *http.Request) {
	userID := r.Header.Get("X-User-ID")
	if userID == "" {
		writeError(w, http.StatusUnauthorized, "missing user context")
		return
	}
	ent, err := s.computeEntitlement(r.Context(), userID)
	if err != nil {
		if err == pgx.ErrNoRows {
			writeError(w, http.StatusNotFound, "user not found")
			return
		}
		writeError(w, http.StatusInternalServerError, "failed to load subscription")
		return
	}
	writeJSON(w, http.StatusOK, ent)
}

func (s *Server) handleBillingSubscribe(w http.ResponseWriter, r *http.Request) {
	userID := r.Header.Get("X-User-ID")
	if userID == "" {
		writeError(w, http.StatusUnauthorized, "missing user context")
		return
	}
	cur, err := s.computeEntitlement(r.Context(), userID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to check current plan")
		return
	}
	if cur.IsPro && cur.Source == "subscription" {
		writeError(w, http.StatusConflict, "У вас уже активна Pro-подписка")
		return
	}

	if _, err := s.billing.StartSubscription(r.Context(), userID, cur.HasUsedTrial); err != nil {
		if err.Error() == "already_subscribed" {
			writeError(w, http.StatusConflict, "У вас уже активна Pro-подписка")
			return
		}
		log.Printf("billing subscribe error for user %s: %v", userID, err)
		writeError(w, http.StatusInternalServerError, "Не удалось оформить подписку")
		return
	}

	updated, err := s.computeEntitlement(r.Context(), userID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to reload subscription")
		return
	}
	writeJSON(w, http.StatusOK, updated)
}

func (s *Server) handleBillingCancel(w http.ResponseWriter, r *http.Request) {
	userID := r.Header.Get("X-User-ID")
	if userID == "" {
		writeError(w, http.StatusUnauthorized, "missing user context")
		return
	}
	if _, err := s.billing.CancelSubscription(r.Context(), userID); err != nil {
		if err == pgx.ErrNoRows {
			writeError(w, http.StatusNotFound, "Активная подписка не найдена")
			return
		}
		writeError(w, http.StatusInternalServerError, "Не удалось отменить подписку")
		return
	}
	updated, err := s.computeEntitlement(r.Context(), userID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to reload subscription")
		return
	}
	writeJSON(w, http.StatusOK, updated)
}

func (s *Server) handleBillingResume(w http.ResponseWriter, r *http.Request) {
	userID := r.Header.Get("X-User-ID")
	if userID == "" {
		writeError(w, http.StatusUnauthorized, "missing user context")
		return
	}
	if _, err := s.billing.ResumeSubscription(r.Context(), userID); err != nil {
		if err == pgx.ErrNoRows {
			writeError(w, http.StatusNotFound, "Активная подписка не найдена")
			return
		}
		writeError(w, http.StatusInternalServerError, "Не удалось возобновить подписку")
		return
	}
	updated, err := s.computeEntitlement(r.Context(), userID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to reload subscription")
		return
	}
	writeJSON(w, http.StatusOK, updated)
}

// ---- Gift Code Redemption Handler ----

func normalizeGiftCode(raw string) string {
	cleaned := strings.ToUpper(strings.TrimSpace(raw))
	cleaned = strings.ReplaceAll(cleaned, " ", "")
	return cleaned
}

func (s *Server) handleRedeemGiftCode(w http.ResponseWriter, r *http.Request) {
	userID := r.Header.Get("X-User-ID")
	if userID == "" {
		writeError(w, http.StatusUnauthorized, "missing user context")
		return
	}
	if s.giftLimiter != nil && !s.giftLimiter.allow(userID, 5, time.Minute) {
		writeError(w, http.StatusTooManyRequests, "Слишком много попыток ввода кода. Попробуйте через минуту.")
		return
	}

	var req struct {
		Code string `json:"code"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "Некорректный формат запроса")
		return
	}
	code := normalizeGiftCode(req.Code)
	if len(code) < 4 || len(code) > 64 {
		writeError(w, http.StatusBadRequest, "Введите корректный гифт-код")
		return
	}

	// Hard backend guard: deny activation if user already has active Pro
	cur, err := s.computeEntitlement(r.Context(), userID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "Не удалось проверить статус подписки")
		return
	}
	if cur.IsPro {
		writeError(w, http.StatusConflict, "У вас уже активна Pro-подписка")
		return
	}
	if cur.HasUsedGiftCode {
		writeError(w, http.StatusConflict, "Вы уже использовали гифт-код на этом аккаунте")
		return
	}

	ctx := r.Context()
	tx, err := s.db.Begin(ctx)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "Ошибка транзакции")
		return
	}
	defer func() { _ = tx.Rollback(ctx) }()

	// Lock user row to prevent concurrent double-redemption
	var usedGift bool
	if err := tx.QueryRow(ctx, `SELECT has_used_gift_code FROM users WHERE id = $1::uuid FOR UPDATE`, userID).Scan(&usedGift); err != nil {
		writeError(w, http.StatusNotFound, "Пользователь не найден")
		return
	}
	if usedGift {
		writeError(w, http.StatusConflict, "Вы уже использовали гифт-код на этом аккаунте")
		return
	}

	// Atomic code consumption
	var giftID string
	var durationDays int
	err = tx.QueryRow(ctx, `
		UPDATE gift_codes
		SET used_count = used_count + 1
		WHERE code = $1
		  AND is_revoked = FALSE
		  AND (expires_at IS NULL OR expires_at > NOW())
		  AND used_count < max_uses
		RETURNING id::text, duration_days
	`, code).Scan(&giftID, &durationDays)
	if err != nil {
		if err == pgx.ErrNoRows {
			// Give a helpful error message by checking why it failed
			var isRevoked bool
			var usedCnt, maxUses int
			var expiresAt *time.Time
			checkErr := tx.QueryRow(ctx, `
				SELECT is_revoked, used_count, max_uses, expires_at FROM gift_codes WHERE code = $1
			`, code).Scan(&isRevoked, &usedCnt, &maxUses, &expiresAt)
			if checkErr != nil {
				writeError(w, http.StatusNotFound, "Гифт-код не найден")
				return
			}
			if isRevoked {
				writeError(w, http.StatusGone, "Этот гифт-код был отозван")
				return
			}
			if expiresAt != nil && !expiresAt.After(time.Now()) {
				writeError(w, http.StatusGone, "Срок действия гифт-кода истёк")
				return
			}
			if usedCnt >= maxUses {
				writeError(w, http.StatusConflict, "Этот гифт-код уже использован")
				return
			}
			writeError(w, http.StatusBadRequest, "Не удалось активировать гифт-код")
			return
		}
		writeError(w, http.StatusInternalServerError, "Ошибка активации гифт-кода")
		return
	}

	if _, err := tx.Exec(ctx, `
		INSERT INTO gift_redemptions (gift_code_id, user_id)
		VALUES ($1::uuid, $2::uuid)
	`, giftID, userID); err != nil {
		var pgErr *pgconn.PgError
		if errors.As(err, &pgErr) && pgErr.Code == "23505" {
			writeError(w, http.StatusConflict, "Вы уже использовали гифт-код на этом аккаунте")
			return
		}
		writeError(w, http.StatusInternalServerError, "Ошибка записи активации")
		return
	}

	endsAt := time.Now().UTC().Add(time.Duration(durationDays) * 24 * time.Hour)
	if _, err := tx.Exec(ctx, `
		INSERT INTO entitlements (user_id, source, starts_at, ends_at, is_lifetime, reason)
		VALUES ($1::uuid, 'gift', NOW(), $2, FALSE, $3)
	`, userID, endsAt, fmt.Sprintf("Гифт-код %s (%d дн.)", code, durationDays)); err != nil {
		writeError(w, http.StatusInternalServerError, "Ошибка выдачи Pro-доступа")
		return
	}

	if _, err := tx.Exec(ctx, `UPDATE users SET has_used_gift_code = TRUE WHERE id = $1::uuid`, userID); err != nil {
		writeError(w, http.StatusInternalServerError, "Ошибка обновления аккаунта")
		return
	}

	if err := tx.Commit(ctx); err != nil {
		writeError(w, http.StatusInternalServerError, "Ошибка сохранения активации")
		return
	}

	updated, err := s.computeEntitlement(ctx, userID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to load updated subscription")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"redeemed":      true,
		"duration_days": durationDays,
		"subscription":  updated,
	})
}

// ---- Triggered Upsell Web Push (with Frequency Cap) ----

func (s *Server) scheduleFreeUpsellPush(userID string) {
	if userID == "" || s.vapidPublic == "" || s.vapidPrivate == "" {
		return
	}
	delaySec := envIntDefault("UPSELL_PUSH_DELAY_SECONDS", 300) // default 5 minutes
	cooldownDays := envIntDefault("UPSELL_PUSH_COOLDOWN_DAYS", 4)

	go func() {
		// Quick pre-check before sleeping
		preCtx, preCancel := context.WithTimeout(context.Background(), 5*time.Second)
		ent, err := s.computeEntitlement(preCtx, userID)
		var lastUpsell *time.Time
		var subCount int
		_ = s.db.QueryRow(preCtx, `SELECT last_upsell_push_at FROM users WHERE id = $1::uuid`, userID).Scan(&lastUpsell)
		_ = s.db.QueryRow(preCtx, `SELECT COUNT(*) FROM push_subscriptions WHERE user_id = $1::uuid`, userID).Scan(&subCount)
		preCancel()

		if err != nil || ent.IsPro || subCount == 0 {
			return
		}
		if lastUpsell != nil && time.Since(*lastUpsell) < time.Duration(cooldownDays)*24*time.Hour {
			return
		}

		// Atomically reserve the upsell slot so multiple recordings in a row don't queue duplicate pushes
		reserveCtx, reserveCancel := context.WithTimeout(context.Background(), 5*time.Second)
		tag, err := s.db.Exec(reserveCtx, `
			UPDATE users
			SET last_upsell_push_at = NOW()
			WHERE id = $1::uuid
			  AND (last_upsell_push_at IS NULL OR last_upsell_push_at < NOW() - ($2 * INTERVAL '1 day'))
		`, userID, cooldownDays)
		reserveCancel()
		if err != nil || tag.RowsAffected() == 0 {
			return
		}

		time.Sleep(time.Duration(delaySec) * time.Second)

		sendCtx, sendCancel := context.WithTimeout(context.Background(), 15*time.Second)
		defer sendCancel()

		// Re-check entitlement in case user upgraded during the delay
		entNow, err := s.computeEntitlement(sendCtx, userID)
		if err != nil || entNow.IsPro {
			return
		}
		s.sendPushToUser(
			sendCtx,
			userID,
			"CaloriCheck · AI-Коуч готов помочь",
			"Вы недавно сделали запись — хотите разобрать рацион глубже с Коучем? Активируйте 7 дней Pro бесплатно.",
			"/?subscription=1",
			"caloricheck-pro-upsell",
		)
	}()
}

// ---- Admin Audit Log Helper ----

func adminActorName() string {
	if u := strings.TrimSpace(os.Getenv("ADMIN_USERNAME")); u != "" {
		return u
	}
	return "admin"
}

func (s *Server) recordAdminAudit(ctx context.Context, action string, targetUserID *string, targetLabel string, details any) {
	raw, _ := json.Marshal(details)
	if len(raw) == 0 {
		raw = []byte("{}")
	}
	_, err := s.db.Exec(ctx, `
		INSERT INTO admin_audit_logs (admin_actor, action, target_user_id, target_label, details)
		VALUES ($1, $2, $3::uuid, $4, $5::jsonb)
	`, adminActorName(), action, targetUserID, targetLabel, raw)
	if err != nil {
		log.Printf("admin audit log insert warning: %v", err)
	}
}

// ---- Admin: User Premium Grant & Revoke ----

func (s *Server) handleAdminGetUserEntitlements(w http.ResponseWriter, r *http.Request) {
	userID := strings.TrimSpace(r.PathValue("id"))
	if userID == "" {
		writeError(w, http.StatusBadRequest, "missing user id")
		return
	}
	ctx := r.Context()
	ent, err := s.computeEntitlement(ctx, userID)
	if err != nil {
		if err == pgx.ErrNoRows {
			writeError(w, http.StatusNotFound, "user not found")
			return
		}
		writeError(w, http.StatusInternalServerError, "failed to compute entitlement")
		return
	}

	rows, err := s.db.Query(ctx, `
		SELECT id::text, source, starts_at, ends_at, is_lifetime, granted_by_admin, reason, revoked_at, created_at
		FROM entitlements
		WHERE user_id = $1::uuid
		ORDER BY created_at DESC
		LIMIT 30
	`, userID)
	history := make([]EntitlementHistoryItem, 0)
	if err == nil {
		defer rows.Close()
		for rows.Next() {
			var it EntitlementHistoryItem
			if err := rows.Scan(&it.ID, &it.Source, &it.StartsAt, &it.EndsAt, &it.IsLifetime, &it.GrantedByAdmin, &it.Reason, &it.RevokedAt, &it.CreatedAt); err == nil {
				history = append(history, it)
			}
		}
	}

	auditRows, err := s.db.Query(ctx, `
		SELECT id, admin_actor, action, target_user_id::text, target_label, details, created_at
		FROM admin_audit_logs
		WHERE target_user_id = $1::uuid
		ORDER BY created_at DESC
		LIMIT 30
	`, userID)
	audits := make([]AdminAuditLogItem, 0)
	if err == nil {
		defer auditRows.Close()
		for auditRows.Next() {
			var a AdminAuditLogItem
			if err := auditRows.Scan(&a.ID, &a.AdminActor, &a.Action, &a.TargetUserID, &a.TargetLabel, &a.Details, &a.CreatedAt); err == nil {
				audits = append(audits, a)
			}
		}
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"entitlement": ent,
		"history":     history,
		"audit_logs":  audits,
	})
}

func (s *Server) handleAdminGrantPremium(w http.ResponseWriter, r *http.Request) {
	userID := strings.TrimSpace(r.PathValue("id"))
	if userID == "" {
		writeError(w, http.StatusBadRequest, "missing user id")
		return
	}

	var req struct {
		Preset string `json:"preset"` // 7d | 30d | custom | lifetime
		EndsAt string `json:"ends_at,omitempty"`
		Reason string `json:"reason,omitempty"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON")
		return
	}

	ctx := r.Context()
	var username string
	if err := s.db.QueryRow(ctx, `SELECT username FROM users WHERE id = $1::uuid`, userID).Scan(&username); err != nil {
		if err == pgx.ErrNoRows {
			writeError(w, http.StatusNotFound, "user not found")
			return
		}
		writeError(w, http.StatusInternalServerError, "failed to load user")
		return
	}

	now := time.Now().UTC()
	var endsAt *time.Time
	isLifetime := false

	switch strings.ToLower(strings.TrimSpace(req.Preset)) {
	case "7d":
		t := now.Add(7 * 24 * time.Hour)
		endsAt = &t
	case "30d":
		t := now.Add(30 * 24 * time.Hour)
		endsAt = &t
	case "lifetime":
		isLifetime = true
	case "custom":
		raw := strings.TrimSpace(req.EndsAt)
		if raw == "" {
			writeError(w, http.StatusBadRequest, "ends_at is required for custom preset")
			return
		}
		parsed, err := time.Parse(time.RFC3339, raw)
		if err != nil {
			// Also accept YYYY-MM-DD
			parsed, err = time.Parse("2006-01-02", raw)
			if err != nil {
				writeError(w, http.StatusBadRequest, "invalid ends_at format (expected RFC3339 or YYYY-MM-DD)")
				return
			}
			parsed = parsed.Add(23*time.Hour + 59*time.Minute + 59*time.Second)
		}
		if !parsed.After(now) {
			writeError(w, http.StatusBadRequest, "Дата окончания должна быть в будущем")
			return
		}
		endsAt = &parsed
	default:
		writeError(w, http.StatusBadRequest, "invalid preset (use 7d, 30d, custom, or lifetime)")
		return
	}

	reason := strings.TrimSpace(req.Reason)
	actor := adminActorName()

	// Supersede any existing active admin grants to keep state clean
	_, _ = s.db.Exec(ctx, `
		UPDATE entitlements
		SET revoked_at = NOW()
		WHERE user_id = $1::uuid AND source = 'admin' AND revoked_at IS NULL
	`, userID)

	if _, err := s.db.Exec(ctx, `
		INSERT INTO entitlements (user_id, source, starts_at, ends_at, is_lifetime, granted_by_admin, reason)
		VALUES ($1::uuid, 'admin', NOW(), $2, $3, $4, $5)
	`, userID, endsAt, isLifetime, actor, reason); err != nil {
		writeError(w, http.StatusInternalServerError, "failed to grant premium: "+err.Error())
		return
	}

	uid := userID
	s.recordAdminAudit(ctx, "grant_premium", &uid, username, map[string]any{
		"preset":      req.Preset,
		"is_lifetime": isLifetime,
		"ends_at":     endsAt,
		"reason":      reason,
	})

	updated, err := s.computeEntitlement(ctx, userID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to reload entitlement")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"user_id":     userID,
		"username":    username,
		"entitlement": updated,
	})
}

func (s *Server) handleAdminRevokePremium(w http.ResponseWriter, r *http.Request) {
	userID := strings.TrimSpace(r.PathValue("id"))
	if userID == "" {
		writeError(w, http.StatusBadRequest, "missing user id")
		return
	}

	ctx := r.Context()
	var username string
	if err := s.db.QueryRow(ctx, `SELECT username FROM users WHERE id = $1::uuid`, userID).Scan(&username); err != nil {
		if err == pgx.ErrNoRows {
			writeError(w, http.StatusNotFound, "user not found")
			return
		}
		writeError(w, http.StatusInternalServerError, "failed to load user")
		return
	}

	tag, err := s.db.Exec(ctx, `
		UPDATE entitlements
		SET revoked_at = NOW()
		WHERE user_id = $1::uuid AND source = 'admin' AND revoked_at IS NULL
	`, userID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to revoke admin grant")
		return
	}

	uid := userID
	s.recordAdminAudit(ctx, "revoke_premium", &uid, username, map[string]any{
		"revoked_grants": tag.RowsAffected(),
	})

	updated, err := s.computeEntitlement(ctx, userID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to reload entitlement")
		return
	}

	warning := ""
	if updated.HasActiveStripe {
		warning = "Ручной грант отозван, но у пользователя остаётся активная подписка Stripe."
	} else if updated.IsPro {
		warning = fmt.Sprintf("Ручной грант отозван, но у пользователя остаётся активный доступ (%s).", updated.Source)
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"user_id":        userID,
		"username":       username,
		"revoked_grants": tag.RowsAffected(),
		"warning":        warning,
		"entitlement":    updated,
	})
}

// ---- Admin: Gift Codes Management ----

func generateHumanGiftCode() (string, error) {
	part := func(n int) (string, error) {
		b := make([]byte, n)
		max := big.NewInt(int64(len(giftCodeAlphabet)))
		for i := 0; i < n; i++ {
			num, err := rand.Int(rand.Reader, max)
			if err != nil {
				return "", err
			}
			b[i] = giftCodeAlphabet[num.Int64()]
		}
		return string(b), nil
	}
	p1, err := part(4)
	if err != nil {
		return "", err
	}
	p2, err := part(4)
	if err != nil {
		return "", err
	}
	return fmt.Sprintf("PRO-%s-%s", p1, p2), nil
}

func (s *Server) handleAdminGenerateGiftCodes(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Count        int    `json:"count"`
		DurationDays int    `json:"duration_days"`
		MaxUses      int    `json:"max_uses"`
		ExpiresAt    string `json:"expires_at,omitempty"`
		CampaignTag  string `json:"campaign_tag,omitempty"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON")
		return
	}
	if req.Count <= 0 {
		req.Count = 1
	}
	if req.Count > 100 {
		writeError(w, http.StatusBadRequest, "Максимум 100 кодов за один раз")
		return
	}
	if req.DurationDays <= 0 {
		req.DurationDays = 7
	}
	if req.DurationDays > 3650 {
		writeError(w, http.StatusBadRequest, "Максимальная длительность — 3650 дней")
		return
	}
	if req.MaxUses <= 0 {
		req.MaxUses = 1
	}

	var expiresAt *time.Time
	if raw := strings.TrimSpace(req.ExpiresAt); raw != "" {
		parsed, err := time.Parse(time.RFC3339, raw)
		if err != nil {
			parsed, err = time.Parse("2006-01-02", raw)
			if err != nil {
				writeError(w, http.StatusBadRequest, "Неверный формат expires_at")
				return
			}
			parsed = parsed.Add(23*time.Hour + 59*time.Minute + 59*time.Second)
		}
		expiresAt = &parsed
	}

	campaign := strings.TrimSpace(req.CampaignTag)
	actor := adminActorName()
	ctx := r.Context()

	tx, err := s.db.Begin(ctx)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "tx begin failed")
		return
	}
	defer func() { _ = tx.Rollback(ctx) }()

	created := make([]GiftCodeItem, 0, req.Count)
	for i := 0; i < req.Count; i++ {
		var inserted GiftCodeItem
		var insErr error
		for attempt := 0; attempt < 5; attempt++ {
			code, genErr := generateHumanGiftCode()
			if genErr != nil {
				writeError(w, http.StatusInternalServerError, "failed to generate random code")
				return
			}
			insErr = tx.QueryRow(ctx, `
				INSERT INTO gift_codes (code, duration_days, max_uses, campaign_tag, expires_at, created_by_admin)
				VALUES ($1, $2, $3, $4, $5, $6)
				RETURNING id::text, code, duration_days, max_uses, used_count, campaign_tag, expires_at, is_revoked, created_by_admin, created_at
			`, code, req.DurationDays, req.MaxUses, campaign, expiresAt, actor).Scan(
				&inserted.ID, &inserted.Code, &inserted.DurationDays, &inserted.MaxUses,
				&inserted.UsedCount, &inserted.CampaignTag, &inserted.ExpiresAt,
				&inserted.IsRevoked, &inserted.CreatedByAdmin, &inserted.CreatedAt,
			)
			if insErr == nil {
				break
			}
		}
		if insErr != nil {
			writeError(w, http.StatusInternalServerError, "failed to insert gift code: "+insErr.Error())
			return
		}
		inserted.Status = "active"
		created = append(created, inserted)
	}

	if err := tx.Commit(ctx); err != nil {
		writeError(w, http.StatusInternalServerError, "tx commit failed")
		return
	}

	s.recordAdminAudit(ctx, "generate_gift_codes", nil, campaign, map[string]any{
		"count":         len(created),
		"duration_days": req.DurationDays,
		"max_uses":      req.MaxUses,
		"campaign_tag":  campaign,
	})

	writeJSON(w, http.StatusCreated, map[string]any{
		"codes": created,
		"count": len(created),
	})
}

func (s *Server) handleAdminListGiftCodes(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	statusFilter := strings.TrimSpace(r.URL.Query().Get("status"))
	searchQ := strings.TrimSpace(r.URL.Query().Get("q"))
	limit, offset := parseLimitOffset(r, 50, 200)

	rows, err := s.db.Query(ctx, `
		WITH enriched AS (
			SELECT
				gc.id::text,
				gc.code,
				gc.duration_days,
				gc.max_uses,
				gc.used_count,
				gc.campaign_tag,
				gc.expires_at,
				gc.is_revoked,
				gc.created_by_admin,
				gc.created_at,
				COALESCE(ru.username, '') AS redeemed_by,
				lr.redeemed_at,
				CASE
					WHEN gc.is_revoked THEN 'revoked'
					WHEN gc.used_count >= gc.max_uses THEN 'redeemed'
					WHEN gc.expires_at IS NOT NULL AND gc.expires_at <= NOW() THEN 'expired'
					ELSE 'active'
				END AS computed_status
			FROM gift_codes gc
			LEFT JOIN LATERAL (
				SELECT user_id, redeemed_at
				FROM gift_redemptions
				WHERE gift_code_id = gc.id
				ORDER BY redeemed_at DESC
				LIMIT 1
			) lr ON TRUE
			LEFT JOIN users ru ON ru.id = lr.user_id
		)
		SELECT
			id, code, duration_days, max_uses, used_count, campaign_tag,
			expires_at, is_revoked, computed_status, created_by_admin, created_at,
			redeemed_by, redeemed_at,
			COUNT(*) OVER()::int AS total_count
		FROM enriched
		WHERE ($1 = '' OR $1 = 'all' OR computed_status = $1)
		  AND ($2 = '' OR code ILIKE '%' || $2 || '%' OR campaign_tag ILIKE '%' || $2 || '%' OR redeemed_by ILIKE '%' || $2 || '%')
		ORDER BY created_at DESC
		LIMIT $3 OFFSET $4
	`, statusFilter, searchQ, limit, offset)
	if err != nil {
		log.Printf("admin list gift codes error: %v", err)
		writeError(w, http.StatusInternalServerError, "failed to list gift codes")
		return
	}
	defer rows.Close()

	items := make([]GiftCodeItem, 0)
	total := 0
	for rows.Next() {
		var it GiftCodeItem
		if err := rows.Scan(
			&it.ID, &it.Code, &it.DurationDays, &it.MaxUses, &it.UsedCount, &it.CampaignTag,
			&it.ExpiresAt, &it.IsRevoked, &it.Status, &it.CreatedByAdmin, &it.CreatedAt,
			&it.RedeemedBy, &it.RedeemedAt, &total,
		); err != nil {
			continue
		}
		items = append(items, it)
	}

	// Summary counts for gift codes
	var activeCnt, redeemedCnt, expiredCnt, revokedCnt int
	_ = s.db.QueryRow(ctx, `
		SELECT
			COUNT(*) FILTER (WHERE is_revoked = FALSE AND used_count < max_uses AND (expires_at IS NULL OR expires_at > NOW())),
			COUNT(*) FILTER (WHERE is_revoked = FALSE AND used_count >= max_uses),
			COUNT(*) FILTER (WHERE is_revoked = FALSE AND used_count < max_uses AND expires_at IS NOT NULL AND expires_at <= NOW()),
			COUNT(*) FILTER (WHERE is_revoked = TRUE)
		FROM gift_codes
	`).Scan(&activeCnt, &redeemedCnt, &expiredCnt, &revokedCnt)

	writeJSON(w, http.StatusOK, map[string]any{
		"codes":    items,
		"total":    total,
		"limit":    limit,
		"offset":   offset,
		"has_more": offset+len(items) < total,
		"stats": map[string]int{
			"active":   activeCnt,
			"redeemed": redeemedCnt,
			"expired":  expiredCnt,
			"revoked":  revokedCnt,
		},
	})
}

func (s *Server) handleAdminRevokeGiftCode(w http.ResponseWriter, r *http.Request) {
	codeID := strings.TrimSpace(r.PathValue("id"))
	if codeID == "" {
		writeError(w, http.StatusBadRequest, "missing gift code id")
		return
	}
	ctx := r.Context()
	var code string
	err := s.db.QueryRow(ctx, `
		UPDATE gift_codes
		SET is_revoked = TRUE
		WHERE id = $1::uuid AND is_revoked = FALSE
		RETURNING code
	`, codeID).Scan(&code)
	if err != nil {
		if err == pgx.ErrNoRows {
			writeError(w, http.StatusNotFound, "Код не найден или уже отозван")
			return
		}
		writeError(w, http.StatusInternalServerError, "failed to revoke gift code")
		return
	}

	s.recordAdminAudit(ctx, "revoke_gift_code", nil, code, map[string]any{
		"gift_code_id": codeID,
	})

	writeJSON(w, http.StatusOK, map[string]any{
		"id":         codeID,
		"code":       code,
		"is_revoked": true,
	})
}

func (s *Server) handleAdminListAuditLogs(w http.ResponseWriter, r *http.Request) {
	limit, offset := parseLimitOffset(r, 30, 100)
	rows, err := s.db.Query(r.Context(), `
		SELECT id, admin_actor, action, target_user_id::text, target_label, details, created_at
		FROM admin_audit_logs
		ORDER BY created_at DESC
		LIMIT $1 OFFSET $2
	`, limit, offset)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to list audit logs")
		return
	}
	defer rows.Close()

	logs := make([]AdminAuditLogItem, 0)
	for rows.Next() {
		var a AdminAuditLogItem
		if err := rows.Scan(&a.ID, &a.AdminActor, &a.Action, &a.TargetUserID, &a.TargetLabel, &a.Details, &a.CreatedAt); err == nil {
			logs = append(logs, a)
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{"logs": logs})
}
