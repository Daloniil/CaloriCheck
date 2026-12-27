package main

import (
	"bytes"
	"crypto/subtle"
	"encoding/json"
	"log"
	"net/http"
	"net/http/httputil"
	"net/url"
	"os"
	"strings"
	"time"

	"github.com/golang-jwt/jwt/v5"
)

type statusRecorder struct {
	http.ResponseWriter
	status int
}

func (sr *statusRecorder) WriteHeader(code int) {
	sr.status = code
	sr.ResponseWriter.WriteHeader(code)
}

type logPayload struct {
	Service    string `json:"service"`
	Level      string `json:"level"`
	Message    string `json:"message"`
	Method     string `json:"method"`
	Path       string `json:"path"`
	StatusCode int    `json:"status_code"`
	DurationMs int    `json:"duration_ms"`
	UserID     string `json:"user_id,omitempty"`
}

var logQueue = make(chan logPayload, 256)

func startLogShipper(diaryBaseURL string) {
	client := &http.Client{Timeout: 2 * time.Second}
	endpoint := strings.TrimRight(diaryBaseURL, "/") + "/internal/logs"
	go func() {
		for entry := range logQueue {
			b, err := json.Marshal(entry)
			if err != nil {
				continue
			}
			resp, err := client.Post(endpoint, "application/json", bytes.NewReader(b))
			if err == nil {
				resp.Body.Close()
			}
		}
	}()
}

func emitLogAsync(entry logPayload) {
	select {
	case logQueue <- entry:
	default:
		// Drop if queue full so gateway never blocks
	}
}

func mustProxy(rawURL string) *httputil.ReverseProxy {
	target, err := url.Parse(rawURL)
	if err != nil {
		log.Fatalf("invalid upstream url %s: %v", rawURL, err)
	}
	proxy := httputil.NewSingleHostReverseProxy(target)
	proxy.Transport = &http.Transport{
		ResponseHeaderTimeout: 180 * time.Second,
	}
	return proxy
}

func withLogging(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasPrefix(r.URL.Path, "/api/") {
			start := time.Now()
			rec := &statusRecorder{ResponseWriter: w, status: http.StatusOK}
			next.ServeHTTP(rec, r)
			dur := int(time.Since(start).Milliseconds())
			log.Printf("%s %s -> %d (%dms)", r.Method, r.URL.Path, rec.status, dur)

			// Avoid noisy self-logging when admin dashboard polls /api/admin/logs
			if r.URL.Path != "/api/admin/logs" && r.URL.Path != "/api/admin/overview" {
				level := "info"
				if rec.status >= 500 {
					level = "error"
				} else if rec.status >= 400 {
					level = "warn"
				}
				emitLogAsync(logPayload{
					Service:    "api-gateway",
					Level:      level,
					Message:    r.Method + " " + r.URL.Path,
					Method:     r.Method,
					Path:       r.URL.Path,
					StatusCode: rec.status,
					DurationMs: dur,
					UserID:     r.Header.Get("X-User-ID"),
				})
			}
			return
		}
		next.ServeHTTP(w, r)
	})
}

func withCORS(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		origin := r.Header.Get("Origin")
		if origin != "" {
			w.Header().Set("Access-Control-Allow-Origin", origin)
			w.Header().Set("Access-Control-Allow-Credentials", "true")
			w.Header().Set("Access-Control-Allow-Headers", "Authorization, Content-Type, X-Requested-With, X-API-Key")
			w.Header().Set("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS")
		}
		if r.Method == http.MethodOptions {
			w.WriteHeader(http.StatusNoContent)
			return
		}
		next.ServeHTTP(w, r)
	})
}

func requireJWT(secret []byte, next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// Always strip client-supplied identity headers
		r.Header.Del("X-User-ID")
		r.Header.Del("X-Username")

		authHeader := r.Header.Get("Authorization")
		if !strings.HasPrefix(authHeader, "Bearer ") {
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusUnauthorized)
			_ = json.NewEncoder(w).Encode(map[string]string{"error": "missing bearer token"})
			return
		}
		tokenStr := strings.TrimPrefix(authHeader, "Bearer ")
		token, err := jwt.Parse(tokenStr, func(t *jwt.Token) (any, error) {
			return secret, nil
		})
		if err != nil || !token.Valid {
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusUnauthorized)
			_ = json.NewEncoder(w).Encode(map[string]string{"error": "invalid or expired token"})
			return
		}
		claims, ok := token.Claims.(jwt.MapClaims)
		if !ok {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		sub, _ := claims["sub"].(string)
		username, _ := claims["username"].(string)
		if sub == "" {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		r.Header.Set("X-User-ID", sub)
		r.Header.Set("X-Username", username)
		next.ServeHTTP(w, r)
	})
}

func requireAdminJWT(secret []byte, next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		r.Header.Del("X-User-ID")
		r.Header.Del("X-Username")

		authHeader := r.Header.Get("Authorization")
		if !strings.HasPrefix(authHeader, "Bearer ") {
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusUnauthorized)
			_ = json.NewEncoder(w).Encode(map[string]string{"error": "missing admin token"})
			return
		}
		tokenStr := strings.TrimPrefix(authHeader, "Bearer ")
		token, err := jwt.Parse(tokenStr, func(t *jwt.Token) (any, error) {
			return secret, nil
		})
		if err != nil || !token.Valid {
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusUnauthorized)
			_ = json.NewEncoder(w).Encode(map[string]string{"error": "invalid or expired admin token"})
			return
		}
		claims, ok := token.Claims.(jwt.MapClaims)
		if !ok {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		role, _ := claims["role"].(string)
		if role != "admin" {
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusForbidden)
			_ = json.NewEncoder(w).Encode(map[string]string{"error": "admin access required"})
			return
		}
		sub, _ := claims["sub"].(string)
		username, _ := claims["username"].(string)
		r.Header.Set("X-User-ID", sub)
		r.Header.Set("X-Username", username)
		next.ServeHTTP(w, r)
	})
}

func handleAdminLogin(secret []byte, adminUser, adminPass string) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		if adminPass == "" {
			w.WriteHeader(http.StatusServiceUnavailable)
			_ = json.NewEncoder(w).Encode(map[string]string{"error": "admin account is not configured"})
			return
		}
		var req struct {
			Username string `json:"username"`
			Password string `json:"password"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			w.WriteHeader(http.StatusBadRequest)
			_ = json.NewEncoder(w).Encode(map[string]string{"error": "invalid JSON body"})
			return
		}
		uOk := subtle.ConstantTimeCompare([]byte(strings.TrimSpace(req.Username)), []byte(adminUser)) == 1
		pOk := subtle.ConstantTimeCompare([]byte(req.Password), []byte(adminPass)) == 1
		if !uOk || !pOk {
			emitLogAsync(logPayload{
				Service:    "api-gateway",
				Level:      "warn",
				Message:    "failed admin login attempt",
				Method:     "POST",
				Path:       "/api/admin/login",
				StatusCode: http.StatusUnauthorized,
			})
			w.WriteHeader(http.StatusUnauthorized)
			_ = json.NewEncoder(w).Encode(map[string]string{"error": "Неверный логин или пароль администратора"})
			return
		}

		now := time.Now()
		tok := jwt.NewWithClaims(jwt.SigningMethodHS256, jwt.MapClaims{
			"sub":      "admin",
			"username": adminUser,
			"role":     "admin",
			"iat":      now.Unix(),
			"exp":      now.Add(7 * 24 * time.Hour).Unix(),
		})
		signed, err := tok.SignedString(secret)
		if err != nil {
			w.WriteHeader(http.StatusInternalServerError)
			_ = json.NewEncoder(w).Encode(map[string]string{"error": "failed to sign admin token"})
			return
		}
		emitLogAsync(logPayload{
			Service:    "api-gateway",
			Level:      "info",
			Message:    "admin logged in: " + adminUser,
			Method:     "POST",
			Path:       "/api/admin/login",
			StatusCode: http.StatusOK,
		})
		w.WriteHeader(http.StatusOK)
		_ = json.NewEncoder(w).Encode(map[string]any{
			"access_token": signed,
			"username":     adminUser,
			"role":         "admin",
		})
	}
}

func envOr(key, fallback string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return fallback
}

func main() {
	port := envOr("PORT", "8080")
	jwtSecret := []byte(envOr("JWT_SECRET", "dev-secret-change-me"))
	adminUser := envOr("ADMIN_USERNAME", "admin")
	adminPass := os.Getenv("ADMIN_PASSWORD")
	diaryURL := envOr("DIARY_SERVICE_URL", "http://diary-service:8082")

	startLogShipper(diaryURL)

	authProxy := mustProxy(envOr("AUTH_SERVICE_URL", "http://auth-service:8081"))
	diaryProxy := mustProxy(diaryURL)
	aiProxy := mustProxy(envOr("AI_SERVICE_URL", "http://ai-orchestrator:8083"))
	frontendProxy := mustProxy(envOr("FRONTEND_URL", "http://frontend:80"))
	adminProxy := mustProxy(envOr("ADMIN_FRONTEND_URL", "http://admin-frontend:80"))

	mux := http.NewServeMux()
	mux.HandleFunc("GET /health", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]string{"status": "ok", "service": "api-gateway"})
	})

	// Public auth & Apple Health webhook routes (health uses per-user X-API-Key)
	mux.Handle("/api/auth/", authProxy)
	mux.Handle("/api/health/", diaryProxy)

	// Protected API routes
	mux.Handle("/api/profile", requireJWT(jwtSecret, authProxy))
	mux.Handle("/api/profile/", requireJWT(jwtSecret, authProxy))
	mux.Handle("/api/diary/", requireJWT(jwtSecret, diaryProxy))
	mux.Handle("/api/foods/", requireJWT(jwtSecret, diaryProxy))
	mux.HandleFunc("POST /api/admin/login", handleAdminLogin(jwtSecret, adminUser, adminPass))
	mux.Handle("/api/admin/", requireAdminJWT(jwtSecret, diaryProxy))
	mux.Handle("/api/ai/", requireJWT(jwtSecret, aiProxy))

	// Separate Admin Observability React SPA at /admin/
	mux.HandleFunc("GET /admin", func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, "/admin/", http.StatusMovedPermanently)
	})
	mux.Handle("/admin/", http.StripPrefix("/admin", adminProxy))

	// User PWA (single-origin hosting)
	mux.Handle("/", frontendProxy)

	srv := &http.Server{
		Addr:              ":" + port,
		Handler:           withCORS(withLogging(mux)),
		ReadHeaderTimeout: 10 * time.Second,
		IdleTimeout:       120 * time.Second,
	}

	log.Printf("api-gateway listening on :%s", port)
	if err := srv.ListenAndServe(); err != nil {
		log.Fatal(err)
	}
}
