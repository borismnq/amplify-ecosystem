"""Versionado de prompts y evaluación comparativa A/B."""

from __future__ import annotations

import json
import re

from fastapi import HTTPException
from pydantic import BaseModel, Field

from eco import connect, llm, make_app, mode_of, norm, one, query, jsonb

app = make_app("eval-runner")


class PromptIn(BaseModel):
    name: str = Field(min_length=1, max_length=100)
    template: str = Field(min_length=1, max_length=3000)


class CaseIn(BaseModel):
    input: str = Field(min_length=1, max_length=2000)
    check: str = Field(pattern="^(contains|not_contains|json|max_words)$")
    expected: str = Field(default="", max_length=500)


class EvalIn(BaseModel):
    promptA: int
    promptB: int
    cases: list[CaseIn] = Field(min_length=1, max_length=8)


def prompt_out(r: dict) -> dict:
    return {
        "id": r["id"],
        "name": r["name"],
        "version": r["version"],
        "template": r["template"],
        "createdAt": r["created_at"].isoformat(),
    }


@app.get("/v1/prompts")
def list_prompts():
    rows = query("db1", "SELECT * FROM evals.prompts ORDER BY name, version DESC LIMIT 300")
    return {"prompts": [prompt_out(r) for r in rows]}


@app.post("/v1/prompts")
def create_prompt(p: PromptIn):
    name, template = p.name.strip(), p.template.strip()
    if not name or not template:
        raise HTTPException(422, "El nombre y la plantilla son obligatorios.")
    if "{{input}}" not in template:
        raise HTTPException(422, "La plantilla debe incluir {{input}}.")
    with connect("db1") as conn:
        conn.execute("SELECT pg_advisory_xact_lock(hashtext(%s))", (name,))
        row = conn.execute(
            """INSERT INTO evals.prompts (name, version, template)
               SELECT %s, COALESCE(MAX(version), 0) + 1, %s FROM evals.prompts WHERE name=%s
               RETURNING *""",
            (name, template, name),
        ).fetchone()
    return prompt_out(row)


def evaluate(check: str, expected: str, output: str) -> bool:
    if check == "contains":
        parts = [x.strip() for x in expected.split(",") if x.strip()]
        return all(norm(x) in norm(output) for x in parts)
    if check == "not_contains":
        parts = [x.strip() for x in expected.split(",") if x.strip()]
        return all(norm(x) not in norm(output) for x in parts)
    if check == "json":
        try:
            json.loads(output)
            return True
        except ValueError:
            return False
    if check == "max_words":
        return len(output.split()) <= int(expected)
    return False


def local_render(template: str, value: str) -> str:
    """Simulación local: transforma la entrada según instrucciones reconocibles."""
    instructions = norm(template.replace("{{input}}", ""))
    words = value.split()
    if "json" in instructions:
        return json.dumps({"respuesta": value}, ensure_ascii=False)
    if any(w in instructions for w in ("lista", "viñetas", "vinetas", "bullets", "puntos")):
        parts = [x.strip() for x in re.split(r"[.;\n]+", value) if x.strip()]
        return "\n".join(f"- {x}" for x in parts)
    limit = re.search(r"(?:maximo|max)\s*(?:de\s*)?(\d+)\s*palabras", instructions)
    if limit:
        n = max(1, int(limit.group(1)))
        return " ".join(words[:n])
    if any(w in instructions for w in ("resume", "resumen", "sintetiza")):
        return " ".join(words[:20])
    if any(w in instructions for w in ("palabras clave", "keywords")):
        unique = list(dict.fromkeys(w.strip(".,;:()").lower() for w in words if len(w.strip(".,;:()")) > 5))
        return ", ".join(unique[:8])
    return value


@app.post("/v1/evaluations")
def run_evaluation(p: EvalIn):
    if p.promptA == p.promptB:
        raise HTTPException(422, "Elige dos versiones de prompt distintas.")
    a = one("db1", "SELECT * FROM evals.prompts WHERE id=%s", (p.promptA,))
    b = one("db1", "SELECT * FROM evals.prompts WHERE id=%s", (p.promptB,))
    if not a or not b:
        raise HTTPException(404, "No se encontró una de las versiones del prompt.")
    for i, c in enumerate(p.cases, 1):
        if c.check in ("contains", "not_contains") and not c.expected.strip(" ,"):
            raise HTTPException(422, f"El caso {i} necesita el texto esperado.")
        if c.check == "max_words":
            if not c.expected.strip().isdigit() or not 1 <= int(c.expected) <= 5000:
                raise HTTPException(422, f"El caso {i} necesita un máximo de palabras entre 1 y 5000.")

    calls: list[dict] = []
    variants = []
    for label, prompt in (("A", a), ("B", b)):
        results = []
        for c in p.cases:
            rendered = prompt["template"].replace("{{input}}", c.input)
            r = llm(
                "A04",
                rendered,
                "Sigue las instrucciones de la tarea.",
                local_render(prompt["template"], c.input),
            )
            calls.append(r)
            results.append(
                {
                    "input": c.input,
                    "check": c.check,
                    "expected": c.expected,
                    "output": r["text"],
                    "passed": evaluate(c.check, c.expected, r["text"]),
                    "latencyMs": r["latencyMs"],
                    "cached": r["cached"],
                    "model": r["model"],
                }
            )
        passed = sum(x["passed"] for x in results)
        variants.append(
            {
                "label": label,
                "prompt": prompt_out(prompt),
                "passed": passed,
                "total": len(results),
                "score": round(100 * passed / len(results)),
                "avgLatencyMs": round(sum(x["latencyMs"] for x in results) / len(results)),
                "results": results,
            }
        )
    sa, sb = variants[0]["score"], variants[1]["score"]
    winner = "A" if sa > sb else "B" if sb > sa else "empate"
    result = {"variants": variants, "winner": winner, "mode": mode_of(calls)}
    name = f"{a['name']} v{a['version']} / {b['name']} v{b['version']}"
    row = one("db1", "INSERT INTO evals.runs (name, result) VALUES (%s,%s) RETURNING *", (name, jsonb(result)))
    return eval_out(row)


def eval_out(r: dict) -> dict:
    return {"id": r["id"], "name": r["name"], "createdAt": r["created_at"].isoformat(), "result": r["result"]}


@app.get("/v1/evaluations")
def list_evaluations():
    rows = query("db1", "SELECT * FROM evals.runs ORDER BY id DESC LIMIT 20")
    return {"evaluations": [eval_out(r) for r in rows]}


@app.get("/v1/trace-summary")
def trace_summary():
    rows = query(
        "db1",
        """SELECT app_id, count(*) AS calls,
                  count(*) FILTER (WHERE cached) AS cached,
                  round(avg(latency_ms)) AS avg_latency,
                  coalesce(sum(tokens_in + tokens_out), 0) AS tokens
           FROM traces.calls
           WHERE created_at >= now() - interval '30 days'
           GROUP BY app_id ORDER BY app_id""",
    )
    return {
        "apps": [
            {
                "app": r["app_id"],
                "calls": r["calls"],
                "cached": r["cached"],
                "avgLatencyMs": int(r["avg_latency"] or 0),
                "tokens": int(r["tokens"]),
            }
            for r in rows
        ]
    }
