package main

import (
	"bytes"
	_ "embed"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"strings"
	"time"
)

//go:embed catalog.json
var catalogJSON []byte

type property struct {
	Type        string   `json:"type"`
	Description string   `json:"description"`
	Enum        []string `json:"enum,omitempty"`
	MaxLength   int      `json:"maxLength,omitempty"`
}

type tool struct {
	Name        string                            `json:"name"`
	Description string                            `json:"description"`
	InputSchema schema                            `json:"inputSchema"`
	Annotations map[string]bool                   `json:"annotations"`
	run         func(map[string]any) (any, error) `json:"-"`
}

type schema struct {
	Type                 string              `json:"type"`
	Properties           map[string]property `json:"properties"`
	Required             []string            `json:"required"`
	AdditionalProperties bool                `json:"additionalProperties"`
}

func env(key, fallback string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return fallback
}

var httpClient = &http.Client{
	Timeout: 60 * time.Second,
	CheckRedirect: func(_ *http.Request, _ []*http.Request) error {
		return http.ErrUseLastResponse
	},
}

func service(name, method, path string, body any) (any, error) {
	bases := map[string]string{
		"llm":    env("LLM_GATEWAY_URL", "http://127.0.0.1:4317"),
		"rag":    env("RAG_URL", "http://127.0.0.1:4318"),
		"agents": env("AGENTS_URL", "http://127.0.0.1:4319"),
		"evals":  env("EVALS_URL", "http://127.0.0.1:4320"),
		"events": env("EVENTS_SCRAPER_URL", "http://127.0.0.1:4323"),
	}
	var reader io.Reader
	if body != nil {
		data, err := json.Marshal(body)
		if err != nil {
			return nil, err
		}
		reader = bytes.NewReader(data)
	}
	req, err := http.NewRequest(method, strings.TrimRight(bases[name], "/")+path, reader)
	if err != nil {
		return nil, err
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	res, err := httpClient.Do(req)
	if err != nil {
		return nil, fmt.Errorf("el servicio %s no está disponible", name)
	}
	defer res.Body.Close()
	data, err := io.ReadAll(io.LimitReader(res.Body, 2<<20))
	if err != nil {
		return nil, err
	}
	var out any
	if err := json.Unmarshal(data, &out); err != nil {
		return nil, fmt.Errorf("respuesta inválida del servicio %s", name)
	}
	if res.StatusCode >= 300 {
		if m, ok := out.(map[string]any); ok {
			for _, k := range []string{"error", "detail"} {
				if s, ok := m[k].(string); ok {
					return nil, errors.New(s)
				}
			}
		}
		return nil, fmt.Errorf("el servicio %s respondió %d", name, res.StatusCode)
	}
	return out, nil
}

func searchDocuments(corpus, query string) (any, error) {
	data, err := service("rag", "POST", "/v1/search", map[string]any{"corpus": corpus, "query": query})
	if err != nil {
		return nil, err
	}
	m, ok := data.(map[string]any)
	if !ok {
		return nil, errors.New("respuesta inválida del servicio rag")
	}
	results, _ := m["results"].([]any)
	relevant := []any{}
	for _, r := range results {
		item, _ := r.(map[string]any)
		if score, _ := item["score"].(float64); score > 0.05 {
			relevant = append(relevant, r)
		}
	}
	m["results"] = relevant
	return m, nil
}

func str(args map[string]any, key string) string {
	s, _ := args[key].(string)
	return s
}

func makeTool(name, description string, write bool, props map[string]property, required []string, run func(map[string]any) (any, error)) tool {
	if props == nil {
		props = map[string]property{}
	}
	if required == nil {
		required = []string{}
	}
	return tool{
		Name:        name,
		Description: description,
		InputSchema: schema{Type: "object", Properties: props, Required: required},
		Annotations: map[string]bool{"readOnlyHint": !write, "destructiveHint": false},
		run:         run,
	}
}

func textProp(description string, max int) property {
	return property{Type: "string", Description: description, MaxLength: max}
}

var publicTools = []tool{
	makeTool("list_apps", "Lista las apps del ecosistema y su fase de construcción.", false,
		map[string]property{"visibility": {Type: "string", Description: "Filtra por tipo de app", Enum: []string{"Pública", "Personal"}}}, nil,
		func(a map[string]any) (any, error) {
			var apps []map[string]any
			if err := json.Unmarshal(catalogJSON, &apps); err != nil {
				return nil, err
			}
			filter := str(a, "visibility")
			out := []map[string]any{}
			for _, app := range apps {
				if filter == "" || app["visibility"] == filter {
					out = append(out, app)
				}
			}
			return map[string]any{"apps": out}, nil
		}),
	makeTool("search_public_documents", "Busca fragmentos en los documentos públicos de RAG Studio.", false,
		map[string]property{"query": textProp("Pregunta o palabras clave", 500)}, []string{"query"},
		func(a map[string]any) (any, error) {
			return searchDocuments("public", str(a, "query"))
		}),
	makeTool("list_public_documents", "Lista los documentos públicos indexados.", false, nil, nil,
		func(_ map[string]any) (any, error) {
			return service("rag", "GET", "/v1/documents?corpus=public", nil)
		}),
	makeTool("review_architecture", "Revisa una arquitectura y devuelve riesgos y pruebas sugeridas.", true,
		map[string]property{
			"title":   textProp("Título de la revisión", 200),
			"content": textProp("Descripción de la arquitectura o diagrama Mermaid", 12000),
		}, []string{"title", "content"},
		func(a map[string]any) (any, error) {
			return service("agents", "POST", "/v1/reviews", map[string]any{"kind": "architecture", "title": str(a, "title"), "content": str(a, "content")})
		}),
	makeTool("list_recent_runs", "Lista los debates o revisiones recientes.", false,
		map[string]property{"app": {Type: "string", Description: "A06 debates, A08 revisiones", Enum: []string{"A06", "A08"}}}, []string{"app"},
		func(a map[string]any) (any, error) {
			return service("agents", "GET", "/v1/runs?app_id="+url.QueryEscape(str(a, "app")), nil)
		}),
	makeTool("get_usage_summary", "Devuelve el uso del gateway por app durante los últimos 30 días.", false, nil, nil,
		func(_ map[string]any) (any, error) {
			return service("evals", "GET", "/v1/trace-summary", nil)
		}),
	makeTool("list_tech_events", "Lista los eventos tecnológicos recopilados en Perú.", false,
		map[string]property{"city": textProp("Filtra por ciudad, por ejemplo Lima, Chiclayo u Online", 100)}, nil,
		func(a map[string]any) (any, error) {
			data, err := service("events", "GET", "/v1/events", nil)
			if err != nil {
				return nil, err
			}
			m, _ := data.(map[string]any)
			events, _ := m["events"].([]any)
			out := []any{}
			filter := strings.ToLower(strings.TrimSpace(str(a, "city")))
			for _, e := range events {
				event, _ := e.(map[string]any)
				city, _ := event["city"].(string)
				if filter != "" && strings.ToLower(city) != filter {
					continue
				}
				out = append(out, map[string]any{
					"title": event["title"], "start": event["start"], "city": event["city"],
					"mode": event["mode"], "topic": event["topic"], "url": event["url"],
				})
			}
			return map[string]any{"events": out}, nil
		}),
}

var privateTools = []tool{
	makeTool("list_product_specs", "Lista los proyectos personales de Product-to-Dev Spec Hub.", false, nil, nil,
		func(_ map[string]any) (any, error) {
			return service("agents", "GET", "/v1/product-specs", nil)
		}),
	makeTool("list_reading_queue", "Lista los artículos de la cola de lectura personal.", false,
		map[string]property{"status": {Type: "string", Description: "Filtra por estado", Enum: []string{"all", "active", "unread", "read", "archived"}}}, nil,
		func(a map[string]any) (any, error) {
			status := str(a, "status")
			if status == "" {
				status = "active"
			}
			return service("rag", "GET", "/v1/reading/articles?status="+url.QueryEscape(status), nil)
		}),
	makeTool("search_personal_notes", "Busca en las notas personales de Second Brain.", false,
		map[string]property{"query": textProp("Pregunta o palabras clave", 500)}, []string{"query"},
		func(a map[string]any) (any, error) {
			return searchDocuments("personal", str(a, "query"))
		}),
	makeTool("list_personal_notes", "Lista las notas personales de Second Brain.", false, nil, nil,
		func(_ map[string]any) (any, error) {
			return service("rag", "GET", "/v1/documents?corpus=personal", nil)
		}),
	makeTool("list_jobs", "Lista las vacantes personales con su estado y afinidad con el CV.", false,
		map[string]property{"status": {Type: "string", Description: "Filtra por estado", Enum: []string{"guardada", "postulada", "entrevista", "oferta", "descartada"}}}, nil,
		func(a map[string]any) (any, error) {
			data, err := service("agents", "GET", "/v1/career/jobs", nil)
			if err != nil {
				return nil, err
			}
			m, _ := data.(map[string]any)
			jobs, _ := m["jobs"].([]any)
			out := []any{}
			for _, j := range jobs {
				job, _ := j.(map[string]any)
				if s := str(a, "status"); s != "" && job["status"] != s {
					continue
				}
				out = append(out, map[string]any{
					"id": job["id"], "title": job["title"], "company": job["company"],
					"status": job["status"], "url": job["url"], "fit": job["fit"],
				})
			}
			return map[string]any{"jobs": out}, nil
		}),
	makeTool("create_job", "Agrega una vacante al pipeline personal.", true,
		map[string]property{
			"title":       textProp("Nombre del puesto", 200),
			"company":     textProp("Empresa", 200),
			"description": textProp("Descripción y requisitos", 12000),
			"url":         textProp("Enlace http o https", 1000),
		}, []string{"title", "company", "description"},
		func(a map[string]any) (any, error) {
			return service("agents", "POST", "/v1/career/jobs", map[string]any{
				"title": str(a, "title"), "company": str(a, "company"),
				"description": str(a, "description"), "url": str(a, "url"),
			})
		}),
}

func validateArgs(t tool, args map[string]any) error {
	for _, k := range t.InputSchema.Required {
		v, ok := args[k]
		if !ok || v == nil {
			return fmt.Errorf("falta el argumento %s", k)
		}
		if s, ok := v.(string); ok && strings.TrimSpace(s) == "" {
			return fmt.Errorf("el argumento %s está vacío", k)
		}
	}
	for k, v := range args {
		p, ok := t.InputSchema.Properties[k]
		if !ok {
			return fmt.Errorf("argumento desconocido: %s", k)
		}
		s, ok := v.(string)
		if p.Type == "string" && !ok {
			return fmt.Errorf("el argumento %s debe ser texto", k)
		}
		if p.MaxLength > 0 && len([]rune(s)) > p.MaxLength {
			return fmt.Errorf("el argumento %s supera %d caracteres", k, p.MaxLength)
		}
		if len(p.Enum) > 0 {
			found := false
			for _, e := range p.Enum {
				if s == e {
					found = true
				}
			}
			if !found {
				return fmt.Errorf("valor no permitido para %s", k)
			}
		}
	}
	return nil
}
