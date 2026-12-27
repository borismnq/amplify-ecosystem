"""A15: recopilación de eventos tecnológicos en Perú y generación de una copia estática."""

from __future__ import annotations

import argparse
import hashlib
import html
import http.client
import ipaddress
import json
import os
import re
import secrets
import socket
import ssl
import sys
import tempfile
import threading
import time
import zlib
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, timedelta, timezone
from email.utils import parsedate_to_datetime
from html.parser import HTMLParser
from pathlib import Path
from typing import Any, Literal
from urllib.parse import quote, urljoin, urlsplit, urlunsplit
from xml.etree import ElementTree
from zoneinfo import ZoneInfo

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / "services" / "py" / "common"))

from fastapi import HTTPException, Request  # noqa: E402
from fastapi.responses import Response  # noqa: E402
from pydantic import BaseModel, Field  # noqa: E402

from eco import connect, jsonb, make_app, norm, one, query  # noqa: E402

try:
    LIMA = ZoneInfo("America/Lima")
except Exception:  # noqa: BLE001
    LIMA = timezone(timedelta(hours=-5))

MAX_FETCH = 4 * 1024 * 1024
MAX_IMPORT = 240_000
MAX_EVENTS = 300
FETCH_SECONDS = 12
LOCK_ID = 150015

# En CI se puede indicar una única URL de conexión para db1, igual que en webhook-relay.
if os.getenv("DB1_DATABASE_URL"):
    import eco

    _local_connect = eco.connect

    def _configured_connect(db: str = "db1"):
        if db == "db1":
            import psycopg
            from psycopg.rows import dict_row

            return psycopg.connect(os.environ["DB1_DATABASE_URL"], row_factory=dict_row, connect_timeout=10)
        return _local_connect(db)

    eco.connect = _configured_connect
    connect = _configured_connect

DEFAULT_SOURCES = [
    {
        "name": "Luma · Lima",
        "url": "https://api.lu.ma/discover/get-paginated-events?pagination_limit=50&latitude=-12.0464&longitude=-77.0428",
        "format": "luma",
    },
    {
        "name": "Luma · Chiclayo",
        "url": "https://api.lu.ma/discover/get-paginated-events?pagination_limit=50&latitude=-6.7714&longitude=-79.8409",
        "format": "luma",
    },
    {
        "name": "Meetup · Tecnología en Lima",
        "url": "https://www.meetup.com/find/?location=pe--Lima&source=EVENTS&categoryId=546",
        "format": "jsonld",
    },
    {
        "name": "Meetup · Chiclayo",
        "url": "https://www.meetup.com/find/?location=pe--Chiclayo&source=EVENTS&categoryId=546",
        "format": "jsonld",
    },
    {
        "name": "Meetup · AWS User Group Peru",
        "url": "https://www.meetup.com/awsperu/events/ical/",
        "format": "ics",
        "organizer": "AWS User Group Peru",
    },
    {
        "name": "Meetup · AWS Girls Perú",
        "url": "https://www.meetup.com/aws-girls-peru/events/ical/",
        "format": "ics",
        "organizer": "AWS Girls Perú",
    },
    {
        "name": "Eventbrite · Tecnología en Lima",
        "url": "https://www.eventbrite.com/d/peru--lima/technology/",
        "format": "jsonld",
    },
    {
        "name": "Eventbrite · Tecnología en Chiclayo",
        "url": "https://www.eventbrite.com/d/peru--chiclayo/technology/",
        "format": "jsonld",
    },
    {
        "name": "Eventbrite · Tecnología en Perú",
        "url": "https://www.eventbrite.com/d/peru/technology/",
        "format": "jsonld",
    },
    {
        "name": "Google Developer Groups",
        "url": "https://gdg.community.dev/api/search/event/?q=Peru&status=Upcoming",
        "format": "gdg",
    },
]

FORMATS = {"auto", "json", "jsonld", "luma", "gdg", "ics", "rss"}

TOPICS = [
    ("Inteligencia artificial", ["ia", "ai", "inteligencia artificial", "artificial intelligence", "machine learning",
                                  "aprendizaje automático", "llm", "llms", "agentes", "agent", "agents", "agentic",
                                  "gemini", "chatgpt", "claude", "claude code", "genai", "deep learning", "vibe coder",
                                  "vibe coders", "super intelligence", "ai agents"]),
    ("Ciberseguridad", ["ciberseguridad", "cybersecurity", "cyber", "seguridad informática", "hacking", "hacker",
                        "hackers", "owasp", "infosec", "pentesting", "security"]),
    ("Cloud y DevOps", ["cloud", "nube", "aws", "azure", "gcp", "google cloud", "devops", "kubernetes", "docker",
                        "serverless", "terraform", "platform engineering", "linux", "re:invent", "ci/cd"]),
    ("Datos", ["data", "datos", "data science", "ciencia de datos", "analytics", "analítica", "sql", "postgresql",
               "big data", "power bi", "business intelligence"]),
    ("Desarrollo de software", ["programación", "programming", "programadores", "developer", "developers",
                                "desarrollador", "desarrolladores", "desarrollo de software", "software", "python",
                                "javascript", "typescript", "java", "golang", "react", "flutter", "android", "ios",
                                ".net", "dotnet", "hackathon", "hackatón", "coding", "coder", "coders", "code",
                                "web development", "desarrollo web", "open source", "código abierto", "devfest",
                                "gdg", "api", "apis", "backend", "frontend", "full stack", "rust", "power platform"]),
    ("Robótica y hardware", ["robótica", "robotics", "robot", "robots", "iot", "arduino", "electrónica",
                             "hardware", "ftth", "telecomunicaciones", "blockchain", "web3", "criptomonedas"]),
    ("Producto y startups", ["startup", "startups", "tech", "tecnología", "tecnologías", "technology",
                             "technologies", "tecnológico", "tecnológica", "innovación", "innovation", "fintech",
                             "ux", "ui/ux", "diseño de producto", "product management", "transformación digital",
                             "digital transformation", "founders", "fundadores"]),
]

LIMA_PLACES = [
    "lima", "miraflores", "san isidro", "san borja", "barranco", "surco", "santiago de surco", "la molina",
    "magdalena del mar", "magdalena", "san miguel", "surquillo", "lince", "jesús maría", "pueblo libre",
    "chorrillos", "ate", "san juan de lurigancho", "san juan de miraflores", "los olivos", "breña",
    "independencia", "villa el salvador", "la victoria", "rímac", "callao", "santa anita", "cercado de lima",
]
LAMBAYEQUE_PLACES = ["chiclayo", "lambayeque", "pimentel", "ferreñafe", "josé leonardo ortiz", "la victoria chiclayo"]
OTHER_CITIES = [
    "Arequipa", "Trujillo", "Cusco", "Cuzco", "Piura", "Chimbote", "Nuevo Chimbote", "Huancayo", "Iquitos",
    "Tacna", "Cajamarca", "Pucallpa", "Ayacucho", "Ica", "Puno", "Juliaca", "Tarapoto", "Huaraz", "Huánuco",
    "Chachapoyas", "Tumbes", "Moquegua", "Abancay", "Huancavelica", "Cerro de Pasco", "Puerto Maldonado",
    "Moyobamba", "Sullana",
]
PERU_WORDS = ["perú", "peru", "peruano", "peruana", "peruanos", "peruanas", "peruvian", "lima", "chiclayo", "lambayeque"]


def any_word(text: str, words: list[str]) -> bool:
    t = norm(text)
    return any(
        re.search(r"(?<![a-z0-9])" + re.escape(norm(w)) + r"(?![a-z0-9])", t)
        for w in words
    )


def clean_text(value: Any, limit: int = 4000) -> str:
    if value is None:
        return ""
    if not isinstance(value, (str, int, float)):
        return ""
    text = html.unescape(str(value))
    text = re.sub(r"(?is)<(script|style).*?>.*?</\1>", " ", text)
    text = re.sub(r"(?i)<br\s*/?>|</p>|</div>|</li>", "\n", text)
    text = re.sub(r"<[^>]+>", "", text)
    text = text.replace("\x00", "")
    text = re.sub(r"[ \t\r\f\v]+", " ", text)
    text = re.sub(r"\n\s*\n+", "\n\n", text)
    return text.strip()[:limit]


def plain_markdown(text: str) -> str:
    text = re.sub(r"\\([\\`*_{}\[\]()#+\-.!>])", r"\1", text)
    text = re.sub(r"!?\[([^\]]+)\]\((https?://[^)\s]+)\)", r"\1 (\2)", text)
    text = re.sub(r"\*\*(.+?)\*\*|__(.+?)__", lambda m: m.group(1) or m.group(2), text)
    text = re.sub(r"(?m)^\s{0,3}#{1,6}\s+", "", text)
    text = re.sub(r"(?m)^\s*(?:-{3,}|\*{3,}|_{3,})\s*$", "", text)
    text = re.sub(r"(?m)^(\s*)[*+]\s+", r"\1• ", text)
    return re.sub(r"\n{3,}", "\n\n", text).strip()


def safe_link(value: Any, base: str = "") -> str:
    if not isinstance(value, str) or not value.strip():
        return ""
    value = value.strip()
    if base:
        value = urljoin(base, value)
    try:
        p = urlsplit(value)
        if p.scheme.lower() in ("http", "https") and p.hostname and not p.username and not p.password:
            if len(value) <= 2000 and not any(ord(c) < 32 for c in value):
                return value
    except ValueError:
        pass
    return ""


# ---------- Descarga con protección contra SSRF ----------

class FetchError(ValueError):
    pass


BLOCKED_V6 = [
    ipaddress.ip_network(n)
    for n in ("64:ff9b::/96", "64:ff9b:1::/48", "2002::/16", "2001::/32", "2001:db8::/32", "100::/64", "::/96")
]


def is_public(address: str) -> bool:
    ip = ipaddress.ip_address(address.split("%")[0])
    if isinstance(ip, ipaddress.IPv6Address):
        if ip.ipv4_mapped:
            return is_public(str(ip.ipv4_mapped))
        if any(ip in net for net in BLOCKED_V6):
            return False
    if isinstance(ip, ipaddress.IPv4Address):
        if ip in ipaddress.ip_network("100.64.0.0/10") or ip in ipaddress.ip_network("192.0.0.0/24"):
            return False
    return bool(ip.is_global and not ip.is_private and not ip.is_loopback and not ip.is_link_local
                and not ip.is_multicast and not ip.is_reserved and not ip.is_unspecified)


def resolve(host: str, port: int, timeout: float) -> list[str]:
    result: dict[str, Any] = {}

    def run():
        try:
            result["ips"] = list(dict.fromkeys(
                info[4][0] for info in socket.getaddrinfo(host, port, type=socket.SOCK_STREAM)
            ))
        except Exception as exc:  # noqa: BLE001
            result["error"] = exc

    thread = threading.Thread(target=run, daemon=True)
    thread.start()
    thread.join(timeout)
    if thread.is_alive():
        raise FetchError("La resolución DNS superó el tiempo límite.")
    if "error" in result or not result.get("ips"):
        raise FetchError("No se pudo resolver el nombre del servidor.")
    ips = result["ips"]
    # Algunas redes devuelven direcciones sintéticas de 198.18.0.0/15 para cualquier dominio.
    # En ese caso se consulta DNS público y se conecta únicamente a la IP pública obtenida.
    fake = ipaddress.ip_network("198.18.0.0/15")
    try:
        literal = ipaddress.ip_address(host)
    except ValueError:
        literal = None
    if literal is None and all(ipaddress.ip_address(ip) in fake for ip in ips):
        ips = public_dns(host, timeout)
    if not all(is_public(ip) for ip in ips):
        raise FetchError("La URL apunta a una dirección privada o no permitida.")
    return ips


def public_dns(host: str, timeout: float) -> list[str]:
    deadline = time.monotonic() + timeout
    addresses: list[str] = []
    for kind, code in (("A", 1), ("AAAA", 28)):
        left = deadline - time.monotonic()
        if left <= 0:
            raise FetchError("La resolución DNS superó el tiempo límite.")
        conn = http.client.HTTPSConnection("dns.google", 443, timeout=left, context=ssl.create_default_context())
        try:
            sock = socket.create_connection(("8.8.8.8", 443), timeout=left)
            conn.sock = ssl.create_default_context().wrap_socket(sock, server_hostname="dns.google")
            conn.request("GET", f"/resolve?name={quote(host, safe='')}&type={kind}", headers={"Accept": "application/dns-json"})
            res = conn.getresponse()
            body = res.read(65537)
            if res.status != 200 or len(body) > 65536:
                raise FetchError("No se pudo resolver el nombre del servidor mediante DNS público.")
            data = json.loads(body)
            for answer in data.get("Answer", []):
                if answer.get("type") == code:
                    addresses.append(str(ipaddress.ip_address(answer["data"])))
        except FetchError:
            raise
        except (OSError, http.client.HTTPException, ValueError, KeyError, TypeError):
            raise FetchError("No se pudo resolver el nombre del servidor mediante DNS público.") from None
        finally:
            conn.close()
    if not addresses:
        raise FetchError("No se pudo resolver el nombre del servidor.")
    return addresses


def fetch(url: str) -> tuple[bytes, str, str]:
    """Descarga una URL pública conectándose a la IP ya validada en cada salto."""
    deadline = time.monotonic() + FETCH_SECONDS

    def remaining() -> float:
        left = deadline - time.monotonic()
        if left <= 0:
            raise FetchError("La fuente superó el tiempo límite.")
        return left

    for hop in range(4):
        if not isinstance(url, str) or len(url) > 2000 or any(ord(c) <= 32 or ord(c) == 127 for c in url):
            raise FetchError("URL inválida.")
        try:
            p = urlsplit(url)
            port = p.port or (443 if p.scheme.lower() == "https" else 80)
            host = p.hostname
        except ValueError:
            raise FetchError("URL inválida.") from None
        scheme = p.scheme.lower()
        if scheme not in ("http", "https") or not host:
            raise FetchError("Solo se permiten URLs http o https.")
        if p.username is not None or p.password is not None:
            raise FetchError("La URL no debe incluir credenciales.")
        try:
            host = host.encode("idna").decode("ascii")
        except UnicodeError:
            raise FetchError("Nombre de servidor inválido.") from None

        ips = resolve(host, port, remaining())
        pinned = ips[0]
        conn: http.client.HTTPConnection
        sock_holder: list[socket.socket] = []

        class PinnedHTTP(http.client.HTTPConnection):
            def connect(self):
                sock = socket.create_connection((pinned, port), timeout=remaining())
                sock_holder.append(sock)
                if scheme == "https":
                    context = ssl.create_default_context()
                    try:
                        sock = context.wrap_socket(sock, server_hostname=host)
                    except Exception:
                        sock.close()
                        raise
                    sock_holder.append(sock)
                self.sock = sock

        conn = PinnedHTTP(host, port, timeout=remaining())

        def abort():
            for s in list(sock_holder):
                try:
                    s.shutdown(socket.SHUT_RDWR)
                except OSError:
                    pass

        timer = threading.Timer(remaining(), abort)
        timer.daemon = True
        timer.start()
        try:
            path = urlunsplit(("", "", p.path or "/", p.query, ""))
            path = quote(path, safe="/%?=&:+,;@!$'()*[]~-._")
            conn.request("GET", path, headers={
                "User-Agent": "Mozilla/5.0 (compatible; AmplifyEvents/1.0)",
                "Accept": "text/html,application/json,application/ld+json,text/calendar,application/rss+xml,application/xml,*/*;q=0.5",
                "Accept-Encoding": "gzip, deflate",
                "Accept-Language": "es-PE,es;q=0.9,en;q=0.7",
                "Connection": "close",
            })
            res = conn.getresponse()
            if res.status in (301, 302, 303, 307, 308):
                location = res.getheader("Location")
                if not location:
                    raise FetchError("La fuente devolvió una redirección sin destino.")
                if hop == 3:
                    raise FetchError("La fuente devolvió demasiadas redirecciones.")
                url = urljoin(url, location)
                continue
            if res.status < 200 or res.status >= 300:
                raise FetchError(f"La fuente respondió con HTTP {res.status}.")
            length = res.getheader("Content-Length")
            if length and length.isdigit() and int(length) > MAX_FETCH:
                raise FetchError("La respuesta de la fuente es demasiado grande.")
            chunks = []
            total = 0
            while True:
                left = remaining()
                if sock_holder:
                    try:
                        sock_holder[-1].settimeout(left)
                    except OSError:
                        pass
                chunk = res.read1(65536)
                if not chunk:
                    break
                total += len(chunk)
                if total > MAX_FETCH:
                    raise FetchError("La respuesta de la fuente es demasiado grande.")
                chunks.append(chunk)
            remaining()
            body = b"".join(chunks)
            encoding = (res.getheader("Content-Encoding") or "").lower().strip()
            if encoding in ("gzip", "deflate"):
                try:
                    dec = zlib.decompressobj(16 + zlib.MAX_WBITS if encoding == "gzip" else zlib.MAX_WBITS)
                    body = dec.decompress(body, MAX_FETCH + 1)
                except zlib.error:
                    raise FetchError("La fuente devolvió contenido comprimido inválido.") from None
                if len(body) > MAX_FETCH or dec.unconsumed_tail:
                    raise FetchError("La respuesta de la fuente es demasiado grande.")
            elif encoding not in ("", "identity"):
                raise FetchError("La fuente usa una compresión no compatible.")
            return body, (res.getheader("Content-Type") or "").lower(), url
        except FetchError:
            raise
        except (OSError, http.client.HTTPException, ValueError) as exc:
            if time.monotonic() >= deadline:
                raise FetchError("La fuente superó el tiempo límite.") from None
            raise FetchError(f"No se pudo descargar la fuente ({type(exc).__name__}).") from None
        finally:
            timer.cancel()
            conn.close()
    raise FetchError("La fuente devolvió demasiadas redirecciones.")


# ---------- Normalización ----------

def parse_date(value: Any, tz: Any = None) -> tuple[datetime, bool]:
    if not isinstance(value, str) or not value.strip():
        raise ValueError("Falta la fecha de inicio.")
    value = value.strip()
    tz = tz or LIMA
    if re.fullmatch(r"\d{4}-\d{2}-\d{2}", value):
        d = date.fromisoformat(value)
        return datetime(d.year, d.month, d.day, tzinfo=tz), True
    try:
        dt = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        try:
            dt = parsedate_to_datetime(value)
        except (TypeError, ValueError):
            raise ValueError(f"Fecha inválida: {value[:80]}") from None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=tz)
    return dt, False


def zone(name: str | None):
    if not name:
        return LIMA
    try:
        return ZoneInfo(name.strip('"'))
    except Exception:  # noqa: BLE001
        raise ValueError(f"Zona horaria desconocida: {name}") from None


def city_from(text: str) -> str:
    if not text:
        return ""
    if any_word(text, LAMBAYEQUE_PLACES):
        return "Chiclayo" if any_word(text, ["chiclayo"]) or not any_word(text, ["lambayeque"]) else "Lambayeque"
    if any_word(text, LIMA_PLACES):
        return "Lima"
    for city in OTHER_CITIES:
        if any_word(text, [city]):
            return "Cusco" if city == "Cuzco" else city
    return ""


def topic_from(text: str) -> str:
    for topic, words in TOPICS:
        if any_word(text, words):
            return topic
    return ""


def normalize_mode(value: Any) -> str:
    v = norm(str(value or "")).strip()
    if v in ("online", "virtual", "remoto", "en linea", "zoom", "meet", "youtube", "twitch", "luma_online"):
        return "online"
    if v in ("hibrido", "hybrid", "mixto"):
        return "hibrido"
    if v in ("presencial", "offline", "in-person", "in person", "onsite", ""):
        return "presencial"
    if "mixed" in v or "hybrid" in v:
        return "hibrido"
    if "online" in v:
        return "online"
    if "offline" in v:
        return "presencial"
    raise ValueError("La modalidad debe ser presencial, online o hibrido.")


def normalize(raw: dict, source: dict | None = None, base: str = "") -> dict:
    if not isinstance(raw, dict):
        raise ValueError("Cada evento debe ser un objeto.")
    title = clean_text(raw.get("title") or raw.get("name"), 300)
    if not title:
        raise ValueError("Falta el título del evento.")
    start, all_day = parse_date(raw.get("start") or raw.get("startDate"))
    end = None
    end_value = raw.get("end") or raw.get("endDate")
    if end_value:
        end, _ = parse_date(end_value)
        if end < start:
            raise ValueError(f"El evento «{title}» termina antes de empezar.")
    description = clean_text(raw.get("description"), 4000)
    location = clean_text(raw.get("location"), 500)
    city_input = clean_text(raw.get("city"), 120)
    mode = normalize_mode(raw.get("mode"))

    city = city_from(city_input) or city_input
    if not city:
        city = city_from(location)
    if not city and mode != "online":
        city = city_from(title)
    if mode == "online" and not city_input:
        city = "Online"
    if not city:
        city = "Perú"

    topic = clean_text(raw.get("topic"), 100)
    if not topic:
        organizer = clean_text(raw.get("organizer") or (source or {}).get("organizer"), 300)
        topic = (
            topic_from(title)
            or topic_from(clean_text(raw.get("keywords"), 1000))
            or topic_from(description)
            or topic_from(organizer)
            or "Tecnología general"
        )

    link_value = raw.get("url") or ""
    link = safe_link(link_value, base)
    if link_value and not link:
        raise ValueError(f"El enlace del evento «{title}» debe ser http o https.")

    return {
        "title": title,
        "description": description,
        "start": start.astimezone(LIMA).isoformat(),
        "end": end.astimezone(LIMA).isoformat() if end else None,
        "allDay": bool(raw.get("allDay", all_day)),
        "city": city,
        "location": location,
        "mode": mode,
        "topic": topic,
        "url": link,
    }


def relevant(raw: dict, event: dict, source: dict) -> bool:
    if source.get("filter") is False:
        return True
    country = norm(clean_text(raw.get("_country"), 100))
    organizer = clean_text(raw.get("organizer") or source.get("organizer"), 300)
    text = " ".join([
        event["title"], event["description"], event["location"],
        clean_text(raw.get("keywords"), 1000), organizer,
    ])
    url_text = re.sub(r"[-_/?.=&]", " ", event["url"])

    if event["mode"] == "online":
        in_peru = (
            country in ("pe", "peru")
            or any_word(text, PERU_WORDS)
            or any_word(url_text, ["peru", "perú", "lima", "chiclayo", "lambayeque"])
            or bool(re.search(r"(aws|gdg)peru", norm(url_text)))
            or any_word(event["title"] + " " + event["description"], OTHER_CITIES)
        )
    else:
        if country and country not in ("pe", "peru"):
            return False
        if country in ("pe", "peru"):
            in_peru = True
        else:
            physical = " ".join([clean_text(raw.get("city"), 120), event["location"]])
            in_peru = bool(city_from(physical)) or any_word(physical, ["perú", "peru"])
            if not in_peru and not physical.strip():
                in_peru = any_word(event["title"] + " " + organizer, PERU_WORDS + OTHER_CITIES)
    if not in_peru:
        return False

    # Las fuentes dedicadas a tecnología pueden incluir eventos con títulos genéricos.
    if source.get("tech") is True or source.get("format") == "gdg":
        return True
    primary = " ".join([event["title"], clean_text(raw.get("keywords"), 1000), organizer])
    if topic_from(primary):
        # "founders" e innovación son temas amplios; se aceptan si la fuente es tecnológica.
        return True
    return bool(topic_from(event["description"]))


# ---------- Parsers ----------

class PageParser(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=False)
        self.blocks: list[str] = []
        self.capture = False
        self.buffer: list[str] = []

    def handle_starttag(self, tag, attrs):
        if tag.lower() == "script":
            kind = dict(attrs).get("type") or ""
            if kind.lower().split(";")[0].strip() == "application/ld+json":
                self.capture = True
                self.buffer = []

    def handle_data(self, data):
        if self.capture:
            self.buffer.append(data)

    def handle_endtag(self, tag):
        if tag.lower() == "script" and self.capture:
            self.blocks.append("".join(self.buffer))
            self.capture = False


def as_list(value):
    if value is None:
        return []
    return value if isinstance(value, list) else [value]


def named(value: Any) -> str:
    if isinstance(value, str):
        return value
    if isinstance(value, list):
        return ", ".join(filter(None, (named(v) for v in value)))
    if isinstance(value, dict):
        return named(value.get("name") or value.get("url") or "")
    return ""


def from_jsonld(node: dict) -> dict:
    locations = as_list(node.get("location"))
    physical, cities, countries = [], [], []
    virtual = False
    for loc in locations:
        if isinstance(loc, str):
            physical.append(loc)
            continue
        if not isinstance(loc, dict):
            continue
        types = [str(t) for t in as_list(loc.get("@type"))]
        if "VirtualLocation" in types:
            virtual = True
            continue
        address = loc.get("address")
        parts = [named(loc.get("name"))]
        if isinstance(address, dict):
            city = named(address.get("addressLocality"))
            region = named(address.get("addressRegion"))
            country = named(address.get("addressCountry"))
            if isinstance(address.get("addressCountry"), dict):
                c = address["addressCountry"]
                country = named(c.get("name") or c.get("identifier") or "")
            if city:
                cities.append(city)
            elif region:
                cities.append(region)
            if country:
                countries.append(country)
            parts += [named(address.get("streetAddress")), city, region, country]
        elif isinstance(address, str):
            parts.append(address)
        physical.append(", ".join(dict.fromkeys(p for p in parts if p)))

    attendance = str(node.get("eventAttendanceMode") or "")
    if "Mixed" in attendance or (virtual and physical):
        mode = "hibrido"
    elif "Online" in attendance or virtual:
        mode = "online"
    else:
        mode = "presencial"

    keywords = node.get("keywords") or ""
    if isinstance(keywords, list):
        keywords = ", ".join(named(k) for k in keywords)
    return {
        "title": node.get("name"),
        "description": node.get("description"),
        "start": node.get("startDate"),
        "end": node.get("endDate"),
        "city": cities[0] if cities else "",
        "location": "; ".join(p for p in physical if p),
        "mode": mode,
        "url": node.get("url") or "",
        "organizer": named(node.get("organizer")),
        "keywords": keywords if isinstance(keywords, str) else "",
        "_country": countries[0] if countries else "",
        "_cancelled": str(node.get("eventStatus") or "").endswith("EventCancelled"),
    }


def walk_json(data: Any, depth: int = 0):
    if depth > 30:
        return
    if isinstance(data, list):
        for item in data:
            yield from walk_json(item, depth + 1)
    elif isinstance(data, dict):
        types = [str(t).rsplit("/", 1)[-1] for t in as_list(data.get("@type"))]
        if any(t.endswith("Event") for t in types):
            yield from_jsonld(data)
            return
        if isinstance(data.get("event"), dict) and (
            "start_at" in data["event"] or "name" in data["event"]
        ):
            yield from_luma(data)
            return
        if "start_at" in data and "name" in data:
            yield from_luma({"event": data})
            return
        if "start_date_iso" in data and "title" in data:
            yield from_gdg(data)
            return
        if ("title" in data or "name" in data) and ("start" in data or "startDate" in data):
            yield dict(data)
            return
        for key in ("@graph", "itemListElement", "item", "events", "entries", "results", "data", "mainEntity", "subEvent"):
            if key in data:
                yield from walk_json(data[key], depth + 1)


def from_luma(entry: dict) -> dict:
    ev = entry.get("event") or {}
    geo = ev.get("geo_address_info") or {}
    if not isinstance(geo, dict):
        geo = {}
    calendar = entry.get("calendar") or {}
    if not isinstance(calendar, dict):
        calendar = {}
    tags = entry.get("tags") or []
    keywords = ", ".join(named(t) for t in tags) if isinstance(tags, list) else ""
    link = ev.get("url") or ""
    if link and not str(link).startswith(("http://", "https://")):
        link = "https://lu.ma/" + quote(str(link), safe="")
    location_type = ev.get("location_type") or "offline"
    mode = "presencial" if location_type == "offline" else "online"
    if mode == "presencial" and re.search(r"(?i)\((?:online|virtual|h[ií]brido|hybrid)\)", str(ev.get("name") or "")):
        mode = "hibrido"
    country = geo.get("country_code") or geo.get("country") or ""
    organizer = calendar.get("name") or ""
    if organizer == "Personal":
        organizer = ""
    return {
        "title": ev.get("name"),
        "description": ev.get("description") if isinstance(ev.get("description"), str) else "",
        "start": ev.get("start_at"),
        "end": ev.get("end_at"),
        "city": geo.get("city") or "",
        "location": geo.get("full_address") or geo.get("address") or geo.get("city_state") or "",
        "mode": mode,
        "url": link,
        "organizer": organizer,
        "keywords": keywords,
        "_country": country,
    }


def from_gdg(ev: dict) -> dict:
    audience = str(ev.get("audience_type") or "").lower()
    mode = "online" if audience == "virtual" else "hibrido" if audience == "hybrid" else "presencial"
    return {
        "title": ev.get("title"),
        "description": ev.get("description_short") or "",
        "start": ev.get("start_date_iso"),
        "end": ev.get("end_date_iso"),
        "city": ev.get("venue_city") or ev.get("chapter_city") or "",
        "location": ", ".join(str(x) for x in [ev.get("venue_name"), ev.get("venue_address")] if x),
        "mode": mode,
        "url": ev.get("url") or "",
        "organizer": ev.get("chapter_title") or "",
        "_country": ev.get("chapter_country_code") or "",
    }


def ics_unescape(value: str) -> str:
    return re.sub(r"\\([nN,;\\])", lambda m: "\n" if m.group(1) in "nN" else m.group(1), value)


def split_ics_line(line: str) -> tuple[str, dict, str]:
    quoted = False
    for i, ch in enumerate(line):
        if ch == '"':
            quoted = not quoted
        elif ch == ":" and not quoted:
            left, value = line[:i], line[i + 1:]
            break
    else:
        raise ValueError("El calendario contiene una línea inválida.")
    parts = left.split(";")
    params = {}
    for part in parts[1:]:
        if "=" in part:
            k, v = part.split("=", 1)
            params[k.upper()] = v.strip('"')
    return parts[0].upper(), params, value


def ics_date(prop: tuple[dict, str]) -> str:
    params, value = prop
    value = value.strip()
    if re.fullmatch(r"\d{8}", value):
        return datetime.strptime(value, "%Y%m%d").date().isoformat()
    if value.endswith("Z"):
        return datetime.strptime(value, "%Y%m%dT%H%M%SZ").replace(tzinfo=timezone.utc).isoformat()
    dt = datetime.strptime(value, "%Y%m%dT%H%M%S")
    return dt.replace(tzinfo=zone(params.get("TZID"))).isoformat()


def ics_duration(value: str) -> timedelta:
    m = re.fullmatch(r"([+-])?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?", value.strip())
    if not m:
        raise ValueError("Duración de calendario inválida.")
    sign = -1 if m.group(1) == "-" else 1
    w, d, h, mi, s = (int(x or 0) for x in m.groups()[1:])
    return sign * timedelta(weeks=w, days=d, hours=h, minutes=mi, seconds=s)


def parse_ics(text: str) -> list[dict]:
    text = text.lstrip("\ufeff")
    if "BEGIN:VCALENDAR" not in text.upper():
        raise ValueError("El contenido no es un calendario ICS válido.")
    lines = re.sub(r"\r?\n[ \t]", "", text.replace("\r\n", "\n")).split("\n")
    events = []
    current = None
    nested = 0
    calendar_tz = None
    for line in lines:
        if not line.strip():
            continue
        upper = line.strip().upper()
        if upper == "BEGIN:VEVENT":
            current = {}
            nested = 0
            continue
        if current is None:
            if upper.startswith("X-WR-TIMEZONE:"):
                calendar_tz = line.split(":", 1)[1].strip()
            continue
        if upper == "END:VEVENT":
            events.append(ics_event(current))
            current = None
            if len(events) > MAX_EVENTS:
                raise ValueError(f"Se pueden importar hasta {MAX_EVENTS} eventos por vez.")
            continue
        if upper.startswith("BEGIN:"):
            nested += 1
            continue
        if upper.startswith("END:"):
            nested = max(0, nested - 1)
            continue
        if nested:
            continue
        name, params, value = split_ics_line(line)
        if name in ("DTSTART", "DTEND") and calendar_tz and "TZID" not in params and not value.endswith("Z"):
            params["TZID"] = calendar_tz
        current[name] = (params, value)
    if current is not None:
        raise ValueError("El calendario contiene un evento sin cerrar.")
    return events


def ics_event(props: dict) -> dict:
    def val(name: str) -> str:
        return ics_unescape(props[name][1]) if name in props else ""

    try:
        start = ics_date(props["DTSTART"]) if "DTSTART" in props else ""
        end = ics_date(props["DTEND"]) if "DTEND" in props else None
        if not end and "DURATION" in props and start:
            dt, all_day = parse_date(start)
            finish = dt + ics_duration(props["DURATION"][1])
            end = finish.date().isoformat() if all_day else finish.isoformat()
    except (ValueError, OverflowError) as exc:
        raise ValueError(f"Fecha inválida en el calendario: {exc}") from None

    location = val("LOCATION")
    mode = val("X-AMPLIFY-MODE")
    if not mode:
        loc = norm(location)
        if any_word(loc, ["hibrido", "hybrid"]):
            mode = "hibrido"
        elif any_word(loc, ["online", "virtual", "en linea", "zoom", "google meet", "microsoft teams"]):
            mode = "online"
        elif not location and (
            "X-MICROSOFT-SKYPETEAMSMEETINGURL" in props or "CONFERENCE" in props
            or re.search(r"(?im)(?:lugar|location|modalidad|mode)\s*:\s*\**\s*(?:virtual|online|en l[ií]nea|zoom|google meet)", val("DESCRIPTION"))
        ):
            mode = "online"
        else:
            mode = "presencial"
    return {
        "title": val("SUMMARY"),
        "description": val("DESCRIPTION"),
        "start": start,
        "end": end,
        "location": location,
        "city": val("X-AMPLIFY-CITY"),
        "mode": mode,
        "topic": val("CATEGORIES"),
        "url": props["URL"][1].strip() if "URL" in props else "",
        "_cancelled": val("STATUS").upper() == "CANCELLED",
    }


def parse_feed(text: str) -> list[dict]:
    if re.search(r"<!\s*(DOCTYPE|ENTITY)", text, re.I):
        raise ValueError("El feed XML contiene declaraciones no permitidas.")
    try:
        root = ElementTree.fromstring(text)
    except ElementTree.ParseError:
        raise ValueError("El feed RSS o Atom no es XML válido.") from None

    def local(tag: str) -> str:
        return tag.rsplit("}", 1)[-1].lower()

    if local(root.tag) not in ("rss", "feed", "rdf"):
        raise ValueError("El contenido no es un feed RSS o Atom.")
    result = []
    for item in root.iter():
        if local(item.tag) not in ("item", "entry"):
            continue
        fields: dict[str, str] = {}
        categories = []
        for child in item:
            key = local(child.tag)
            value = "".join(child.itertext()).strip()
            if key == "link":
                href = child.attrib.get("href")
                if href:
                    if child.attrib.get("rel", "alternate") == "alternate":
                        fields["link"] = href
                elif value:
                    fields["link"] = value
            elif key == "category":
                categories.append(value or child.attrib.get("term", ""))
            else:
                fields.setdefault(key, value)
        start = next((fields[k] for k in ("startdate", "start", "dtstart", "starttime", "eventdate") if fields.get(k)), "")
        end = next((fields[k] for k in ("enddate", "end", "dtend", "endtime") if fields.get(k)), None)
        description = fields.get("description") or fields.get("summary") or fields.get("content") or fields.get("encoded") or ""
        location = fields.get("location") or ""
        mode = "online" if any_word(location, ["online", "virtual", "en linea"]) else "presencial"
        result.append({
            "title": fields.get("title"),
            "description": description,
            "start": start,
            "end": end,
            "location": location,
            "city": fields.get("city") or "",
            "mode": mode,
            "url": fields.get("link") or "",
            "keywords": ", ".join(categories),
            "_feed": True,
        })
        if len(result) >= MAX_EVENTS:
            break
    return result


def decode_body(body: bytes, content_type: str) -> str:
    m = re.search(r"charset=([\w-]+)", content_type)
    charset = m.group(1) if m else "utf-8"
    try:
        return body.decode(charset, errors="replace")
    except LookupError:
        return body.decode("utf-8", errors="replace")


def parse_content(text: str, fmt: str = "auto") -> list[dict]:
    stripped = text.lstrip("\ufeff \t\r\n")
    if fmt == "auto":
        if stripped.upper().startswith("BEGIN:VCALENDAR"):
            fmt = "ics"
        elif stripped.startswith(("{", "[")):
            fmt = "json"
        elif re.match(r"(?is)(<\?xml[^>]*>\s*)?(<rss|<feed|<rdf)", stripped):
            fmt = "rss"
        else:
            fmt = "jsonld"
    try:
        if fmt == "ics":
            return parse_ics(stripped)
        if fmt == "rss":
            return parse_feed(stripped)
        if fmt in ("json", "luma", "gdg"):
            data = json.loads(stripped)
            if fmt == "luma" and (not isinstance(data, dict) or not isinstance(data.get("entries"), list)):
                raise ValueError("La respuesta de Luma cambió de formato.")
            if fmt == "gdg" and (not isinstance(data, dict) or not isinstance(data.get("results"), list)):
                raise ValueError("La respuesta de Google Developer Groups cambió de formato.")
            return list(walk_json(data))
        if fmt == "jsonld":
            parser = PageParser()
            parser.feed(stripped)
            parser.close()
            events = []
            valid_blocks = 0
            for block in parser.blocks:
                try:
                    data = json.loads(block, strict=False)
                except (ValueError, RecursionError):
                    continue
                valid_blocks += 1
                events.extend(walk_json(data))
            if not valid_blocks:
                # Algunas páginas de búsqueda no publican eventos cuando no hay resultados.
                if re.search(r"(?i)<title[^>]*>.*?(eventbrite|meetup).*?</title>", stripped, re.S):
                    return []
                raise ValueError("La página no contiene eventos en formato JSON-LD.")
            return events
    except (json.JSONDecodeError, RecursionError):
        raise ValueError("El contenido JSON no es válido.") from None
    raise ValueError(f"Formato de fuente desconocido: {fmt}")


def ics_escape(value: str) -> str:
    return (
        value.replace("\\", "\\\\")
        .replace("\r\n", "\n")
        .replace("\r", "\n")
        .replace("\n", "\\n")
        .replace(";", "\\;")
        .replace(",", "\\,")
    )


def fold(line: str) -> str:
    parts, current, size = [], "", 0
    for ch in line:
        n = len(ch.encode("utf-8"))
        if size + n > 75:
            parts.append(current)
            current, size = " ", 1
        current += ch
        size += n
    parts.append(current)
    return "\r\n".join(parts)


def to_ics(event: dict) -> str:
    start, _ = parse_date(event["start"])
    lines = [
        "BEGIN:VCALENDAR",
        "VERSION:2.0",
        "PRODID:-//Amplify//Peru Tech Events Radar//ES",
        "CALSCALE:GREGORIAN",
        "BEGIN:VEVENT",
        f"UID:{event['id']}@amplify-events",
        "DTSTAMP:" + datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ"),
    ]
    if event.get("allDay"):
        first = start.astimezone(LIMA).date()
        last = first + timedelta(days=1)
        if event.get("end"):
            end = parse_date(event["end"])[0].astimezone(LIMA).date()
            if end > first:
                last = end
        lines += [f"DTSTART;VALUE=DATE:{first:%Y%m%d}", f"DTEND;VALUE=DATE:{last:%Y%m%d}"]
    else:
        lines.append("DTSTART:" + start.astimezone(timezone.utc).strftime("%Y%m%dT%H%M%SZ"))
        if event.get("end"):
            end = parse_date(event["end"])[0]
            lines.append("DTEND:" + end.astimezone(timezone.utc).strftime("%Y%m%dT%H%M%SZ"))
    lines += [
        "SUMMARY:" + ics_escape(event["title"]),
        "DESCRIPTION:" + ics_escape(event.get("description") or ""),
        "LOCATION:" + ics_escape(event.get("location") or ("Online" if event["mode"] == "online" else event["city"])),
        "CATEGORIES:" + ics_escape(event.get("topic") or ""),
        "X-AMPLIFY-MODE:" + event["mode"],
        "X-AMPLIFY-CITY:" + ics_escape(event["city"]),
    ]
    if event.get("url"):
        lines.append("URL:" + event["url"].replace("\r", "").replace("\n", ""))
    lines += ["END:VEVENT", "END:VCALENDAR"]
    return "\r\n".join(fold(line) for line in lines) + "\r\n"


# ---------- Recopilación y almacenamiento ----------

def parse_sources(raw: str, variable: str) -> list[dict]:
    raw = raw.strip()
    if not raw:
        return []
    try:
        if raw.startswith("["):
            data = json.loads(raw)
        else:
            data = [part.strip() for part in re.split(r"[\n,]", raw) if part.strip()]
    except json.JSONDecodeError:
        raise ValueError(f"{variable} no contiene JSON válido.") from None
    sources = []
    for item in data:
        if isinstance(item, str):
            try:
                host = urlsplit(item).hostname or "Fuente"
            except ValueError:
                host = "Fuente"
            item = {"name": host, "url": item}
        if not isinstance(item, dict):
            raise ValueError(f"{variable} debe contener URLs u objetos de fuente.")
        url = item.get("url")
        if not isinstance(url, str) or not safe_link(url):
            raise ValueError(f"{variable} contiene una URL inválida; usa http o https.")
        fmt = item.get("format", "auto")
        if fmt not in FORMATS:
            raise ValueError(f"{variable} contiene un formato desconocido: {fmt}")
        source = {
            "name": clean_text(item.get("name"), 120) or (urlsplit(url).hostname or "Fuente"),
            "url": url,
            "format": fmt,
        }
        for key in ("filter", "tech"):
            if key in item:
                if not isinstance(item[key], bool):
                    raise ValueError(f"{variable}: {key} debe ser true o false.")
                source[key] = item[key]
        if item.get("organizer"):
            source["organizer"] = clean_text(item["organizer"], 300)
        sources.append(source)
    return sources


def configured_sources() -> list[dict]:
    if "EVENTS_SOURCES" in os.environ and os.environ["EVENTS_SOURCES"].strip():
        sources = parse_sources(os.environ["EVENTS_SOURCES"], "EVENTS_SOURCES")
    else:
        sources = [dict(s) for s in DEFAULT_SOURCES]
    sources += parse_sources(os.environ.get("EVENTS_EXTRA_SOURCES", ""), "EVENTS_EXTRA_SOURCES")
    unique = {}
    for s in sources:
        unique.setdefault(source_key(s), s)
    if len(unique) > 30:
        raise ValueError("Se permiten hasta 30 fuentes de eventos.")
    return list(unique.values())


def digest(value: str) -> str:
    return hashlib.sha256(value.encode("utf-8")).hexdigest()


def source_key(source: dict) -> str:
    return "source-" + digest(source["url"])[:24]


def event_end(event: dict) -> datetime:
    start = parse_date(event["start"])[0]
    if event.get("end"):
        end = parse_date(event["end"])[0]
        if end > start:
            return end
    if event.get("allDay"):
        return start + timedelta(days=1)
    return start


def is_current(event: dict, now: datetime | None = None) -> bool:
    now = now or datetime.now(timezone.utc)
    return event_end(event) >= now


def collect_source(source: dict) -> tuple[list[dict], dict]:
    key = source_key(source)
    checked = datetime.now(timezone.utc).isoformat()
    try:
        body, content_type, final_url = fetch(source["url"])
        raw_events = parse_content(decode_body(body, content_type), source.get("format", "auto"))
        events: dict[str, dict] = {}
        skipped = 0
        details = 0
        detail_deadline = time.monotonic() + 20

        for raw in raw_events[:1000]:
            try:
                if raw.get("_cancelled"):
                    continue
                if raw.get("_feed") and not raw.get("start"):
                    # La fecha de publicación de un RSS no es la fecha del evento.
                    link = safe_link(raw.get("url"), final_url)
                    if not link or details >= 5 or time.monotonic() > detail_deadline:
                        skipped += 1
                        continue
                    details += 1
                    detail_body, detail_type, detail_url = fetch(link)
                    detail_events = parse_content(decode_body(detail_body, detail_type), "jsonld")
                    if not detail_events:
                        skipped += 1
                        continue
                    merged = dict(detail_events[0])
                    merged.setdefault("url", link)
                    if not merged.get("organizer"):
                        merged["organizer"] = source.get("organizer", "")
                    raw = merged
                event = normalize(raw, source, final_url)
                event["description"] = plain_markdown(event["description"])
                if not relevant(raw, event, source) or not is_current(event):
                    continue
                identity = (event["url"] or norm(event["title"])) + "|" + event["start"]
                event_id = digest(key + "|" + identity)[:32]
                event.update({"id": event_id, "source": source["name"], "origin": "source"})
                events[event_id] = event
                if len(events) >= MAX_EVENTS:
                    break
            except (ValueError, TypeError, OverflowError):
                skipped += 1
        status = {
            "name": source["name"], "url": source["url"], "status": "ok",
            "count": len(events), "skipped": skipped, "checkedAt": checked, "error": None,
        }
        return list(events.values()), status
    except Exception as exc:  # noqa: BLE001
        message = str(exc) if isinstance(exc, ValueError) else f"Error al procesar la fuente ({type(exc).__name__})."
        return [], {
            "name": source["name"], "url": source["url"], "status": "error",
            "count": 0, "skipped": 0, "checkedAt": checked, "error": message[:500],
        }


def snapshot_path() -> Path:
    configured = os.getenv("EVENTS_SNAPSHOT_PATH")
    return Path(configured) if configured else ROOT / "apps" / "portal" / "public" / "events.json"


def read_snapshot() -> dict:
    sources = configured_sources()
    keys = {source_key(s) for s in sources}
    with connect() as conn:
        conn.execute("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ")
        rows = conn.execute("SELECT id, source_key, data FROM events.items ORDER BY starts_at, id").fetchall()
        state = conn.execute("SELECT collected_at, sources FROM events.collection WHERE id=1").fetchone()

    now = datetime.now(timezone.utc)
    events = []
    seen_urls = set()
    seen_titles = set()
    # Los eventos manuales tienen prioridad al eliminar duplicados.
    rows.sort(key=lambda r: (0 if r["source_key"] == "manual" else 1, 1 if r["data"].get("allDay") else 0))
    seen_days: dict[tuple[str, str], list[dict]] = {}
    for row in rows:
        if row["source_key"] != "manual" and row["source_key"] not in keys:
            continue
        e = dict(row["data"])
        if not is_current(e, now):
            continue
        url_key = (e.get("url"), e["start"]) if e.get("url") else None
        title_key = (norm(e["title"]), e["start"])
        if (url_key and url_key in seen_urls) or title_key in seen_titles:
            continue
        day_key = (norm(e["title"]), e["start"][:10])
        if any(e.get("allDay") or other.get("allDay") for other in seen_days.get(day_key, [])):
            continue
        seen_days.setdefault(day_key, []).append(e)
        if url_key:
            seen_urls.add(url_key)
        seen_titles.add(title_key)
        events.append(e)
    events.sort(key=lambda e: (e["start"], e["title"]))

    statuses = []
    if state:
        previous = {s.get("url"): s for s in state["sources"]}
        for s in sources:
            if s["url"] in previous:
                statuses.append(previous[s["url"]])
    if not state:
        status = "pending"
    elif not statuses:
        status = "ok"
    elif all(s["status"] == "error" for s in statuses):
        status = "error"
    elif any(s["status"] == "error" for s in statuses):
        status = "partial"
    else:
        status = "ok"
    return {
        "generatedAt": now.isoformat(),
        "collectedAt": state["collected_at"].isoformat() if state else None,
        "status": status,
        "mode": "local",
        "events": events,
        "sources": statuses,
    }


def write_snapshot(snapshot: dict, path: Path | None = None) -> None:
    path = path or snapshot_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, temp = tempfile.mkstemp(prefix=".events-", suffix=".tmp", dir=path.parent)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            json.dump(snapshot, f, ensure_ascii=False, indent=2)
            f.write("\n")
        os.chmod(temp, 0o644)
        os.replace(temp, path)
    finally:
        if os.path.exists(temp):
            os.unlink(temp)


publish_lock = threading.Lock()
collect_lock = threading.Lock()


def updated_snapshot() -> dict:
    with publish_lock:
        snapshot = read_snapshot()
        try:
            write_snapshot(snapshot)
        except OSError:
            snapshot["warning"] = "Los datos se guardaron, pero no se pudo escribir la copia estática del portal."
        return snapshot


def collect() -> dict:
    if not collect_lock.acquire(blocking=False):
        raise HTTPException(409, "Ya hay una recopilación en curso. Inténtalo de nuevo en unos segundos.")
    try:
        try:
            sources = configured_sources()
        except ValueError as exc:
            raise HTTPException(500, str(exc)) from None
        with ThreadPoolExecutor(max_workers=8) as pool:
            results = list(pool.map(collect_source, sources))
        now = datetime.now(timezone.utc)
        with connect() as conn:
            conn.execute("SELECT pg_advisory_xact_lock(%s)", (LOCK_ID,))
            for source, (events, status) in zip(sources, results):
                key = source_key(source)
                if status["status"] == "error":
                    # Conservar los eventos anteriores de esta fuente y señalar el fallo.
                    continue
                conn.execute("DELETE FROM events.items WHERE source_key=%s", (key,))
                for e in events:
                    conn.execute(
                        "INSERT INTO events.items (id, source_key, data, starts_at) VALUES (%s,%s,%s,%s)",
                        (e["id"], key, jsonb(e), e["start"]),
                    )
            conn.execute(
                "DELETE FROM events.items WHERE source_key <> 'manual' AND starts_at < now() - interval '30 days'"
            )
            conn.execute(
                """INSERT INTO events.collection (id, collected_at, sources) VALUES (1,%s,%s)
                   ON CONFLICT (id) DO UPDATE SET collected_at=EXCLUDED.collected_at, sources=EXCLUDED.sources""",
                (now, jsonb([status for _, status in results])),
            )
        return updated_snapshot()
    finally:
        collect_lock.release()


def save_manual(raw_events: list[dict]) -> dict:
    if not raw_events:
        raise HTTPException(422, "No se encontraron eventos para importar.")
    if len(raw_events) > 100:
        raise HTTPException(422, "Se pueden agregar hasta 100 eventos por vez.")
    prepared = []
    for i, raw in enumerate(raw_events, 1):
        try:
            if raw.get("_cancelled"):
                continue
            e = normalize(raw)
        except (ValueError, TypeError, OverflowError) as exc:
            raise HTTPException(422, f"Evento {i}: {exc}") from None
        prepared.append(e)
    if not prepared:
        raise HTTPException(422, "Todos los eventos importados están cancelados.")

    token = secrets.token_urlsafe(32)
    created = []
    duplicates = 0
    with connect() as conn:
        conn.execute("SELECT pg_advisory_xact_lock(%s)", (LOCK_ID,))
        existing = conn.execute("SELECT data FROM events.items WHERE source_key='manual'").fetchall()
        known = {(norm(r["data"]["title"]), r["data"]["start"]) for r in existing}
        count = len(existing)
        for e in prepared:
            identity = (norm(e["title"]), e["start"])
            if identity in known:
                duplicates += 1
                continue
            if count >= 1000:
                raise HTTPException(409, "Se alcanzó el máximo de 1000 eventos agregados manualmente.")
            event_id = secrets.token_hex(16)
            e.update({"id": event_id, "source": "Agregado manualmente", "origin": "manual"})
            conn.execute(
                """INSERT INTO events.items (id, source_key, data, starts_at, delete_token_hash)
                   VALUES (%s,'manual',%s,%s,%s)""",
                (event_id, jsonb(e), e["start"], digest(token)),
            )
            known.add(identity)
            count += 1
            created.append(event_id)
    return {"created": created, "duplicates": duplicates, "deleteToken": token if created else None,
            "snapshot": updated_snapshot()}


# ---------- API ----------

app = make_app("events-scraper")


class ImportIn(BaseModel):
    format: Literal["json", "ics", "auto"] = "auto"
    content: str = Field(min_length=1, max_length=MAX_IMPORT)


class URLImportIn(BaseModel):
    url: str = Field(min_length=1, max_length=2000)


def configuration_error(exc: ValueError):
    return HTTPException(500, str(exc))


@app.get("/v1/events")
def list_events():
    try:
        return read_snapshot()
    except ValueError as exc:
        raise configuration_error(exc) from None


@app.get("/v1/sources")
def list_sources():
    try:
        return {"sources": configured_sources()}
    except ValueError as exc:
        raise configuration_error(exc) from None


@app.post("/v1/refresh")
def refresh():
    return collect()


@app.post("/v1/events", status_code=201)
def add_event(event: dict[str, Any]):
    allowed = {"title", "description", "start", "end", "city", "location", "mode", "topic", "url", "allDay"}
    unknown = set(event) - allowed
    if unknown:
        raise HTTPException(422, "Campos no permitidos: " + ", ".join(sorted(unknown)))
    return save_manual([event])


@app.post("/v1/import", status_code=201)
def import_events(p: ImportIn):
    try:
        if p.format == "json":
            data = json.loads(p.content)
            if isinstance(data, dict) and isinstance(data.get("events"), list):
                items = data["events"]
            elif isinstance(data, list):
                items = data
            elif isinstance(data, dict):
                items = [data]
            else:
                raise ValueError("El JSON debe ser un evento o una lista de eventos.")
            if not all(isinstance(item, dict) for item in items):
                raise ValueError("Cada evento debe ser un objeto.")
            # Admitir también JSON-LD exportado.
            converted = []
            for item in items:
                if "title" in item or ("name" in item and "start" in item):
                    converted.append(item)
                else:
                    found = list(walk_json(item))
                    if not found:
                        raise ValueError("Cada evento necesita un título y una fecha de inicio.")
                    converted.extend(found)
            items = converted
        else:
            fmt = p.format
            if fmt == "auto":
                fmt = "ics" if p.content.lstrip("\ufeff \t\r\n").upper().startswith("BEGIN:VCALENDAR") else "json"
                if fmt == "json":
                    return import_events(ImportIn(format="json", content=p.content))
            items = parse_content(p.content, fmt)
    except (json.JSONDecodeError, RecursionError):
        raise HTTPException(422, "El contenido JSON no es válido.") from None
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from None
    return save_manual(items)


@app.post("/v1/import-url", status_code=201)
def import_url(p: URLImportIn):
    try:
        body, content_type, final_url = fetch(p.url.strip())
        items = parse_content(decode_body(body, content_type))
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from None
    selected = []
    for raw in items:
        if raw.get("_cancelled"):
            continue
        try:
            e = normalize(raw, base=final_url)
        except (ValueError, TypeError, OverflowError):
            continue
        if is_current(e):
            selected.append(e)
    if not selected:
        raise HTTPException(422, "La URL no contiene eventos próximos que se puedan importar.")
    return save_manual(selected[:100])


@app.delete("/v1/events/{event_id}")
def delete_event(event_id: str, request: Request):
    auth = request.headers.get("authorization", "")
    token = auth[7:] if auth.startswith("Bearer ") else ""
    if not token:
        raise HTTPException(401, "Se requiere el token de eliminación del evento.")
    row = one("db1", "SELECT delete_token_hash FROM events.items WHERE id=%s AND source_key='manual'", (event_id,))
    if not row:
        raise HTTPException(404, "No se encontró el evento manual.")
    if not row["delete_token_hash"] or not secrets.compare_digest(row["delete_token_hash"], digest(token)):
        raise HTTPException(401, "El token de eliminación no es válido.")
    query("db1", "DELETE FROM events.items WHERE id=%s AND source_key='manual'", (event_id,))
    return {"deleted": event_id, "snapshot": updated_snapshot()}


@app.get("/v1/events/{event_id}/ics")
def download_ics(event_id: str):
    row = one("db1", "SELECT data FROM events.items WHERE id=%s", (event_id,))
    if not row:
        raise HTTPException(404, "No se encontró el evento.")
    return Response(
        to_ics(row["data"]),
        media_type="text/calendar; charset=utf-8",
        headers={"Content-Disposition": f'attachment; filename="evento-{digest(event_id)[:12]}.ics"'},
    )


# ---------- CLI ----------

def seed_previous() -> None:
    """Conserva eventos manuales y datos previos al ejecutar en una base efímera de CI."""
    path = snapshot_path()
    if not path.exists():
        return
    previous = json.loads(path.read_text(encoding="utf-8"))
    sources = {s["name"]: source_key(s) for s in configured_sources()}
    with connect() as conn:
        conn.execute("SELECT pg_advisory_xact_lock(%s)", (LOCK_ID,))
        for e in previous.get("events", []):
            try:
                normalized = normalize(e)
                event_id = e["id"]
                if not isinstance(event_id, str) or not re.fullmatch(r"[a-f0-9]{32}", event_id):
                    continue
            except (ValueError, TypeError, KeyError):
                continue
            if e.get("origin") == "manual":
                key = "manual"
            else:
                key = sources.get(e.get("source"), "")
            if not key:
                continue
            normalized.update({"id": event_id, "source": e.get("source", ""), "origin": e.get("origin", "source")})
            conn.execute(
                """INSERT INTO events.items (id, source_key, data, starts_at) VALUES (%s,%s,%s,%s)
                   ON CONFLICT (id) DO NOTHING""",
                (event_id, key, jsonb(normalized), normalized["start"]),
            )


def main() -> int:
    parser = argparse.ArgumentParser(description="Peru Tech Events Radar")
    parser.add_argument("command", nargs="?", choices=["serve", "collect", "snapshot"], default="serve")
    parser.add_argument("--seed-previous", action="store_true",
                        help="Carga la copia estática anterior antes de recopilar (para bases efímeras).")
    args = parser.parse_args()

    if args.command == "serve":
        import uvicorn

        addr = os.getenv("EVENTS_SCRAPER_ADDR", "127.0.0.1:4323")
        host, _, port = addr.rpartition(":")
        uvicorn.run(app, host=host.strip("[]") or "127.0.0.1", port=int(port))
        return 0

    if args.seed_previous:
        seed_previous()
    if args.command == "collect":
        snapshot = collect()
    else:
        snapshot = read_snapshot()
        write_snapshot(snapshot)
    print(f"{len(snapshot['events'])} eventos guardados en {snapshot_path()} (estado: {snapshot['status']}).")
    for s in snapshot["sources"]:
        detail = f": {s['error']}" if s.get("error") else ""
        print(f"- {s['name']}: {s['status']}, {s['count']} eventos{detail}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
