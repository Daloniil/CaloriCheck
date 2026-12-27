package main

import (
	"bytes"
	"encoding/json"
	"log"
	"net"
	"net/http"
	"net/http/httputil"
	"net/url"
	"os"
	"strings"
	"sync"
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

var logQueue = make(chan logPayload, 512)

func startLogShipper(diaryBaseURL string) {
	client := &http.Client{
		Timeout: 2 * time.Second,
		Transport: &http.Transport{
			MaxIdleConns:        32,
			MaxIdleConnsPerHost: 16,
			IdleConnTimeout:     90 * time.Second,
		},
	}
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
	}
}

// High-throughput reverse proxy with generous keep-alive connection pooling
func mustProxy(rawURL string) *httputil.ReverseProxy {
	target, err := url.Parse(rawURL)
	if err != nil {
		log.Fatalf("invalid upstream url %s: %v", rawURL, err)
	}
	proxy := httputil.NewSingleHostReverseProxy(target)
	proxy.FlushInterval = -1
	proxy.Transport = &http.Transport{
		Proxy:                 http.ProxyFromEnvironment,
		DialContext:           (&net.Dialer{Timeout: 10 * time.Second, KeepAlive: 30 * time.Second}).DialContext,
		ForceAttemptHTTP2:     false,
		MaxIdleConns:          256,
		MaxIdleConnsPerHost:   64,
		IdleConnTimeout:       90 * time.Second,
		ResponseHeaderTimeout: 180 * time.Second,
		WriteBufferSize:       32 * 1024,
		ReadBufferSize:        32 * 1024,
	}
	return proxy
}

// Per-IP sliding-window rate limiter to protect auth & local GPU/LLM from abuse
type ipRateLimiter struct {
	mu      sync.Mutex
	buckets map[string]*rateBucket
}

type rateBucket struct {
	count   int
	resetAt time.Time
}

func newIPRateLimiter() *ipRateLimiter {
	rl := &ipRateLimiter{buckets: make(map[string]*rateBucket)}
	go func() {
		ticker := time.NewTicker(2 * time.Minute)
		defer ticker.Stop()
		for range ticker.C {
			now := time.Now()
			rl.mu.Lock()
			for k, b := range rl.buckets {
				if now.After(b.resetAt) {
					delete(rl.buckets, k)
				}
			}
			rl.mu.Unlock()
		}
	}()
	return rl
}

func (rl *ipRateLimiter) allow(key string, limit int, window time.Duration) bool {
	now := time.Now()
	rl.mu.Lock()
	defer rl.mu.Unlock()
	b, ok := rl.buckets[key]
	if !ok || now.After(b.resetAt) {
		rl.buckets[key] = &rateBucket{count: 1, resetAt: now.Add(window)}
		return true
	}
	if b.count >= limit {
		return false
	}
	b.count++
	return true
}

func clientIP(r *http.Request) string {
	if cf := strings.TrimSpace(r.Header.Get("CF-Connecting-IP")); cf != "" {
		return cf
	}
	if xff := strings.TrimSpace(r.Header.Get("X-Forwarded-For")); xff != "" {
		return strings.TrimSpace(strings.Split(xff, ",")[0])
	}
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err == nil {
		return host
	}
	return r.RemoteAddr
}

func withSecurityHeaders(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("X-Frame-Options", "DENY")
		w.Header().Set("Referrer-Policy", "strict-origin-when-cross-origin")
		w.Header().Set("Permissions-Policy", "microphone=(self), camera=(), geolocation=()")
		next.ServeHTTP(w, r)
	})
}

func withCORS(allowedOrigins map[string]bool, next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		origin := r.Header.Get("Origin")
		if origin != "" && allowedOrigins[origin] {
			w.Header().Set("Access-Control-Allow-Origin", origin)
			w.Header().Set("Vary", "Origin")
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

func withRateLimitAndBodyCap(rl *ipRateLimiter, next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		path := r.URL.Path
		if strings.HasPrefix(path, "/api/") {
			ip := clientIP(r)
			switch {
			case strings.HasPrefix(path, "/api/auth/"):
				if !rl.allow("auth:"+ip, 15, time.Minute) {
					w.Header().Set("Content-Type", "application/json")
					w.WriteHeader(http.StatusTooManyRequests)
					_ = json.NewEncoder(w).Encode(map[string]string{"error": "too many auth requests, try again shortly"})
					return
				}
			case strings.HasPrefix(path, "/api/ai/parse"):
				if !rl.allow("ai:"+ip, 25, time.Minute) {
					w.Header().Set("Content-Type", "application/json")
					w.WriteHeader(http.StatusTooManyRequests)
					_ = json.NewEncoder(w).Encode(map[string]string{"error": "rate limit exceeded for AI endpoints"})
					return
				}
			default:
				if !rl.allow("api:"+ip, 180, time.Minute) {
					w.Header().Set("Content-Type", "application/json")
					w.WriteHeader(http.StatusTooManyRequests)
					_ = json.NewEncoder(w).Encode(map[string]string{"error": "rate limit exceeded"})
					return
				}
			}

			// Enforce request body size limits (15 MB for audio uploads, 1 MB for JSON APIs)
			maxBytes := int64(1 << 20)
			if path == "/api/ai/parse-voice" {
				maxBytes = 15 << 20
			}
			r.Body = http.MaxBytesReader(w, r.Body, maxBytes)
		}
		next.ServeHTTP(w, r)
	})
}

func withLogging(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasPrefix(r.URL.Path, "/api/") {
			start := time.Now()
			rec := &statusRecorder{ResponseWriter: w, status: http.StatusOK}
			next.ServeHTTP(rec, r)
			dur := int(time.Since(start).Milliseconds())
			log.Printf("%s %s -> %d (%dms)", r.Method, r.URL.Path, rec.status, dur)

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
			// Pin HS256 to prevent alg:none / algorithm confusion attacks
			if t.Method != jwt.SigningMethodHS256 {
				return nil, jwt.ErrSignatureInvalid
			}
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

func envOr(key, fallback string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return fallback
}

func main() {
	port := envOr("PORT", "8080")
	jwtSecret := []byte(envOr("JWT_SECRET", "dev-secret-change-me"))
	diaryURL := envOr("DIARY_SERVICE_URL", "http://diary-service:8082")

	allowedOrigins := map[string]bool{
		"https://calorivoice.uk": true,
		"http://localhost:5173":  true,
		"http://127.0.0.1:8088":  true,
	}
	if extra := os.Getenv("ALLOWED_ORIGINS"); extra != "" {
		for _, o := range strings.Split(extra, ",") {
			if trimmed := strings.TrimSpace(o); trimmed != "" {
				allowedOrigins[trimmed] = true
			}
		}
	}

	startLogShipper(diaryURL)
	limiter := newIPRateLimiter()

	authProxy := mustProxy(envOr("AUTH_SERVICE_URL", "http://auth-service:8081"))
	diaryProxy := mustProxy(diaryURL)
	aiProxy := mustProxy(envOr("AI_SERVICE_URL", "http://ai-orchestrator:8083"))
	frontendProxy := mustProxy(envOr("FRONTEND_URL", "http://frontend:80"))

	mux := http.NewServeMux()
	mux.HandleFunc("GET /health", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]string{"status": "ok", "service": "api-gateway"})
	})

	// Explicitly block internal & admin routes on public gateway (admin is local-only on 127.0.0.1:8089)
	notFound := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusNotFound)
		_ = json.NewEncoder(w).Encode(map[string]string{"error": "not found"})
	})
	mux.Handle("/internal/", notFound)
	mux.Handle("/api/admin/", notFound)
	mux.Handle("/admin/", notFound)
	mux.HandleFunc("/admin", notFound)

	// Public auth & Apple Health webhook routes (health uses per-user X-API-Key)
	mux.Handle("POST /api/auth/logout-all", requireJWT(jwtSecret, authProxy))
	mux.Handle("/api/auth/", authProxy)
	mux.Handle("/api/health/", diaryProxy)

	// Protected API routes
	mux.Handle("/api/profile", requireJWT(jwtSecret, authProxy))
	mux.Handle("/api/profile/", requireJWT(jwtSecret, authProxy))
	mux.Handle("/api/diary/", requireJWT(jwtSecret, diaryProxy))
	mux.Handle("/api/foods/", requireJWT(jwtSecret, diaryProxy))
	mux.Handle("/api/ai/", requireJWT(jwtSecret, aiProxy))

	// User PWA (single-origin hosting)
	mux.Handle("/", frontendProxy)

	handler := withSecurityHeaders(withCORS(allowedOrigins, withRateLimitAndBodyCap(limiter, withLogging(mux))))

	srv := &http.Server{
		Addr:              ":" + port,
		Handler:           handler,
		ReadHeaderTimeout: 10 * time.Second,
		IdleTimeout:       120 * time.Second,
	}

	log.Printf("api-gateway listening on :%s", port)
	if err := srv.ListenAndServe(); err != nil {
		log.Fatal(err)
	}
}
