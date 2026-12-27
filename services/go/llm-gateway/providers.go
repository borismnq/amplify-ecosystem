package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/url"
	"os"
	"strconv"
	"strings"
	"time"
)

type generation struct {
	text      string
	model     string
	tokensIn  int
	tokensOut int
	local     bool
}

var providerClient = &http.Client{Timeout: 25 * time.Second}

func isPersonal(app string) bool {
	if len(app) != 3 || app[0] != 'A' {
		return false
	}
	n, err := strconv.Atoi(app[1:])
	return err == nil && n >= 16 && n <= 25
}

func providers() []string {
	var out []string
	if os.Getenv("GEMINI_API_KEY") != "" {
		out = append(out, "gemini")
	}
	if os.Getenv("GROQ_API_KEY") != "" {
		out = append(out, "groq")
	}
	return out
}

func postProvider(endpoint string, headers map[string]string, body any, out any) error {
	data, err := json.Marshal(body)
	if err != nil {
		return err
	}
	req, err := http.NewRequest(http.MethodPost, endpoint, bytes.NewReader(data))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	for k, v := range headers {
		req.Header.Set(k, v)
	}
	res, err := providerClient.Do(req)
	if err != nil {
		return errors.New("no se pudo conectar con el proveedor")
	}
	defer res.Body.Close()
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		return fmt.Errorf("el proveedor respondió %d", res.StatusCode)
	}
	return json.NewDecoder(io.LimitReader(res.Body, 2<<20)).Decode(out)
}

func callGemini(r completeRequest) (generation, error) {
	model := env("GEMINI_MODEL", "gemini-3.5-flash-lite")
	body := map[string]any{
		"contents":         []any{map[string]any{"role": "user", "parts": []any{map[string]string{"text": r.Prompt}}}},
		"generationConfig": map[string]any{"maxOutputTokens": 2048},
	}
	if r.System != "" {
		body["systemInstruction"] = map[string]any{"parts": []any{map[string]string{"text": r.System}}}
	}
	var out struct {
		Candidates []struct {
			Content struct {
				Parts []struct {
					Text    string `json:"text"`
					Thought bool   `json:"thought"`
				} `json:"parts"`
			} `json:"content"`
		} `json:"candidates"`
		Usage struct {
			In  int `json:"promptTokenCount"`
			Out int `json:"candidatesTokenCount"`
		} `json:"usageMetadata"`
	}
	base := env("GEMINI_BASE_URL", "https://generativelanguage.googleapis.com")
	err := postProvider(base+"/v1beta/models/"+url.PathEscape(model)+":generateContent",
		map[string]string{"x-goog-api-key": os.Getenv("GEMINI_API_KEY")}, body, &out)
	if err != nil {
		return generation{}, err
	}
	var text strings.Builder
	if len(out.Candidates) > 0 {
		for _, p := range out.Candidates[0].Content.Parts {
			if !p.Thought {
				text.WriteString(p.Text)
			}
		}
	}
	if strings.TrimSpace(text.String()) == "" {
		return generation{}, errors.New("respuesta vacía")
	}
	return generation{text: text.String(), model: "gemini/" + model, tokensIn: out.Usage.In, tokensOut: out.Usage.Out}, nil
}

func callGroq(r completeRequest) (generation, error) {
	model := env("GROQ_MODEL", "openai/gpt-oss-20b")
	messages := []map[string]string{}
	if r.System != "" {
		messages = append(messages, map[string]string{"role": "system", "content": r.System})
	}
	messages = append(messages, map[string]string{"role": "user", "content": r.Prompt})
	var out struct {
		Choices []struct {
			Message struct {
				Content string `json:"content"`
			} `json:"message"`
		} `json:"choices"`
		Usage struct {
			In  int `json:"prompt_tokens"`
			Out int `json:"completion_tokens"`
		} `json:"usage"`
	}
	base := env("GROQ_BASE_URL", "https://api.groq.com")
	err := postProvider(base+"/openai/v1/chat/completions",
		map[string]string{"Authorization": "Bearer " + os.Getenv("GROQ_API_KEY")},
		map[string]any{"model": model, "messages": messages, "max_tokens": 2048}, &out)
	if err != nil {
		return generation{}, err
	}
	if len(out.Choices) == 0 || strings.TrimSpace(out.Choices[0].Message.Content) == "" {
		return generation{}, errors.New("respuesta vacía")
	}
	return generation{text: out.Choices[0].Message.Content, model: "groq/" + model, tokensIn: out.Usage.In, tokensOut: out.Usage.Out}, nil
}

func generate(r completeRequest) generation {
	list := providers()
	if isPersonal(r.App) && os.Getenv("ALLOW_PERSONAL_LLM") != "1" {
		list = nil
	}
	for _, p := range list {
		var g generation
		var err error
		if p == "gemini" {
			g, err = callGemini(r)
		} else {
			g, err = callGroq(r)
		}
		if err == nil {
			return g
		}
		log.Printf("proveedor %s falló: %v", p, err)
	}
	text := r.Fallback
	if strings.TrimSpace(text) == "" {
		text = localAnswer(r.Prompt)
	}
	return generation{text: text, model: "local", tokensIn: tokenCount(r.Prompt), tokensOut: tokenCount(text), local: true}
}
