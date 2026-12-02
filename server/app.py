"""Lash by Rita — booking and contact backend.

Endpoints:
    GET   /api/availability?date=YYYY-MM-DD   taken times for a day (public)
    GET   /api/availability/window            taken times for every bookable day (public)
    POST  /api/bookings                       request a booking (public)
    POST  /api/messages                       contact form (public)
    GET   /api/admin/bookings?scope=…         Rita's bookings (password)
    PATCH /api/admin/bookings/{ref}           confirm / cancel / restore (password)
    GET   /api/admin/messages                 contact messages (password)
    PATCH /api/admin/messages/{ref}           mark read / unread (password)

Run from the lash-by-rita folder:
    .venv\\Scripts\\python server\\app.py

Then open http://localhost:8000 (site) and http://localhost:8000/admin.html (Rita).

On Vercel, `pyproject.toml` points Vercel at this file, the `public/` folder is
served by Vercel's CDN, and bookings go to Postgres: Supabase when
SUPABASE_DB_URL is set (tables live in the `lashbyrita` schema), otherwise the
Neon database in DATABASE_URL.

Settings (environment variables):
    ADMIN_PASSWORD  password for Rita's admin page. Required on Vercel. Locally,
                    if unset, a random one is generated and printed at startup.
    SUPABASE_DB_URL Supabase Postgres connection string (Connect -> Transaction
                    pooler). Takes priority over DATABASE_URL.
    PG_SCHEMA       Postgres schema for the tables (default: "lashbyrita" with
                    Supabase, the database's default otherwise).
    DATABASE_URL    Postgres connection string (Neon). If set, Postgres is used;
                    otherwise a local SQLite file.
    LASH_DB         path to the SQLite file (default: data/bookings.db)
    PORT            port to listen on locally (default: 8000)
"""

from __future__ import annotations

import hashlib
import hmac
import os
import re
import secrets
import sqlite3
import string
import time
from contextlib import contextmanager
from datetime import date as Date
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Literal

from fastapi import Depends, FastAPI, Header, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field, field_validator

# ---------------------------------------------------------------------------
# Business rules — the single source of truth. The website mirrors these for
# display, but the server is what actually enforces them.
# ---------------------------------------------------------------------------
SERVICES = {
    "classic": {"name": "Classic", "price": 3000},
    "hybrid": {"name": "Hybrid", "price": 4000},
}
LOCATIONS = {
    "bingham": "Bingham",
    "kaduna": "Kaduna",
}
HOURS = [f"{h:02d}:00" for h in range(9, 19)]  # 9 AM – 6 PM starts
BOOKING_WINDOW_DAYS = 21                        # today + next 20 days
CLOSED_WEEKDAYS = {6}                           # Monday=0 … Sunday=6
LAGOS = timezone(timedelta(hours=1))            # WAT, no daylight saving
MAX_LIVE_BOOKINGS_PER_PHONE = 3                 # upcoming, not cancelled
BUSINESS_PHONE = "0703 883 3634"

# ---------------------------------------------------------------------------
# Paths and settings
# ---------------------------------------------------------------------------
BASE = Path(__file__).resolve().parent.parent
PUBLIC = BASE / "public"
DB_PATH = Path(os.environ.get("LASH_DB", BASE / "data" / "bookings.db"))
ON_VERCEL = bool(os.environ.get("VERCEL"))
SUPABASE_DB_URL = os.environ.get("SUPABASE_DB_URL", "").strip()
DATABASE_URL = SUPABASE_DB_URL or os.environ.get("DATABASE_URL") or os.environ.get("POSTGRES_URL") or ""
USE_PG = bool(DATABASE_URL)
PG_SCHEMA = os.environ.get("PG_SCHEMA", "lashbyrita" if SUPABASE_DB_URL else "").strip()
if PG_SCHEMA and not re.fullmatch(r"[a-z_][a-z0-9_]{0,62}", PG_SCHEMA):
    raise RuntimeError("PG_SCHEMA must be a plain lowercase schema name.")

# One line in the server log saying which database is in use (never the URL).
_supabase_raw = os.environ.get("SUPABASE_DB_URL")
if SUPABASE_DB_URL:
    print(f"DB: Supabase (schema {PG_SCHEMA or 'default'})")
elif _supabase_raw is not None:
    print("DB: SUPABASE_DB_URL is set but EMPTY, falling back to " + ("Neon" if USE_PG else "SQLite"))
else:
    print("DB: " + ("Neon (SUPABASE_DB_URL not set)" if USE_PG else "local SQLite"))

if ON_VERCEL and not USE_PG:
    # SQLite on Vercel would silently lose bookings — refuse loudly instead.
    raise RuntimeError("DATABASE_URL is not set. Connect a Postgres database (Neon) to this Vercel project.")

ADMIN_PASSWORD = os.environ.get("ADMIN_PASSWORD", "")
if not ADMIN_PASSWORD and not ON_VERCEL:
    ADMIN_PASSWORD = secrets.token_urlsafe(9)
    print(f"\n  No ADMIN_PASSWORD set. Rita's admin password for this run: {ADMIN_PASSWORD}\n")
elif ADMIN_PASSWORD and len(ADMIN_PASSWORD) < 12:
    print("WARNING: ADMIN_PASSWORD is shorter than 12 characters. Use a long passphrase.")

# ---------------------------------------------------------------------------
# Database
# ---------------------------------------------------------------------------
SCHEMA = """
CREATE TABLE IF NOT EXISTS bookings (
    id          TEXT PRIMARY KEY,
    name        TEXT NOT NULL,
    phone       TEXT NOT NULL,
    email       TEXT NOT NULL DEFAULT '',
    location    TEXT NOT NULL DEFAULT '',
    service     TEXT NOT NULL,
    price       INTEGER NOT NULL,
    date        TEXT NOT NULL,          -- YYYY-MM-DD (Lagos time)
    time        TEXT NOT NULL,          -- HH:MM
    note        TEXT NOT NULL DEFAULT '',
    status      TEXT NOT NULL DEFAULT 'pending'
                CHECK (status IN ('pending', 'confirmed', 'cancelled')),
    created_at  TEXT NOT NULL
);
-- A slot can hold only one live booking. Cancelling frees it up again.
CREATE UNIQUE INDEX IF NOT EXISTS one_booking_per_slot
    ON bookings (date, time) WHERE status != 'cancelled';
CREATE INDEX IF NOT EXISTS bookings_by_phone ON bookings (phone, date);

-- Contact-form messages for Rita.
CREATE TABLE IF NOT EXISTS messages (
    id          TEXT PRIMARY KEY,
    name        TEXT NOT NULL,
    phone       TEXT NOT NULL,
    message     TEXT NOT NULL,
    status      TEXT NOT NULL DEFAULT 'new'
                CHECK (status IN ('new', 'read')),
    created_at  TEXT NOT NULL
);

-- Rate-limit events. Kept in the database so limits hold across serverless
-- instances. `key` is a hash of the client IP, never the IP itself.
CREATE TABLE IF NOT EXISTS rate_events (
    bucket  TEXT NOT NULL,
    key     TEXT NOT NULL,
    at      BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS rate_events_lookup ON rate_events (bucket, key, at);
"""


if USE_PG:
    import psycopg
    from psycopg.rows import dict_row

    IntegrityError: tuple[type[Exception], ...] = (psycopg.IntegrityError,)
else:
    IntegrityError = (sqlite3.IntegrityError,)


class Conn:
    """Same tiny API for SQLite and Postgres. SQL is written with `?` placeholders."""

    def __init__(self, raw):
        self.raw = raw

    def execute(self, sql: str, args: tuple = ()):
        if USE_PG:
            sql = sql.replace("?", "%s")
        return self.raw.execute(sql, args)


_schema_ready = False


def _ensure_schema(conn: Conn) -> None:
    global _schema_ready
    if _schema_ready:
        return
    for stmt in SCHEMA.split(";"):
        if stmt.strip():
            conn.execute(stmt)
    _add_missing_columns(conn)
    _schema_ready = True


# Columns added after the first launch. Older databases get them on first use.
NEW_BOOKING_COLUMNS = {"email": "TEXT NOT NULL DEFAULT ''", "location": "TEXT NOT NULL DEFAULT ''"}


def _add_missing_columns(conn: Conn) -> None:
    if USE_PG:
        rows = conn.execute(
            "SELECT column_name AS name FROM information_schema.columns "
            "WHERE table_name = 'bookings' AND table_schema = current_schema()"
        ).fetchall()
    else:
        rows = conn.execute("PRAGMA table_info(bookings)").fetchall()
    have = {r["name"] for r in rows}
    for col, ddl in NEW_BOOKING_COLUMNS.items():
        if col not in have:
            conn.execute(f"ALTER TABLE bookings ADD COLUMN {col} {ddl}")


@contextmanager
def db():
    """One connection per request; commits on success, rolls back on error."""
    if USE_PG:
        # prepare_threshold=None keeps it compatible with Neon's pooled connections.
        with psycopg.connect(DATABASE_URL, row_factory=dict_row, prepare_threshold=None, connect_timeout=10) as raw:
            conn = Conn(raw)
            if PG_SCHEMA:
                # LOCAL: only for this request's transaction, so a pooled
                # connection never carries it over to anyone else.
                conn.execute(f"SET LOCAL search_path TO {PG_SCHEMA}")
            _ensure_schema(conn)
            yield conn
    else:
        DB_PATH.parent.mkdir(parents=True, exist_ok=True)
        raw = sqlite3.connect(DB_PATH, timeout=10)
        raw.row_factory = sqlite3.Row
        try:
            with raw:
                conn = Conn(raw)
                _ensure_schema(conn)
                yield conn
        finally:
            raw.close()


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------
def now_lagos() -> datetime:
    return datetime.now(LAGOS)


def slot_problem(day: Date, t: str) -> str | None:
    """Why this slot can't be booked, or None if it's fine."""
    now = now_lagos()
    today = now.date()
    if t not in HOURS:
        return "That time isn't offered."
    if day < today:
        return "That day has already passed. Please pick another."
    if day >= today + timedelta(days=BOOKING_WINDOW_DAYS):
        return f"You can book up to {BOOKING_WINDOW_DAYS} days ahead."
    if day.weekday() in CLOSED_WEEKDAYS:
        return "We're closed on Sundays."
    if day == today and int(t[:2]) <= now.hour:
        return "That time has already passed."
    return None


PHONE_RE = re.compile(r"^[789][01]\d{8}$")
# Deliberately simple: something@something.tld, no spaces. Rita checks the rest.
EMAIL_RE = re.compile(r"^[^\s@]{1,64}@[^\s@]+\.[^\s@]{2,}$")


def normalize_phone(raw: str) -> str | None:
    """Accepts 0803…, 803…, +234803…, 234 803 … — returns 0XXXXXXXXXX."""
    digits = re.sub(r"\D", "", raw)
    if digits.startswith("234"):
        digits = digits[3:]
    if digits.startswith("0"):
        digits = digits[1:]
    return "0" + digits if PHONE_RE.match(digits) else None


REF_ALPHABET = string.ascii_uppercase.replace("O", "").replace("I", "") + "23456789"


def new_ref(prefix: str = "LR") -> str:
    return prefix + "-" + "".join(secrets.choice(REF_ALPHABET) for _ in range(5))


# Control characters (except tab/newline) have no business in a name or note,
# and NUL bytes make Postgres reject the insert outright.
CONTROL_RE = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]")


def clean_line(v: str) -> str:
    """Single-line text: no control characters, single spaces."""
    return " ".join(CONTROL_RE.sub("", v).split())


def clean_block(v: str) -> str:
    """Multi-line text: no control characters, tidy line endings."""
    return CONTROL_RE.sub("", v.replace("\r\n", "\n").replace("\r", "\n")).strip()


class RateLimiter:
    """Sliding-window limiter stored in the database.

    In-memory counters don't work on serverless hosting: every instance has its
    own memory, so limits reset constantly. The database is shared.
    """

    def __init__(self, bucket: str, limit: int, window_s: int):
        self.bucket, self.limit, self.window = bucket, limit, window_s

    def allowed(self, conn: Conn, key: str) -> bool:
        """Is there room left? Doesn't use any up."""
        since = int(time.time()) - self.window
        row = conn.execute(
            "SELECT COUNT(*) AS n FROM rate_events WHERE bucket = ? AND key = ? AND at > ?",
            (self.bucket, key, since),
        ).fetchone()
        return row["n"] < self.limit

    def hit(self, conn: Conn, key: str) -> None:
        now = int(time.time())
        conn.execute("INSERT INTO rate_events (bucket, key, at) VALUES (?, ?, ?)", (self.bucket, key, now))
        if secrets.randbelow(50) == 0:  # occasional housekeeping
            conn.execute("DELETE FROM rate_events WHERE at < ?", (now - 86400,))


booking_limiter = RateLimiter("booking", limit=5, window_s=600)      # 5 successful bookings / 10 min / device
message_limiter = RateLimiter("message", limit=5, window_s=600)      # 5 messages / 10 min / device
admin_fail_limiter = RateLimiter("admin-fail", limit=10, window_s=600)  # 10 wrong passwords / 10 min


def client_key(request: Request) -> str:
    """A stable, non-reversible key for the caller's IP.

    X-Forwarded-For is only trusted on Vercel, whose edge overwrites it with the
    real client IP (exposed as X-Real-IP). Anywhere else a client can type any
    value into that header, so we use the socket address.
    """
    ip = ""
    if ON_VERCEL:
        ip = request.headers.get("x-real-ip") or request.headers.get("x-forwarded-for", "").split(",")[0]
    if not ip.strip():
        ip = request.client.host if request.client else "unknown"
    return hashlib.sha256(("lashbyrita:" + ip.strip()).encode()).hexdigest()[:32]


def row_to_dict(row: sqlite3.Row) -> dict:
    d = dict(row)
    d["service_name"] = SERVICES[d["service"]]["name"]
    d["location_name"] = LOCATIONS.get(d.get("location") or "", "")
    return d


def booking_window() -> tuple[Date, Date]:
    """First and last bookable day, in Lagos time."""
    today = now_lagos().date()
    return today, today + timedelta(days=BOOKING_WINDOW_DAYS - 1)


# ---------------------------------------------------------------------------
# Request models
# ---------------------------------------------------------------------------
class ContactFields(BaseModel):
    name: str = Field(max_length=80)
    phone: str = Field(max_length=24)
    website: str = Field(default="", max_length=200)  # honeypot — humans never see it

    @field_validator("name")
    @classmethod
    def clean_name(cls, v: str) -> str:
        v = clean_line(v)
        if not v or not any(ch.isalpha() for ch in v):
            raise ValueError("Please enter your name.")
        return v

    @field_validator("phone")
    @classmethod
    def clean_phone(cls, v: str) -> str:
        p = normalize_phone(v)
        if not p:
            raise ValueError("Enter a valid Nigerian number, e.g. 0803 123 4567.")
        return p


class BookingIn(ContactFields):
    service: Literal["classic", "hybrid"]
    location: Literal["bingham", "kaduna"]
    email: str = Field(max_length=254)
    date: Date
    time: str = Field(max_length=5)
    note: str = Field(default="", max_length=500)

    @field_validator("email")
    @classmethod
    def clean_email(cls, v: str) -> str:
        v = clean_line(v).lower()
        if not EMAIL_RE.match(v):
            raise ValueError("Enter a valid email address, e.g. amaka@gmail.com.")
        return v

    @field_validator("note")
    @classmethod
    def clean_note(cls, v: str) -> str:
        return clean_block(v)


class MessageIn(ContactFields):
    message: str = Field(max_length=1000)

    @field_validator("message")
    @classmethod
    def clean_message(cls, v: str) -> str:
        v = clean_block(v)
        if len(v) < 2:
            raise ValueError("Please write a short message.")
        return v


class StatusIn(BaseModel):
    status: Literal["pending", "confirmed", "cancelled"]


class MessageStatusIn(BaseModel):
    status: Literal["new", "read"]


# ---------------------------------------------------------------------------
# App
# ---------------------------------------------------------------------------
app = FastAPI(title="Lash by Rita", docs_url=None, redoc_url=None, openapi_url=None)

# Mirrors the "headers" block in vercel.json. On Vercel the CDN serves the
# pages and vercel.json applies there; this covers local runs and the API.
SECURITY_HEADERS = {
    "Content-Security-Policy": "; ".join([
        "default-src 'self'",
        "script-src 'self'",
        "style-src 'self' https://fonts.googleapis.com",
        "font-src 'self' https://fonts.gstatic.com",
        "img-src 'self' data:",
        "connect-src 'self'",
        "object-src 'none'",
        "base-uri 'self'",
        "form-action 'self'",
        "frame-ancestors 'none'",
    ]),
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "strict-origin-when-cross-origin",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
    "Cross-Origin-Opener-Policy": "same-origin",
}


@app.middleware("http")
async def security_headers(request: Request, call_next):
    response = await call_next(request)
    for k, v in SECURITY_HEADERS.items():
        response.headers.setdefault(k, v)
    if request.url.path.startswith("/api/"):
        # Booking and admin data must never sit in a shared or browser cache.
        response.headers["Cache-Control"] = "no-store"
    return response


@app.exception_handler(RequestValidationError)
async def friendly_validation_error(request: Request, exc: RequestValidationError):
    """Turn Pydantic's error list into one sentence the website can show."""
    if request.url.path.startswith("/api/availability"):
        return JSONResponse(status_code=400, content={"detail": "Please pick a valid day."})
    first = exc.errors()[0] if exc.errors() else {}
    msg = str(first.get("msg", "Please check your details."))
    msg = msg.removeprefix("Value error, ")
    kind = first.get("type")
    if kind in {"literal_error", "date_from_datetime_parsing", "date_parsing"}:
        msg = "Please choose a set, a location, a day and a time."
    elif kind == "string_too_long":
        field = (first.get("loc") or ["", "field"])[-1]
        msg = f"Your {field} is too long. Please shorten it."
    elif kind in {"missing", "model_attributes_type", "json_invalid", "dict_type", "string_type"}:
        msg = "Please fill in all the details."
    return JSONResponse(status_code=400, content={"detail": msg})


@app.exception_handler(Exception)
async def server_error(_: Request, exc: Exception):
    """Never send internals (connection strings, tracebacks) to the browser."""
    print(f"ERROR {type(exc).__name__}: {exc}")  # server log only
    return JSONResponse(
        status_code=500,
        content={"detail": f"Something went wrong on our side. Please try again, or call Rita on {BUSINESS_PHONE}."},
    )


@app.get("/api/availability")
def availability(date: Date):
    """Times already taken on a day. Never exposes who booked them."""
    with db() as conn:
        rows = conn.execute(
            "SELECT time FROM bookings WHERE date = ? AND status != 'cancelled'",
            (date.isoformat(),),
        ).fetchall()
    return {"date": date.isoformat(), "taken": sorted(r["time"] for r in rows)}


@app.get("/api/availability/window")
def availability_window():
    """Taken times for every bookable day, so the calendar can show which days
    still have room in one request. Never exposes who booked them."""
    first, last = booking_window()
    with db() as conn:
        rows = conn.execute(
            "SELECT date, time FROM bookings WHERE date >= ? AND date <= ? AND status != 'cancelled'",
            (first.isoformat(), last.isoformat()),
        ).fetchall()
    taken: dict[str, list[str]] = {}
    for r in rows:
        taken.setdefault(r["date"], []).append(r["time"])
    return {
        "first": first.isoformat(),
        "last": last.isoformat(),
        "taken": {d: sorted(t) for d, t in sorted(taken.items())},
    }


@app.post("/api/bookings", status_code=201)
def create_booking(body: BookingIn, request: Request):
    key = client_key(request)
    service = SERVICES[body.service]
    too_many = HTTPException(429, f"Too many bookings from this device. Please call Rita on {BUSINESS_PHONE}.")

    # Bots fill every field. Pretend it worked, store nothing.
    if body.website:
        with db() as conn:
            if not booking_limiter.allowed(conn, key):
                raise too_many
            booking_limiter.hit(conn, key)
        return {"id": new_ref(), "service": body.service, "service_name": service["name"],
                "price": service["price"], "date": body.date.isoformat(), "time": body.time,
                "name": body.name, "phone": body.phone, "email": body.email,
                "location": body.location, "location_name": LOCATIONS[body.location],
                "note": body.note, "status": "pending"}

    problem = slot_problem(body.date, body.time)
    if problem:
        raise HTTPException(400, problem)

    for _ in range(3):  # retry only on the (very unlikely) ref collision
        ref = new_ref()
        try:
            with db() as conn:
                # Only successful bookings count, so a client retrying after
                # "time taken" never gets locked out.
                if not booking_limiter.allowed(conn, key):
                    raise too_many
                live = conn.execute(
                    "SELECT COUNT(*) AS n FROM bookings WHERE phone = ? AND status != 'cancelled' AND date >= ?",
                    (body.phone, now_lagos().date().isoformat()),
                ).fetchone()["n"]
                if live >= MAX_LIVE_BOOKINGS_PER_PHONE:
                    raise HTTPException(
                        409,
                        f"This number already has {live} upcoming bookings. "
                        f"Call or WhatsApp Rita on {BUSINESS_PHONE} to change them.",
                    )
                conn.execute(
                    """INSERT INTO bookings (id, name, phone, email, location, service, price, date, time, note, created_at)
                       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                    (ref, body.name, body.phone, body.email, body.location, body.service, service["price"],
                     body.date.isoformat(), body.time, body.note, now_lagos().isoformat(timespec="seconds")),
                )
                row = conn.execute("SELECT * FROM bookings WHERE id = ?", (ref,)).fetchone()
                booking_limiter.hit(conn, key)
            return row_to_dict(row)
        except IntegrityError as e:
            if "one_booking_per_slot" in str(e) or "bookings.date" in str(e):
                raise HTTPException(409, "That time was just taken. Please pick another.")
            continue  # id collision — try a new ref
    raise HTTPException(500, "Couldn't save your booking. Please try again.")


@app.post("/api/messages", status_code=201)
def create_message(body: MessageIn, request: Request):
    """Contact form. Stored for Rita's admin page; nothing personal is echoed back."""
    key = client_key(request)
    with db() as conn:
        if not message_limiter.allowed(conn, key):
            raise HTTPException(429, f"You've sent a few messages already. Please call Rita on {BUSINESS_PHONE}.")
        message_limiter.hit(conn, key)
        ref = new_ref("MS")
        if body.website:  # bot: count it, store nothing
            return {"id": ref, "status": "received"}
        while conn.execute("SELECT 1 FROM messages WHERE id = ?", (ref,)).fetchone():
            ref = new_ref("MS")
        conn.execute(
            "INSERT INTO messages (id, name, phone, message, created_at) VALUES (?, ?, ?, ?, ?)",
            (ref, body.name, body.phone, body.message, now_lagos().isoformat(timespec="seconds")),
        )
    return {"id": ref, "status": "received"}


# ---------------------------------------------------------------------------
# Admin (Rita)
# ---------------------------------------------------------------------------
def require_admin(request: Request, authorization: str = Header(default="")):
    if not ADMIN_PASSWORD:
        raise HTTPException(503, "Admin is switched off until ADMIN_PASSWORD is set on the server.")
    key = client_key(request)
    token = authorization.removeprefix("Bearer ").strip()
    # The lockout is checked first: a locked-out caller gets 429 even with the
    # right password, so guessing during a lockout tells them nothing.
    with db() as conn:
        if not admin_fail_limiter.allowed(conn, key):
            outcome = "locked"
        elif hmac.compare_digest(token.encode(), ADMIN_PASSWORD.encode()):
            outcome = "ok"
        else:
            admin_fail_limiter.hit(conn, key)
            outcome = "wrong"
    # Raised outside the `with` so the failed attempt above is committed.
    if outcome == "locked":
        raise HTTPException(429, "Too many wrong attempts. Try again in a few minutes.")
    if outcome == "wrong":
        raise HTTPException(401, "Wrong password.")


@app.get("/api/admin/bookings", dependencies=[Depends(require_admin)])
def list_bookings(scope: Literal["upcoming", "all"] = "upcoming"):
    sql = "SELECT * FROM bookings"
    args: tuple = ()
    if scope == "upcoming":
        sql += " WHERE date >= ?"
        args = (now_lagos().date().isoformat(),)
    sql += " ORDER BY date, time, created_at"
    with db() as conn:
        rows = conn.execute(sql, args).fetchall()
    return {"bookings": [row_to_dict(r) for r in rows]}


@app.patch("/api/admin/bookings/{ref}", dependencies=[Depends(require_admin)])
def update_status(ref: str, body: StatusIn):
    try:
        with db() as conn:
            cur = conn.execute("UPDATE bookings SET status = ? WHERE id = ?", (body.status, ref))
            if cur.rowcount == 0:
                raise HTTPException(404, "Booking not found.")
            row = conn.execute("SELECT * FROM bookings WHERE id = ?", (ref,)).fetchone()
    except IntegrityError:
        raise HTTPException(409, "Someone else has booked that slot since this was cancelled.")
    return row_to_dict(row)


@app.get("/api/admin/messages", dependencies=[Depends(require_admin)])
def list_messages():
    with db() as conn:
        rows = conn.execute("SELECT * FROM messages ORDER BY created_at DESC, id LIMIT 200").fetchall()
    return {"messages": [dict(r) for r in rows]}


@app.patch("/api/admin/messages/{ref}", dependencies=[Depends(require_admin)])
def update_message(ref: str, body: MessageStatusIn):
    with db() as conn:
        cur = conn.execute("UPDATE messages SET status = ? WHERE id = ?", (body.status, ref))
        if cur.rowcount == 0:
            raise HTTPException(404, "Message not found.")
        row = conn.execute("SELECT * FROM messages WHERE id = ?", (ref,)).fetchone()
    return dict(row)


# The website itself, for local runs. On Vercel the CDN serves public/ directly.
if not ON_VERCEL:
    app.mount("/", StaticFiles(directory=PUBLIC, html=True), name="site")


if __name__ == "__main__":
    import uvicorn

    port = int(os.environ.get("PORT", "8000"))
    host = os.environ.get("HOST", "127.0.0.1")  # set HOST=0.0.0.0 to test from a phone on your Wi-Fi
    print(f"  Site:  http://localhost:{port}\n  Admin: http://localhost:{port}/admin.html\n")
    uvicorn.run(app, host=host, port=port)
