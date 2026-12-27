"""Utilidades compartidas por los servicios Python de la fase 2."""

from __future__ import annotations

import json
import os
import re
import unicodedata
from typing import Any

import psycopg
from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import JSONResponse
from psycopg.rows import dict_row
from psycopg.types.json import Jsonb
from urllib import error, request


def connect(db: str = "db1"):
    return psycopg.connect(
        host=os.getenv("PGHOST", "127.0.0.1"),
        user=os.getenv("PGUSER", "postgres"),
        password=os.getenv("PGPASSWORD", "postgres"),
        dbname=db,
        row_factory=dict_row,
        connect_timeout=5,
    )


def query(db: str, sql: str, params: tuple = ()) -> list[dict]:
    with connect(db) as conn:
        cur = conn.execute(sql, params)
        if cur.description is None:
            return []
        return list(cur.fetchall())


def one(db: str, sql: str, params: tuple = ()) -> dict | None:
    rows = query(db, sql, params)
    return rows[0] if rows else None


def jsonb(value: Any) -> Jsonb:
    return Jsonb(value)


def make_app(name: str) -> FastAPI:
    app = FastAPI(title=name)

    @app.middleware("http")
    async def guard(req: Request, call_next):
        if req.method not in ("GET", "HEAD", "OPTIONS"):
            site = req.headers.get("sec-fetch-site")
            if site and site not in ("same-origin", "none"):
                return JSONResponse({"error": "origen no permitido"}, status_code=403)
            length = req.headers.get("content-length")
            if length and length.isdigit() and int(length) > 256_000:
                return JSONResponse({"error": "la solicitud es demasiado grande"}, status_code=413)
        return await call_next(req)

    @app.exception_handler(psycopg.Error)
    async def db_error(_req: Request, _exc: psycopg.Error):
        return JSONResponse({"error": "No se pudo acceder a la base de datos."}, status_code=503)

    @app.get("/health")
    def health():
        return {"status": "ok", "service": name}

    return app


def http_json(base: str, path: str, body: Any | None = None, timeout: int = 60) -> Any:
    data = None if body is None else json.dumps(body).encode()
    req = request.Request(
        base.rstrip("/") + path,
        data=data,
        headers={"Content-Type": "application/json"},
        method="GET" if body is None else "POST",
    )
    try:
        with request.urlopen(req, timeout=timeout) as res:
            return json.loads(res.read())
    except error.HTTPError as exc:
        message = f"El servicio respondió con error {exc.code}."
        try:
            detail = json.loads(exc.read())
            message = detail.get("error") or detail.get("detail") or message
        except Exception:  # noqa: BLE001
            pass
        if not isinstance(message, str):
            message = f"El servicio respondió con error {exc.code}."
        raise HTTPException(status_code=429 if exc.code == 429 else 502, detail=message) from None
    except (error.URLError, TimeoutError, OSError):
        raise HTTPException(status_code=503, detail="Un servicio necesario no está disponible.") from None


def llm(app: str, prompt: str, system: str, fallback: str, no_cache: bool = False) -> dict:
    return http_json(
        os.getenv("LLM_GATEWAY_URL", "http://127.0.0.1:4317"),
        "/v1/complete",
        {
            "app": app,
            "prompt": clip(prompt, 16000),
            "system": clip(system, 4000),
            "fallback": clip(fallback, 32000),
            "noCache": no_cache,
        },
    )


def clip(text: str, limit: int) -> str:
    return text if len(text) <= limit else text[: limit - 1] + "…"


def norm(text: str) -> str:
    return "".join(
        c for c in unicodedata.normalize("NFD", text.lower()) if unicodedata.category(c) != "Mn"
    )


STOP = set(
    """a al algo ante como con contra cual cuando de del desde donde el ella ellas ellos en entre era es esa ese eso esta
    este esto estos estas fue ha han hay la las le les lo los mas me mi muy no o para pero por que se sea ser si sin sobre
    son su sus tambien te tiene un una uno unos unas y ya the and or of to in on for with is are be as at by an it this that
    from we you your our will can should use using not into""".split()
)


def terms(text: str) -> list[str]:
    return [t for t in re.findall(r"[a-z0-9][a-z0-9+#.\-]*[a-z0-9+#]|[a-z0-9]", norm(text)) if t not in STOP and len(t) > 1]


SKILLS: dict[str, list[str]] = {
    "Python": ["python", "fastapi", "django", "flask"],
    "Go": ["go", "golang"],
    "TypeScript": ["typescript"],
    "JavaScript": ["javascript"],
    "React": ["react", "react.js"],
    "Next.js": ["next.js", "nextjs"],
    "Node.js": ["node.js", "nodejs"],
    "Java": ["java"],
    "Rust": ["rust"],
    "SQL": ["sql"],
    "PostgreSQL": ["postgresql", "postgres", "pgvector"],
    "AWS": ["aws", "amazon web services"],
    "Lambda": ["lambda", "aws lambda"],
    "Amplify": ["amplify"],
    "Docker": ["docker"],
    "Kubernetes": ["kubernetes", "k8s"],
    "Terraform": ["terraform"],
    "CI/CD": ["ci/cd", "github actions", "gitlab ci"],
    "LLM": ["llm", "llms", "large language models", "modelos de lenguaje"],
    "RAG": ["rag", "retrieval augmented generation", "retrieval-augmented generation"],
    "Agentes de IA": ["agentes", "agents", "agent", "agente", "multi-agent", "multiagente"],
    "MCP": ["mcp", "model context protocol"],
    "Machine learning": ["machine learning", "aprendizaje automatico", "pytorch"],
    "API REST": ["rest", "api rest", "rest api", "restful"],
    "GraphQL": ["graphql"],
    "Microservicios": ["microservicios", "microservices"],
    "System Design": ["system design", "diseno de sistemas", "arquitectura de software"],
    "Liderazgo": ["liderazgo", "leadership", "tech lead", "mentoring", "mentoria"],
    "Testing": ["testing", "pytest", "pruebas automatizadas", "unit tests"],
    "Observabilidad": ["observability", "observabilidad", "opentelemetry", "grafana"],
    "Inglés": ["ingles", "english"],
}


def contains(text: str, phrase: str) -> bool:
    return re.search(r"(?<![a-z0-9])" + re.escape(norm(phrase)) + r"(?![a-z0-9])", norm(text)) is not None


def skills(text: str) -> list[str]:
    return [name for name, aliases in SKILLS.items() if any(contains(text, a) for a in aliases)]


def mode_of(results: list[dict]) -> str:
    local = [bool(r.get("local")) for r in results]
    if all(local):
        return "local"
    if any(local):
        return "mixto"
    return "llm"
