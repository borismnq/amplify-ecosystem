"""Prueba de integración de A24 y A25 contra el orquestador."""

import csv
import io
import json
import os
import sys
import urllib.error
import urllib.parse
import urllib.request
import uuid
from datetime import datetime
from zoneinfo import ZoneInfo

import psycopg

BASE = os.getenv("ORCHESTRATOR_URL", "http://127.0.0.1:4319").rstrip("/")
RAG = os.getenv("RAG_INDEXER_URL", "http://127.0.0.1:4318").rstrip("/")
MARK = "prueba-" + uuid.uuid4().hex[:10]
TODAY = datetime.now(ZoneInfo("America/Lima")).date().isoformat()
MONTH = TODAY[:7]


def call(path, body=None, method=None, headers=None, expect=200, raw=False, base=None):
    data = None if body is None else json.dumps(body).encode()
    req = urllib.request.Request(
        (base or BASE) + path,
        data=data,
        method=method or ("GET" if body is None else "POST"),
        headers={"Content-Type": "application/json", **(headers or {})},
    )
    try:
        with urllib.request.urlopen(req, timeout=120) as res:
            status, content = res.status, res.read()
    except urllib.error.HTTPError as exc:
        status, content = exc.code, exc.read()
    if status != expect:
        raise AssertionError(f"{path}: se esperaba {expect}, llegó {status}: {content.decode(errors='replace')}")
    if raw:
        return content.decode("utf-8")
    return json.loads(content) if content else None


def db(name):
    return psycopg.connect(
        host=os.getenv("PGHOST", "127.0.0.1"),
        user=os.getenv("PGUSER", "postgres"),
        password=os.getenv("PGPASSWORD", "postgres"),
        dbname=name,
    )


def make_csv(rows):
    out = io.StringIO(newline="")
    csv.writer(out).writerows(rows)
    return out.getvalue()


def main():
    subs, expenses, agents = [], [], []
    public_docs, notes = [], []
    with db("db2") as conn:
        original_settings = conn.execute(
            "SELECT id, exchange_rate, display_currency, monthly_budget, budget_currency, updated_at FROM finance.settings WHERE id=1"
        ).fetchone()
    settings_changed = False

    def overview(**filters):
        params = {"month": MONTH, **filters}
        return call("/v1/finance/overview?" + urllib.parse.urlencode(params))

    try:
        # ---------- A24 ----------
        baseline = overview()["summary"]
        settings_changed = True
        settings = {"exchangeRate": 4, "displayCurrency": "PEN", "monthlyBudget": 1000, "budgetCurrency": "PEN"}
        assert call("/v1/finance/settings", settings, method="PUT")["exchangeRate"] == 4

        subscription = {
            "name": MARK + " Copilot", "category": MARK, "amount": 10,
            "currency": "USD", "cycle": "monthly", "renewalDate": TODAY, "notes": "",
        }
        created = {}
        for cycle, amount in (("monthly", 10), ("yearly", 120), ("weekly", 1)):
            s = call("/v1/finance/subscriptions", {**subscription, "name": f"{MARK} {cycle}", "cycle": cycle, "amount": amount}, expect=201)
            subs.append(s["id"])
            created[cycle] = s

        data = overview()
        summary = data["summary"]
        # 10 USD mensuales + 120 USD anuales + 1 USD semanal = 120 + 120 + 52 = 292 USD anuales.
        assert abs(summary["annualSubscriptions"] - baseline["annualSubscriptions"] - 1168) < 0.02, summary
        assert abs(summary["monthlySubscriptions"] - baseline["monthlySubscriptions"] - 1168 / 12) < 0.02, summary
        assert set(subs) <= {s["id"] for s in data["upcoming"]}

        monthly_id = created["monthly"]["id"]
        path = f"/v1/finance/subscriptions/{monthly_id}"
        edited = call(path, {**subscription, "renewalDate": "2024-01-31"}, method="PUT")
        assert edited["name"] == subscription["name"]
        assert edited["nextRenewal"] >= TODAY
        for status in ("paused", "cancelled"):
            changed = call(path + "/status", {"status": status}, method="PATCH")
            assert changed["status"] == status and changed["nextRenewal"] is None
            assert monthly_id not in {s["id"] for s in overview()["upcoming"]}
        assert call(path + "/status", {"status": "active"}, method="PATCH")["status"] == "active"
        call("/v1/finance/subscriptions", {**subscription, "cycle": "daily"}, expect=422)
        call("/v1/finance/subscriptions", {**subscription, "name": "   "}, expect=422)

        expense = {
            "description": MARK + " almuerzo", "category": MARK, "amount": 20,
            "currency": "PEN", "date": TODAY, "notes": "",
        }
        e1 = call("/v1/finance/expenses", expense, expect=201)
        expenses.append(e1["id"])
        e2 = call("/v1/finance/expenses", {**expense, "description": MARK + " dominio", "amount": 5, "currency": "USD", "date": "2024-02-10"}, expect=201)
        expenses.append(e2["id"])
        updated = call(f"/v1/finance/expenses/{e1['id']}", {**expense, "amount": 24}, method="PUT")
        assert updated["amount"] == 24

        filtered = overview(category=MARK)
        assert [e["id"] for e in filtered["expenses"]] == [e1["id"]]
        assert [e["id"] for e in overview(month="all", category=MARK, currency="USD")["expenses"]] == [e2["id"]]
        assert any(b["category"] == MARK for b in filtered["summary"]["breakdown"])
        assert filtered["summary"]["budget"]["limit"] == 1000
        call("/v1/finance/overview?month=2026-13", expect=422)
        call("/v1/finance/expenses", {**expense, "amount": -1}, expect=422)
        call("/v1/finance/expenses", {**expense, "date": "2026-02-30"}, expect=422)

        usd = call("/v1/finance/settings", {**settings, "displayCurrency": "USD"}, method="PUT")
        assert usd["displayCurrency"] == "USD"
        assert overview()["summary"]["budget"]["limit"] == 250
        call("/v1/finance/settings", {**settings, "exchangeRate": 0}, method="PUT", expect=422)

        # Importación con columnas personalizadas.
        content = make_csv([
            ["Día", "Concepto personalizado", "Valor", "Divisa", "Grupo"],
            [TODAY, MARK + " importado", "12,50", "PEN", MARK],
            [TODAY, MARK + " importado", "12.50", "PEN", MARK],
            ["2026-02-30", MARK + " inválido", "abc", "EUR", MARK],
            [TODAY, MARK + " segundo", "3", "USD", MARK],
        ])
        mapping = {"date": 0, "description": 1, "amount": 2, "currency": 3, "category": 4, "notes": None}
        initial = call("/v1/finance/import/preview", {"content": content})
        assert "Descripción" in initial["missing"]
        preview = call("/v1/finance/import/preview", {"content": content, "mapping": mapping})
        assert preview["counts"] == {"valid": 2, "invalid": 1, "duplicate": 1}, preview
        assert preview["rows"][2]["line"] == 4 and preview["rows"][2]["errors"]
        assert len(overview(month="all", category=MARK)["expenses"]) == 2, "La vista previa guardó datos."
        call("/v1/finance/import", {"content": content, "mapping": mapping}, expect=422)
        imported = call("/v1/finance/import", {"content": content, "mapping": mapping, "skipInvalid": True})
        expenses.extend(imported["ids"])
        assert imported["imported"] == 2 and imported["duplicatesSkipped"] == 1 and imported["invalidSkipped"] == 1
        again = call("/v1/finance/import", {"content": content, "mapping": mapping, "skipInvalid": True})
        expenses.extend(again["ids"])
        assert again["imported"] == 0 and again["duplicatesSkipped"] == 3
        call("/v1/finance/import/preview", {"content": content, "mapping": {**mapping, "amount": 1}}, expect=422)

        # Exportación y protección contra fórmulas.
        dangerous = ["=1+1", "+SUM(1,2)", "-2+3", "@SUM(A1)", "\t=cmd", "  =4+4"]
        for i, value in enumerate(dangerous):
            e = call("/v1/finance/expenses", {
                **expense, "description": value, "amount": 100 + i, "notes": "=HYPERLINK(\"https://example.com\")",
            }, expect=201)
            expenses.append(e["id"])
        query = urllib.parse.urlencode({"kind": "expenses", "month": "all", "category": MARK})
        exported = call("/v1/finance/export?" + query, raw=True)
        rows = list(csv.reader(io.StringIO(exported.lstrip("\ufeff"))))
        assert len(rows) == 5 + len(dangerous), rows
        for row in rows[1:]:
            for cell in row:
                assert not cell.lstrip().startswith(("=", "+", "-", "@")), row
        roundtrip = call("/v1/finance/import/preview", {"content": exported})
        assert roundtrip["counts"] == {"valid": 0, "invalid": 0, "duplicate": len(rows) - 1}, roundtrip

        sub_csv = call("/v1/finance/export?" + urllib.parse.urlencode({"kind": "subscriptions", "category": MARK}), raw=True)
        sub_preview = call("/v1/finance/import/preview", {"kind": "subscriptions", "content": sub_csv})
        assert sub_preview["counts"] == {"valid": 0, "invalid": 0, "duplicate": 3}, sub_preview

        # ---------- A25 ----------
        public = call("/v1/documents", {
            "corpus": "public", "title": MARK + " público",
            "body": f"{MARK} documento público sobre PostgreSQL y copias de seguridad.",
        }, base=RAG)
        public_docs.append(public["id"])
        note = call("/v1/documents", {
            "corpus": "personal", "title": MARK + " nota",
            "body": f"{MARK} nota personal sobre PostgreSQL.",
        }, base=RAG)
        notes.append(note["id"])

        catalog = call("/v1/sandbox/catalog")
        assert catalog["templates"] and catalog["tools"]
        assert all(t["readOnly"] for t in catalog["tools"])
        tool_ids = [t["id"] for t in catalog["tools"]]

        definition = {
            "name": MARK + " agente",
            "instructions": "Resume la información encontrada en viñetas.",
            "tools": tool_ids,
            "workflow": [],
        }
        agent = call("/v1/sandbox/agents", definition, expect=201)
        agents.append(agent["id"])
        ap = f"/v1/sandbox/agents/{agent['id']}"
        assert agent["status"] == "draft"
        call(ap + "/status", {"status": "ready"}, method="PATCH", expect=422)

        run1 = call(ap + "/run", {"input": MARK}, expect=201)
        tool_steps = {s["tool"]: s for s in run1["steps"] if s["kind"] == "tool"}
        assert set(tool_steps) == set(tool_ids), run1
        assert run1["status"] == "completed", run1
        assert any(i["title"] == MARK + " público" for i in tool_steps["public_search"]["items"])
        assert any(i["title"] == MARK + " nota" for i in tool_steps["notes_search"]["items"])
        assert all(i["title"] != MARK + " nota" for i in tool_steps["public_search"]["items"])
        assert tool_steps["list_apps"]["items"]
        assert MARK in run1["output"]
        if os.getenv("ALLOW_PERSONAL_LLM") != "1":
            assert run1["mode"] == "local", run1

        ready = call(ap + "/status", {"status": "ready"}, method="PATCH")
        assert ready["status"] == "ready"
        exported_agent = call(ap + "/export")
        assert exported_agent["agent"] == definition

        workflow = [
            {"name": "Consultar notas", "kind": "tool", "tool": "notes_search", "query": "{{input}}", "instruction": ""},
            {"name": "Preparar plan", "kind": "generate", "tool": None, "query": "", "instruction": "Crea un plan paso a paso."},
        ]
        changed = call(ap, {**definition, "tools": ["notes_search"], "workflow": workflow}, method="PUT")
        assert changed["status"] == "draft" and changed["version"] == 2
        run2 = call(ap + "/run", {"input": MARK}, expect=201)
        assert [s["name"] for s in run2["steps"]] == ["Consultar notas", "Preparar plan"]

        rated = call(f"/v1/sandbox/runs/{run2['id']}/rating", {"rating": 4, "feedback": "Resultado útil"}, method="PATCH")
        assert rated["rating"] == 4 and rated["feedback"] == "Resultado útil"
        call(f"/v1/sandbox/runs/{run2['id']}/rating", {"rating": 6}, method="PATCH", expect=422)
        comparison = call(f"/v1/sandbox/compare?first={run1['id']}&second={run2['id']}")
        assert comparison["sameInput"] and "workflow" in comparison["definitionChanges"]
        history = call(f"/v1/sandbox/runs?agent_id={agent['id']}")["runs"]
        assert {r["id"] for r in history} == {run1["id"], run2["id"]}

        duplicate = call(ap + "/duplicate", {}, expect=201)
        agents.append(duplicate["id"])
        assert duplicate["id"] != agent["id"] and duplicate["workflow"] == workflow

        imported_agent = call("/v1/sandbox/import", {"content": json.dumps(exported_agent)}, expect=201)
        agents.append(imported_agent["id"])
        assert imported_agent["name"] == definition["name"] and imported_agent["status"] == "draft"

        for bad in (
            "{",
            "[]",
            json.dumps({**definition, "code": "print('hola')"}),
            json.dumps({**definition, "tools": ["shell"]}),
            json.dumps({**definition, "tools": [], "workflow": workflow}),
            json.dumps({**definition, "workflow": [{**workflow[0], "query": "{{__import__('os')}}"}]}),
        ):
            call("/v1/sandbox/import", {"content": bad}, expect=422)
        call(ap + "/run", {"input": "  "}, expect=422)

        template = call(f"/v1/sandbox/templates/{catalog['templates'][0]['id']}", {}, expect=201)
        agents.append(template["id"])

        with db("db2") as conn:
            assert conn.execute("SELECT count(*) FROM sandbox.agents WHERE id=ANY(%s)", (agents,)).fetchone()[0] == len(agents)
            assert conn.execute("SELECT count(*) FROM finance.expenses WHERE id=ANY(%s)", (expenses,)).fetchone()[0] == len(expenses)

        # ---------- Protección entre sitios ----------
        for endpoint, body in (
            ("/v1/finance/expenses", expense),
            ("/v1/finance/subscriptions", subscription),
            ("/v1/finance/import", {"content": content}),
            ("/v1/sandbox/agents", definition),
            (ap + "/run", {"input": MARK}),
        ):
            call(endpoint, body, headers={"Sec-Fetch-Site": "cross-site"}, expect=403)
        call(ap, method="DELETE", headers={"Sec-Fetch-Site": "same-site"}, expect=403)

        call(f"/v1/sandbox/runs/{run1['id']}", method="DELETE")
        call(f"/v1/sandbox/runs/{run1['id']}", expect=404)
        call(ap, method="DELETE")
        call(ap, expect=404)
        call(f"/v1/sandbox/runs/{run2['id']}", expect=404)
        call(f"/v1/finance/expenses/{e1['id']}", method="DELETE")
        call(f"/v1/finance/expenses/{e1['id']}", method="DELETE", expect=404)
        call(path, method="DELETE")
        print("fase 4 finanzas y sandbox ok")
    finally:
        with db("db2") as conn:
            conn.execute("DELETE FROM finance.subscriptions WHERE id=ANY(%s)", (subs,))
            conn.execute("DELETE FROM finance.expenses WHERE id=ANY(%s)", (expenses,))
            conn.execute("DELETE FROM sandbox.agents WHERE id=ANY(%s)", (agents,))
            conn.execute("DELETE FROM brain.notes WHERE id=ANY(%s)", (notes,))
            if settings_changed:
                if original_settings is None:
                    conn.execute("DELETE FROM finance.settings WHERE id=1")
                else:
                    conn.execute(
                        """INSERT INTO finance.settings
                           (id, exchange_rate, display_currency, monthly_budget, budget_currency, updated_at)
                           VALUES (%s,%s,%s,%s,%s,%s)
                           ON CONFLICT (id) DO UPDATE SET exchange_rate=EXCLUDED.exchange_rate,
                           display_currency=EXCLUDED.display_currency, monthly_budget=EXCLUDED.monthly_budget,
                           budget_currency=EXCLUDED.budget_currency, updated_at=EXCLUDED.updated_at""",
                        original_settings,
                    )
        with db("db1") as conn:
            conn.execute("DELETE FROM rag.documents WHERE id=ANY(%s)", (public_docs,))


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:  # noqa: BLE001
        print(f"ERROR: {exc}", file=sys.stderr)
        raise
