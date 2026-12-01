"""Lash by Rita — booking backend.

Run from the lash-by-rita folder:
    .venv\\Scripts\\python server\\app.py

Then open http://localhost:8000 (site) and http://localhost:8000/admin.html (Rita).

On Vercel, `pyproject.toml` points Vercel at this file, the `public/` folder is
served by Vercel's CDN, and bookings go to Postgres (Neon) via DATABASE_URL.

Settings (environment variables):
    ADMIN_PASSWORD  password for Rita's admin page. Required on Vercel. Locally,
                    if unset, a random one is generated and printed at startup.
    DATABASE_URL    Postgres connection string. If set, Postgres is used;
                    otherwise a local SQLite file.
    LASH_DB         path to the SQLite file (default: data/bookings.db)
    PORT            port to listen on locally (default: 8000)
"""

from __future__ import annotations

import hmac
import os
import re
import secrets
import sqlite3
import string
import time
from collections import defaultdict, deque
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
    "classic": {"name": "Classic", "price": 2500},
    "hybrid": {"name": "Hybrid", "price": 3000},
}
HOURS = [f"{h:02d}:00" for h in range(9, 19)]  # 9 AM – 6 PM starts
BOOKING_WINDOW_DAYS = 21                        # today + next 20 days
CLOSED_WEEKDAYS = {6}                           # Monday=0 … Sunday=6
LAGOS = timezone(timedelta(hours=1))            # WAT, no daylight saving

# ---------------------------------------------------------------------------
# Paths and settings
# ---------------------------------------------------------------------------
BASE = Path(__file__).resolve().parent.parent
PUBLIC = BASE / "public"
DB_PATH = Path(os.environ.get("LASH_DB", BASE / "data" / "bookings.db"))
ON_VERCEL = bool(os.environ.get("VERCEL"))
DATABASE_URL = os.environ.get("DATABASE_URL") or os.environ.get("POSTGRES_URL") or ""
USE_PG = bool(DATABASE_URL)

if ON_VERCEL and not USE_PG:
    # SQLite on Vercel would silently lose bookings — refuse loudly instead.
    raise RuntimeError("DATABASE_URL is not set. Connect a Postgres database (Neon) to this Vercel project.")

ADMIN_PASSWORD = os.environ.get("ADMIN_PASSWORD", "")
if not ADMIN_PASSWORD and not ON_VERCEL:
    ADMIN_PASSWORD = secrets.token_urlsafe(9)
    print(f"\n  No ADMIN_PASSWORD set. Rita's admin password for this run: {ADMIN_PASSWORD}\n")

# ---------------------------------------------------------------------------
# Database
# ---------------------------------------------------------------------------
SCHEMA = """
CREATE TABLE IF NOT EXISTS bookings (
    id          TEXT PRIMARY KEY,
    name        TEXT NOT NULL,
    phone       TEXT NOT NULL,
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
    _schema_ready = True


@contextmanager
def db():
    """One connection per request; commits on success, rolls back on error."""
    if USE_PG:
        # prepare_threshold=None keeps it compatible with Neon's pooled connections.
        with psycopg.connect(DATABASE_URL, row_factory=dict_row, prepare_threshold=None, connect_timeout=10) as raw:
            conn = Conn(raw)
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
    if day < today or day >= today + timedelta(days=BOOKING_WINDOW_DAYS):
        return f"You can book up to {BOOKING_WINDOW_DAYS} days ahead."
    if day.weekday() in CLOSED_WEEKDAYS:
        return "We're closed on Sundays."
    if day == today and int(t[:2]) <= now.hour:
        return "That time has already passed."
    return None


PHONE_RE = re.compile(r"^[789][01]\d{8}$")


def normalize_phone(raw: str) -> str | None:
    """Accepts 0803…, 803…, +234803…, 234 803 … — returns 0XXXXXXXXXX."""
    digits = re.sub(r"\D", "", raw)
    if digits.startswith("234"):
        digits = digits[3:]
    if digits.startswith("0"):
        digits = digits[1:]
    return "0" + digits if PHONE_RE.match(digits) else None


REF_ALPHABET = string.ascii_uppercase.replace("O", "").replace("I", "") + "23456789"


def new_ref() -> str:
    return "LR-" + "".join(secrets.choice(REF_ALPHABET) for _ in range(5))


class RateLimiter:
    """Tiny in-memory sliding window. Good enough for one small server."""

    def __init__(self, limit: int, window_s: int):
        self.limit, self.window = limit, window_s
        self.hits: dict[str, deque[float]] = defaultdict(deque)

    def _window(self, key: str) -> deque[float]:
        now = time.monotonic()
        q = self.hits[key]
        while q and now - q[0] > self.window:
            q.popleft()
        return q

    def allowed(self, key: str) -> bool:
        """Is there room left? Doesn't use any up."""
        return len(self._window(key)) < self.limit

    def hit(self, key: str) -> None:
        self._window(key).append(time.monotonic())

    def check(self, key: str) -> bool:
        """allowed() + hit() in one go."""
        if not self.allowed(key):
            return False
        self.hit(key)
        return True


booking_limiter = RateLimiter(limit=5, window_s=600)       # 5 successful bookings / 10 min / device
admin_fail_limiter = RateLimiter(limit=10, window_s=600)   # 10 wrong passwords / 10 min


def client_ip(request: Request) -> str:
    # Behind a proxy (Render, Railway…), the real IP is in X-Forwarded-For.
    fwd = request.headers.get("x-forwarded-for")
    if fwd:
        return fwd.split(",")[0].strip()
    return request.client.host if request.client else "unknown"


def row_to_dict(row: sqlite3.Row) -> dict:
    d = dict(row)
    d["service_name"] = SERVICES[d["service"]]["name"]
    return d


# ---------------------------------------------------------------------------
# Request models
# ---------------------------------------------------------------------------
class BookingIn(BaseModel):
    service: Literal["classic", "hybrid"]
    date: Date
    time: str
    name: str = Field(max_length=80)
    phone: str = Field(max_length=24)
    note: str = Field(default="", max_length=500)
    website: str = Field(default="", max_length=200)  # honeypot — humans never see it

    @field_validator("name")
    @classmethod
    def clean_name(cls, v: str) -> str:
        v = " ".join(v.split())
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

    @field_validator("note")
    @classmethod
    def clean_note(cls, v: str) -> str:
        return v.strip()


class StatusIn(BaseModel):
    status: Literal["pending", "confirmed", "cancelled"]


# ---------------------------------------------------------------------------
# App
# ---------------------------------------------------------------------------
app = FastAPI(title="Lash by Rita", docs_url=None, redoc_url=None)


@app.exception_handler(RequestValidationError)
async def friendly_validation_error(_: Request, exc: RequestValidationError):
    """Turn Pydantic's error list into one sentence the website can show."""
    first = exc.errors()[0] if exc.errors() else {}
    msg = str(first.get("msg", "Please check your details."))
    msg = msg.removeprefix("Value error, ")
    if first.get("type") in {"literal_error", "date_from_datetime_parsing", "date_parsing"}:
        msg = "Please choose a set, day and time."
    return JSONResponse(status_code=400, content={"detail": msg})


@app.get("/api/availability")
def availability(date: Date):
    """Times already taken on a day. Never exposes who booked them."""
    with db() as conn:
        rows = conn.execute(
            "SELECT time FROM bookings WHERE date = ? AND status != 'cancelled'",
            (date.isoformat(),),
        ).fetchall()
    return {"date": date.isoformat(), "taken": sorted(r["time"] for r in rows)}


@app.post("/api/bookings", status_code=201)
def create_booking(body: BookingIn, request: Request):
    # Only successful bookings count, so a client retrying after "time taken"
    # never gets locked out.
    ip = client_ip(request)
    if not booking_limiter.allowed(ip):
        raise HTTPException(429, "Too many bookings from this device. Please call Rita on 0703 883 3634.")

    service = SERVICES[body.service]

    # Bots fill every field. Pretend it worked, store nothing.
    if body.website:
        booking_limiter.hit(ip)
        return {"id": new_ref(), "service": body.service, "service_name": service["name"],
                "price": service["price"], "date": body.date.isoformat(), "time": body.time,
                "name": body.name, "phone": body.phone, "status": "pending"}

    problem = slot_problem(body.date, body.time)
    if problem:
        raise HTTPException(400, problem)

    for _ in range(3):  # retry only on the (very unlikely) ref collision
        ref = new_ref()
        try:
            with db() as conn:
                conn.execute(
                    """INSERT INTO bookings (id, name, phone, service, price, date, time, note, created_at)
                       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                    (ref, body.name, body.phone, body.service, service["price"],
                     body.date.isoformat(), body.time, body.note, now_lagos().isoformat(timespec="seconds")),
                )
                row = conn.execute("SELECT * FROM bookings WHERE id = ?", (ref,)).fetchone()
            booking_limiter.hit(ip)
            return row_to_dict(row)
        except IntegrityError as e:
            if "one_booking_per_slot" in str(e) or "bookings.date" in str(e):
                raise HTTPException(409, "That time was just taken. Please pick another.")
            continue  # id collision — try a new ref
    raise HTTPException(500, "Couldn't save your booking. Please try again.")


# ---------------------------------------------------------------------------
# Admin (Rita)
# ---------------------------------------------------------------------------
def require_admin(request: Request, authorization: str = Header(default="")):
    ip = client_ip(request)
    if not ADMIN_PASSWORD:
        raise HTTPException(503, "Admin is switched off until ADMIN_PASSWORD is set on the server.")
    token = authorization.removeprefix("Bearer ").strip()
    if hmac.compare_digest(token.encode(), ADMIN_PASSWORD.encode()):
        return
    if not admin_fail_limiter.check(ip):
        raise HTTPException(429, "Too many wrong attempts. Try again in a few minutes.")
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


# The website itself, for local runs. On Vercel the CDN serves public/ directly.
if not ON_VERCEL:
    app.mount("/", StaticFiles(directory=PUBLIC, html=True), name="site")


if __name__ == "__main__":
    import uvicorn

    port = int(os.environ.get("PORT", "8000"))
    print(f"  Site:  http://localhost:{port}\n  Admin: http://localhost:{port}/admin.html\n")
    uvicorn.run(app, host="0.0.0.0", port=port)
