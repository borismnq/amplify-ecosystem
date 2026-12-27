"""Pruebas de integración de A22 y A23. Elimina únicamente los datos que crea."""

from __future__ import annotations

import csv
import io
import json
import os
import sys
import urllib.error
import urllib.request
import uuid
from datetime import datetime, timedelta
from pathlib import Path
from unittest import mock
from zoneinfo import ZoneInfo

import psycopg

ROOT = Path(__file__).resolve().parent.parent
BASE = os.getenv("ORCHESTRATOR_URL", "http://127.0.0.1:4319").rstrip("/")
LIMA = ZoneInfo("America/Lima")


def call(path, body=None, method=None, headers=None, expect=200, raw=False):
    data = None if body is None else json.dumps(body).encode()
    req = urllib.request.Request(
        BASE + path,
        data=data,
        method=method or ("GET" if body is None else "POST"),
        headers={"Content-Type": "application/json", **(headers or {})},
    )
    try:
        with urllib.request.urlopen(req, timeout=120) as res:
            status, content = res.status, res.read()
    except urllib.error.HTTPError as exc:
        status, content = exc.code, exc.read()
    expected = (expect,) if isinstance(expect, int) else expect
    if status not in expected:
        raise AssertionError(f"{path}: se esperaba {expect}, llegó {status}: {content.decode(errors='replace')}")
    if raw:
        return content.decode("utf-8-sig")
    return json.loads(content) if content else None


def db():
    return psycopg.connect(
        host=os.getenv("PGHOST", "127.0.0.1"),
        user=os.getenv("PGUSER", "postgres"),
        password=os.getenv("PGPASSWORD", "postgres"),
        dbname="db2",
    )


def content(plan):
    return {
        "settings": plan["settings"],
        "days": [[m["id"] for m in d["meals"]] for d in plan["days"]],
        "mode": plan["mode"],
        "checked": plan["checked"],
    }


def check_plan(plan, servings=1):
    assert len(plan["days"]) == 7
    totals = {}
    for day in plan["days"]:
        assert [m["slot"] for m in day["meals"]] == ["desayuno", "almuerzo", "cena", "snack"]
        assert day["sodium"] == sum(m["sodium"] for m in day["meals"])
        assert day["calories"] == sum(m["calories"] for m in day["meals"])
        assert day["sodium"] <= plan["health"]["effectiveLimit"]
        for meal in day["meals"]:
            assert meal["ingredients"] and meal["calories"] > 0
            for item in meal["ingredients"]:
                totals[item["key"]] = totals.get(item["key"], 0) + item["amount"]
    assert plan["settings"]["servings"] == servings
    for item in plan["shopping"]:
        assert abs(totals[item["key"]] - item["amount"]) < 0.1


def test_local_rules():
    sys.path[:0] = [str(ROOT / "services/py/common"), str(ROOT / "services/py/agent-orchestrator")]
    import phase4_health as h

    cases = [
        (119, 79, "normal"), (120, 79, "elevated"), (129, 79, "elevated"),
        (130, 79, "stage1"), (118, 80, "stage1"), (139, 89, "stage1"),
        (140, 70, "stage2"), (110, 90, "stage2"), (180, 120, "stage2"),
        (181, 80, "severe"), (150, 121, "severe"),
    ]
    for s, d, expected in cases:
        assert h.classify(s, d)["key"] == expected, (s, d)

    settings = h.Settings(excluded=["cebolla", "lácteos"], diet="vegetariana")
    available = h.candidates(settings)
    for recipe in h.RECIPES.values():
        assert not h.has_red_meat(recipe["name"] + " " + " ".join(h.INGREDIENTS[k][0] for k in recipe["items"]))

    with mock.patch.object(h, "llm", return_value={
        "text": json.dumps(["lomo_saltado", "arroz_pollo", "pera_snack"]),
        "local": False,
    }) as mocked:
        accepted, mode, notice = h.ask_llm(settings, available)
        assert accepted == ["pera_snack"], accepted
        assert mode == "mixto" and notice
        assert mocked.call_args.args[0] == "A23"

    with mock.patch.object(h, "llm", return_value={"text": "Come carne de res", "local": False}):
        accepted, mode, _ = h.ask_llm(settings, available)
        assert accepted == [] and mode == "local"

    # Una receta que contenga carne roja se rechaza incluso si se agrega al catálogo.
    bad = {**h.RECIPES["pera_snack"], "name": "Anticuchos de res"}
    assert not h.allowed(bad, h.Settings())


def main():
    marker = "prueba-health-" + uuid.uuid4().hex[:12]
    entries, plans = [], []

    def create(body):
        row = call("/v1/health-log/entries", {"notes": marker, **body})
        entries.append(row["id"])
        return row

    try:
        test_local_rules()
        now = datetime.now(LIMA)
        client_id = str(uuid.uuid4())
        first = create({
            "recordedAt": now.isoformat(), "clientId": client_id,
            "systolic": 118, "diastolic": 76, "pulse": 68, "weight": 70.5,
            "ankleMinutes": 15, "ankleExercise": "Círculos de tobillo",
            "habits": {"sleepHours": 7.5, "waterGlasses": 6, "noAddedSalt": True, "custom": ["Comí fruta"]},
        })
        assert first["category"]["key"] == "normal"
        duplicate = call("/v1/health-log/entries", {
            "clientId": client_id, "weight": 70.5, "notes": marker,
        })
        assert duplicate["id"] == first["id"]

        older = create({
            "recordedAt": (now - timedelta(days=10)).isoformat(),
            "systolic": 185, "diastolic": 100, "notes": "=1+1 " + marker,
        })
        assert older["category"]["key"] == "severe" and older["category"]["warning"]
        old = create({"recordedAt": (now - timedelta(days=40)).isoformat(), "weight": 72})

        listing = call("/v1/health-log/entries?limit=500")
        with db() as conn:
            rows = conn.execute(
                "SELECT recorded_at, systolic, diastolic, pulse, weight FROM health.entries"
            ).fetchall()
        for days in (7, 30):
            begin = now.date() - timedelta(days=days - 1)
            selected = [r for r in rows if begin <= r[0].astimezone(LIMA).date() <= now.date()]
            summary = listing["summaries"][str(days)]
            assert summary["count"] == len(selected), (summary, len(selected))
            for index, key in ((1, "systolic"), (2, "diastolic"), (3, "pulse"), (4, "weight")):
                values = [float(r[index]) for r in selected if r[index] is not None]
                expected = round(sum(values) / len(values), 1) if values else None
                actual = summary[key]
                assert (actual is None and expected is None) or (
                    actual is not None and expected is not None and abs(actual - expected) <= 0.11
                ), (key, actual, expected)

        updated = call(f"/v1/health-log/entries/{first['id']}", {
            "recordedAt": now.isoformat(), "systolic": 145, "diastolic": 92,
            "pulse": 72, "weight": 70, "ankleMinutes": 20, "notes": marker,
        }, method="PUT")
        assert updated["category"]["key"] == "stage2"
        assert call(f"/v1/health-log/entries/{first['id']}")["weight"] == 70

        for invalid in (
            {}, {"systolic": 120}, {"systolic": 80, "diastolic": 90},
            {"weight": -1}, {"pulse": 70, "recordedAt": (now + timedelta(days=2)).isoformat()},
        ):
            call("/v1/health-log/entries", invalid, expect=422)

        exported = list(csv.reader(io.StringIO(call("/v1/health-log/export.csv", raw=True))))
        assert exported[0][0] == "Fecha y hora (America/Lima)"
        mine = [r for r in exported[1:] if marker in r[-1]]
        assert len(mine) == 3
        assert any(r[-1].startswith("'=1+1") for r in mine)

        for site in ("cross-site", "same-site"):
            call("/v1/health-log/entries", {"weight": 70, "notes": marker},
                 headers={"Sec-Fetch-Site": site}, expect=403)
            call("/v1/meals/generate", {}, headers={"Sec-Fetch-Site": site}, expect=403)
            call(f"/v1/health-log/entries/{old['id']}", method="DELETE",
                 headers={"Sec-Fetch-Site": site}, expect=403)

        context = call("/v1/meals/context")
        assert context["adapted"] and context["effectiveLimit"] == 1500

        plan = call("/v1/meals/generate", {"sodiumLimit": 2000, "servings": 2, "excluded": ["cebolla"]})
        check_plan(plan, 2)
        assert plan["health"]["effectiveLimit"] == 1500
        assert plan["mode"] == "local"
        assert all(i["key"] != "cebolla" for i in plan["shopping"])

        independent = call("/v1/meals/generate", {"sodiumLimit": 2000, "adaptToHealth": False})
        assert independent["health"]["effectiveLimit"] == 2000

        vegan = call("/v1/meals/generate", {
            "sodiumLimit": 1500, "diet": "vegana", "excluded": ["soya", "frutos secos"],
            "favorites": ["quinua"], "useLLM": True,
        })
        check_plan(vegan)
        animal = {"pollo", "pavo", "pescado", "trucha", "huevo", "leche", "yogur", "queso", "tofu", "soya", "nueces"}
        assert not animal.intersection(i["key"] for i in vegan["shopping"])

        call("/v1/meals/generate", {"favorites": ["carne de res"]}, expect=422)
        call("/v1/meals/generate", {"servings": 0}, expect=422)
        call("/v1/meals/generate", {"excluded": ["frutas", "verduras", "legumbres", "avena", "quinua", "kiwicha", "camote"]}, expect=422)

        swapped = call("/v1/meals/swap", {"content": content(plan), "day": 0, "slot": "desayuno"})
        assert swapped["days"][0]["meals"][0]["id"] != plan["days"][0]["meals"][0]["id"]
        assert swapped["days"][1:] == plan["days"][1:]
        check_plan(swapped, 2)

        suggestions = call("/v1/meals/suggestions", {"content": content(swapped), "day": 1})
        assert suggestions["mode"] in ("local", "llm", "mixto")
        assert suggestions["suggestions"]
        for s in suggestions["suggestions"]:
            assert all(i["key"] != "cebolla" for i in s["meal"]["ingredients"])

        tampered = content(swapped)
        tampered["days"] = [list(d) for d in tampered["days"]]
        tampered["days"][0][1] = "lomo_saltado"
        call("/v1/meals/plans", {"title": marker, "content": tampered}, expect=422)

        saved = call("/v1/meals/plans", {"title": marker, "content": content(swapped)})
        plans.append(saved["id"])
        pid = saved["id"]
        key = saved["shopping"][0]["key"]
        call(f"/v1/meals/plans/{pid}/shopping", {"checked": [key]}, method="PUT")
        reopened = call(f"/v1/meals/plans/{pid}")
        assert reopened["checked"] == [key]
        assert reopened["days"] == saved["days"]
        assert any(p["id"] == pid for p in call("/v1/meals/plans")["plans"])

        changed = call("/v1/meals/swap", {"planId": pid, "day": 2, "slot": "snack"})
        assert call(f"/v1/meals/plans/{pid}")["days"] == changed["days"]

        with db() as conn:
            assert conn.execute("SELECT count(*) FROM health.entries WHERE id = ANY(%s)", (entries,)).fetchone()[0] == 3
            assert conn.execute("SELECT count(*) FROM health.meal_plans WHERE id=%s", (pid,)).fetchone()[0] == 1

        call(f"/v1/meals/plans/{pid}", method="DELETE")
        call(f"/v1/meals/plans/{pid}", expect=404)
        for eid in entries:
            call(f"/v1/health-log/entries/{eid}", method="DELETE")
        call(f"/v1/health-log/entries/{first['id']}", expect=404)
        print("fase 4 salud y comidas ok")
    finally:
        with db() as conn:
            conn.execute("DELETE FROM health.entries WHERE id = ANY(%s) OR notes LIKE %s", (entries, "%" + marker + "%"))
            conn.execute("DELETE FROM health.meal_plans WHERE id = ANY(%s) OR title=%s", (plans, marker))


if __name__ == "__main__":
    main()
