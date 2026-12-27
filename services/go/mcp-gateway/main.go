package main

import (
	"bufio"
	"bytes"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/url"
	"os"
	"strings"
	"time"
)

const protocolVersion = "2025-03-26"

type rpcRequest struct {
	JSONRPC string          `json:"jsonrpc"`
	ID      json.RawMessage `json:"id,omitempty"`
	Method  string          `json:"method"`
	Params  json.RawMessage `json:"params,omitempty"`
}

type rpcError struct {
	Code    int    `json:"code"`
	Message string `json:"message"`
}

type rpcResponse struct {
	JSONRPC string          `json:"jsonrpc"`
	ID      json.RawMessage `json:"id"`
	Result  any             `json:"result,omitempty"`
	Error   *rpcError       `json:"error,omitempty"`
}

type external struct {
	ID          string `json:"id"`
	Name        string `json:"name"`
	Description string `json:"description"`
	URL         string `json:"url"`
	TokenEnv    string `json:"tokenEnv,omitempty"`
}

type serverInfo struct {
	ID          string `json:"id"`
	Name        string `json:"name"`
	Description string `json:"description"`
	Kind        string `json:"kind"`
	Private     bool   `json:"private"`
	Endpoint    string `json:"endpoint,omitempty"`
}

var externals []external

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func sameSite(r *http.Request) bool {
	site := r.Header.Get("Sec-Fetch-Site")
	return site == "" || site == "same-origin" || site == "none"
}

func privateAllowed(r *http.Request) bool {
	token := os.Getenv("MCP_OWNER_TOKEN")
	if token != "" {
		got := strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer ")
		return subtle.ConstantTimeCompare([]byte(got), []byte(token)) == 1
	}
	return os.Getenv("MCP_ALLOW_LOCAL_PRIVATE") == "1"
}

func toolsFor(private bool) []tool {
	if private {
		return append(append([]tool{}, publicTools...), privateTools...)
	}
	return publicTools
}

func handleRPC(req rpcRequest, private bool) *rpcResponse {
	if req.JSONRPC != "2.0" || req.Method == "" {
		return &rpcResponse{JSONRPC: "2.0", ID: json.RawMessage("null"), Error: &rpcError{-32600, "solicitud JSON-RPC inválida"}}
	}
	if len(req.ID) == 0 {
		return nil // notificación
	}
	ok := func(result any) *rpcResponse { return &rpcResponse{JSONRPC: "2.0", ID: req.ID, Result: result} }
	fail := func(code int, msg string) *rpcResponse {
		return &rpcResponse{JSONRPC: "2.0", ID: req.ID, Error: &rpcError{code, msg}}
	}
	switch req.Method {
	case "initialize":
		var p struct {
			ProtocolVersion string `json:"protocolVersion"`
		}
		_ = json.Unmarshal(req.Params, &p)
		version := protocolVersion
		switch p.ProtocolVersion {
		case "2024-11-05", "2025-03-26", "2025-06-18":
			version = p.ProtocolVersion
		}
		name := "amplify-ecosystem"
		if private {
			name = "amplify-ecosystem-private"
		}
		return ok(map[string]any{
			"protocolVersion": version,
			"capabilities":    map[string]any{"tools": map[string]any{"listChanged": false}},
			"serverInfo":      map[string]any{"name": name, "version": "0.2.0"},
		})
	case "ping":
		return ok(map[string]any{})
	case "tools/list":
		return ok(map[string]any{"tools": toolsFor(private)})
	case "tools/call":
		var p struct {
			Name      string         `json:"name"`
			Arguments map[string]any `json:"arguments"`
		}
		if err := json.Unmarshal(req.Params, &p); err != nil {
			return fail(-32602, "parámetros inválidos")
		}
		if p.Arguments == nil {
			p.Arguments = map[string]any{}
		}
		for _, t := range toolsFor(private) {
			if t.Name != p.Name {
				continue
			}
			if err := validateArgs(t, p.Arguments); err != nil {
				return ok(toolResult(err.Error(), true))
			}
			out, err := t.run(p.Arguments)
			if err != nil {
				return ok(toolResult(err.Error(), true))
			}
			var buf bytes.Buffer
			enc := json.NewEncoder(&buf)
			enc.SetEscapeHTML(false)
			enc.SetIndent("", "  ")
			_ = enc.Encode(out)
			data := bytes.TrimSpace(buf.Bytes())
			return ok(toolResult(string(data), false))
		}
		return fail(-32602, "herramienta desconocida: "+p.Name)
	default:
		return fail(-32601, "método no soportado: "+req.Method)
	}
}

func toolResult(text string, isError bool) map[string]any {
	return map[string]any{
		"content": []any{map[string]any{"type": "text", "text": text}},
		"isError": isError,
	}
}

func mcpHandler(private bool) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			w.Header().Set("Allow", "POST")
			writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "usa POST"})
			return
		}
		if !sameSite(r) {
			writeJSON(w, http.StatusForbidden, map[string]string{"error": "origen no permitido"})
			return
		}
		if private && !privateAllowed(r) {
			writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "se requiere acceso del propietario"})
			return
		}
		var req rpcRequest
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 128<<10)).Decode(&req); err != nil {
			writeJSON(w, http.StatusBadRequest, rpcResponse{JSONRPC: "2.0", ID: json.RawMessage("null"), Error: &rpcError{-32700, "JSON inválido"}})
			return
		}
		res := handleRPC(req, private)
		if res == nil {
			w.WriteHeader(http.StatusAccepted)
			return
		}
		writeJSON(w, http.StatusOK, res)
	}
}

// Cliente para servidores MCP externos configurados por el propietario.
type remote struct {
	cfg     external
	session string
	next    int
}

func (c *remote) send(method string, params any, notification bool) (json.RawMessage, error) {
	msg := map[string]any{"jsonrpc": "2.0", "method": method}
	if params != nil {
		msg["params"] = params
	}
	if !notification {
		c.next++
		msg["id"] = c.next
	}
	data, _ := json.Marshal(msg)
	req, err := http.NewRequest(http.MethodPost, c.cfg.URL, bytes.NewReader(data))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json, text/event-stream")
	req.Header.Set("MCP-Protocol-Version", protocolVersion)
	if c.session != "" {
		req.Header.Set("Mcp-Session-Id", c.session)
	}
	if c.cfg.TokenEnv != "" {
		if token := os.Getenv(c.cfg.TokenEnv); token != "" {
			req.Header.Set("Authorization", "Bearer "+token)
		}
	}
	res, err := httpClient.Do(req)
	if err != nil {
		return nil, errors.New("no se pudo conectar con el servidor MCP")
	}
	defer res.Body.Close()
	if s := res.Header.Get("Mcp-Session-Id"); s != "" {
		c.session = s
	}
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		return nil, fmt.Errorf("el servidor MCP respondió %d", res.StatusCode)
	}
	if notification {
		return nil, nil
	}
	type response struct {
		ID     json.RawMessage `json:"id"`
		Result json.RawMessage `json:"result"`
		Error  *rpcError       `json:"error"`
	}
	var out response
	limited := io.LimitReader(res.Body, 2<<20)
	if strings.Contains(res.Header.Get("Content-Type"), "text/event-stream") {
		scanner := bufio.NewScanner(limited)
		scanner.Buffer(make([]byte, 64<<10), 2<<20)
		found := false
		var event []string
		flush := func() bool {
			if len(event) == 0 {
				return false
			}
			payload := strings.Join(event, "\n")
			event = nil
			var candidate response
			if json.Unmarshal([]byte(payload), &candidate) == nil && string(candidate.ID) == fmt.Sprint(c.next) {
				out = candidate
				return true
			}
			return false
		}
		for scanner.Scan() {
			line := scanner.Text()
			if line == "" {
				if flush() {
					found = true
					break
				}
			} else if strings.HasPrefix(line, "data:") {
				event = append(event, strings.TrimSpace(strings.TrimPrefix(line, "data:")))
			}
		}
		if !found && flush() {
			found = true
		}
		if !found {
			return nil, errors.New("el servidor MCP no devolvió una respuesta")
		}
	} else if err := json.NewDecoder(limited).Decode(&out); err != nil {
		return nil, errors.New("respuesta inválida del servidor MCP")
	}
	if out.Error != nil {
		return nil, errors.New(out.Error.Message)
	}
	return out.Result, nil
}

func (c *remote) call(method string, params any) (json.RawMessage, error) {
	_, err := c.send("initialize", map[string]any{
		"protocolVersion": protocolVersion,
		"capabilities":    map[string]any{},
		"clientInfo":      map[string]any{"name": "amplify-ecosystem-gateway", "version": "0.2.0"},
	}, false)
	if err != nil {
		return nil, err
	}
	if _, err := c.send("notifications/initialized", nil, true); err != nil {
		return nil, err
	}
	return c.send(method, params, false)
}

func directory(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeJSON(w, 405, map[string]string{"error": "usa GET"})
		return
	}
	list := []serverInfo{
		{ID: "ecosystem", Name: "Ecosistema público", Description: "Catálogo, documentos públicos, revisiones y uso del gateway.", Kind: "integrado", Endpoint: "/api/mcp/mcp"},
		{ID: "ecosystem-private", Name: "Ecosistema personal", Description: "Notas de Second Brain y vacantes, además de las herramientas públicas.", Kind: "integrado", Private: true, Endpoint: "/api/mcp/mcp/private"},
	}
	for _, e := range externals {
		list = append(list, serverInfo{ID: e.ID, Name: e.Name, Description: e.Description, Kind: "externo", Private: e.TokenEnv != ""})
	}
	writeJSON(w, 200, map[string]any{
		"servers":          list,
		"privateAccess":    privateAllowed(r),
		"privateTokenMode": os.Getenv("MCP_OWNER_TOKEN") != "",
	})
}

// La consola usa el mismo protocolo MCP que los clientes externos.
func invoke(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeJSON(w, 405, map[string]string{"error": "usa POST"})
		return
	}
	if !sameSite(r) {
		writeJSON(w, 403, map[string]string{"error": "origen no permitido"})
		return
	}
	var p struct {
		Server    string         `json:"server"`
		Method    string         `json:"method"`
		Name      string         `json:"name"`
		Arguments map[string]any `json:"arguments"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 128<<10)).Decode(&p); err != nil {
		writeJSON(w, 400, map[string]string{"error": "JSON inválido"})
		return
	}
	if p.Method != "tools/list" && p.Method != "tools/call" {
		writeJSON(w, 400, map[string]string{"error": "método no permitido"})
		return
	}
	if p.Arguments == nil {
		p.Arguments = map[string]any{}
	}
	var params any = map[string]any{}
	if p.Method == "tools/call" {
		if p.Name == "" {
			writeJSON(w, 400, map[string]string{"error": "falta el nombre de la herramienta"})
			return
		}
		params = map[string]any{"name": p.Name, "arguments": p.Arguments}
	}
	start := time.Now()
	var result any
	switch p.Server {
	case "ecosystem", "ecosystem-private":
		private := p.Server == "ecosystem-private"
		if private && !privateAllowed(r) {
			writeJSON(w, 401, map[string]string{"error": "se requiere acceso del propietario"})
			return
		}
		raw, _ := json.Marshal(params)
		res := handleRPC(rpcRequest{JSONRPC: "2.0", ID: json.RawMessage("1"), Method: p.Method, Params: raw}, private)
		if res.Error != nil {
			writeJSON(w, 400, map[string]string{"error": res.Error.Message})
			return
		}
		result = res.Result
	default:
		found := false
		for _, e := range externals {
			if e.ID == p.Server {
				found = true
				if e.TokenEnv != "" && !privateAllowed(r) {
					writeJSON(w, 401, map[string]string{"error": "se requiere acceso del propietario"})
					return
				}
				c := &remote{cfg: e}
				out, err := c.call(p.Method, params)
				if err != nil {
					writeJSON(w, 502, map[string]string{"error": err.Error()})
					return
				}
				result = out
				break
			}
		}
		if !found {
			writeJSON(w, 404, map[string]string{"error": "servidor MCP no configurado"})
			return
		}
	}
	writeJSON(w, 200, map[string]any{"result": result, "latencyMs": time.Since(start).Milliseconds()})
}

func loadExternals() error {
	raw := strings.TrimSpace(os.Getenv("MCP_SERVERS"))
	if raw == "" {
		return nil
	}
	if err := json.Unmarshal([]byte(raw), &externals); err != nil {
		return fmt.Errorf("MCP_SERVERS inválido: %w", err)
	}
	seen := map[string]bool{"ecosystem": true, "ecosystem-private": true}
	for _, e := range externals {
		u, err := url.Parse(e.URL)
		if err != nil || (u.Scheme != "https" && u.Scheme != "http") || u.Host == "" {
			return fmt.Errorf("URL inválida para el servidor MCP %q", e.ID)
		}
		if e.ID == "" || seen[e.ID] {
			return fmt.Errorf("id de servidor MCP vacío o duplicado: %q", e.ID)
		}
		seen[e.ID] = true
	}
	return nil
}

func routes() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("/health", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, 200, map[string]string{"status": "ok", "service": "mcp-gateway"})
	})
	mux.HandleFunc("/mcp", mcpHandler(false))
	mux.HandleFunc("/mcp/private", mcpHandler(true))
	mux.HandleFunc("/v1/servers", directory)
	mux.HandleFunc("/v1/invoke", invoke)
	return mux
}

func main() {
	if err := loadExternals(); err != nil {
		log.Fatal(err)
	}
	addr := env("MCP_GATEWAY_ADDR", "127.0.0.1:4321")
	log.Printf("mcp-gateway escuchando en %s", addr)
	log.Fatal(http.ListenAndServe(addr, routes()))
}
