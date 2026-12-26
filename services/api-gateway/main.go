package main

import (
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
			next.ServeHTTP(w, r)
			log.Printf("%s %s (%s)", r.Method, r.URL.Path, time.Since(start).Round(time.Millisecond))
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

func envOr(key, fallback string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return fallback
}

func main() {
	port := envOr("PORT", "8080")
	jwtSecret := []byte(envOr("JWT_SECRET", "dev-secret-change-me"))

	authProxy := mustProxy(envOr("AUTH_SERVICE_URL", "http://auth-service:8081"))
	diaryProxy := mustProxy(envOr("DIARY_SERVICE_URL", "http://diary-service:8082"))
	aiProxy := mustProxy(envOr("AI_SERVICE_URL", "http://ai-orchestrator:8083"))
	frontendProxy := mustProxy(envOr("FRONTEND_URL", "http://frontend:80"))

	mux := http.NewServeMux()
	mux.HandleFunc("GET /health", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]string{"status": "ok", "service": "api-gateway"})
	})

	// Public auth & Apple Health webhook routes (health uses per-user X-API-Key)
	mux.Handle("/api/auth/", authProxy)
	mux.Handle("/api/health/", diaryProxy)

	// Protected routes
	mux.Handle("/api/profile", requireJWT(jwtSecret, authProxy))
	mux.Handle("/api/profile/", requireJWT(jwtSecret, authProxy))
	mux.Handle("/api/diary/", requireJWT(jwtSecret, diaryProxy))
	mux.Handle("/api/foods/", requireJWT(jwtSecret, diaryProxy))
	mux.Handle("/api/ai/", requireJWT(jwtSecret, aiProxy))

	// Frontend PWA (single-origin hosting for mobile HTTPS / Tailscale)
	mux.Handle("/", frontendProxy)

	log.Printf("api-gateway listening on :%s", port)
	if err := http.ListenAndServe(":"+port, withCORS(withLogging(mux))); err != nil {
		log.Fatal(err)
	}
}
