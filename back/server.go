// Package back contém o backend da Nossa Agenda: persistência em SQLite,
// autenticação, API HTTP e servidor de arquivos estáticos.
package back

import (
	"context"
	"io/fs"
	"log"
	"net/http"
	"os"
	"os/signal"
	"path"
	"path/filepath"
	"strings"
	"syscall"
	"time"
)

func envOr(key, def string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return def
}

// envBool lê uma flag booleana de ambiente (1/true/yes/on).
func envBool(key string) bool {
	switch strings.ToLower(strings.TrimSpace(os.Getenv(key))) {
	case "1", "true", "yes", "on":
		return true
	}
	return false
}

// Run inicia o servidor HTTP com as rotas da API e os arquivos estáticos
// embutidos no binário. `webFS` deve conter a pasta `web` na raiz.
func Run(webFS fs.FS) {
	dataDir := envOr("DATA_DIR", "data")
	port := envOr("PORT", "18080")

	st, err := NewStore(dataDir)
	if err != nil {
		log.Fatalf("erro ao abrir os dados: %v", err)
	}
	auth, err := NewAuth(dataDir)
	if err != nil {
		log.Fatalf("erro ao iniciar a autenticação: %v", err)
	}

	app := &App{
		store:        st,
		auth:         auth,
		loginLimiter: newRateLimiter(5, time.Minute), // 5 req/min por IP
		trustProxy:   envBool("TRUST_PROXY"),
	}
	if app.trustProxy {
		log.Printf("TRUST_PROXY ligado: CF-Connecting-IP/X-Forwarded-For serão usados no rate limit")
	}
	mux := http.NewServeMux()
	app.routes(mux)

	sub, err := fs.Sub(webFS, "web")
	if err != nil {
		log.Fatal(err)
	}
	mux.Handle("/", staticHandler(http.FS(sub)))

	log.Printf("Nossa Agenda rodando em http://localhost:%s", port)
	log.Printf("dados em %s", filepath.Join(dataDir, "agenda.db"))

	// Chain: securityHeaders -> logRequests -> mux
	handler := securityHeaders(logRequests(mux))

	srv := &http.Server{
		Addr:              ":" + port,
		Handler:           handler,
		ReadHeaderTimeout: 10 * time.Second,
		ReadTimeout:       30 * time.Second,
		WriteTimeout:      60 * time.Second,
		IdleTimeout:       120 * time.Second,
	}

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	go func() {
		<-ctx.Done()
		log.Printf("encerrando o servidor...")
		shutdownCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		if err := srv.Shutdown(shutdownCtx); err != nil {
			log.Printf("erro ao encerrar: %v", err)
		}
	}()

	if err := srv.ListenAndServe(); err != nil && err != http.ErrServerClosed {
		log.Fatal(err)
	}
	if err := st.Close(); err != nil {
		log.Printf("erro ao fechar o banco: %v", err)
	}
}

func staticHandler(fsys http.FileSystem) http.Handler {
	fileServer := http.FileServer(fsys)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		p := strings.TrimPrefix(path.Clean(r.URL.Path), "/")
		if p == "" || p == "." {
			p = "index.html"
		}
		if f, err := fsys.Open(p); err == nil {
			_ = f.Close()
			w.Header().Set("Cache-Control", "no-cache")
			fileServer.ServeHTTP(w, r)
			return
		}

		// Rota de API desconhecida deve continuar sendo erro, não HTML.
		if r.URL.Path == "/api" || strings.HasPrefix(r.URL.Path, "/api/") {
			w.Header().Set("Content-Type", "application/json; charset=utf-8")
			w.Header().Set("Cache-Control", "no-store")
			w.WriteHeader(http.StatusNotFound)
			_, _ = w.Write([]byte("{\"error\":\"rota não encontrada\"}\n"))
			return
		}

		// Assets com extensão inexistentes dão 404. Só navegação (caminho sem
		// extensão) cai no index, para não esconder um JS/CSS renomeado.
		if strings.Contains(path.Base(p), ".") {
			http.NotFound(w, r)
			return
		}

		r = r.Clone(r.Context())
		r.URL.Path = "/index.html"
		w.Header().Set("Cache-Control", "no-cache")
		fileServer.ServeHTTP(w, r)
	})
}

type statusRecorder struct {
	http.ResponseWriter
	status int
}

func (s *statusRecorder) WriteHeader(code int) {
	s.status = code
	s.ResponseWriter.WriteHeader(code)
}

// securityHeaders adiciona headers de segurança em todas as respostas
func securityHeaders(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("X-Frame-Options", "DENY")
		w.Header().Set("Referrer-Policy", "strict-origin-when-cross-origin")
		w.Header().Set("Content-Security-Policy", "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'")
		// HSTS só faz sentido em HTTPS, mas não custa enviar (browser ignora em HTTP)
		w.Header().Set("Strict-Transport-Security", "max-age=31536000; includeSubDomains")
		next.ServeHTTP(w, r)
	})
}

func logRequests(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !strings.HasPrefix(r.URL.Path, "/api/") {
			next.ServeHTTP(w, r)
			return
		}
		start := time.Now()
		rec := &statusRecorder{ResponseWriter: w, status: http.StatusOK}
		next.ServeHTTP(rec, r)
		log.Printf("%s %s -> %d (%s)", r.Method, r.URL.Path, rec.status, time.Since(start).Round(time.Millisecond))
	})
}
