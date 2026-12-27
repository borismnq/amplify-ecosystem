"""Pruebas de integración de A18 y A20. Elimina únicamente los datos que crea."""

from __future__ import annotations

import json
import os
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
from pathlib import Path
from unittest import mock

import psycopg

ROOT = Path(__file__).resolve().parent.parent
COACH = os.getenv("COACH_URL", os.getenv("AGENT_ORCHESTRATOR_URL", "http://127.0.0.1:4319")).rstrip("/")
READING = os.getenv("READING_URL", os.getenv("RAG_INDEXER_URL", "http://127.0.0.1:4318")).rstrip("/")


def call(base, path, body=None, method=None, headers=None, expect=200):
    data = None if body is None else json.dumps(body).encode()
    req = urllib.request.Request(
        base + path,
        data=data,
        method=method or ("GET" if body is None else "POST"),
        headers={"Content-Type": "application/json", **(headers or {})},
    )
    try:
        with urllib.request.urlopen(req, timeout=120) as res:
            status, raw = res.status, res.read()
    except urllib.error.HTTPError as exc:
        status, raw = exc.code, exc.read()
    expected = (expect,) if isinstance(expect, int) else expect
    if status not in expected:
        raise AssertionError(f"{path}: se esperaba {expect}, llegó {status}: {raw.decode(errors='replace')}")
    return json.loads(raw) if raw else None


def db():
    return psycopg.connect(
        host=os.getenv("PGHOST", "127.0.0.1"),
        user=os.getenv("PGUSER", "postgres"),
        password=os.getenv("PGPASSWORD", "postgres"),
        dbname="db2",
    )


def test_extraction_and_security():
    """Comprueba extracción, redirecciones y fijación de IP sin acceder a redes privadas."""
    sys.path.insert(0, str(ROOT / "services" / "py" / "rag-indexer"))
    import reading

    html = b"""<html><head><title>Titulo de prueba</title><script>secreto()</script></head>
    <body><nav>Menu</nav><article><h1>Articulo</h1><p>Este es un articulo de prueba sobre sistemas distribuidos.
    Las colas permiten procesar mensajes de forma asincrona y los consumidores deben ser idempotentes.
    Ademas, conviene registrar errores y medir la latencia de cada servicio.</p></article><footer>Pie</footer></body></html>"""
    title, content = reading.extract(html, "text/html", "utf-8", "https://example.com/")
    assert title == "Titulo de prueba", title
    assert "sistemas distribuidos" in content
    assert "secreto" not in content and "Menu" not in content and "Pie" not in content

    for address in (
        "127.0.0.1", "10.0.0.1", "172.16.0.1", "192.168.1.1", "169.254.169.254",
        "100.64.0.1", "0.0.0.0", "224.0.0.1", "::1", "fc00::1", "fe80::1",
        "::ffff:127.0.0.1", "64:ff9b::a00:1", "2002:7f00:1::",
    ):
        assert not reading.public_ip(address), address
    assert reading.public_ip("8.8.8.8")
    assert reading.public_ip("2606:4700:4700::1111")

    class Response:
        def __init__(self, status, headers, body=b""):
            self.status = status
            self.headers = headers
            self.body = body

        def getheader(self, name):
            return self.headers.get(name)

        def read1(self, size):
            chunk, self.body = self.body[:size], self.body[size:]
            return chunk

        def close(self):
            pass

    class Dummy:
        def close(self):
            pass

        def cancel(self):
            pass

    connections = []

    def scenario(responses, dns):
        connections.clear()

        def resolve(host, port, deadline):
            return [dns[host]]

        def request(scheme, host, port, ip, target, deadline, accept):
            connections.append((host, ip))
            dummy = Dummy()
            return dummy, responses.pop(0), dummy, {"sock": dummy, "expired": False}

        with mock.patch.object(reading, "system_resolve", side_effect=resolve), mock.patch.object(
            reading, "pinned_request", side_effect=request
        ):
            return reading.fetch_article("https://public.example/articulo")

    ok = Response(200, {"Content-Type": "text/html; charset=utf-8"}, html)
    result = scenario([ok], {"public.example": "8.8.8.8"})
    assert result["title"] == "Titulo de prueba"
    assert connections == [("public.example", "8.8.8.8")]

    redirect = Response(302, {"Location": "http://internal.example/admin"})
    try:
        scenario([redirect], {"public.example": "8.8.8.8", "internal.example": "169.254.169.254"})
        raise AssertionError("Se permitió una redirección a una dirección privada.")
    except reading.BlockedURL:
        assert len(connections) == 1

    large = Response(200, {"Content-Type": "text/plain"}, b"a" * (reading.MAX_BYTES + 1))
    try:
        scenario([large], {"public.example": "8.8.8.8"})
        raise AssertionError("Se permitió una respuesta demasiado grande.")
    except reading.FetchError:
        pass

    with mock.patch.object(reading, "system_resolve", return_value=["8.8.8.8", "127.0.0.1"]):
        try:
            reading.resolve_public("mixed.example", 443, time.monotonic() + 5)
            raise AssertionError("Se permitió un DNS con direcciones privadas.")
        except reading.BlockedURL:
            pass


def main():
    marker = "prueba-learning-" + uuid.uuid4().hex[:12]
    jobs, sessions, articles, briefs, notes = [], [], [], [], []
    try:
        test_extraction_and_security()

        with db() as conn:
            cv = conn.execute("SELECT body FROM career.master_cv WHERE id=1").fetchone()
            job = conn.execute(
                """INSERT INTO career.jobs (title, company, description, status)
                   VALUES (%s, 'Empresa de prueba', %s, 'entrevista') RETURNING id""",
                (marker, "Buscamos experiencia con Kubernetes, Terraform, Rust y MCP para construir servicios."),
            ).fetchone()[0]
            discarded = conn.execute(
                """INSERT INTO career.jobs (title, company, description, status)
                   VALUES (%s, 'Empresa de prueba', 'Vacante descartada de prueba', 'descartada') RETURNING id""",
                (marker + "-descartada",),
            ).fetchone()[0]
        jobs.extend([job, discarded])

        # A18
        listing = call(COACH, "/v1/coach/jobs")
        selected = next(j for j in listing["jobs"] if j["id"] == job)
        sys.path.insert(0, str(ROOT / "services" / "py" / "common"))
        from eco import skills

        expected_gaps = [s for s in ["Kubernetes", "Terraform", "Rust", "MCP"] if s not in skills(cv[0] if cv else "")]
        assert set(selected["gaps"]) == set(expected_gaps), selected

        for category in ("system", "coding", "ai", "mixed"):
            s = call(COACH, "/v1/coach/sessions", {"jobId": job, "category": category, "count": 4})
            sessions.append(s["id"])
            assert s["total"] == 4 and len(s["questions"]) == 1
            assert s["questions"][0]["feedback"] is None
            assert "reference" not in s["questions"][0]
            if category != "mixed":
                assert s["questions"][0]["category"] == category
            if expected_gaps:
                assert s["questions"][0]["focus"] in expected_gaps, s

        sid = sessions[0]
        path = f"/v1/coach/sessions/{sid}"
        s = call(COACH, path + "/hint", {"index": 0})
        assert len(s["questions"][0]["hints"]) == 1
        call(COACH, path + "/draft", {"index": 0, "draft": "Borrador de mi respuesta"}, method="PUT")
        resumed = call(COACH, path)
        assert resumed["questions"][0]["draft"] == "Borrador de mi respuesta"
        assert len(resumed["questions"][0]["hints"]) == 1
        call(COACH, path + "/next", {"index": 0}, expect=409)
        call(COACH, path + "/save", {}, expect=409)
        call(COACH, path + "/answer", {"index": 0, "answer": "   "}, expect=422)

        good = (
            "Usaría Deployments de Kubernetes con Services e Ingress. Definiría límites de CPU y memoria "
            "y escalado automático, porque el tráfico cambia. Configuraría sondas de disponibilidad y "
            "secretos con RBAC, por ejemplo en un despliegue progresivo con rollback."
        )
        s = call(COACH, path + "/answer", {"index": 0, "answer": good})
        f = s["questions"][0]["feedback"]
        assert f["rubric"] and f["reference"] and isinstance(f["strengths"], list) and isinstance(f["missing"], list)
        assert 0 <= f["score"] <= 100
        if f["mode"] == "local":
            assert f["score"] > 0 and f["strengths"], f
        call(COACH, path + "/answer", {"index": 0, "answer": good}, expect=409)

        for i in range(4):
            if i > 0:
                s = call(COACH, path + "/answer", {"index": i, "answer": "No lo sé."})
                if s["questions"][i]["feedback"]["mode"] == "local":
                    assert s["questions"][i]["feedback"]["score"] == 0
            s = call(COACH, path + "/next", {"index": i})
        assert s["status"] == "finished", s
        assert s["report"]["answered"] == 4 and s["report"]["hints"] == 1
        assert s["noteId"] is None

        s = call(COACH, path + "/save", {})
        assert s["noteId"]
        notes.append(s["noteId"])
        again = call(COACH, path + "/save", {})
        assert again["noteId"] == s["noteId"]
        with db() as conn:
            note = conn.execute("SELECT title, body FROM brain.notes WHERE id=%s", (s["noteId"],)).fetchone()
            assert note and len(note[1]) <= 20000

        history = call(COACH, "/v1/coach/sessions")["sessions"]
        assert any(h["id"] == sid and h["status"] == "finished" for h in history)
        assert any(h["id"] == sessions[1] and h["status"] == "active" for h in history)

        general = call(COACH, "/v1/coach/sessions", {"category": "ai", "count": 10})
        sessions.append(general["id"])
        assert general["job"] is None and general["total"] == 10
        call(COACH, "/v1/coach/sessions", {"category": "ai", "count": 0}, expect=422)
        call(COACH, "/v1/coach/sessions", {"category": "otra", "count": 1}, expect=422)
        call(COACH, "/v1/coach/sessions", {"category": "ai"}, headers={"Sec-Fetch-Site": "cross-site"}, expect=403)

        call(COACH, path, method="DELETE")
        call(COACH, path, expect=404)

        # A20
        for unsafe in (
            "http://127.0.0.1:4318/health",
            "http://localhost/",
            "http://169.254.169.254/latest/meta-data/",
            "http://10.0.0.1/",
            "http://[::1]/",
            "http://[::ffff:127.0.0.1]/",
            "file:///etc/passwd",
            "ftp://example.com/file",
        ):
            call(READING, "/v1/reading/articles", {"url": unsafe}, expect=422)

        content = (
            f"Artículo {marker} sobre Kubernetes. Kubernetes administra contenedores y distribuye las cargas "
            "entre varios servidores. Las sondas de disponibilidad permiten retirar instancias que presentan fallas. "
            "El escalado automático ajusta la cantidad de réplicas según el consumo de CPU. "
        )
        url = f"https://example.com/{marker}"
        a = call(READING, "/v1/reading/articles", {"url": url + "?utm_source=prueba#inicio", "title": marker, "content": content})
        articles.append(a["id"])
        assert a["status"] == "unread" and a["source"] == "manual"
        assert a["summary"] and "Kubernetes" in a["topics"], a
        assert a["indexStatus"] == "indexed" and a["noteId"], a
        notes.append(a["noteId"])
        with db() as conn:
            note = conn.execute("SELECT title, body FROM brain.notes WHERE id=%s", (a["noteId"],)).fetchone()
            assert note and marker in note[0] and url in note[1]

        call(READING, "/v1/reading/articles", {"url": url, "content": content + " Otro texto."}, expect=409)
        call(READING, "/v1/reading/articles", {"content": content}, expect=409)
        again = call(READING, f"/v1/reading/articles/{a['id']}/index", {})
        assert again["noteId"] == a["noteId"]

        long_content = (f"Contenido extenso {marker}. " + "Los sistemas distribuidos necesitan monitoreo continuo. " * 500)
        b = call(READING, "/v1/reading/articles", {"title": marker + "-largo", "content": long_content})
        articles.append(b["id"])
        assert b["indexStatus"] == "indexed", b
        notes.append(b["noteId"])
        with db() as conn:
            length = conn.execute("SELECT length(body) FROM brain.notes WHERE id=%s", (b["noteId"],)).fetchone()[0]
            assert length <= 20000

        # Simular una indexación fallida para comprobar el reintento.
        with db() as conn:
            conn.execute("DELETE FROM brain.notes WHERE id=%s", (b["noteId"],))
            conn.execute(
                """UPDATE learning.articles SET index_status='failed', index_error='Fallo simulado',
                   index_payload=NULL, index_baseline=NULL WHERE id=%s""",
                (b["id"],),
            )
        retried = call(READING, f"/v1/reading/articles/{b['id']}/index", {})
        assert retried["indexStatus"] == "indexed" and retried["noteId"], retried
        notes.append(retried["noteId"])

        if os.getenv("TEST_WEB", "1") == "1":
            web_url = os.getenv("TEST_WEB_URL", "https://example.com/") 
            # Añadir un parámetro único evita conflictos con lecturas existentes del usuario.
            sep = "&" if "?" in web_url else "?"
            web = call(READING, "/v1/reading/articles", {"url": web_url + sep + marker + "=1"}, expect=(200, 409))
            if "id" in web:
                articles.append(web["id"])
                if web.get("noteId"):
                    notes.append(web["noteId"])
                assert web["source"] == "web" and len(web["content"]) >= 40, web
                assert web["indexStatus"] == "indexed", web
            else:
                # El mismo destino puede existir ya; se conserva el artículo del usuario.
                print("Aviso: la página web de prueba ya existía en la cola.")

        ap = f"/v1/reading/articles/{a['id']}"
        for status in ("read", "archived", "unread"):
            changed = call(READING, ap, {"status": status}, method="PATCH")
            assert changed["status"] == status
            filtered = call(READING, "/v1/reading/articles?" + urllib.parse.urlencode({"status": status, "q": marker}))
            assert any(x["id"] == a["id"] for x in filtered["articles"])
        call(READING, ap, {"status": "otro"}, method="PATCH", expect=422)
        call(READING, ap, {"status": "read"}, method="PATCH", headers={"Sec-Fetch-Site": "cross-site"}, expect=403)
        call(READING, ap, method="DELETE", headers={"Sec-Fetch-Site": "same-site"}, expect=403)

        call(READING, f"/v1/reading/articles/{b['id']}", {"status": "read"}, method="PATCH")
        brief = call(READING, "/v1/reading/briefs", {
            "context": marker + " contexto personal",
            "includePersonal": True,
            "timezone": "America/Lima",
        })
        briefs.append(brief["id"])
        assert any(x["id"] == a["id"] for x in brief["unread"])
        assert any(x["id"] == b["id"] for x in brief["recent"])
        assert any(j["id"] == job for j in brief["jobs"])
        assert not any(j["id"] == discarded for j in brief["jobs"])
        assert marker in brief["context"] and brief["summary"]
        saved = call(READING, "/v1/reading/briefs")["briefs"]
        assert any(x["id"] == brief["id"] for x in saved)
        with db() as conn:
            assert conn.execute("SELECT count(*) FROM learning.daily_briefs WHERE id=%s", (brief["id"],)).fetchone()[0] == 1

        plain = call(READING, "/v1/reading/briefs", {})
        briefs.append(plain["id"])
        assert plain["personal"] == [] and plain["context"] == ""

        call(READING, ap + "?deleteNote=true", method="DELETE")
        call(READING, f"/v1/reading/articles/{b['id']}", method="DELETE")
        with db() as conn:
            assert conn.execute("SELECT count(*) FROM brain.notes WHERE id=%s", (a["noteId"],)).fetchone()[0] == 0
            assert conn.execute("SELECT count(*) FROM brain.notes WHERE id=%s", (retried["noteId"],)).fetchone()[0] == 1
        call(READING, ap, expect=404)
        print("fase 3 aprendizaje ok")
    finally:
        with db() as conn:
            # Recuperar registros creados si una solicitud falló después de guardar.
            for table, target in (("learning.articles", articles),):
                rows = conn.execute(
                    f"SELECT id, note_id FROM {table} WHERE title LIKE %s OR content LIKE %s",
                    (marker + "%", "%" + marker + "%"),
                ).fetchall()
                for row_id, note_id in rows:
                    if row_id not in target:
                        target.append(row_id)
                    if note_id and note_id not in notes:
                        notes.append(note_id)
            for table in ("learning.coach_sessions", "learning.articles"):
                ids = sessions if table.endswith("coach_sessions") else articles
                rows = conn.execute(f"SELECT note_id FROM {table} WHERE id = ANY(%s)", (ids,)).fetchall()
                notes.extend(r[0] for r in rows if r[0] and r[0] not in notes)
            conn.execute("DELETE FROM learning.coach_sessions WHERE id = ANY(%s)", (sessions,))
            conn.execute("DELETE FROM learning.articles WHERE id = ANY(%s)", (articles,))
            conn.execute("DELETE FROM learning.daily_briefs WHERE id = ANY(%s)", (briefs,))
            conn.execute("DELETE FROM brain.notes WHERE id = ANY(%s)", (notes,))
            conn.execute("DELETE FROM career.jobs WHERE id = ANY(%s)", (jobs,))


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:  # noqa: BLE001
        print(f"ERROR: {exc}", file=sys.stderr)
        raise
