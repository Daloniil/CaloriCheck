package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"log"
	"math"
	"net/http"
	"os"
	"strconv"
	"strings"
	"time"

	"github.com/golang-jwt/jwt/v5"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
	"golang.org/x/crypto/bcrypt"
)

var authLogClient = &http.Client{
	Timeout: 2 * time.Second,
	Transport: &http.Transport{
		MaxIdleConns:        16,
		MaxIdleConnsPerHost: 8,
		IdleConnTimeout:     90 * time.Second,
	},
}

func emitAuthLog(level, message, method, path string, status int, userID string) {
	diaryURL := os.Getenv("DIARY_SERVICE_URL")
	if diaryURL == "" {
		diaryURL = "http://diary-service:8082"
	}
	payload := map[string]any{
		"service":     "auth-service",
		"level":       level,
		"message":     message,
		"method":      method,
		"path":        path,
		"status_code": status,
		"user_id":     userID,
	}
	go func() {
		b, err := json.Marshal(payload)
		if err != nil {
			return
		}
		resp, err := authLogClient.Post(strings.TrimRight(diaryURL, "/")+"/internal/logs", "application/json", bytes.NewReader(b))
		if err == nil {
			resp.Body.Close()
		}
	}()
}

type Server struct {
	db         *pgxpool.Pool
	jwtSecret  []byte
	accessTTL  time.Duration
	refreshTTL time.Duration
}

type User struct {
	ID       string `json:"id"`
	Username string `json:"username"`
}

type UserProfile struct {
	UserID          string  `json:"user_id"`
	Username        string  `json:"username,omitempty"`
	Age             int     `json:"age"`
	HeightCm        float64 `json:"height_cm"`
	WeightKg        float64 `json:"weight_kg"`
	Sex             string  `json:"sex"`
	ActivityLevel   string  `json:"activity_level"`
	GoalDeficitKcal int     `json:"goal_deficit_kcal"`
	Timezone        string  `json:"timezone"`
	BMR             int     `json:"bmr"`
	TDEE            int     `json:"tdee"`
	DailyTargetKcal int     `json:"daily_target_kcal"`
}

type authRequest struct {
	Username        string   `json:"username"`
	Password        string   `json:"password"`
	Age             *int     `json:"age,omitempty"`
	HeightCm        *float64 `json:"height_cm,omitempty"`
	WeightKg        *float64 `json:"weight_kg,omitempty"`
	Sex             *string  `json:"sex,omitempty"`
	GoalDeficitKcal *int     `json:"goal_deficit_kcal,omitempty"`
	Timezone        *string  `json:"timezone,omitempty"`
}

type authResponse struct {
	AccessToken  string      `json:"access_token"`
	RefreshToken string      `json:"refresh_token"`
	User         User        `json:"user"`
	Profile      UserProfile `json:"profile"`
}

type updateProfileRequest struct {
	Age             *int     `json:"age"`
	HeightCm        *float64 `json:"height_cm"`
	WeightKg        *float64 `json:"weight_kg"`
	Sex             *string  `json:"sex"`
	ActivityLevel   *string  `json:"activity_level"`
	GoalDeficitKcal *int     `json:"goal_deficit_kcal"`
	Timezone        *string  `json:"timezone"`
}

func computeMetrics(p *UserProfile) {
	bmr := 10*p.WeightKg + 6.25*p.HeightCm - 5*float64(p.Age)
	if p.Sex == "female" {
		bmr -= 161
	} else {
		bmr += 5
	}
	mult := 1.55
	switch p.ActivityLevel {
	case "sedentary":
		mult = 1.2
	case "light":
		mult = 1.375
	case "moderate":
		mult = 1.55
	case "active":
		mult = 1.725
	case "very_active":
		mult = 1.9
	}
	tdee := bmr * mult
	target := tdee - float64(p.GoalDeficitKcal)
	if target < 1000 {
		target = 1000
	}
	p.BMR = int(math.Round(bmr))
	p.TDEE = int(math.Round(tdee))
	p.DailyTargetKcal = int(math.Round(target))
}

func (s *Server) signToken(u User) (string, error) {
	now := time.Now()
	claims := jwt.MapClaims{
		"sub":      u.ID,
		"username": u.Username,
		"iat":      now.Unix(),
		"exp":      now.Add(s.accessTTL).Unix(),
	}
	token := jwt.NewWithClaims(jwt.SigningMethodHS256, claims)
	return token.SignedString(s.jwtSecret)
}

func (s *Server) fetchProfile(ctx context.Context, userID string) (UserProfile, error) {
	var p UserProfile
	err := s.db.QueryRow(ctx, `
		SELECT p.user_id::text, u.username, p.age, p.height_cm, p.weight_kg, p.sex, p.activity_level, p.goal_deficit_kcal, p.timezone
		FROM user_profiles p
		JOIN users u ON u.id = p.user_id
		WHERE p.user_id = $1::uuid
	`, userID).Scan(
		&p.UserID, &p.Username, &p.Age, &p.HeightCm, &p.WeightKg, &p.Sex, &p.ActivityLevel, &p.GoalDeficitKcal, &p.Timezone,
	)
	if err != nil {
		return p, err
	}
	computeMetrics(&p)
	return p, nil
}

func (s *Server) handleRegister(w http.ResponseWriter, r *http.Request) {
	var req authRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON body")
		return
	}
	req.Username = strings.TrimSpace(strings.ToLower(req.Username))
	if len(req.Username) < 3 || len(req.Password) < 4 {
		writeError(w, http.StatusBadRequest, "username must be >= 3 chars and password >= 4 chars")
		return
	}

	hash, err := bcrypt.GenerateFromPassword([]byte(req.Password), bcrypt.DefaultCost)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to hash password")
		return
	}

	ctx := r.Context()
	tx, err := s.db.Begin(ctx)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "database error")
		return
	}
	defer tx.Rollback(ctx)

	var u User
	err = tx.QueryRow(ctx, `
		INSERT INTO users (username, password_hash)
		VALUES ($1, $2)
		RETURNING id::text, username
	`, req.Username, string(hash)).Scan(&u.ID, &u.Username)
	if err != nil {
		var pgErr *pgconn.PgError
		if errors.As(err, &pgErr) && pgErr.Code == "23505" {
			writeError(w, http.StatusConflict, "username already exists")
			return
		}
		writeError(w, http.StatusInternalServerError, "failed to create user")
		return
	}

	age := 25
	if req.Age != nil && *req.Age >= 10 && *req.Age <= 120 {
		age = *req.Age
	}
	heightCm := 175.0
	if req.HeightCm != nil && *req.HeightCm >= 80 && *req.HeightCm <= 260 {
		heightCm = *req.HeightCm
	}
	weightKg := 75.0
	if req.WeightKg != nil && *req.WeightKg >= 25 && *req.WeightKg <= 350 {
		weightKg = *req.WeightKg
	}
	sex := "male"
	if req.Sex != nil && (*req.Sex == "male" || *req.Sex == "female") {
		sex = *req.Sex
	}
	deficit := 400
	if req.GoalDeficitKcal != nil && *req.GoalDeficitKcal >= -1500 && *req.GoalDeficitKcal <= 1500 {
		deficit = *req.GoalDeficitKcal
	}
	tz := "Europe/Kyiv"
	if req.Timezone != nil && strings.TrimSpace(*req.Timezone) != "" {
		tz = strings.TrimSpace(*req.Timezone)
	}

	_, err = tx.Exec(ctx, `
		INSERT INTO user_profiles (user_id, age, height_cm, weight_kg, sex, activity_level, goal_deficit_kcal, timezone)
		VALUES ($1::uuid, $2, $3, $4, $5, 'moderate', $6, $7)
	`, u.ID, age, heightCm, weightKg, sex, deficit, tz)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to create profile")
		return
	}

	if err := tx.Commit(ctx); err != nil {
		writeError(w, http.StatusInternalServerError, "failed to commit transaction")
		return
	}

	profile, err := s.fetchProfile(ctx, u.ID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to load profile")
		return
	}

	token, err := s.signToken(u)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to generate token")
		return
	}
	refreshToken, err := s.createSession(ctx, u.ID, r.UserAgent())
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to create session")
		return
	}

	emitAuthLog("info", "user registered: "+u.Username, "POST", "/api/auth/register", http.StatusCreated, u.ID)
	writeJSON(w, http.StatusCreated, authResponse{
		AccessToken:  token,
		RefreshToken: refreshToken,
		User:         u,
		Profile:      profile,
	})
}

func (s *Server) handleLogin(w http.ResponseWriter, r *http.Request) {
	var req authRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON body")
		return
	}
	req.Username = strings.TrimSpace(strings.ToLower(req.Username))

	var u User
	var passwordHash string
	err := s.db.QueryRow(r.Context(), `
		SELECT id::text, username, password_hash FROM users WHERE username = $1
	`, req.Username).Scan(&u.ID, &u.Username, &passwordHash)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			writeError(w, http.StatusUnauthorized, "invalid username or password")
			return
		}
		writeError(w, http.StatusInternalServerError, "database error")
		return
	}

	if err := bcrypt.CompareHashAndPassword([]byte(passwordHash), []byte(req.Password)); err != nil {
		emitAuthLog("warn", "failed login attempt for "+req.Username, "POST", "/api/auth/login", http.StatusUnauthorized, u.ID)
		writeError(w, http.StatusUnauthorized, "invalid username or password")
		return
	}

	profile, err := s.fetchProfile(r.Context(), u.ID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to load profile")
		return
	}

	token, err := s.signToken(u)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to generate token")
		return
	}
	refreshToken, err := s.createSession(r.Context(), u.ID, r.UserAgent())
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to create session")
		return
	}

	emitAuthLog("info", "user logged in: "+u.Username, "POST", "/api/auth/login", http.StatusOK, u.ID)
	writeJSON(w, http.StatusOK, authResponse{
		AccessToken:  token,
		RefreshToken: refreshToken,
		User:         u,
		Profile:      profile,
	})
}

func (s *Server) handleGetProfile(w http.ResponseWriter, r *http.Request) {
	userID := r.Header.Get("X-User-ID")
	if userID == "" {
		writeError(w, http.StatusUnauthorized, "missing user context")
		return
	}
	profile, err := s.fetchProfile(r.Context(), userID)
	if err != nil {
		writeError(w, http.StatusNotFound, "profile not found")
		return
	}
	writeJSON(w, http.StatusOK, profile)
}

func (s *Server) handleUpdateProfile(w http.ResponseWriter, r *http.Request) {
	userID := r.Header.Get("X-User-ID")
	if userID == "" {
		writeError(w, http.StatusUnauthorized, "missing user context")
		return
	}

	var req updateProfileRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON body")
		return
	}

	current, err := s.fetchProfile(r.Context(), userID)
	if err != nil {
		writeError(w, http.StatusNotFound, "profile not found")
		return
	}

	if req.Age != nil {
		current.Age = *req.Age
	}
	if req.HeightCm != nil {
		current.HeightCm = *req.HeightCm
	}
	if req.WeightKg != nil {
		current.WeightKg = *req.WeightKg
	}
	if req.Sex != nil && (*req.Sex == "male" || *req.Sex == "female") {
		current.Sex = *req.Sex
	}
	if req.ActivityLevel != nil {
		current.ActivityLevel = *req.ActivityLevel
	}
	if req.GoalDeficitKcal != nil {
		current.GoalDeficitKcal = *req.GoalDeficitKcal
	}
	if req.Timezone != nil && strings.TrimSpace(*req.Timezone) != "" {
		current.Timezone = strings.TrimSpace(*req.Timezone)
	}

	_, err = s.db.Exec(r.Context(), `
		UPDATE user_profiles
		SET age = $2, height_cm = $3, weight_kg = $4, sex = $5,
		    activity_level = $6, goal_deficit_kcal = $7, timezone = $8, updated_at = NOW()
		WHERE user_id = $1::uuid
	`, userID, current.Age, current.HeightCm, current.WeightKg, current.Sex,
		current.ActivityLevel, current.GoalDeficitKcal, current.Timezone)
	if err != nil {
		writeError(w, http.StatusBadRequest, "failed to update profile: "+err.Error())
		return
	}

	computeMetrics(&current)
	writeJSON(w, http.StatusOK, current)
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
		port = "8081"
	}
	dbURL := os.Getenv("DATABASE_URL")
	if dbURL == "" {
		log.Fatal("DATABASE_URL is required")
	}
	jwtSecret := os.Getenv("JWT_SECRET")
	if jwtSecret == "" {
		jwtSecret = "dev-secret-change-me"
	}
	accessMin := 30
	if v := os.Getenv("JWT_ACCESS_TTL_MIN"); v != "" {
		if n, err := strconv.Atoi(v); err == nil && n > 0 {
			accessMin = n
		}
	}
	refreshHours := 720
	if v := os.Getenv("JWT_REFRESH_TTL_HOURS"); v != "" {
		if n, err := strconv.Atoi(v); err == nil && n > 0 {
			refreshHours = n
		}
	}

	ctx := context.Background()
	poolCfg, err := pgxpool.ParseConfig(dbURL)
	if err != nil {
		log.Fatalf("unable to parse db config: %v", err)
	}
	poolCfg.MaxConns = 25
	poolCfg.MinConns = 4
	poolCfg.MaxConnLifetime = 30 * time.Minute
	poolCfg.MaxConnIdleTime = 5 * time.Minute

	pool, err := pgxpool.NewWithConfig(ctx, poolCfg)
	if err != nil {
		log.Fatalf("unable to connect to db: %v", err)
	}
	defer pool.Close()

	srv := &Server{
		db:         pool,
		jwtSecret:  []byte(jwtSecret),
		accessTTL:  time.Duration(accessMin) * time.Minute,
		refreshTTL: time.Duration(refreshHours) * time.Hour,
	}
	if err := srv.ensureSessionsSchema(ctx); err != nil {
		log.Printf("warning: failed to initialize user_sessions schema: %v", err)
	}

	mux := http.NewServeMux()
	mux.HandleFunc("GET /health", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, http.StatusOK, map[string]string{"status": "ok", "service": "auth-service"})
	})
	mux.HandleFunc("POST /api/auth/register", srv.handleRegister)
	mux.HandleFunc("POST /api/auth/login", srv.handleLogin)
	mux.HandleFunc("POST /api/auth/refresh", srv.handleRefresh)
	mux.HandleFunc("POST /api/auth/logout", srv.handleLogout)
	mux.HandleFunc("POST /api/auth/logout-all", srv.handleLogoutAll)
	mux.HandleFunc("GET /api/profile", srv.handleGetProfile)
	mux.HandleFunc("PUT /api/profile", srv.handleUpdateProfile)

	httpSrv := &http.Server{
		Addr:              ":" + port,
		Handler:           mux,
		ReadHeaderTimeout: 10 * time.Second,
		IdleTimeout:       120 * time.Second,
	}

	log.Printf("auth-service listening on :%s", port)
	if err := httpSrv.ListenAndServe(); err != nil {
		log.Fatal(err)
	}
}
