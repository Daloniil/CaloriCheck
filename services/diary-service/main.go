package main

import (
	"context"
	"encoding/json"
	"log"
	"math"
	"net/http"
	"os"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
)

type Server struct {
	db           *pgxpool.Pool
	vapidPublic  string
	vapidPrivate string
	billing      BillingProvider
	giftLimiter  *giftRateLimiter
}

type MealItem struct {
	Name      string  `json:"name"`
	Brand     string  `json:"brand,omitempty"`
	Source    string  `json:"source,omitempty"`
	Grams     float64 `json:"grams"`
	Kcal      float64 `json:"kcal"`
	ProteinG  float64 `json:"protein_g"`
	FatG      float64 `json:"fat_g"`
	CarbsG    float64 `json:"carbs_g"`
	Kcal100g  float64 `json:"kcal_100g,omitempty"`
	Prot100g  float64 `json:"protein_100g,omitempty"`
	Fat100g   float64 `json:"fat_100g,omitempty"`
	Carbs100g float64 `json:"carbs_100g,omitempty"`
}

type MealEntry struct {
	ID            string     `json:"id"`
	UserID        string     `json:"user_id"`
	EntryDate     string     `json:"entry_date"`
	MealType      string     `json:"meal_type"`
	Title         string     `json:"title"`
	TotalKcal     float64    `json:"total_kcal"`
	ProteinG      float64    `json:"protein_g"`
	FatG          float64    `json:"fat_g"`
	CarbsG        float64    `json:"carbs_g"`
	Items         []MealItem `json:"items"`
	RawTranscript string     `json:"raw_transcript"`
	CreatedAt     time.Time  `json:"created_at"`
}

type WorkoutEntry struct {
	ID            string          `json:"id"`
	UserID        string          `json:"user_id"`
	EntryDate     string          `json:"entry_date"`
	Title         string          `json:"title"`
	Category      string          `json:"category"`
	DurationMin   int             `json:"duration_min"`
	BurnedKcal    float64         `json:"burned_kcal"`
	Metadata      json.RawMessage `json:"metadata"`
	RawTranscript string          `json:"raw_transcript"`
	CreatedAt     time.Time       `json:"created_at"`
}

type DaySummary struct {
	EatenKcal  float64 `json:"eaten_kcal"`
	BurnedKcal float64 `json:"burned_kcal"`
	ActiveKcal float64 `json:"active_kcal"`
	Steps      int     `json:"steps"`
	NetKcal    float64 `json:"net_kcal"`
	ProteinG   float64 `json:"protein_g"`
	FatG       float64 `json:"fat_g"`
	CarbsG     float64 `json:"carbs_g"`
}

type DayResponse struct {
	Date     string         `json:"date"`
	Meals    []MealEntry    `json:"meals"`
	Workouts []WorkoutEntry `json:"workouts"`
	Health   *HealthMetrics `json:"health,omitempty"`
	Summary  DaySummary     `json:"summary"`
}

type HistoryDay struct {
	Date       string  `json:"date"`
	EatenKcal  float64 `json:"eaten_kcal"`
	BurnedKcal float64 `json:"burned_kcal"`
	ActiveKcal float64 `json:"active_kcal"`
	Steps      int     `json:"steps"`
	ProteinG   float64 `json:"protein_g"`
	FatG       float64 `json:"fat_g"`
	CarbsG     float64 `json:"carbs_g"`
}

type FoodCacheItem struct {
	ID          string          `json:"id,omitempty"`
	Source      string          `json:"source"`
	ExternalID  string          `json:"external_id"`
	Name        string          `json:"name"`
	Brand       string          `json:"brand"`
	KcalPer100g float64         `json:"kcal_per_100g"`
	Protein100g float64         `json:"protein_100g"`
	Fat100g     float64         `json:"fat_100g"`
	Carbs100g   float64         `json:"carbs_100g"`
	RawPayload  json.RawMessage `json:"raw_payload,omitempty"`
}

func round1(v float64) float64 {
	return math.Round(v*10) / 10
}

func recalcMealTotals(m *MealEntry) {
	if len(m.Items) == 0 {
		return
	}
	var kcal, prot, fat, carbs float64
	for _, it := range m.Items {
		kcal += it.Kcal
		prot += it.ProteinG
		fat += it.FatG
		carbs += it.CarbsG
	}
	m.TotalKcal = round1(kcal)
	m.ProteinG = round1(prot)
	m.FatG = round1(fat)
	m.CarbsG = round1(carbs)
}

func (s *Server) handleGetDay(w http.ResponseWriter, r *http.Request) {
	userID := r.Header.Get("X-User-ID")
	if userID == "" {
		writeError(w, http.StatusUnauthorized, "missing user context")
		return
	}
	dateStr := r.URL.Query().Get("date")
	if dateStr == "" {
		dateStr = time.Now().Format("2006-01-02")
	}

	ctx := r.Context()
	meals := make([]MealEntry, 0)
	rows, err := s.db.Query(ctx, `
		SELECT id::text, user_id::text, entry_date::text, meal_type, title,
		       total_kcal, protein_g, fat_g, carbs_g, items, raw_transcript, created_at
		FROM meal_entries
		WHERE user_id = $1::uuid AND entry_date = $2::date
		ORDER BY created_at DESC
	`, userID, dateStr)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to query meals")
		return
	}
	defer rows.Close()

	var summary DaySummary
	for rows.Next() {
		var m MealEntry
		var itemsBytes []byte
		if err := rows.Scan(
			&m.ID, &m.UserID, &m.EntryDate, &m.MealType, &m.Title,
			&m.TotalKcal, &m.ProteinG, &m.FatG, &m.CarbsG, &itemsBytes, &m.RawTranscript, &m.CreatedAt,
		); err != nil {
			writeError(w, http.StatusInternalServerError, "failed to scan meal")
			return
		}
		_ = json.Unmarshal(itemsBytes, &m.Items)
		if m.Items == nil {
			m.Items = []MealItem{}
		}
		summary.EatenKcal += m.TotalKcal
		summary.ProteinG += m.ProteinG
		summary.FatG += m.FatG
		summary.CarbsG += m.CarbsG
		meals = append(meals, m)
	}

	workouts := make([]WorkoutEntry, 0)
	wRows, err := s.db.Query(ctx, `
		SELECT id::text, user_id::text, entry_date::text, title, category,
		       duration_min, burned_kcal, metadata, raw_transcript, created_at
		FROM workout_entries
		WHERE user_id = $1::uuid AND entry_date = $2::date
		ORDER BY created_at DESC
	`, userID, dateStr)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to query workouts")
		return
	}
	defer wRows.Close()

	for wRows.Next() {
		var wk WorkoutEntry
		var meta []byte
		if err := wRows.Scan(
			&wk.ID, &wk.UserID, &wk.EntryDate, &wk.Title, &wk.Category,
			&wk.DurationMin, &wk.BurnedKcal, &meta, &wk.RawTranscript, &wk.CreatedAt,
		); err != nil {
			writeError(w, http.StatusInternalServerError, "failed to scan workout")
			return
		}
		wk.Metadata = json.RawMessage(meta)
		summary.BurnedKcal += wk.BurnedKcal
		workouts = append(workouts, wk)
	}

	var health *HealthMetrics
	var hSteps int
	var hActive float64
	var hSource string
	var hUpdated time.Time
	if err := s.db.QueryRow(ctx, `
		SELECT steps, active_kcal, source, updated_at
		FROM daily_health_metrics
		WHERE user_id = $1::uuid AND entry_date = $2::date
	`, userID, dateStr).Scan(&hSteps, &hActive, &hSource, &hUpdated); err == nil {
		health = &HealthMetrics{
			Steps:      hSteps,
			ActiveKcal: round1(hActive),
			Source:     hSource,
			UpdatedAt:  &hUpdated,
		}
		summary.Steps = hSteps
		summary.ActiveKcal = round1(hActive)
	}

	summary.EatenKcal = round1(summary.EatenKcal)
	summary.BurnedKcal = round1(summary.BurnedKcal)
	effectiveBurn := math.Max(summary.BurnedKcal, summary.ActiveKcal)
	summary.NetKcal = round1(summary.EatenKcal - effectiveBurn)
	summary.ProteinG = round1(summary.ProteinG)
	summary.FatG = round1(summary.FatG)
	summary.CarbsG = round1(summary.CarbsG)

	writeJSON(w, http.StatusOK, DayResponse{
		Date:     dateStr,
		Meals:    meals,
		Workouts: workouts,
		Health:   health,
		Summary:  summary,
	})
}

func (s *Server) handleGetHistory(w http.ResponseWriter, r *http.Request) {
	userID := r.Header.Get("X-User-ID")
	if userID == "" {
		writeError(w, http.StatusUnauthorized, "missing user context")
		return
	}

	var startDate, endDate string
	fromQ := strings.TrimSpace(r.URL.Query().Get("from"))
	toQ := strings.TrimSpace(r.URL.Query().Get("to"))
	if len(fromQ) == 10 && len(toQ) == 10 {
		if t1, err1 := time.Parse("2006-01-02", fromQ); err1 == nil {
			if t2, err2 := time.Parse("2006-01-02", toQ); err2 == nil {
				if t2.Before(t1) {
					t1, t2 = t2, t1
				}
				startDate = t1.Format("2006-01-02")
				endDate = t2.Format("2006-01-02")
			}
		}
	}
	if startDate == "" {
		if month := strings.TrimSpace(r.URL.Query().Get("month")); len(month) == 7 {
			if t, err := time.Parse("2006-01", month); err == nil {
				startDate = t.Format("2006-01-02")
				endDate = t.AddDate(0, 1, -1).Format("2006-01-02")
			}
		}
	}
	if startDate == "" {
		days := 31
		if q := r.URL.Query().Get("days"); q != "" {
			if n, err := strconv.Atoi(q); err == nil && n > 0 && n <= 120 {
				days = n
			}
		}
		now := time.Now()
		startDate = now.AddDate(0, 0, -(days - 1)).Format("2006-01-02")
		endDate = now.AddDate(0, 0, 1).Format("2006-01-02")
	}

	rows, err := s.db.Query(r.Context(), `
		WITH meal_agg AS (
			SELECT entry_date,
			       COALESCE(SUM(total_kcal), 0) AS eaten_kcal,
			       COALESCE(SUM(protein_g), 0) AS protein_g,
			       COALESCE(SUM(fat_g), 0) AS fat_g,
			       COALESCE(SUM(carbs_g), 0) AS carbs_g
			FROM meal_entries
			WHERE user_id = $1::uuid AND entry_date BETWEEN $2::date AND $3::date
			GROUP BY entry_date
		),
		workout_agg AS (
			SELECT entry_date,
			       COALESCE(SUM(burned_kcal), 0) AS burned_kcal
			FROM workout_entries
			WHERE user_id = $1::uuid AND entry_date BETWEEN $2::date AND $3::date
			GROUP BY entry_date
		),
		health_agg AS (
			SELECT entry_date,
			       COALESCE(steps, 0) AS steps,
			       COALESCE(active_kcal, 0) AS active_kcal
			FROM daily_health_metrics
			WHERE user_id = $1::uuid AND entry_date BETWEEN $2::date AND $3::date
		)
		SELECT COALESCE(m.entry_date, w.entry_date, h.entry_date)::text AS d,
		       COALESCE(m.eaten_kcal, 0),
		       GREATEST(COALESCE(w.burned_kcal, 0), COALESCE(h.active_kcal, 0)),
		       COALESCE(h.active_kcal, 0),
		       COALESCE(h.steps, 0),
		       COALESCE(m.protein_g, 0),
		       COALESCE(m.fat_g, 0),
		       COALESCE(m.carbs_g, 0)
		FROM meal_agg m
		FULL OUTER JOIN workout_agg w ON m.entry_date = w.entry_date
		FULL OUTER JOIN health_agg h ON COALESCE(m.entry_date, w.entry_date) = h.entry_date
		ORDER BY d DESC
	`, userID, startDate, endDate)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to load history")
		return
	}
	defer rows.Close()

	res := make([]HistoryDay, 0)
	for rows.Next() {
		var h HistoryDay
		if err := rows.Scan(&h.Date, &h.EatenKcal, &h.BurnedKcal, &h.ActiveKcal, &h.Steps, &h.ProteinG, &h.FatG, &h.CarbsG); err != nil {
			writeError(w, http.StatusInternalServerError, "failed to scan history")
			return
		}
		res = append(res, h)
	}
	writeJSON(w, http.StatusOK, map[string]any{"days": res})
}

func (s *Server) handleCreateMeal(w http.ResponseWriter, r *http.Request) {
	userID := r.Header.Get("X-User-ID")
	if userID == "" {
		writeError(w, http.StatusUnauthorized, "missing user context")
		return
	}
	var req MealEntry
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON body")
		return
	}
	if req.EntryDate == "" {
		req.EntryDate = time.Now().Format("2006-01-02")
	}
	if req.MealType == "" {
		req.MealType = "meal"
	}
	recalcMealTotals(&req)
	if req.Title == "" && len(req.Items) > 0 {
		names := make([]string, 0, len(req.Items))
		for _, it := range req.Items {
			names = append(names, it.Name)
		}
		req.Title = strings.Join(names, ", ")
	}
	itemsJSON, _ := json.Marshal(req.Items)

	err := s.db.QueryRow(r.Context(), `
		INSERT INTO meal_entries (user_id, entry_date, meal_type, title, total_kcal, protein_g, fat_g, carbs_g, items, raw_transcript)
		VALUES ($1::uuid, $2::date, $3, $4, $5, $6, $7, $8, $9::jsonb, $10)
		RETURNING id::text, created_at
	`, userID, req.EntryDate, req.MealType, req.Title, req.TotalKcal, req.ProteinG, req.FatG, req.CarbsG, itemsJSON, req.RawTranscript).
		Scan(&req.ID, &req.CreatedAt)
	if err != nil {
		writeError(w, http.StatusBadRequest, "failed to create meal: "+err.Error())
		return
	}
	req.UserID = userID
	s.scheduleFreeUpsellPush(userID)
	writeJSON(w, http.StatusCreated, req)
}

func (s *Server) handleUpdateMeal(w http.ResponseWriter, r *http.Request) {
	userID := r.Header.Get("X-User-ID")
	id := r.PathValue("id")
	if userID == "" || id == "" {
		writeError(w, http.StatusBadRequest, "missing id or user")
		return
	}
	var req MealEntry
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON body")
		return
	}
	if req.MealType == "" {
		req.MealType = "meal"
	}
	recalcMealTotals(&req)
	if req.Title == "" && len(req.Items) > 0 {
		names := make([]string, 0, len(req.Items))
		for _, it := range req.Items {
			names = append(names, it.Name)
		}
		req.Title = strings.Join(names, ", ")
	}
	itemsJSON, _ := json.Marshal(req.Items)

	tag, err := s.db.Exec(r.Context(), `
		UPDATE meal_entries
		SET meal_type = $3, title = $4, total_kcal = $5, protein_g = $6, fat_g = $7, carbs_g = $8, items = $9::jsonb
		WHERE id = $1::uuid AND user_id = $2::uuid
	`, id, userID, req.MealType, req.Title, req.TotalKcal, req.ProteinG, req.FatG, req.CarbsG, itemsJSON)
	if err != nil {
		writeError(w, http.StatusBadRequest, "failed to update meal: "+err.Error())
		return
	}
	if tag.RowsAffected() == 0 {
		writeError(w, http.StatusNotFound, "meal not found")
		return
	}
	req.ID = id
	req.UserID = userID
	writeJSON(w, http.StatusOK, req)
}

func (s *Server) handleDeleteMeal(w http.ResponseWriter, r *http.Request) {
	userID := r.Header.Get("X-User-ID")
	id := r.PathValue("id")
	if userID == "" || id == "" {
		writeError(w, http.StatusBadRequest, "missing id or user")
		return
	}
	tag, err := s.db.Exec(r.Context(), `DELETE FROM meal_entries WHERE id = $1::uuid AND user_id = $2::uuid`, id, userID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to delete meal")
		return
	}
	if tag.RowsAffected() == 0 {
		writeError(w, http.StatusNotFound, "meal not found")
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"deleted": id})
}

func (s *Server) handleCreateWorkout(w http.ResponseWriter, r *http.Request) {
	userID := r.Header.Get("X-User-ID")
	if userID == "" {
		writeError(w, http.StatusUnauthorized, "missing user context")
		return
	}
	var req WorkoutEntry
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON body")
		return
	}
	if req.EntryDate == "" {
		req.EntryDate = time.Now().Format("2006-01-02")
	}
	if req.Title == "" {
		req.Title = "Тренировка"
	}
	if req.Category == "" {
		req.Category = "general"
	}
	if req.DurationMin <= 0 {
		req.DurationMin = 30
	}
	if len(req.Metadata) == 0 {
		req.Metadata = json.RawMessage(`{}`)
	}

	err := s.db.QueryRow(r.Context(), `
		INSERT INTO workout_entries (user_id, entry_date, title, category, duration_min, burned_kcal, metadata, raw_transcript)
		VALUES ($1::uuid, $2::date, $3, $4, $5, $6, $7::jsonb, $8)
		RETURNING id::text, created_at
	`, userID, req.EntryDate, req.Title, req.Category, req.DurationMin, round1(req.BurnedKcal), req.Metadata, req.RawTranscript).
		Scan(&req.ID, &req.CreatedAt)
	if err != nil {
		writeError(w, http.StatusBadRequest, "failed to create workout: "+err.Error())
		return
	}
	req.UserID = userID
	s.scheduleFreeUpsellPush(userID)
	writeJSON(w, http.StatusCreated, req)
}

func (s *Server) handleUpdateWorkout(w http.ResponseWriter, r *http.Request) {
	userID := r.Header.Get("X-User-ID")
	id := r.PathValue("id")
	if userID == "" || id == "" {
		writeError(w, http.StatusBadRequest, "missing id or user")
		return
	}
	var req WorkoutEntry
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON body")
		return
	}
	if req.Title == "" {
		req.Title = "Тренировка"
	}
	if req.Category == "" {
		req.Category = "general"
	}
	if req.DurationMin <= 0 {
		req.DurationMin = 30
	}
	if len(req.Metadata) == 0 {
		req.Metadata = json.RawMessage(`{}`)
	}

	tag, err := s.db.Exec(r.Context(), `
		UPDATE workout_entries
		SET title = $3, category = $4, duration_min = $5, burned_kcal = $6, metadata = $7::jsonb
		WHERE id = $1::uuid AND user_id = $2::uuid
	`, id, userID, req.Title, req.Category, req.DurationMin, round1(req.BurnedKcal), req.Metadata)
	if err != nil {
		writeError(w, http.StatusBadRequest, "failed to update workout: "+err.Error())
		return
	}
	if tag.RowsAffected() == 0 {
		writeError(w, http.StatusNotFound, "workout not found")
		return
	}
	req.ID = id
	req.UserID = userID
	writeJSON(w, http.StatusOK, req)
}

func (s *Server) handleDeleteWorkout(w http.ResponseWriter, r *http.Request) {
	userID := r.Header.Get("X-User-ID")
	id := r.PathValue("id")
	if userID == "" || id == "" {
		writeError(w, http.StatusBadRequest, "missing id or user")
		return
	}
	tag, err := s.db.Exec(r.Context(), `DELETE FROM workout_entries WHERE id = $1::uuid AND user_id = $2::uuid`, id, userID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to delete workout")
		return
	}
	if tag.RowsAffected() == 0 {
		writeError(w, http.StatusNotFound, "workout not found")
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"deleted": id})
}

func (s *Server) handleFoodSearch(w http.ResponseWriter, r *http.Request) {
	q := strings.TrimSpace(r.URL.Query().Get("q"))
	if q == "" {
		writeJSON(w, http.StatusOK, map[string]any{"items": []FoodCacheItem{}})
		return
	}
	rows, err := s.db.Query(r.Context(), `
		SELECT id::text, source, external_id, name, brand, kcal_per_100g, protein_100g, fat_100g, carbs_100g
		FROM food_catalog_cache
		WHERE name ILIKE '%' || $1 || '%' OR similarity(name, $1) > 0.25
		ORDER BY similarity(name, $1) DESC
		LIMIT 10
	`, q)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "food search failed")
		return
	}
	defer rows.Close()

	items := make([]FoodCacheItem, 0)
	for rows.Next() {
		var it FoodCacheItem
		if err := rows.Scan(&it.ID, &it.Source, &it.ExternalID, &it.Name, &it.Brand,
			&it.KcalPer100g, &it.Protein100g, &it.Fat100g, &it.Carbs100g); err != nil {
			continue
		}
		items = append(items, it)
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": items})
}

func (s *Server) handleFoodCacheUpsert(w http.ResponseWriter, r *http.Request) {
	var item FoodCacheItem
	if err := json.NewDecoder(r.Body).Decode(&item); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON")
		return
	}
	if item.Source == "" {
		item.Source = "custom"
	}
	if item.ExternalID == "" {
		item.ExternalID = strings.ToLower(strings.TrimSpace(item.Name))
	}
	if len(item.RawPayload) == 0 {
		item.RawPayload = json.RawMessage(`{}`)
	}

	err := s.db.QueryRow(r.Context(), `
		INSERT INTO food_catalog_cache (source, external_id, name, brand, kcal_per_100g, protein_100g, fat_100g, carbs_100g, raw_payload)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb)
		ON CONFLICT (source, external_id) DO UPDATE SET
			name = EXCLUDED.name,
			brand = EXCLUDED.brand,
			kcal_per_100g = EXCLUDED.kcal_per_100g,
			protein_100g = EXCLUDED.protein_100g,
			fat_100g = EXCLUDED.fat_100g,
			carbs_100g = EXCLUDED.carbs_100g,
			raw_payload = EXCLUDED.raw_payload
		RETURNING id::text
	`, item.Source, item.ExternalID, item.Name, item.Brand,
		item.KcalPer100g, item.Protein100g, item.Fat100g, item.Carbs100g, item.RawPayload).Scan(&item.ID)
	if err != nil {
		writeError(w, http.StatusBadRequest, "failed to cache food: "+err.Error())
		return
	}
	writeJSON(w, http.StatusOK, item)
}

func writeJSON(w http.ResponseWriter, status int, data any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(data)
}

func writeError(w http.ResponseWriter, status int, msg string) {
	writeJSON(w, status, map[string]string{"error": msg})
}

func main() {
	port := os.Getenv("PORT")
	if port == "" {
		port = "8082"
	}
	dbURL := os.Getenv("DATABASE_URL")
	if dbURL == "" {
		log.Fatal("DATABASE_URL is required")
	}

	poolCfg, err := pgxpool.ParseConfig(dbURL)
	if err != nil {
		log.Fatalf("unable to parse db config: %v", err)
	}
	poolCfg.MaxConns = 30
	poolCfg.MinConns = 4
	poolCfg.MaxConnLifetime = 30 * time.Minute
	poolCfg.MaxConnIdleTime = 5 * time.Minute

	pool, err := pgxpool.NewWithConfig(context.Background(), poolCfg)
	if err != nil {
		log.Fatalf("unable to connect to db: %v", err)
	}
	defer pool.Close()

	srv := &Server{
		db:          pool,
		billing:     NewMockBillingProvider(pool),
		giftLimiter: newGiftRateLimiter(),
	}
	if err := srv.ensureHealthSchema(context.Background()); err != nil {
		log.Printf("warning: failed to initialize health schema: %v", err)
	}
	if err := srv.ensureObservabilitySchema(context.Background()); err != nil {
		log.Printf("warning: failed to initialize observability schema: %v", err)
	}
	if err := srv.ensureArchitectureSchema(context.Background()); err != nil {
		log.Printf("warning: failed to initialize architecture schema: %v", err)
	}
	if err := srv.ensureUserAdminSchema(context.Background()); err != nil {
		log.Printf("warning: failed to initialize user admin schema: %v", err)
	}
	if err := srv.ensureBillingSchema(context.Background()); err != nil {
		log.Printf("warning: failed to initialize billing schema: %v", err)
	}
	if err := srv.ensureCoachChatSchema(context.Background()); err != nil {
		log.Printf("warning: failed to initialize coach chat schema: %v", err)
	}
	if err := srv.ensureDailyReportSchema(context.Background()); err != nil {
		log.Printf("warning: failed to initialize daily report schema: %v", err)
	}
	if err := srv.ensureVAPIDKeys(context.Background()); err != nil {
		log.Printf("warning: failed to initialize VAPID keys: %v", err)
	}
	if rel := os.Getenv("APP_RELEASE_ID"); rel != "" {
		go srv.notifyAllUsersOfRelease(context.Background(), rel)
	}
	srv.startEveningReminderLoop()
	srv.startObservabilityRetentionLoop()
	srv.startBillingSyncLoop()

	mux := http.NewServeMux()
	mux.HandleFunc("GET /health", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, http.StatusOK, map[string]string{"status": "ok", "service": "diary-service"})
	})
	mux.HandleFunc("GET /api/diary/day", srv.handleGetDay)
	mux.HandleFunc("GET /api/diary/history", srv.handleGetHistory)
	mux.HandleFunc("POST /api/diary/meals", srv.handleCreateMeal)
	mux.HandleFunc("PATCH /api/diary/meals/{id}", srv.handleUpdateMeal)
	mux.HandleFunc("DELETE /api/diary/meals/{id}", srv.handleDeleteMeal)
	mux.HandleFunc("POST /api/diary/workouts", srv.handleCreateWorkout)
	mux.HandleFunc("PATCH /api/diary/workouts/{id}", srv.handleUpdateWorkout)
	mux.HandleFunc("DELETE /api/diary/workouts/{id}", srv.handleDeleteWorkout)
	mux.HandleFunc("GET /api/diary/push/vapid-key", srv.handleGetVapidKey)
	mux.HandleFunc("POST /api/diary/push/subscribe", srv.handlePushSubscribe)
	mux.HandleFunc("POST /api/diary/push/notify", srv.handlePushNotify)
	mux.HandleFunc("GET /api/diary/health-key", srv.handleGetHealthKey)
	mux.HandleFunc("POST /api/diary/health-key/rotate", srv.handleRotateHealthKey)
	mux.HandleFunc("POST /api/health/sync", srv.handleHealthSync)
	mux.HandleFunc("GET /api/foods/search", srv.handleFoodSearch)
	mux.HandleFunc("POST /api/foods/cache", srv.handleFoodCacheUpsert)

	// Subscriptions, Mock Billing & Gift Codes (authenticated via api-gateway JWT)
	mux.HandleFunc("GET /api/me/subscription", srv.handleGetMySubscription)
	mux.HandleFunc("POST /api/billing/subscribe", srv.handleBillingSubscribe)
	mux.HandleFunc("POST /api/billing/cancel", srv.handleBillingCancel)
	mux.HandleFunc("POST /api/billing/resume", srv.handleBillingResume)
	mux.HandleFunc("POST /api/gift-codes/redeem", srv.handleRedeemGiftCode)

	// AI Coach Chat History & Voice Note Audio (read endpoints also work in Free read-only mode)
	mux.HandleFunc("GET /api/coach/conversations", srv.handleListCoachConversations)
	mux.HandleFunc("POST /api/coach/conversations", srv.handleCreateCoachConversation)
	mux.HandleFunc("GET /api/coach/conversations/{id}", srv.handleGetCoachConversation)
	mux.HandleFunc("PATCH /api/coach/conversations/{id}", srv.handleUpdateCoachConversation)
	mux.HandleFunc("DELETE /api/coach/conversations/{id}", srv.handleDeleteCoachConversation)
	mux.HandleFunc("GET /api/coach/audio/{id}", srv.handleGetCoachAudio)
	mux.HandleFunc("GET /api/coach/daily-report", srv.handleGetDailyProReport)
	mux.HandleFunc("GET /api/coach/daily-reports", srv.handleListDailyProReports)

	// Local-only Admin API (not exposed by api-gateway; proxied only by local admin-frontend)
	mux.HandleFunc("POST /api/admin/login", srv.handleAdminLogin)
	mux.HandleFunc("GET /api/admin/summary", srv.requireAdminAuth(srv.handleAdminSummary))
	mux.HandleFunc("GET /api/admin/users/stats", srv.requireAdminAuth(srv.handleAdminUserStats))
	mux.HandleFunc("GET /api/admin/users", srv.requireAdminAuth(srv.handleAdminListUsers))
	mux.HandleFunc("PATCH /api/admin/users/{id}/llm-access", srv.requireAdminAuth(srv.handleAdminUpdateUserLLMAccess))
	mux.HandleFunc("GET /api/admin/users/{id}/entitlements", srv.requireAdminAuth(srv.handleAdminGetUserEntitlements))
	mux.HandleFunc("POST /api/admin/users/{id}/premium", srv.requireAdminAuth(srv.handleAdminGrantPremium))
	mux.HandleFunc("DELETE /api/admin/users/{id}/premium", srv.requireAdminAuth(srv.handleAdminRevokePremium))
	mux.HandleFunc("GET /api/admin/gift-codes", srv.requireAdminAuth(srv.handleAdminListGiftCodes))
	mux.HandleFunc("POST /api/admin/gift-codes", srv.requireAdminAuth(srv.handleAdminGenerateGiftCodes))
	mux.HandleFunc("POST /api/admin/gift-codes/{id}/revoke", srv.requireAdminAuth(srv.handleAdminRevokeGiftCode))
	mux.HandleFunc("GET /api/admin/audit-logs", srv.requireAdminAuth(srv.handleAdminListAuditLogs))
	mux.HandleFunc("GET /api/admin/traces/stats", srv.requireAdminAuth(srv.handleAdminTraceStats))
	mux.HandleFunc("GET /api/admin/traces", srv.requireAdminAuth(srv.handleAdminListTraces))
	mux.HandleFunc("GET /api/admin/traces/{id}", srv.requireAdminAuth(srv.handleAdminGetTrace))

	// Internal Trace & Job Persistence (Docker network only, not exposed via api-gateway)
	mux.HandleFunc("POST /internal/traces", srv.handleInternalCreateTrace)
	mux.HandleFunc("POST /internal/traces/{id}/steps", srv.handleInternalAddTraceStep)
	mux.HandleFunc("PATCH /internal/traces/{id}", srv.handleInternalFinishTrace)
	mux.HandleFunc("PUT /internal/jobs", srv.handleInternalUpsertJob)
	mux.HandleFunc("GET /internal/jobs/active", srv.handleInternalListActiveJobs)
	mux.HandleFunc("GET /internal/jobs/{id}", srv.handleInternalGetJob)
	mux.HandleFunc("GET /internal/users/{id}/llm-access", srv.handleInternalUserLLMAccess)
	mux.HandleFunc("POST /internal/users/{id}/security-strike", srv.handleInternalRecordSecurityStrike)
	mux.HandleFunc("GET /internal/coach/conversations/{id}/context", srv.handleInternalCoachContext)
	mux.HandleFunc("POST /internal/coach/conversations/{id}/messages", srv.handleInternalCoachAppendMessage)
	mux.HandleFunc("PATCH /internal/coach/conversations/{id}/meta", srv.handleInternalCoachUpdateMeta)
	mux.HandleFunc("GET /internal/coach/daily-report", srv.handleInternalGetDailyProReport)
	mux.HandleFunc("GET /internal/coach/daily-reports", srv.handleInternalListDailyProReports)
	mux.HandleFunc("POST /internal/coach/daily-report", srv.handleInternalSaveDailyProReport)

	httpSrv := &http.Server{
		Addr:              ":" + port,
		Handler:           mux,
		ReadHeaderTimeout: 10 * time.Second,
		IdleTimeout:       120 * time.Second,
	}

	log.Printf("diary-service listening on :%s", port)
	if err := httpSrv.ListenAndServe(); err != nil {
		log.Fatal(err)
	}
}
