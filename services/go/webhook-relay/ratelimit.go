package main

import (
	"math"
	"net/http"
	"strconv"
	"sync"
	"time"
)

type simConfig struct {
	Capacity   int      `json:"capacity"`
	WindowMs   int      `json:"windowMs"`
	BaseMs     int      `json:"baseMs"`
	MaxMs      int      `json:"maxMs"`
	Requests   int      `json:"requests"`
	Algorithms []string `json:"algorithms"`
}

type algorithmState struct {
	tokens       float64
	last         int
	accepted     []int
	blockedUntil int
	failures     int
	count        int
}

type session struct {
	mu      sync.Mutex
	config  simConfig
	created time.Time
	states  map[string]*algorithmState
}

type simulator struct {
	mu       sync.Mutex
	sessions map[string]*session
}

func newSimulator() *simulator {
	return &simulator{sessions: map[string]*session{}}
}

func (s *simulator) register(mux *http.ServeMux) {
	mux.HandleFunc("POST /v1/ratelimit/sessions", s.create)
	mux.HandleFunc("POST /v1/ratelimit/sessions/{id}/{algorithm}", s.request)
	mux.HandleFunc("DELETE /v1/ratelimit/sessions/{id}", s.remove)
}

func (s *simulator) create(w http.ResponseWriter, r *http.Request) {
	c := simConfig{Capacity: 3, WindowMs: 3000, BaseMs: 1000, MaxMs: 8000, Requests: 12}
	if !decode(w, r, &c, 4096, false) {
		return
	}
	if len(c.Algorithms) == 0 {
		c.Algorithms = []string{"token-bucket", "sliding-window", "exponential-backoff"}
	}
	if c.Capacity < 1 || c.Capacity > 20 || c.WindowMs < 100 || c.WindowMs > 60000 ||
		c.BaseMs < 100 || c.BaseMs > 10000 || c.MaxMs < c.BaseMs || c.MaxMs > 60000 {
		fail(w, 422, "Configuración fuera de rango: capacidad 1–20, ventana 100–60000 ms, espera inicial 100–10000 ms y espera máxima hasta 60000 ms.")
		return
	}
	if c.Requests < 1 || c.Requests > 30 {
		fail(w, 422, "La simulación admite entre 1 y 30 solicitudes por algoritmo.")
		return
	}
	states := map[string]*algorithmState{}
	for _, a := range c.Algorithms {
		if a != "token-bucket" && a != "sliding-window" && a != "exponential-backoff" {
			fail(w, 422, "Algoritmo desconocido.")
			return
		}
		states[a] = &algorithmState{tokens: float64(c.Capacity)}
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	now := time.Now()
	for id, existing := range s.sessions {
		if now.Sub(existing.created) > 10*time.Minute {
			delete(s.sessions, id)
		}
	}
	if len(s.sessions) >= 200 {
		fail(w, 503, "Hay demasiadas simulaciones activas. Inténtalo de nuevo en unos minutos.")
		return
	}
	id := randomHex(16)
	s.sessions[id] = &session{config: c, created: now, states: states}
	writeJSON(w, 201, M{"id": id, "config": c})
}

func (s *simulator) remove(w http.ResponseWriter, r *http.Request) {
	s.mu.Lock()
	delete(s.sessions, r.PathValue("id"))
	s.mu.Unlock()
	writeJSON(w, 200, M{"deleted": true})
}

func prune(times []int, now, window int) []int {
	i := 0
	for i < len(times) && times[i]+window <= now {
		i++
	}
	return times[i:]
}

// step devuelve si la solicitud se permite y cuántos milisegundos debe esperar el cliente.
func step(algorithm string, c simConfig, st *algorithmState, now int) (bool, int) {
	switch algorithm {
	case "token-bucket":
		rate := float64(c.Capacity) / float64(c.WindowMs)
		st.tokens = math.Min(float64(c.Capacity), st.tokens+float64(now-st.last)*rate)
		st.last = now
		if st.tokens >= 1-1e-9 {
			st.tokens = math.Max(0, st.tokens-1)
			return true, 0
		}
		return false, int(math.Ceil((1 - st.tokens) / rate))

	case "sliding-window":
		st.accepted = prune(st.accepted, now, c.WindowMs)
		st.last = now
		if len(st.accepted) < c.Capacity {
			st.accepted = append(st.accepted, now)
			return true, 0
		}
		return false, st.accepted[0] + c.WindowMs - now

	case "exponential-backoff":
		// Tras un periodo de inactividad suficiente se reinician los fallos consecutivos.
		if st.count > 0 && now-st.last >= c.WindowMs && now >= st.blockedUntil {
			st.failures = 0
			st.accepted = nil
		}
		st.last = now
		if now < st.blockedUntil {
			return false, st.blockedUntil - now
		}
		st.accepted = prune(st.accepted, now, c.WindowMs)
		if len(st.accepted) < c.Capacity {
			st.accepted = append(st.accepted, now)
			return true, 0
		}
		delay := c.MaxMs
		if st.failures < 20 {
			d := c.BaseMs << st.failures
			if d < delay {
				delay = d
			}
		}
		st.failures++
		st.blockedUntil = now + delay
		return false, delay
	}
	return false, 0
}

func (s *simulator) request(w http.ResponseWriter, r *http.Request) {
	s.mu.Lock()
	sess := s.sessions[r.PathValue("id")]
	s.mu.Unlock()
	if sess == nil || time.Since(sess.created) > 10*time.Minute {
		fail(w, 404, "La simulación no existe o expiró.")
		return
	}
	algorithm := r.PathValue("algorithm")
	st := sess.states[algorithm]
	if st == nil {
		fail(w, 404, "El algoritmo no forma parte de esta simulación.")
		return
	}
	var p struct {
		AtMs *int `json:"atMs"`
	}
	if !decode(w, r, &p, 1024, false) {
		return
	}
	sess.mu.Lock()
	defer sess.mu.Unlock()
	if st.count >= sess.config.Requests {
		fail(w, 409, "Se alcanzó el número máximo de solicitudes de esta simulación.")
		return
	}
	if p.AtMs == nil || *p.AtMs < st.last || *p.AtMs < 0 || *p.AtMs > 3600000 {
		fail(w, 422, "El tiempo simulado debe ser creciente y estar entre 0 y 3600000 ms.")
		return
	}
	allowed, wait := step(algorithm, sess.config, st, *p.AtMs)
	st.count++
	status := 200
	retry := 0
	if !allowed {
		status = 429
		retry = (wait + 999) / 1000
		if retry < 1 {
			retry = 1
		}
		w.Header().Set("Retry-After", strconv.Itoa(retry))
	}
	writeJSON(w, status, M{
		"sequence": st.count, "algorithm": algorithm, "atMs": *p.AtMs,
		"allowed": allowed, "status": status, "retryAfter": retry, "retryAfterMs": wait,
	})
}

// Protección general del servicio público. Los límites son globales porque,
// detrás del proxy, varias personas pueden compartir la misma dirección.
type abuseGuard struct {
	mu      sync.Mutex
	start   time.Time
	total   int
	creates int
}

func newAbuseGuard() *abuseGuard {
	return &abuseGuard{start: time.Now()}
}

func (g *abuseGuard) allow(r *http.Request) bool {
	g.mu.Lock()
	defer g.mu.Unlock()
	if time.Since(g.start) >= time.Minute {
		g.start = time.Now()
		g.total = 0
		g.creates = 0
	}
	g.total++
	if g.total > 3000 {
		return false
	}
	if r.Method == http.MethodPost && r.URL.Path == "/v1/inboxes" {
		g.creates++
		if g.creates > 60 {
			return false
		}
	}
	return true
}
