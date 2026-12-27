"""Prueba de integración de la fase 2 con los servicios locales en ejecución."""

import json
import os
import sys
import urllib.error
import urllib.request

import psycopg

BASE = os.getenv("PORTAL_URL", "http://127.0.0.1:4310")


def call(path, body=None, method=None, headers=None, expect=200):
    data = None if body is None else json.dumps(body).encode()
    req = urllib.request.Request(
        BASE + path,
        data=data,
        method=method or ("GET" if body is None else "POST"),
        headers={"Content-Type": "application/json", **(headers or {})},
    )
    try:
        with urllib.request.urlopen(req, timeout=120) as res:
            status, raw = res.status, res.read()
    except urllib.error.HTTPError as exc:
        status, raw = exc.code, exc.read()
    if status != expect:
        raise AssertionError(f"{path}: se esperaba {expect}, llegó {status}: {raw.decode(errors='replace')}")
    return json.loads(raw) if raw else None


def rpc(path, method, params=None):
    return call(path, {"jsonrpc": "2.0", "id": 1, "method": method, "params": params or {}})


def db(name):
    return psycopg.connect(
        host=os.getenv("PGHOST", "127.0.0.1"),
        user=os.getenv("PGUSER", "postgres"),
        password=os.getenv("PGPASSWORD", "postgres"),
        dbname=name,
    )


def main():
    runs, prompts, evals, jobs = [], [], [], []
    with db("db2") as conn:
        previous_cv = conn.execute("SELECT body FROM career.master_cv WHERE id=1").fetchone()
    try:
        d = call("/api/agents/v1/debates", {
            "topic": "Prueba integración debate", "optionA": "Lambda", "optionB": "Kubernetes",
            "context": "Presupuesto bajo", "rounds": 2,
        })
        runs.append(d["id"])
        assert len(d["result"]["turns"]) == 4
        assert d["result"]["adr"].startswith("# ADR:")
        assert call(f"/api/agents/v1/runs/{d['id']}")["id"] == d["id"]

        r = call("/api/agents/v1/reviews", {
            "kind": "architecture", "title": "Prueba integración arquitectura",
            "content": "API con PostgreSQL y Gemini LLM",
        })
        runs.append(r["id"])
        assert any(f["severity"] == "alta" for f in r["result"]["findings"])

        diff = "diff --git a/a.py b/a.py\n--- a/a.py\n+++ b/a.py\n@@ -0,0 +1 @@\n+eval(user_input)\n"
        r = call("/api/agents/v1/reviews", {"kind": "diff", "title": "Prueba integración diff", "content": diff})
        runs.append(r["id"])
        assert r["result"]["stats"]["added"] == 1
        call("/api/agents/v1/reviews", {"kind": "diff", "title": "x", "content": "esto no es un diff"}, expect=422)

        a = call("/api/evals/v1/prompts", {"name": "prueba-integracion", "template": "Resume en máximo 3 palabras: {{input}}"})
        prompts.append(a["id"])
        b = call("/api/evals/v1/prompts", {"name": "prueba-integracion", "template": "Devuelve JSON: {{input}}"})
        prompts.append(b["id"])
        assert b["version"] == a["version"] + 1
        e = call("/api/evals/v1/evaluations", {
            "promptA": a["id"], "promptB": b["id"],
            "cases": [{"input": "uno dos tres cuatro cinco", "check": "json", "expected": ""}],
        })
        evals.append(e["id"])
        if e["result"]["mode"] == "local":
            assert e["result"]["winner"] == "B"

        cv = "# Persona de prueba\n## Experiencia\n- Organicé reuniones.\n- Construí servicios con Python y PostgreSQL.\n"
        call("/api/agents/v1/career/cv", {"body": cv}, method="PUT")
        job = call("/api/agents/v1/career/jobs", {
            "title": "Prueba integración vacante", "company": "Empresa",
            "description": "Se requiere Python, PostgreSQL y Kubernetes.",
        })
        jobs.append(job["id"])
        assert job["fit"]["matched"] == ["Python", "PostgreSQL"], job["fit"]
        assert job["fit"]["missing"] == ["Kubernetes"]
        call("/api/agents/v1/career/jobs", {
            "title": "x", "company": "y", "description": "descripción válida", "url": "javascript:alert(1)",
        }, expect=422)
        updated = call(f"/api/agents/v1/career/jobs/{job['id']}", {"status": "postulada"}, method="PATCH")
        assert updated["status"] == "postulada"
        v = call(f"/api/agents/v1/career/jobs/{job['id']}/tailor", {})
        assert sorted(v["body"].splitlines()) == sorted(cv.strip().splitlines())
        assert v["body"].splitlines()[2].startswith("- Construí")

        traces = call("/api/llm/v1/traces")["traces"]
        personal = [t for t in traces if t["app"] == "A17"]
        assert personal and all(t["preview"] == "[contenido personal oculto]" for t in personal)

        init = rpc("/api/mcp/mcp", "initialize", {"protocolVersion": "2025-03-26"})
        assert init["result"]["serverInfo"]["name"] == "amplify-ecosystem"
        public = [t["name"] for t in rpc("/api/mcp/mcp", "tools/list")["result"]["tools"]]
        assert "search_public_documents" in public and "search_personal_notes" not in public
        denied = rpc("/api/mcp/mcp", "tools/call", {"name": "list_jobs", "arguments": {}})
        assert "error" in denied
        private = rpc("/api/mcp/mcp/private", "tools/call", {"name": "list_jobs", "arguments": {}})
        assert not private["result"]["isError"], private
        assert "Prueba integración vacante" in private["result"]["content"][0]["text"]
        bad = call("/api/mcp/v1/invoke", {"server": "ecosystem", "method": "tools/call", "name": "search_public_documents", "arguments": {}})
        assert bad["result"]["isError"]
        apps = call("/api/mcp/v1/invoke", {"server": "ecosystem", "method": "tools/call", "name": "list_apps", "arguments": {}})
        assert len(json.loads(apps["result"]["content"][0]["text"])["apps"]) == 25
        call("/api/mcp/v1/invoke", {"server": "http://example.com", "method": "tools/list"}, expect=404)
        call("/api/agents/v1/career/jobs", {"title": "x", "company": "y", "description": "descripción válida"},
             headers={"Sec-Fetch-Site": "cross-site"}, expect=403)
        call("/api/evals/v1/trace-summary")
        print("fase 2 ok")
    finally:
        with db("db1") as conn:
            conn.execute("DELETE FROM agents.runs WHERE id = ANY(%s)", (runs,))
            conn.execute("DELETE FROM evals.runs WHERE id = ANY(%s)", (evals,))
            conn.execute("DELETE FROM evals.prompts WHERE id = ANY(%s)", (prompts,))
        with db("db2") as conn:
            conn.execute("DELETE FROM career.jobs WHERE id = ANY(%s)", (jobs,))
            if previous_cv:
                conn.execute("UPDATE career.master_cv SET body=%s WHERE id=1", (previous_cv[0],))
            else:
                conn.execute("DELETE FROM career.master_cv WHERE id=1")


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:  # noqa: BLE001
        print(f"ERROR: {exc}", file=sys.stderr)
        raise
