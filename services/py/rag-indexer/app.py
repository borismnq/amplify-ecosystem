"""Indexa documentos y busca por similitud en pgvector.

Los embeddings se calculan en local con hashing de tokens: no requieren API key
y sirven para demostrar el flujo. En producción el mismo servicio pedirá el
embedding a un modelo a través de llm-gateway.
"""

from __future__ import annotations

import hashlib
import math
import os
import re
from typing import Literal

import psycopg
from fastapi import FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field

DIM = 384
MAX_BODY = 20_000

app = FastAPI(title="rag-indexer")
app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://127.0.0.1:4310", "http://localhost:4310"],
    allow_methods=["GET", "POST"],
    allow_headers=["Content-Type"],
)


class DocumentIn(BaseModel):
    corpus: Literal["public", "personal"]
    title: str = Field(min_length=1, max_length=200)
    body: str = Field(min_length=1, max_length=MAX_BODY)


class SearchIn(BaseModel):
    corpus: Literal["public", "personal"]
    query: str = Field(min_length=1, max_length=500)


def dsn(corpus: str) -> str:
    db = "db1" if corpus == "public" else "db2"
    return (
        f"host={os.getenv('PGHOST', '127.0.0.1')} "
        f"user={os.getenv('PGUSER', 'postgres')} "
        f"password={os.getenv('PGPASSWORD', 'postgres')} "
        f"dbname={db}"
    )


def tables(corpus: str) -> tuple[str, str, str]:
    if corpus == "public":
        return "rag.documents", "rag.chunks", "document_id"
    return "brain.notes", "brain.chunks", "note_id"


def embed(text: str) -> list[float]:
    vec = [0.0] * DIM
    tokens = re.findall(r"[a-záéíóúñü0-9]+", text.lower())
    if not tokens:
        tokens = ["vacio"]
    for token in tokens:
        digest = hashlib.sha256(token.encode()).digest()
        idx = int.from_bytes(digest[:2], "big") % DIM
        sign = 1.0 if digest[2] % 2 == 0 else -1.0
        vec[idx] += sign
    norm = math.sqrt(sum(v * v for v in vec)) or 1.0
    return [v / norm for v in vec]


def vector_literal(values: list[float]) -> str:
    return "[" + ",".join(f"{v:.6f}" for v in values) + "]"


def chunk_text(body: str) -> list[str]:
    parts = [p.strip() for p in re.split(r"\n\s*\n", body) if p.strip()]
    chunks: list[str] = []
    for part in parts or [body.strip()]:
        while len(part) > 500:
            chunks.append(part[:500])
            part = part[500:]
        if part:
            chunks.append(part)
    return chunks[:40]


def guard_write(request: Request) -> None:
    site = request.headers.get("sec-fetch-site")
    if site and site not in ("same-origin", "none"):
        raise HTTPException(status_code=403, detail="origen no permitido")


SEEDS = {
    "public": (
        "Amplify Basic y vCPU",
        "Amplify Basic comparte 5 vCPU-horas entre builds y renderizado en servidor.\n\n"
        "Compilar en GitHub Actions y subir con deploy --prebuilt deja esas horas libres para el resto del mes.",
    ),
    "personal": (
        "Nota: pgvector",
        "pgvector ordena fragmentos por distancia coseno.\n\n"
        "En este entorno local los embeddings tienen 384 dimensiones y se calculan por hashing de tokens.",
    ),
}


@app.on_event("startup")
def seed_if_empty() -> None:
    for corpus, (title, body) in SEEDS.items():
        docs, _, _ = tables(corpus)
        try:
            with psycopg.connect(dsn(corpus)) as conn:
                with conn.cursor() as cur:
                    cur.execute(f"SELECT count(*) FROM {docs}")
                    count = cur.fetchone()[0]
            if count == 0:
                index_document(
                    DocumentIn(corpus=corpus, title=title, body=body),  # type: ignore[arg-type]
                    Request({"type": "http", "headers": []}),
                )
        except Exception as exc:  # noqa: BLE001
            print(f"seed omitido para {corpus}: {exc}")


@app.get("/health")
def health() -> dict:
    return {"status": "ok", "service": "rag-indexer"}


@app.post("/v1/documents")
def index_document(payload: DocumentIn, request: Request) -> dict:
    guard_write(request)
    docs, chunks, fk = tables(payload.corpus)
    pieces = chunk_text(payload.body)
    with psycopg.connect(dsn(payload.corpus)) as conn:
        with conn.cursor() as cur:
            cur.execute(
                f"INSERT INTO {docs} (title, body) VALUES (%s, %s) RETURNING id",
                (payload.title.strip(), payload.body.strip()),
            )
            doc_id = cur.fetchone()[0]
            for i, piece in enumerate(pieces):
                cur.execute(
                    f"INSERT INTO {chunks} ({fk}, ordinal, content, embedding) VALUES (%s, %s, %s, %s::vector)",
                    (doc_id, i, piece, vector_literal(embed(piece))),
                )
        conn.commit()
    return {"id": doc_id, "chunks": len(pieces), "corpus": payload.corpus}


@app.get("/v1/documents")
def list_documents(corpus: Literal["public", "personal"]) -> dict:
    docs, chunks, fk = tables(corpus)
    with psycopg.connect(dsn(corpus)) as conn:
        with conn.cursor() as cur:
            cur.execute(
                f"""
                SELECT d.id, d.title, d.created_at, count(c.id)
                FROM {docs} d
                LEFT JOIN {chunks} c ON c.{fk} = d.id
                GROUP BY d.id
                ORDER BY d.id DESC
                LIMIT 50
                """
            )
            rows = cur.fetchall()
    return {
        "documents": [
            {"id": r[0], "title": r[1], "createdAt": r[2].isoformat(), "chunks": r[3]}
            for r in rows
        ]
    }


@app.post("/v1/search")
def search(payload: SearchIn, request: Request) -> dict:
    guard_write(request)
    docs, chunks, fk = tables(payload.corpus)
    query_vec = vector_literal(embed(payload.query))
    with psycopg.connect(dsn(payload.corpus)) as conn:
        with conn.cursor() as cur:
            cur.execute(
                f"""
                SELECT d.id, d.title, c.content, 1 - (c.embedding <=> %s::vector) AS score
                FROM {chunks} c
                JOIN {docs} d ON d.id = c.{fk}
                ORDER BY c.embedding <=> %s::vector
                LIMIT 5
                """,
                (query_vec, query_vec),
            )
            rows = cur.fetchall()
    return {
        "results": [
            {"id": r[0], "title": r[1], "content": r[2], "score": round(float(r[3]), 4)}
            for r in rows
        ]
    }

from reading import router as reading_router
app.include_router(reading_router)
