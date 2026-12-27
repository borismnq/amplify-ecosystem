package main

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"os/exec"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"
)

const (
	maxBody       = 64 << 10
	maxEvents     = 50
	retentionDays = 7
	maxInboxes    = 1000
)

type M = map[string]any

var inboxID = regexp.MustCompile(`^[a-f0-9]{48}$`)

func env(key, fallback string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return fallback
}

// dbEnv permite usar una URL de conexión distinta para cada base desplegada.
// Las credenciales se pasan al proceso por variables de entorno.
func dbEnv(database string) ([]string, []string, error) {
	args := []string{"-X", "-q", "-tA", "-v", "ON_ERROR_STOP=1"}
	vars := append(os.Environ(), "PGCONNECT_TIMEOUT=5")
	key := strings.ToUpper(database) + "_DATABASE_URL"
	if raw := os.Getenv(key); raw != "" {
		u, err := url.Parse(raw)
		if err != nil || (u.Scheme != "postgres" && u.Scheme != "postgresql") || u.Hostname() == "" {
			return nil, nil, fmt.Errorf("%s no es una URL de PostgreSQL válida", key)
		}
		name := strings.TrimPrefix(u.Path, "/")
		if name == "" {
			name = database
		}
		port := u.Port()
		if port == "" {
			port = "5432"
		}
		vars = append(vars, "PGHOST="+u.Hostname(), "PGPORT="+port, "PGDATABASE="+name)
		if u.User != nil {
			vars = append(vars, "PGUSER="+u.User.Username())
			if pw, ok := u.User.Password(); ok {
				vars = append(vars, "PGPASSWORD="+pw)
			}
		}
		allowed := map[string]string{
			"sslmode": "PGSSLMODE", "sslrootcert": "PGSSLROOTCERT",
			"sslcert": "PGSSLCERT", "sslkey": "PGSSLKEY",
			"channel_binding": "PGCHANNELBINDING", "options": "PGOPTIONS",
		}
		for k, values := range u.Query() {
			target, ok := allowed[k]
			if !ok || len(values) != 1 {
				return nil, nil, fmt.Errorf("%s contiene un parámetro no compatible: %s", key, k)
			}
			vars = append(vars, target+"="+values[0])
		}
		return args, vars, nil
	}
	args = append(args, "-h", env("PGHOST", "127.0.0.1"), "-U", env("PGUSER", "postgres"), "-d", database)
	vars = append(vars, "PGPASSWORD="+env("PGPASSWORD", "postgres"))
	return args, vars, nil
}

func runSQL(database, script string) (string, error) {
	args, vars, err := dbEnv(database)
	if err != nil {
		return "", err
	}
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, "psql", args...)
	cmd.Env = vars
	cmd.Stdin = strings.NewReader(script)
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	out, err := cmd.Output()
	if err != nil {
		// No registrar el contenido de la consulta: puede incluir datos capturados.
		return "", fmt.Errorf("psql %s: %w: %s", database, err, strings.TrimSpace(stderr.String()))
	}
	return strings.TrimSpace(string(out)), nil
}

// query envía los parámetros como JSON codificado en hexadecimal por stdin.
// psql interpola :'p' como un literal SQL; @P representa el objeto de parámetros.
func query(sql string, params M, dest any) error {
	data, err := json.Marshal(params)
	if err != nil {
		return err
	}
	expr := "(convert_from(decode(:'p', 'hex'), 'UTF8')::jsonb)"
	script := "\\set p '" + hex.EncodeToString(data) + "'\n" + strings.ReplaceAll(sql, "@P", expr) + "\n"
	out, err := runSQL("db1", script)
	if err != nil {
		return err
	}
	if dest == nil || out == "" {
		return nil
	}
	return json.Unmarshal([]byte(out), dest)
}

func ping() int {
	failed := false
	for _, database := range []string{"db1", "db2"} {
		out, err := runSQL(database, "SELECT 1;\n")
		if err != nil || out != "1" {
			failed = true
			if err == nil {
				err = errors.New("respuesta inesperada")
			}
			fmt.Fprintf(os.Stderr, "%s: error: %v\n", database, err)
			continue
		}
		fmt.Printf("%s: ok\n", database)
	}
	if failed {
		return 1
	}
	return 0
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func fail(w http.ResponseWriter, status int, message string) {
	writeJSON(w, status, M{"error": message})
}

func dbFail(w http.ResponseWriter, err error) {
	log.Printf("error de base de datos: %v", err)
	fail(w, http.StatusServiceUnavailable, "No se pudo acceder a la base de datos.")
}

func randomHex(n int) string {
	b := make([]byte, n)
	if _, err := rand.Read(b); err != nil {
		panic(err)
	}
	return hex.EncodeToString(b)
}

func hash(s string) string {
	sum := sha256.Sum256([]byte(s))
	return hex.EncodeToString(sum[:])
}

func sign(secret string, body []byte) string {
	mac := hmac.New(sha256.New, []byte(secret))
	mac.Write(body)
	return "sha256=" + hex.EncodeToString(mac.Sum(nil))
}

func verify(secret string, body []byte, headers []string) string {
	if len(headers) == 0 {
		return "unsigned"
	}
	if len(headers) != 1 || !strings.HasPrefix(headers[0], "sha256=") {
		return "invalid"
	}
	got, err := hex.DecodeString(strings.TrimPrefix(headers[0], "sha256="))
	if err != nil || len(got) != sha256.Size {
		return "invalid"
	}
	mac := hmac.New(sha256.New, []byte(secret))
	mac.Write(body)
	if !hmac.Equal(got, mac.Sum(nil)) {
		return "invalid"
	}
	return "signed"
}

type inbox struct {
	ID        string `json:"id"`
	Name      string `json:"name"`
	Secret    string `json:"signingSecret"`
	TokenHash string `json:"tokenHash,omitempty"`
	CreatedAt string `json:"createdAt"`
}

func loadInbox(w http.ResponseWriter, id string) *inbox {
	if !inboxID.MatchString(id) {
		fail(w, 404, "No se encontró la bandeja.")
		return nil
	}
	var in *inbox
	err := query(`SELECT row_to_json(x) FROM (
SELECT id, name, signing_secret AS "signingSecret", token_hash AS "tokenHash", created_at AS "createdAt"
FROM webhooks.inboxes WHERE id = @P->>'id') x;`, M{"id": id}, &in)
	if err != nil {
		dbFail(w, err)
		return nil
	}
	if in == nil {
		fail(w, 404, "No se encontró la bandeja.")
		return nil
	}
	return in
}

func authorized(w http.ResponseWriter, r *http.Request) *inbox {
	auth := r.Header.Get("Authorization")
	if !strings.HasPrefix(auth, "Bearer ") || len(auth) <= len("Bearer ") {
		fail(w, 401, "Se requiere el token de administración de la bandeja.")
		return nil
	}
	in := loadInbox(w, r.PathValue("id"))
	if in == nil {
		return nil
	}
	got := hash(strings.TrimPrefix(auth, "Bearer "))
	if subtle.ConstantTimeCompare([]byte(got), []byte(in.TokenHash)) != 1 {
		fail(w, 401, "El token de administración no es válido.")
		return nil
	}
	return in
}

func publicInbox(in *inbox) M {
	return M{
		"id": in.ID, "name": in.Name, "signingSecret": in.Secret, "createdAt": in.CreatedAt,
		"capturePath": "/hooks/" + in.ID,
		"limits":      M{"maxBodyBytes": maxBody, "maxEvents": maxEvents, "retentionDays": retentionDays},
	}
}

func readBody(w http.ResponseWriter, r *http.Request, limit int64) ([]byte, bool) {
	body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, limit))
	if err != nil {
		var tooLarge *http.MaxBytesError
		if errors.As(err, &tooLarge) {
			fail(w, 413, fmt.Sprintf("La solicitud supera el límite de %d bytes.", limit))
		} else {
			fail(w, 400, "No se pudo leer la solicitud.")
		}
		return nil, false
	}
	return body, true
}

func decode(w http.ResponseWriter, r *http.Request, dest any, limit int64, optional bool) bool {
	body, ok := readBody(w, r, limit)
	if !ok {
		return false
	}
	if optional && len(bytes.TrimSpace(body)) == 0 {
		return true
	}
	dec := json.NewDecoder(bytes.NewReader(body))
	dec.DisallowUnknownFields()
	if err := dec.Decode(dest); err != nil {
		fail(w, 400, "JSON inválido o con campos no permitidos.")
		return false
	}
	if err := dec.Decode(&struct{}{}); err != io.EOF {
		fail(w, 400, "JSON inválido.")
		return false
	}
	return true
}

func createInbox(w http.ResponseWriter, r *http.Request) {
	var p struct {
		Name string `json:"name"`
	}
	if !decode(w, r, &p, 4096, false) {
		return
	}
	p.Name = strings.TrimSpace(p.Name)
	if p.Name == "" || utf8.RuneCountInString(p.Name) > 100 || strings.ContainsRune(p.Name, 0) {
		fail(w, 422, "El nombre debe tener entre 1 y 100 caracteres.")
		return
	}
	in := &inbox{ID: randomHex(24), Name: p.Name, Secret: "whsec_" + randomHex(32)}
	token := "wmt_" + randomHex(32)
	var result struct {
		CreatedAt string `json:"createdAt"`
		Error     string `json:"error"`
	}
	err := query(`WITH expired AS (
  DELETE FROM webhooks.events WHERE received_at < now() - interval '7 days'
), created AS (
  INSERT INTO webhooks.inboxes (id, name, signing_secret, token_hash)
  SELECT @P->>'id', @P->>'name', @P->>'secret', @P->>'token'
  WHERE (SELECT count(*) FROM webhooks.inboxes) < 1000
  RETURNING created_at
)
SELECT COALESCE((SELECT jsonb_build_object('createdAt', created_at) FROM created), '{"error":"full"}'::jsonb);`,
		M{"id": in.ID, "name": in.Name, "secret": in.Secret, "token": hash(token)}, &result)
	if err != nil {
		dbFail(w, err)
		return
	}
	if result.Error != "" {
		fail(w, 503, fmt.Sprintf("Se alcanzó el máximo de %d bandejas. Elimina una bandeja que ya no uses.", maxInboxes))
		return
	}
	in.CreatedAt = result.CreatedAt
	out := publicInbox(in)
	out["managementToken"] = token
	writeJSON(w, 201, out)
}

type storedEvent struct {
	ID           int64               `json:"id"`
	ReceivedAt   string              `json:"receivedAt"`
	Method       string              `json:"method"`
	Query        string              `json:"query"`
	Headers      map[string][]string `json:"headers"`
	BodyHex      string              `json:"bodyHex"`
	Status       string              `json:"signatureStatus"`
	Signature    string              `json:"signature"`
	ReplayCount  int                 `json:"replayCount"`
	LastReplayAt *string             `json:"lastReplayAt"`
	LastStatus   *int                `json:"lastReplayStatus"`
}

const eventColumns = `id, received_at AS "receivedAt", method, query, headers,
encode(body, 'hex') AS "bodyHex", signature_status AS "signatureStatus", signature,
replay_count AS "replayCount", last_replay_at AS "lastReplayAt", last_replay_status AS "lastReplayStatus"`

func getInbox(w http.ResponseWriter, r *http.Request) {
	in := authorized(w, r)
	if in == nil {
		return
	}
	events := []storedEvent{}
	err := query(`SELECT COALESCE(json_agg(x ORDER BY x.id DESC), '[]'::json) FROM (
SELECT `+eventColumns+` FROM webhooks.events
WHERE inbox_id = @P->>'id' AND received_at >= now() - interval '7 days'
ORDER BY id DESC LIMIT 50) x;`, M{"id": in.ID}, &events)
	if err != nil {
		dbFail(w, err)
		return
	}
	list := make([]M, 0, len(events))
	for _, e := range events {
		body, _ := hex.DecodeString(e.BodyHex)
		item := M{
			"id": e.ID, "receivedAt": e.ReceivedAt, "method": e.Method, "query": e.Query,
			"headers": e.Headers, "size": len(body), "signatureStatus": e.Status,
			"signature": e.Signature, "replayCount": e.ReplayCount,
			"lastReplayAt": e.LastReplayAt, "lastReplayStatus": e.LastStatus,
		}
		if utf8.Valid(body) {
			item["body"] = string(body)
			item["encoding"] = "utf8"
		} else {
			item["body"] = base64.StdEncoding.EncodeToString(body)
			item["encoding"] = "base64"
		}
		list = append(list, item)
	}
	writeJSON(w, 200, M{"inbox": publicInbox(in), "events": list})
}

func deleteInbox(w http.ResponseWriter, r *http.Request) {
	in := authorized(w, r)
	if in == nil {
		return
	}
	if err := query(`DELETE FROM webhooks.inboxes WHERE id = @P->>'id';`, M{"id": in.ID}, nil); err != nil {
		dbFail(w, err)
		return
	}
	writeJSON(w, 200, M{"deleted": in.ID})
}

func supported(method string) bool {
	switch method {
	case http.MethodPost, http.MethodPut, http.MethodPatch, http.MethodDelete:
		return true
	}
	return false
}

func clean(s string) string {
	return strings.ReplaceAll(strings.ToValidUTF8(s, "\uFFFD"), "\x00", "")
}

func truncate(s string, n int) string {
	if len(s) <= n {
		return s
	}
	s = s[:n]
	for !utf8.ValidString(s) && len(s) > 0 {
		s = s[:len(s)-1]
	}
	return s
}

func sensitive(name string) bool {
	n := strings.ToLower(name)
	if n == "authorization" || n == "proxy-authorization" || n == "cookie" || n == "set-cookie" {
		return true
	}
	for _, part := range []string{"token", "secret", "password", "api-key", "apikey"} {
		if strings.Contains(n, part) {
			return true
		}
	}
	return false
}

func capture(w http.ResponseWriter, r *http.Request) {
	if !supported(r.Method) {
		w.Header().Set("Allow", "POST, PUT, PATCH, DELETE")
		fail(w, 405, "Usa POST, PUT, PATCH o DELETE para enviar un webhook.")
		return
	}
	in := loadInbox(w, r.PathValue("id"))
	if in == nil {
		return
	}
	captureInto(w, r, in)
}

func captureInto(w http.ResponseWriter, r *http.Request, in *inbox) {
	body, ok := readBody(w, r, maxBody)
	if !ok {
		return
	}
	signatures := r.Header.Values("X-Webhook-Signature")
	status := verify(in.Secret, body, signatures)
	signature := ""
	if len(signatures) > 0 {
		signature = truncate(clean(signatures[0]), 200)
	}
	headers := map[string][]string{}
	size := 0
	for name, values := range r.Header {
		for _, value := range values {
			if sensitive(name) {
				value = "[oculto]"
			}
			value = truncate(clean(value), 1000)
			if size+len(name)+len(value) > 8000 {
				continue
			}
			size += len(name) + len(value)
			headers[name] = append(headers[name], value)
		}
	}
	var result struct {
		ID    int64  `json:"id"`
		Error string `json:"error"`
	}
	err := query(`SELECT webhooks.capture(@P);`, M{
		"inbox": in.ID, "method": r.Method, "query": truncate(clean(r.URL.RawQuery), 2000),
		"headers": headers, "body": base64.StdEncoding.EncodeToString(body),
		"status": status, "signature": signature,
	}, &result)
	if err != nil {
		dbFail(w, err)
		return
	}
	if result.Error == "missing" {
		fail(w, 404, "No se encontró la bandeja.")
		return
	}
	if status == "invalid" {
		writeJSON(w, 401, M{"error": "La firma HMAC no es válida. Se registró el intento.", "id": result.ID, "signatureStatus": status})
		return
	}
	writeJSON(w, 202, M{"id": result.ID, "signatureStatus": status})
}

func sendTest(w http.ResponseWriter, r *http.Request) {
	in := authorized(w, r)
	if in == nil {
		return
	}
	var p struct {
		Signature   string  `json:"signature"`
		Method      string  `json:"method"`
		Body        *string `json:"body"`
		ContentType string  `json:"contentType"`
	}
	if !decode(w, r, &p, 8*maxBody, false) {
		return
	}
	if p.Method == "" {
		p.Method = http.MethodPost
	}
	if !supported(p.Method) {
		fail(w, 422, "Método no permitido.")
		return
	}
	body := []byte(`{"event":"prueba"}`)
	if p.Body != nil {
		body = []byte(*p.Body)
	}
	if len(body) > maxBody {
		fail(w, 413, fmt.Sprintf("El cuerpo supera el límite de %d bytes.", maxBody))
		return
	}
	if p.ContentType == "" {
		p.ContentType = "application/json"
	}
	if len(p.ContentType) > 100 || strings.ContainsAny(p.ContentType, "\r\n") {
		fail(w, 422, "Tipo de contenido inválido.")
		return
	}
	req := httptest.NewRequest(p.Method, "/hooks/"+in.ID, bytes.NewReader(body))
	req.Header.Set("Content-Type", p.ContentType)
	req.Header.Set("User-Agent", "Amplify-Webhook-Lab")
	switch p.Signature {
	case "valid":
		req.Header.Set("X-Webhook-Signature", sign(in.Secret, body))
	case "invalid":
		req.Header.Set("X-Webhook-Signature", "sha256="+strings.Repeat("0", 64))
	case "unsigned":
	default:
		fail(w, 422, "Elige una firma válida, inválida o ausente.")
		return
	}
	rec := httptest.NewRecorder()
	captureInto(rec, req, in)
	if rec.Code >= 500 {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(rec.Code)
		_, _ = w.Write(rec.Body.Bytes())
		return
	}
	var response any
	_ = json.Unmarshal(rec.Body.Bytes(), &response)
	writeJSON(w, 200, M{"status": rec.Code, "response": response})
}

// internalReceiver solo se invoca dentro del proceso; no acepta destinos del usuario.
func internalReceiver(secret string) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, ok := readBody(w, r, maxBody)
		if !ok {
			return
		}
		status := verify(secret, body, r.Header.Values("X-Webhook-Signature"))
		if status != "signed" {
			writeJSON(w, 401, M{
				"receiver": "receptor interno", "verified": false, "signatureStatus": status,
				"message": "El receptor interno rechazó el evento porque no tiene una firma HMAC-SHA256 válida.",
			})
			return
		}
		writeJSON(w, 200, M{
			"receiver": "receptor interno", "verified": true, "signatureStatus": status,
			"method": r.Method, "size": len(body), "sha256": hash(string(body)),
			"message": "El receptor interno verificó la firma HMAC-SHA256 y aceptó el evento.",
		})
	})
}

func replay(w http.ResponseWriter, r *http.Request) {
	in := authorized(w, r)
	if in == nil {
		return
	}
	var p struct{}
	if !decode(w, r, &p, 4096, true) {
		return
	}
	id, err := strconv.ParseInt(r.PathValue("event"), 10, 64)
	if err != nil || id <= 0 {
		fail(w, 404, "No se encontró el evento.")
		return
	}
	var e *storedEvent
	err = query(`SELECT row_to_json(x) FROM (SELECT `+eventColumns+` FROM webhooks.events
WHERE inbox_id = @P->>'inbox' AND id = (@P->>'id')::bigint
AND received_at >= now() - interval '7 days') x;`, M{"inbox": in.ID, "id": id}, &e)
	if err != nil {
		dbFail(w, err)
		return
	}
	if e == nil {
		fail(w, 404, "No se encontró el evento o ya expiró.")
		return
	}
	body, err := hex.DecodeString(e.BodyHex)
	if err != nil {
		fail(w, 500, "No se pudo leer el evento.")
		return
	}
	req := httptest.NewRequest(e.Method, "/internal/receiver", bytes.NewReader(body))
	if e.Status != "unsigned" {
		req.Header.Set("X-Webhook-Signature", e.Signature)
	}
	if ct := e.Headers["Content-Type"]; len(ct) > 0 {
		req.Header.Set("Content-Type", ct[0])
	}
	rec := httptest.NewRecorder()
	internalReceiver(in.Secret).ServeHTTP(rec, req)
	if err := query(`UPDATE webhooks.events SET replay_count = replay_count + 1,
last_replay_at = now(), last_replay_status = (@P->>'status')::int
WHERE inbox_id = @P->>'inbox' AND id = (@P->>'id')::bigint;`,
		M{"inbox": in.ID, "id": id, "status": rec.Code}, nil); err != nil {
		dbFail(w, err)
		return
	}
	var response any
	_ = json.Unmarshal(rec.Body.Bytes(), &response)
	writeJSON(w, 200, M{"status": rec.Code, "response": response})
}

func routes() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /health", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, 200, M{"status": "ok", "service": "webhook-relay"})
	})
	mux.HandleFunc("POST /v1/inboxes", createInbox)
	mux.HandleFunc("GET /v1/inboxes/{id}", getInbox)
	mux.HandleFunc("DELETE /v1/inboxes/{id}", deleteInbox)
	mux.HandleFunc("POST /v1/inboxes/{id}/test", sendTest)
	mux.HandleFunc("POST /v1/inboxes/{id}/events/{event}/replay", replay)
	mux.HandleFunc("/hooks/{id}", capture)
	newSimulator().register(mux)

	guard := newAbuseGuard()
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet && r.Method != http.MethodHead && r.Method != http.MethodOptions {
			if site := r.Header.Get("Sec-Fetch-Site"); site != "" && site != "same-origin" && site != "none" {
				fail(w, 403, "origen no permitido")
				return
			}
		}
		if r.URL.Path != "/health" && !guard.allow(r) {
			w.Header().Set("Retry-After", "60")
			fail(w, 429, "Demasiadas solicitudes. Espera un minuto antes de volver a intentarlo.")
			return
		}
		mux.ServeHTTP(w, r)
	})
}

func main() {
	if len(os.Args) > 1 {
		if len(os.Args) == 2 && os.Args[1] == "ping" {
			os.Exit(ping())
		}
		fmt.Fprintln(os.Stderr, "Uso: webhook-relay [ping]")
		os.Exit(2)
	}
	addr := env("WEBHOOK_RELAY_ADDR", "127.0.0.1:4322")
	server := &http.Server{
		Addr: addr, Handler: routes(),
		ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout:       15 * time.Second,
		WriteTimeout:      60 * time.Second,
		IdleTimeout:       60 * time.Second,
		MaxHeaderBytes:    32 << 10,
	}
	log.Printf("webhook-relay escuchando en %s", addr)
	log.Fatal(server.ListenAndServe())
}
