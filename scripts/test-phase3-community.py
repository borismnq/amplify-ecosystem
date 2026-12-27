#!/usr/bin/env python3
"""Pruebas de integración de A11 y A15 contra los servicios en ejecución."""

from __future__ import annotations

import hashlib
import hmac
import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest import mock
from urllib import error, request

import psycopg

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "services" / "py" / "events-scraper"))

import scraper  # noqa: E402

WEBHOOKS = os.getenv("WEBHOOK_RELAY_URL", "http://127.0.0.1:4322").rstrip("/")
EVENTS = os.getenv("EVENTS_SCRAPER_URL", "http://127.0.0.1:4323").rstrip("/")


def call(base, path, body=None, method=None, token=None, headers=None, raw=None):
    h = dict(headers or {})
    data = raw
    if body is not None:
        data = json.dumps(body).encode()
        h.setdefault("Content-Type", "application/json")
    if token:
        h["Authorization"] = "Bearer " + token
    req = request.Request(base + path, data=data, headers=h, method=method or ("POST" if data is not None else "GET"))
    try:
        with request.urlopen(req, timeout=90) as res:
            status, content, response_headers = res.status, res.read(), res.headers
    except error.HTTPError as exc:
        status, content, response_headers = exc.code, exc.read(), exc.headers
    try:
        parsed = json.loads(content) if content else None
    except ValueError:
        parsed = content.decode("utf-8", errors="replace")
    return status, parsed, response_headers


def db():
    return psycopg.connect(
        host=os.getenv("PGHOST", "127.0.0.1"),
        user=os.getenv("PGUSER", "postgres"),
        password=os.getenv("PGPASSWORD", "postgres"),
        dbname="db1",
    )


def signature(secret, body):
    return "sha256=" + hmac.new(secret.encode(), body, hashlib.sha256).hexdigest()


class WebhookTests(unittest.TestCase):
    def setUp(self):
        self.inboxes = []
        self.addCleanup(self.cleanup)
        self.inbox = self.create()

    def create(self):
        status, data, _ = call(WEBHOOKS, "/v1/inboxes", {"name": "Prueba integración " + uuid.uuid4().hex[:8]})
        self.assertEqual(status, 201, data)
        self.inboxes.append(data["id"])
        return data

    def cleanup(self):
        if self.inboxes:
            with db() as conn:
                conn.execute("DELETE FROM webhooks.events WHERE inbox_id = ANY(%s)", (self.inboxes,))
                conn.execute("DELETE FROM webhooks.inboxes WHERE id = ANY(%s)", (self.inboxes,))

    def path(self, suffix=""):
        return f"/v1/inboxes/{self.inbox['id']}{suffix}"

    def read(self):
        status, data, _ = call(WEBHOOKS, self.path(), token=self.inbox["managementToken"])
        self.assertEqual(status, 200, data)
        return data

    def test_capture_signatures_and_access(self):
        self.assertEqual(call(WEBHOOKS, "/health")[0], 200)
        other = self.create()
        self.assertNotEqual(other["id"], self.inbox["id"])
        self.assertNotEqual(other["signingSecret"], other["managementToken"])
        self.assertGreaterEqual(len(self.inbox["id"]), 32)

        hook = self.inbox["capturePath"]
        body = '{"evento":"creación"}'.encode()
        sig = signature(self.inbox["signingSecret"], body)
        s, signed, _ = call(WEBHOOKS, hook + "?origen=prueba", raw=body, headers={
            "X-Webhook-Signature": sig, "Content-Type": "application/json", "Authorization": "Bearer privado",
        })
        self.assertEqual(s, 202, signed)
        self.assertEqual(signed["signatureStatus"], "signed")

        s, invalid, _ = call(WEBHOOKS, hook, method="PUT", raw=body, headers={"X-Webhook-Signature": "sha256=" + "0" * 64})
        self.assertEqual(s, 401, invalid)
        s, unsigned, _ = call(WEBHOOKS, hook, method="PATCH", raw=b"sin firma")
        self.assertEqual(s, 202, unsigned)
        s, empty_sig, _ = call(WEBHOOKS, hook, method="DELETE", raw=b"", headers={"X-Webhook-Signature": ""})
        self.assertEqual(s, 401, empty_sig)

        for token in (None, "incorrecto", other["managementToken"], self.inbox["signingSecret"]):
            s, data, _ = call(WEBHOOKS, self.path(), token=token)
            self.assertEqual(s, 401, data)
            self.assertNotIn("events", data)
        self.assertEqual(call(WEBHOOKS, self.path(), method="DELETE")[0], 401)

        events = {e["id"]: e for e in self.read()["events"]}
        self.assertEqual(len(events), 4)
        self.assertEqual(events[signed["id"]]["body"].encode(), body)
        self.assertEqual(events[signed["id"]]["query"], "origen=prueba")
        self.assertEqual(events[signed["id"]]["headers"]["Authorization"], ["[oculto]"])
        self.assertEqual(events[invalid["id"]]["signatureStatus"], "invalid")
        self.assertEqual(events[unsigned["id"]]["signatureStatus"], "unsigned")

        for event, expected in ((signed, 200), (invalid, 401), (unsigned, 401)):
            s, result, _ = call(
                WEBHOOKS, self.path(f"/events/{event['id']}/replay"), {},
                token=self.inbox["managementToken"],
            )
            self.assertEqual(s, 200, result)
            self.assertEqual(result["status"], expected, result)
            self.assertEqual(result["response"]["verified"], expected == 200)

        s, _, _ = call(
            WEBHOOKS, self.path(f"/events/{signed['id']}/replay"), {"url": "http://127.0.0.1/"},
            token=self.inbox["managementToken"],
        )
        self.assertEqual(s, 400)
        s, _, _ = call(
            WEBHOOKS, f"/v1/inboxes/{other['id']}/events/{signed['id']}/replay", {},
            token=other["managementToken"],
        )
        self.assertEqual(s, 404)

        for kind, expected in (("valid", 202), ("invalid", 401), ("unsigned", 202)):
            s, result, _ = call(
                WEBHOOKS, self.path("/test"), {"signature": kind, "body": "prueba"},
                token=self.inbox["managementToken"],
            )
            self.assertEqual(s, 200, result)
            self.assertEqual(result["status"], expected)

        s, _, _ = call(WEBHOOKS, self.path(), method="DELETE", token=self.inbox["managementToken"])
        self.assertEqual(s, 200)
        self.assertEqual(call(WEBHOOKS, hook, raw=b"x")[0], 404)
        with db() as conn:
            count = conn.execute("SELECT count(*) FROM webhooks.events WHERE inbox_id=%s", (self.inbox["id"],)).fetchone()[0]
        self.assertEqual(count, 0)

    def test_limits_and_cross_site(self):
        hook = self.inbox["capturePath"]
        s, _, _ = call(WEBHOOKS, hook, raw=b"x" * (64 * 1024 + 1))
        self.assertEqual(s, 413)
        self.assertEqual(self.read()["events"], [])

        with db() as conn:
            conn.execute(
                """INSERT INTO webhooks.events (inbox_id, received_at, method, body, signature_status)
                   SELECT %s, now() - interval '8 days', 'POST', 'x'::bytea, 'unsigned'""",
                (self.inbox["id"],),
            )
            conn.execute(
                """INSERT INTO webhooks.events (inbox_id, method, body, signature_status)
                   SELECT %s, 'POST', 'x'::bytea, 'unsigned' FROM generate_series(1, 50)""",
                (self.inbox["id"],),
            )
        s, last, _ = call(WEBHOOKS, hook, raw=b"\xff\x00", headers={"Content-Type": "application/octet-stream"})
        self.assertEqual(s, 202, last)
        events = self.read()["events"]
        self.assertEqual(len(events), 50)
        self.assertEqual(events[0]["id"], last["id"])
        self.assertEqual(events[0]["encoding"], "base64")
        with db() as conn:
            count = conn.execute("SELECT count(*) FROM webhooks.events WHERE inbox_id=%s", (self.inbox["id"],)).fetchone()[0]
        self.assertEqual(count, 50)

        for site in ("cross-site", "same-site"):
            s, _, _ = call(WEBHOOKS, hook, raw=b"x", headers={"Sec-Fetch-Site": site})
            self.assertEqual(s, 403)
            s, _, _ = call(WEBHOOKS, "/v1/inboxes", {"name": "bloqueada"}, headers={"Sec-Fetch-Site": site})
            self.assertEqual(s, 403)
        s, _, _ = call(WEBHOOKS, hook, raw=b"x", headers={"Sec-Fetch-Site": "same-origin"})
        self.assertEqual(s, 202)

    def test_rate_limits(self):
        config = {"capacity": 2, "windowMs": 2000, "baseMs": 1000, "maxMs": 4000, "requests": 8}
        s, session, _ = call(WEBHOOKS, "/v1/ratelimit/sessions", config)
        self.assertEqual(s, 201, session)
        base = f"/v1/ratelimit/sessions/{session['id']}"
        try:
            results = {}
            for algorithm in ("token-bucket", "sliding-window", "exponential-backoff"):
                results[algorithm] = []
                for at in (0, 0, 0, 500, 1000, 1500, 3000, 7000):
                    s, data, headers = call(WEBHOOKS, f"{base}/{algorithm}", {"atMs": at})
                    self.assertIn(s, (200, 429), data)
                    self.assertEqual(data["allowed"], s == 200)
                    if s == 429:
                        self.assertGreaterEqual(int(headers["Retry-After"]), 1)
                        self.assertGreater(data["retryAfterMs"], 0)
                    results[algorithm].append(s)
                self.assertEqual(results[algorithm][:3], [200, 200, 429])
                self.assertEqual(call(WEBHOOKS, f"{base}/{algorithm}", {"atMs": 8000})[0], 409)
            self.assertEqual(results["token-bucket"][4], 200)
            self.assertEqual(results["sliding-window"][4], 429)
        finally:
            call(WEBHOOKS, base, method="DELETE")

        for count in (0, 31, 1000):
            s, _, _ = call(WEBHOOKS, "/v1/ratelimit/sessions", {**config, "requests": count})
            self.assertEqual(s, 422)

    def test_database_ping(self):
        binary = os.getenv("WEBHOOK_RELAY_BIN")
        temp = None
        try:
            if not binary:
                if not shutil.which("go"):
                    self.skipTest("Go no está disponible para compilar el comando ping.")
                temp = tempfile.TemporaryDirectory()
                binary = str(Path(temp.name) / "webhook-relay")
                subprocess.run(["go", "build", "-o", binary, "."], cwd=ROOT / "services/go/webhook-relay", check=True)
            ok = subprocess.run([binary, "ping"], capture_output=True, text=True, timeout=40)
            self.assertEqual(ok.returncode, 0, ok.stdout + ok.stderr)
            self.assertIn("db1: ok", ok.stdout)
            self.assertIn("db2: ok", ok.stdout)

            env = os.environ.copy()
            env["DB2_DATABASE_URL"] = "postgresql://postgres:postgres@127.0.0.1:1/db2?sslmode=disable"
            failed = subprocess.run([binary, "ping"], env=env, capture_output=True, text=True, timeout=40)
            self.assertNotEqual(failed.returncode, 0)
            self.assertIn("db1: ok", failed.stdout)
            self.assertIn("db2: error", failed.stderr)
        finally:
            if temp:
                temp.cleanup()


class EventTests(unittest.TestCase):
    def setUp(self):
        self.created = []
        self.marker = "Prueba integración " + uuid.uuid4().hex[:10]
        self.start = (datetime.now(timezone.utc) + timedelta(days=10)).replace(microsecond=0).isoformat()
        path = scraper.snapshot_path()
        self.previous_snapshot = path.read_bytes() if path.exists() else None
        self.addCleanup(self.cleanup)

    def cleanup(self):
        with db() as conn:
            conn.execute(
                "DELETE FROM events.items WHERE id = ANY(%s) OR (source_key='manual' AND data->>'title' LIKE %s)",
                (self.created, self.marker + "%"),
            )
        path = scraper.snapshot_path()
        if self.previous_snapshot is not None:
            path.write_bytes(self.previous_snapshot)
        elif path.exists():
            path.unlink()

    def track(self, result):
        status, data, _ = result
        self.assertEqual(status, 201, data)
        self.created.extend(data["created"])
        return data

    def test_manual_import_and_delete(self):
        self.assertEqual(call(EVENTS, "/health")[0], 200)
        event = {
            "title": self.marker + " Python",
            "start": self.start,
            "city": "Chiclayo",
            "mode": "presencial",
            "description": "Taller de Python, con ejercicios; nivel inicial.\nSegunda línea.",
            "url": "https://example.com/evento",
        }
        data = self.track(call(EVENTS, "/v1/events", event))
        event_id = data["created"][0]
        token = data["deleteToken"]
        found = next(e for e in data["snapshot"]["events"] if e["id"] == event_id)
        self.assertEqual(found["city"], "Chiclayo")
        self.assertEqual(found["topic"], "Desarrollo de software")

        s, calendar, headers = call(EVENTS, f"/v1/events/{event_id}/ics")
        self.assertEqual(s, 200)
        self.assertIn("text/calendar", headers["Content-Type"])
        parsed = scraper.parse_ics(calendar)
        self.assertEqual(parsed[0]["title"], event["title"])
        self.assertEqual(parsed[0]["description"], event["description"])

        duplicate = self.track(call(EVENTS, "/v1/import", {"format": "json", "content": json.dumps([event])}))
        self.assertEqual(duplicate["duplicates"], 1)

        imported = self.track(call(EVENTS, "/v1/import", {
            "format": "json",
            "content": json.dumps({"events": [{**event, "title": self.marker + " JSON", "mode": "online", "city": ""}]}),
        }))
        self.assertEqual(len(imported["created"]), 1)

        ics = calendar.replace(event["title"], self.marker + " ICS")
        # Reemplazar el título puede alterar el plegado; generar un calendario nuevo.
        copied = {**found, "title": self.marker + " ICS"}
        ics = scraper.to_ics(copied)
        imported_ics = self.track(call(EVENTS, "/v1/import", {"format": "ics", "content": ics}))
        self.assertEqual(len(imported_ics["created"]), 1)

        self.assertEqual(call(EVENTS, "/v1/events", {**event, "url": "javascript:alert(1)"})[0], 422)
        self.assertEqual(call(EVENTS, "/v1/import", {"format": "json", "content": "{inválido"})[0], 422)
        self.assertEqual(
            call(EVENTS, "/v1/events", event, headers={"Sec-Fetch-Site": "cross-site"})[0], 403,
        )
        self.assertEqual(call(EVENTS, f"/v1/events/{event_id}", method="DELETE")[0], 401)
        self.assertEqual(call(EVENTS, f"/v1/events/{event_id}", method="DELETE", token="incorrecto")[0], 401)
        s, deleted, _ = call(EVENTS, f"/v1/events/{event_id}", method="DELETE", token=token)
        self.assertEqual(s, 200, deleted)
        self.assertNotIn(event_id, [e["id"] for e in deleted["snapshot"]["events"]])

    def test_ssrf_protection(self):
        urls = [
            "http://127.0.0.1/",
            "http://localhost/",
            "http://[::1]/",
            "http://[::ffff:127.0.0.1]/",
            "http://169.254.169.254/latest/meta-data/",
            "http://10.0.0.1/",
            "http://192.168.1.1/",
            "http://198.18.0.1/",
            "file:///etc/passwd",
            "ftp://example.com/file",
            "http://user:password@example.com/",
        ]
        for url in urls:
            with self.subTest(url=url):
                s, data, _ = call(EVENTS, "/v1/import-url", {"url": url})
                self.assertEqual(s, 422, data)

        # Una redirección desde una dirección pública hacia otra privada debe bloquearse.
        connections = []

        class FakeResponse:
            status = 302

            def getheader(self, name):
                return "http://127.0.0.1/private" if name == "Location" else None

        class FakeConnection:
            def __init__(self, host, port, timeout=None):
                connections.append(host)

            def request(self, *args, **kwargs):
                pass

            def getresponse(self):
                return FakeResponse()

            def close(self):
                pass

        real_resolve = scraper.resolve

        def fake_resolve(host, port, timeout):
            if host == "public.example":
                return ["93.184.216.34"]
            return real_resolve(host, port, timeout)

        with mock.patch.object(scraper.http.client, "HTTPConnection", FakeConnection), \
             mock.patch.object(scraper, "resolve", side_effect=fake_resolve):
            with self.assertRaises(scraper.FetchError):
                scraper.fetch("http://public.example/events")
        self.assertEqual(connections, ["public.example"])

    def test_parsers_and_configuration(self):
        start = self.start
        ld = {
            "@context": "https://schema.org",
            "@graph": [
                {
                    "@type": "Event", "name": "Taller de Python", "startDate": start,
                    "location": {"@type": "Place", "address": {"addressLocality": "Chiclayo", "addressCountry": "PE"}},
                    "url": "https://example.com/python",
                },
                {
                    "@type": "Event", "name": "Taller de Python", "startDate": start,
                    "location": {"@type": "Place", "address": {"addressLocality": "Lima", "addressCountry": "US"}},
                },
            ],
        }
        page = '<html><script type="application/ld+json">' + json.dumps(ld) + "</script></html>"
        source = {"name": "Prueba", "url": "https://example.com/feed", "format": "auto"}
        with mock.patch.object(scraper, "fetch", return_value=(page.encode(), "text/html", source["url"])):
            events, status = scraper.collect_source(source)
        self.assertEqual(status["status"], "ok")
        self.assertEqual(len(events), 1)
        self.assertEqual(events[0]["city"], "Chiclayo")

        rss = f"""<rss version="2.0" xmlns:ev="http://example.com/ev"><channel><item>
        <title>Cloud en Perú</title><link>https://example.com/cloud</link>
        <ev:startdate>{start}</ev:startdate><ev:location>Online</ev:location>
        </item></channel></rss>"""
        parsed = scraper.parse_content(rss)
        self.assertEqual(parsed[0]["mode"], "online")
        self.assertTrue(scraper.relevant(parsed[0], scraper.normalize(parsed[0]), source))

        luma = {"entries": [{"event": {
            "name": "Inteligencia artificial", "start_at": start, "location_type": "zoom",
            "url": "abc", "geo_address_info": {"country_code": "PE"},
        }}]}
        parsed = scraper.parse_content(json.dumps(luma), "luma")
        self.assertEqual(scraper.normalize(parsed[0])["mode"], "online")

        with self.assertRaises(ValueError):
            scraper.parse_content('<!DOCTYPE rss [<!ENTITY x "x">]><rss/>', "rss")

        with mock.patch.dict(os.environ, {"EVENTS_SOURCES": json.dumps([source]), "EVENTS_EXTRA_SOURCES": ""}):
            self.assertEqual(scraper.configured_sources(), [source])
        with mock.patch.dict(os.environ, {"EVENTS_SOURCES": "[]", "EVENTS_EXTRA_SOURCES": ""}):
            self.assertEqual(scraper.configured_sources(), [])

    def test_collection_failure_isolated(self):
        """Ejecuta la recopilación en una base temporal para no alterar los eventos existentes."""
        name = "test_phase3_" + uuid.uuid4().hex[:12]
        admin_args = dict(
            host=os.getenv("PGHOST", "127.0.0.1"),
            user=os.getenv("PGUSER", "postgres"),
            password=os.getenv("PGPASSWORD", "postgres"),
            dbname="postgres",
            autocommit=True,
        )
        from psycopg import sql
        from psycopg.rows import dict_row

        with psycopg.connect(**admin_args) as admin:
            admin.execute(sql.SQL("CREATE DATABASE {}").format(sql.Identifier(name)))
        try:
            def connect(_db="db1"):
                return psycopg.connect(
                    host=admin_args["host"], user=admin_args["user"], password=admin_args["password"],
                    dbname=name, row_factory=dict_row,
                )

            import eco

            with tempfile.TemporaryDirectory() as temp:
                path = Path(temp) / "events.json"
                source = {"name": "Fuente de prueba", "url": "https://example.com/events", "format": "json"}
                content = json.dumps([{
                    "title": "Python Lima", "start": self.start, "city": "Lima", "mode": "presencial",
                }]).encode()
                with mock.patch.object(eco, "connect", connect), mock.patch.object(scraper, "connect", connect), \
                     mock.patch.dict(os.environ, {
                         "EVENTS_SOURCES": json.dumps([source]), "EVENTS_EXTRA_SOURCES": "",
                         "EVENTS_SNAPSHOT_PATH": str(path),
                     }):
                    with connect() as conn:
                        conn.execute((ROOT / "db/db1/003_events.sql").read_text())
                        conn.execute((ROOT / "db/db1/003_events.sql").read_text())

                    with mock.patch.object(scraper, "fetch", side_effect=scraper.FetchError("sin conexión")):
                        failed = scraper.collect()
                    self.assertEqual(failed["status"], "error")
                    self.assertEqual(failed["events"], [])

                    with mock.patch.object(scraper, "fetch", return_value=(content, "application/json", source["url"])):
                        success = scraper.collect()
                    self.assertEqual(success["status"], "ok")
                    self.assertEqual(len(success["events"]), 1)

                    with mock.patch.object(scraper, "fetch", side_effect=scraper.FetchError("sin conexión")):
                        stale = scraper.collect()
                    self.assertEqual(stale["status"], "error")
                    self.assertEqual(len(stale["events"]), 1)
                    self.assertEqual(json.loads(path.read_text())["status"], "error")
        finally:
            with psycopg.connect(**admin_args) as admin:
                admin.execute(sql.SQL("DROP DATABASE {} WITH (FORCE)").format(sql.Identifier(name)))

    @unittest.skipUnless(os.getenv("COMMUNITY_TEST_LIVE") == "1", "Actualización en vivo desactivada; usa COMMUNITY_TEST_LIVE=1.")
    def test_live_refresh(self):
        s, data, _ = call(EVENTS, "/v1/refresh", method="POST")
        self.assertEqual(s, 200, data)
        self.assertIn(data["status"], ("ok", "partial", "error"))
        self.assertIsInstance(data["events"], list)


if __name__ == "__main__":
    unittest.main(verbosity=2)
