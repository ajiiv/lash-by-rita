"""Test setup: a throwaway SQLite database per test, a known admin password.

Environment must be set before `server.app` is imported, because the app reads
its settings at import time.
"""

import os
import sys
from datetime import timedelta
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

os.environ.pop("DATABASE_URL", None)
os.environ.pop("POSTGRES_URL", None)
os.environ.pop("VERCEL", None)
os.environ["ADMIN_PASSWORD"] = "test-admin-password-123"

from fastapi.testclient import TestClient  # noqa: E402

import server.app as appmod  # noqa: E402

ADMIN = {"Authorization": "Bearer test-admin-password-123"}


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setattr(appmod, "DB_PATH", tmp_path / "test.db")
    monkeypatch.setattr(appmod, "_schema_ready", False)
    # In-memory limiters (if any) must not leak between tests.
    for name in dir(appmod):
        obj = getattr(appmod, name)
        if hasattr(obj, "hits") and isinstance(getattr(obj, "hits"), dict):
            obj.hits.clear()
    with TestClient(appmod.app, raise_server_exceptions=False) as c:
        yield c


def open_day(skip: int = 1) -> str:
    """The `skip`-th open (non-Sunday) day from tomorrow, as YYYY-MM-DD."""
    d = appmod.now_lagos().date()
    found = 0
    while True:
        d += timedelta(days=1)
        if d.weekday() not in appmod.CLOSED_WEEKDAYS:
            found += 1
            if found == skip:
                return d.isoformat()


def booking(**over):
    body = {
        "service": "classic",
        "date": open_day(),
        "time": "10:00",
        "name": "Amaka Obi",
        "phone": "0803 123 4567",
        "email": "Amaka.Obi@Gmail.com ",
        "location": "bingham",
        "note": "",
    }
    body.update(over)
    return body
