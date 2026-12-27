"""Prueba de integración de A07, A10 y A21 contra el orquestador."""

import json
import os
import sys
import urllib.error
import urllib.request
import uuid

import psycopg

BASE = os.getenv("ORCHESTRATOR_URL", os.getenv("AGENTS_URL", "http://127.0.0.1:4319")).rstrip("/")
MARK = "prueba-" + uuid.uuid4().hex[:10]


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
    if status != expect:
        raise AssertionError(f"{path}: se esperaba {expect}, llegó {status}: {content.decode(errors='replace')}")
    if raw:
        return content.decode()
    return json.loads(content) if content else None


def db(name):
    return psycopg.connect(
        host=os.getenv("PGHOST", "127.0.0.1"),
        user=os.getenv("PGUSER", "postgres"),
        password=os.getenv("PGPASSWORD", "postgres"),
        dbname=name,
    )


def sandbox_objects():
    with db("db1") as conn:
        schemas = conn.execute(
            "SELECT nspname FROM pg_namespace WHERE nspname LIKE 'specs_check_%' OR nspname LIKE 'specs_auth_%'"
        ).fetchall()
        roles = conn.execute(
            "SELECT rolname FROM pg_roles WHERE rolname LIKE 'specs_user_%' OR rolname LIKE 'specs_anon_%'"
        ).fetchall()
    return set(schemas), set(roles)


def main():
    sql_ids, voice_ids, product_ids = [], [], []
    try:
        # ---------- A07 ----------
        inferred = call("/v1/sql/infer", {
            "table": "reservas",
            "description": "Tabla de reservas con nombre, correo único, precio, fecha de reserva y teléfono opcional.",
        })
        cols = {c["name"]: c for c in inferred["columns"]}
        assert cols["precio"]["type"] == "numeric", cols
        assert cols["correo"]["unique"] is True, cols
        assert cols["telefono"]["nullable"] is True, cols
        assert cols["fecha_reserva"]["type"] == "date", cols

        before = sandbox_objects()
        table = "t_" + MARK.replace("-", "_")
        first = None
        for target in ("postgres", "amplify"):
            for policy in ("owner", "public_read", "tenant", "private"):
                d = call("/v1/sql/generate", {
                    "table": table,
                    "target": target,
                    "policy": policy,
                    "columns": [
                        {"name": "titulo", "type": "text", "default": "O'Reilly"},
                        {"name": "precio", "type": "numeric", "nullable": True},
                        {"name": "activo", "type": "boolean", "default": "true"},
                    ],
                })
                sql_ids.append(d["id"])
                first = first or d
                text = d["result"]["sql"]
                assert "ENABLE ROW LEVEL SECURITY" in text
                if target == "amplify" and policy != "private":
                    assert '"auth".uid()' in text, text
                high = [f for f in d["result"]["analysis"]["findings"] if f["severity"] == "alta"]
                assert not high, high
                v = call(f"/v1/sql/{d['id']}/validate", {"testRls": True})["result"]["validation"]
                assert v["valid"] and v["rolledBack"] and v["passed"], (target, policy, v)
                assert len(v["checks"]) >= 20

        after = sandbox_objects()
        assert not (after[0] - before[0]) and not (after[1] - before[1]), "Quedaron objetos temporales."
        with db("db1") as conn:
            assert conn.execute("SELECT to_regclass(%s)", ("public." + table,)).fetchone()[0] is None

        only = call(f"/v1/sql/{first['id']}/validate", {"testRls": False})["result"]["validation"]
        assert only["valid"] and not only["checks"]
        downloaded = call(f"/v1/sql/history/{first['id']}/download", raw=True)
        assert downloaded == first["result"]["sql"]
        assert any(x["id"] == first["id"] for x in call("/v1/sql/history")["items"])

        auto = call("/v1/sql/generate", {
            "table": table, "description": "Guardar nombre, correo y cantidad.", "policy": "owner",
        })
        sql_ids.append(auto["id"])
        assert len(auto["result"]["definition"]["columns"]) == 3

        for bad in (
            {"table": "notas; DROP TABLE x", "columns": [{"name": "a"}]},
            {"table": "Notas", "columns": [{"name": "a"}]},
            {"table": "notas\n", "columns": [{"name": "a"}]},
            {"table": "notas", "schemaName": "auth", "columns": [{"name": "a"}]},
            {"table": "notas", "columns": [{"name": "a\"b"}]},
            {"table": "notas", "columns": [{"name": "owner_id"}]},
            {"table": "notas", "columns": [{"name": "a"}, {"name": "a"}]},
            {"table": "notas", "columns": [{"name": "a", "type": "text); DROP TABLE x;--"}]},
            {"table": "notas", "columns": [{"name": "a", "type": "integer", "default": "1; DROP TABLE x"}]},
            {"table": "notas", "appRole": "public", "columns": [{"name": "a"}]},
        ):
            call("/v1/sql/generate", bad, expect=422)

        unsafe = """-- DROP TABLE comentario;
CREATE TABLE public.clientes (id bigint PRIMARY KEY, nota text DEFAULT 'TRUNCATE; DROP TABLE x');
CREATE TABLE public.pedidos (id bigint PRIMARY KEY);
ALTER TABLE public.pedidos ENABLE ROW LEVEL SECURITY;
CREATE POLICY todos ON public.pedidos FOR ALL USING (true);
UPDATE public.clientes SET nota = 'x';
DELETE FROM public.pedidos WHERE id = 1;
DROP TABLE public.antiguos;
/* DROP TABLE otro; */
"""
        a = call("/v1/sql/analyze", {"title": MARK, "sql": unsafe})
        sql_ids.append(a["id"])
        findings = a["result"]["findings"]
        codes = [f["code"] for f in findings]
        assert any(f["code"] == "missing_rls" and f["table"] == "public.clientes" for f in findings), findings
        assert "permissive_write" in codes, findings
        assert codes.count("unfiltered_write") == 1, findings
        assert codes.count("drop_object") == 1, findings
        assert "truncate" not in codes, findings
        call(f"/v1/sql/{a['id']}/validate", {}, expect=422)
        call("/v1/sql/analyze", {"sql": "SELECT 'sin cerrar"}, expect=422)
        call("/v1/sql/analyze", {"sql": "-- solo comentario"}, expect=422)

        # ---------- A10 ----------
        idea = (
            "Quiero una aplicación para estudiantes que permita registrar tareas, "
            "buscar tareas por curso y enviar recordatorios. ¿Funcionará en móviles?"
        )
        v = call("/v1/voice-specs", {"title": MARK, "idea": idea, "constraints": "Usar PostgreSQL"})
        voice_ids.append(v["id"])
        vr = v["result"]
        assert vr["brief"]["summary"] and vr["useCases"] and len(vr["tickets"]) >= 3
        assert vr["markdown"].startswith(f"# {MARK}")
        assert any("Registrar tareas" == t["title"] for t in vr["tickets"]) or v["mode"] != "local"
        assert call(f"/v1/voice-specs/{v['id']}")["id"] == v["id"]
        assert call(f"/v1/voice-specs/{v['id']}/download", raw=True) == vr["markdown"]
        assert any(x["id"] == v["id"] for x in call("/v1/voice-specs")["items"])
        call("/v1/voice-specs", {"idea": "          "}, expect=422)
        simple = call("/v1/voice-specs", {"idea": "Necesito un sistema para gestionar inventario de mi tienda."})
        voice_ids.append(simple["id"])
        assert simple["result"]["tickets"]

        # ---------- A21 ----------
        p = call(f"/v1/voice-specs/{v['id']}/send", {})
        product_ids.append(p["id"])
        assert p["source"] == "A10" and p["sourceId"] == v["id"]
        assert p["content"]["tickets"] == vr["tickets"]
        with db("db2") as conn:
            assert conn.execute("SELECT count(*) FROM product.projects WHERE id=%s", (p["id"],)).fetchone()[0] == 1

        imported = call("/v1/product-specs", {"source": "markdown", "markdown": vr["markdown"]})
        product_ids.append(imported["id"])
        assert imported["content"]["tickets"] == vr["tickets"], imported["content"]["tickets"]
        assert imported["content"]["brief"] == vr["brief"]

        generic = call("/v1/product-specs", {
            "source": "markdown",
            "markdown": (
                f"# {MARK}\n\n## Problem\nEl inventario se lleva en papel.\n\n"
                "## Features\n- Registrar productos\n\n"
                "## Backlog\n### Crear inventario\n- Priority: high\n- [x] Guardar productos\n\n"
                "## Open questions\n- ¿Cuántos almacenes hay?\n\n"
                "## Diseño\nUsar colores sobrios.\n"
            ),
        })
        product_ids.append(generic["id"])
        gc = generic["content"]
        assert gc["tickets"][0]["priority"] == "alta" and gc["tickets"][0]["acceptance"][0]["done"]
        assert gc["questions"][0]["text"] == "¿Cuántos almacenes hay?"
        assert "Usar colores sobrios." in gc["notes"]

        manual = call("/v1/product-specs", {"source": "manual", "title": MARK + " manual"})
        product_ids.append(manual["id"])
        assert not manual["readiness"]["ready"]
        path = f"/v1/product-specs/{manual['id']}"
        call(path + "/status", {"status": "listo", "version": manual["version"]}, method="PATCH", expect=422)
        call(path + "/refine", {"version": manual["version"]}, expect=422)

        content = manual["content"]
        content["brief"]["summary"] = "Una aplicación para registrar libros prestados entre vecinos del barrio."
        content["brief"]["audience"] = "Vecinos"
        saved = call(path, {
            "title": manual["title"], "status": "en_revision", "content": content, "version": manual["version"],
        }, method="PUT")
        call(path, {
            "title": "Versión antigua", "status": "borrador", "content": content, "version": manual["version"],
        }, method="PUT", expect=409)

        refined = call(path + "/refine", {"version": saved["version"], "instructions": "Debe funcionar sin conexión."})
        assert refined["content"]["tickets"]
        assert refined["content"]["brief"]["summary"] == content["brief"]["summary"] or refined["mode"] == "llm"

        content = refined["content"]
        for qq in content["questions"]:
            qq["resolved"] = True
            qq["answer"] = "Decisión acordada."
        content["tickets"][0]["status"] = "completado"
        content["tickets"][0]["acceptance"][0]["done"] = True
        ready = call(path, {
            "title": MARK + " editado", "status": "listo", "content": content, "version": refined["version"],
        }, method="PUT")
        assert ready["status"] == "listo" and ready["readiness"]["ready"], ready["readiness"]

        exported = call(path + "/download", raw=True)
        assert "Instrucciones para Grok Build" in exported
        assert "- [x]" in exported and "Decisión acordada." in exported
        assert call(path)["content"]["tickets"][0]["status"] == "completado"

        content["questions"].append({"text": "¿Se necesita una app móvil?", "resolved": False, "answer": ""})
        reopened = call(path, {
            "title": ready["title"], "status": "listo", "content": content, "version": ready["version"],
        }, method="PUT")
        assert reopened["status"] == "en_revision"
        archived = call(path + "/status", {"status": "archivado", "version": reopened["version"]}, method="PATCH")
        assert archived["status"] == "archivado"

        # ---------- Protección entre sitios ----------
        for endpoint, body in (
            ("/v1/sql/analyze", {"sql": "SELECT 1;"}),
            ("/v1/voice-specs", {"idea": idea}),
            ("/v1/product-specs", {"source": "manual", "title": MARK}),
            (f"/v1/voice-specs/{v['id']}/send", {}),
        ):
            call(endpoint, body, headers={"Sec-Fetch-Site": "cross-site"}, expect=403)
        call(path, method="DELETE", headers={"Sec-Fetch-Site": "same-site"}, expect=403)

        call(path, method="DELETE")
        call(path, expect=404)
        call(f"/v1/voice-specs/{v['id']}", method="DELETE")
        call(f"/v1/sql/history/{first['id']}", method="DELETE")
        # Borrar el origen público no elimina la copia personal.
        assert call(f"/v1/product-specs/{p['id']}")["id"] == p["id"]
        print("fase 3 especificaciones ok")
    finally:
        with db("db1") as conn:
            conn.execute("DELETE FROM specs.sql_history WHERE id = ANY(%s)", (sql_ids,))
            conn.execute("DELETE FROM specs.voice_specs WHERE id = ANY(%s)", (voice_ids,))
        with db("db2") as conn:
            conn.execute("DELETE FROM product.projects WHERE id = ANY(%s)", (product_ids,))


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:  # noqa: BLE001
        print(f"ERROR: {exc}", file=sys.stderr)
        raise
