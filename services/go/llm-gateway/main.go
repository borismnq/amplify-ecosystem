package main

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"log"
	"net"
	"net/http"
	"os"
	"os/exec"
	"strings"
	"sync"
	"time"
	"unicode/utf8"
)

const maxPrompt = 16000

type completeRequest struct {
	App      string `json:"app"`
	Prompt   string `json:"prompt"`
	System   string `json:"system,omitempty"`
	Fallback string `json:"fallback,omitempty"`
	NoCache  bool   `json:"noCache,omitempty"`
}

type completeResponse struct {
	Text      string `json:"text"`
	Model     string `json:"model"`
	Cached    bool   `json:"cached"`
	Latency   int    `json:"latencyMs"`
	TokensIn  int    `json:"tokensIn"`
	TokensOut int    `json:"tokensOut"`
	Local     bool   `json:"local"`
}

type trace struct {
	ID        int64  `json:"id"`
	CreatedAt string `json:"createdAt"`
	App       string `json:"app"`
	Model     string `json:"model"`
	Cached    bool   `json:"cached"`
	Latency   int    `json:"latencyMs"`
	TokensIn  int    `json:"tokensIn"`
	TokensOut int    `json:"tokensOut"`
	Status    string `json:"status"`
	Preview   string `json:"preview"`
}

type cacheEntry struct {
	gen generation
	at  time.Time
}

type limiter struct {
	mu     sync.Mutex
	hits   map[string][]time.Time
	window time.Duration
	max    int
}

func (l *limiter) allow(key string) bool {
	now := time.Now()
	l.mu.Lock()
	defer l.mu.Unlock()
	kept := l.hits[key][:0]
	for _, t := range l.hits[key] {
		if now.Sub(t) < l.window {
			kept = append(kept, t)
		}
	}
	if len(kept) >= l.max {
		l.hits[key] = kept
		return false
	}
	l.hits[key] = append(kept, now)
	return true
}

type gateway struct {
	mu     sync.Mutex
	cache  map[string]cacheEntry
	traces []trace
	nextID int64
	hits   int
	misses int
	limit  *limiter
}

func main() {
	g := &gateway{
		cache: map[string]cacheEntry{},
		limit: &limiter{hits: map[string][]time.Time{}, window: time.Minute, max: 120},
	}
	mux := http.NewServeMux()
	mux.HandleFunc("/health", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, http.StatusOK, map[string]string{"status": "ok", "service": "llm-gateway"})
	})
	mux.HandleFunc("/v1/complete", g.complete)
	mux.HandleFunc("/v1/traces", g.listTraces)
	mux.HandleFunc("/v1/stats", g.stats)

	addr := env("LLM_GATEWAY_ADDR", "127.0.0.1:4317")
	log.Printf("llm-gateway escuchando en %s", addr)
	log.Fatal(http.ListenAndServe(addr, withCORS(mux)))
}

func (g *gateway) complete(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "usa POST"})
		return
	}
	if !sameSite(r) {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "origen no permitido"})
		return
	}
	ip := clientIP(r)
	if !g.limit.allow(ip) {
		writeJSON(w, http.StatusTooManyRequests, map[string]string{"error": "cuota por minuto agotada"})
		return
	}
	var req completeRequest
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 128<<10)).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "JSON inválido"})
		return
	}
	req.App = strings.TrimSpace(req.App)
	req.Prompt = strings.TrimSpace(req.Prompt)
	if req.App == "" || req.Prompt == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "app y prompt son obligatorios"})
		return
	}
	if utf8.RuneCountInString(req.Prompt) > maxPrompt {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "el prompt supera 16000 caracteres"})
		return
	}
	if utf8.RuneCountInString(req.System) > 4000 || utf8.RuneCountInString(req.Fallback) > 32000 || len(req.App) > 20 {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "la solicitud supera el tamaño permitido"})
		return
	}

	start := time.Now()
	key := cacheKey(req.App, req.System+"\x00"+req.Prompt+"\x00"+req.Fallback)
	if gen, ok := g.cached(key); ok && !req.NoCache {
		latency := int(time.Since(start).Milliseconds())
		g.record(req, gen.model, true, latency, gen.tokensIn, gen.tokensOut, "ok")
		g.mu.Lock()
		g.hits++
		g.mu.Unlock()
		writeJSON(w, http.StatusOK, completeResponse{Text: gen.text, Model: gen.model, Cached: true, Latency: latency, TokensIn: gen.tokensIn, TokensOut: gen.tokensOut, Local: gen.local})
		return
	}

	gen := generate(req)
	g.store(key, gen)
	latency := int(time.Since(start).Milliseconds())
	g.record(req, gen.model, false, latency, gen.tokensIn, gen.tokensOut, "ok")
	g.mu.Lock()
	g.misses++
	g.mu.Unlock()
	writeJSON(w, http.StatusOK, completeResponse{Text: gen.text, Model: gen.model, Cached: false, Latency: latency, TokensIn: gen.tokensIn, TokensOut: gen.tokensOut, Local: gen.local})
}

func (g *gateway) listTraces(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "usa GET"})
		return
	}
	g.mu.Lock()
	out := append([]trace(nil), g.traces...)
	g.mu.Unlock()
	if dbTraces, err := loadTraces(); err == nil && len(dbTraces) > 0 {
		out = dbTraces
	}
	writeJSON(w, http.StatusOK, map[string]any{"traces": out})
}

func (g *gateway) stats(w http.ResponseWriter, r *http.Request) {
	g.mu.Lock()
	hits, misses := g.hits, g.misses
	total := hits + misses
	byApp := map[string]int{}
	for _, t := range g.traces {
		byApp[t.App]++
	}
	g.mu.Unlock()
	rate := 0.0
	if total > 0 {
		rate = float64(hits) / float64(total)
	}
	model := "local"
	note := "Sin API key de proveedor: las respuestas se generan en local y no se envían a un LLM externo."
	if list := providers(); len(list) > 0 {
		model = strings.Join(list, " → ")
		note = "Las apps públicas usan los proveedores configurados. Las apps personales solo envían datos a un proveedor si ALLOW_PERSONAL_LLM=1."
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"requests":  total,
		"cacheHits": hits,
		"cacheMiss": misses,
		"cacheRate": rate,
		"byApp":     byApp,
		"model":     model,
		"note":      note,
	})
}

func (g *gateway) cached(key string) (generation, bool) {
	g.mu.Lock()
	defer g.mu.Unlock()
	entry, ok := g.cache[key]
	if !ok || time.Since(entry.at) > 30*time.Minute {
		return generation{}, false
	}
	return entry.gen, true
}

func (g *gateway) store(key string, gen generation) {
	g.mu.Lock()
	defer g.mu.Unlock()
	if len(g.cache) > 200 {
		g.cache = map[string]cacheEntry{}
	}
	g.cache[key] = cacheEntry{gen: gen, at: time.Now()}
}

func (g *gateway) record(req completeRequest, model string, cached bool, latency, in, out int, status string) {
	preview := strings.Join(strings.Fields(req.Prompt), " ")
	if isPersonal(req.App) {
		preview = "[contenido personal oculto]"
	}
	if utf8.RuneCountInString(preview) > 140 {
		preview = string([]rune(preview)[:140]) + "…"
	}
	item := trace{
		CreatedAt: time.Now().UTC().Format(time.RFC3339),
		App:       req.App,
		Model:     model,
		Cached:    cached,
		Latency:   latency,
		TokensIn:  in,
		TokensOut: out,
		Status:    status,
		Preview:   preview,
	}
	if id, err := insertTrace(item); err == nil {
		item.ID = id
	} else {
		g.mu.Lock()
		g.nextID++
		item.ID = g.nextID
		g.mu.Unlock()
	}
	g.mu.Lock()
	g.traces = append([]trace{item}, g.traces...)
	if len(g.traces) > 100 {
		g.traces = g.traces[:100]
	}
	g.mu.Unlock()
}

func localAnswer(prompt string) string {
	lower := strings.ToLower(prompt)
	switch {
	case strings.Contains(lower, "amplify"):
		return "Amplify Basic incluye 25 apps y 2 backends. Los builds y el SSR comparten 5 vCPU-horas, así que conviene compilar fuera de Amplify y servir las apps como estáticas."
	case strings.Contains(lower, "pgvector") || strings.Contains(lower, "rag"):
		return "RAG en este ecosistema guarda chunks y embeddings en PostgreSQL con pgvector. La búsqueda ordena por distancia coseno y devuelve el fragmento más cercano a la pregunta."
	default:
		return "Modo local de llm-gateway, sin llamar a un proveedor externo. Recibí: " + prompt
	}
}

func cacheKey(app, prompt string) string {
	sum := sha256.Sum256([]byte(app + "\n" + prompt))
	return hex.EncodeToString(sum[:])
}

func tokenCount(s string) int {
	fields := strings.Fields(s)
	if len(fields) == 0 {
		return 0
	}
	return len(fields)
}

func insertTrace(t trace) (int64, error) {
	// psql interpola :'var' solo desde un script, no desde -c.
	cmd := exec.Command("psql", "-h", env("PGHOST", "127.0.0.1"), "-U", env("PGUSER", "postgres"), "-d", "db1", "-tA", "-v", "ON_ERROR_STOP=1",
		"-v", "app="+t.App, "-v", "model="+t.Model, "-v", "cached="+boolSQL(t.Cached),
		"-v", "latency="+itoa(t.Latency), "-v", "tin="+itoa(t.TokensIn), "-v", "tout="+itoa(t.TokensOut),
		"-v", "status="+t.Status, "-v", "preview="+t.Preview)
	cmd.Stdin = strings.NewReader(`INSERT INTO traces.calls (app_id, model, cached, latency_ms, tokens_in, tokens_out, status, prompt_preview)
VALUES (:'app', :'model', :'cached'::boolean, :'latency'::int, :'tin'::int, :'tout'::int, :'status', :'preview') RETURNING id;
`)
	cmd.Env = append(os.Environ(), "PGPASSWORD="+env("PGPASSWORD", "postgres"))
	out, err := cmd.Output()
	if err != nil {
		return 0, err
	}
	var id int64
	for _, line := range strings.Split(string(out), "\n") {
		line = strings.TrimSpace(line)
		if line == "" {
			continue
		}
		id = int64(atoi(line))
	}
	return id, nil
}

func loadTraces() ([]trace, error) {
	cmd := exec.Command("psql", "-h", env("PGHOST", "127.0.0.1"), "-U", env("PGUSER", "postgres"), "-d", "db1", "-tA", "-F", "\t", "-c",
		`SELECT id, created_at, app_id, model, cached, latency_ms, tokens_in, tokens_out, status, prompt_preview
FROM traces.calls ORDER BY id DESC LIMIT 50;`)
	cmd.Env = append(os.Environ(), "PGPASSWORD="+env("PGPASSWORD", "postgres"))
	out, err := cmd.Output()
	if err != nil {
		return nil, err
	}
	var items []trace
	for _, line := range strings.Split(strings.TrimSpace(string(out)), "\n") {
		if line == "" {
			continue
		}
		cols := strings.Split(line, "\t")
		if len(cols) < 10 {
			continue
		}
		items = append(items, trace{
			ID: int64(atoi(cols[0])), CreatedAt: cols[1], App: cols[2], Model: cols[3],
			Cached: cols[4] == "t", Latency: atoi(cols[5]), TokensIn: atoi(cols[6]), TokensOut: atoi(cols[7]),
			Status: cols[8], Preview: cols[9],
		})
	}
	return items, nil
}

func sameSite(r *http.Request) bool {
	site := r.Header.Get("Sec-Fetch-Site")
	return site == "" || site == "same-origin" || site == "none"
}

func clientIP(r *http.Request) string {
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		return r.RemoteAddr
	}
	return host
}

func withCORS(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		origin := r.Header.Get("Origin")
		if origin == "http://127.0.0.1:4310" || origin == "http://localhost:4310" {
			w.Header().Set("Access-Control-Allow-Origin", origin)
			w.Header().Set("Access-Control-Allow-Headers", "Content-Type")
			w.Header().Set("Access-Control-Allow-Methods", "GET,POST,OPTIONS")
		}
		if r.Method == http.MethodOptions {
			w.WriteHeader(http.StatusNoContent)
			return
		}
		next.ServeHTTP(w, r)
	})
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func env(key, fallback string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return fallback
}

func boolSQL(v bool) string {
	if v {
		return "true"
	}
	return "false"
}

func itoa(n int) string {
	return strings.TrimSpace(strings.ReplaceAll(jsonNumber(n), "\"", ""))
}

func jsonNumber(n int) string {
	b, _ := json.Marshal(n)
	return string(b)
}

func atoi(s string) int {
	n := 0
	for _, c := range s {
		if c < '0' || c > '9' {
			break
		}
		n = n*10 + int(c-'0')
	}
	return n
}
