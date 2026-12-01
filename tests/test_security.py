"""Security tests. Each one maps to an item in SECURITY.md.

All of these run against a local throwaway database — never production.
"""

import pytest

from conftest import ADMIN, appmod, booking, open_day

SQLI = ["' OR '1'='1", "'; DROP TABLE bookings; --", "Robert'); DROP TABLE bookings;--", "1 UNION SELECT * FROM bookings"]
XSS = '<img src=x onerror="alert(1)"><script>alert(1)</script>'


# ---------------------------------------------------------------- injection
@pytest.mark.parametrize("payload", SQLI)
def test_sql_injection_in_fields_is_stored_as_text(client, payload):
    r = client.post("/api/bookings", json=booking(name=f"Ada {payload}", note=payload))
    assert r.status_code == 201, r.text
    assert r.json()["note"] == payload
    # table still exists and holds exactly one booking
    rows = client.get("/api/admin/bookings?scope=all", headers=ADMIN).json()["bookings"]
    assert len(rows) == 1


@pytest.mark.parametrize("payload", SQLI)
def test_sql_injection_in_query_and_path(client, payload):
    assert client.get("/api/availability", params={"date": payload}).status_code == 400
    r = client.patch(f"/api/admin/bookings/{payload}", json={"status": "cancelled"}, headers=ADMIN)
    assert r.status_code in (404, 405)
    r = client.get("/api/admin/bookings", params={"scope": payload}, headers=ADMIN)
    assert r.status_code == 400


def test_xss_payload_is_returned_as_json_not_html(client):
    r = client.post("/api/bookings", json=booking(name=f"Ada {XSS}", note=XSS))
    assert r.status_code == 201
    assert r.headers["content-type"].startswith("application/json")
    assert r.json()["note"] == XSS  # stored verbatim; the pages render it with textContent


def test_control_characters_are_rejected_or_stripped(client):
    # NUL bytes crash Postgres inserts (500). They must never reach the database.
    r = client.post("/api/bookings", json=booking(name="Ada\x00Obi", note="hi\x00\x07there"))
    assert r.status_code in (201, 400)
    if r.status_code == 201:
        assert "\x00" not in r.json()["name"] and "\x00" not in r.json()["note"]


def test_overlong_fields_rejected(client):
    assert client.post("/api/bookings", json=booking(name="A" * 81)).status_code == 400
    assert client.post("/api/bookings", json=booking(note="x" * 501)).status_code == 400
    assert client.post("/api/bookings", json=booking(time="1" * 10_000)).status_code == 400


# ---------------------------------------------------------- CSRF / CORS
def test_form_encoded_cross_site_post_is_not_accepted(client):
    """An HTML form on another site can only send urlencoded/multipart/text-plain."""
    r = client.post("/api/bookings", data=booking(), headers={"Origin": "https://evil.example"})
    assert r.status_code >= 400
    import json
    r = client.post("/api/bookings", content=json.dumps(booking()),
                    headers={"Content-Type": "text/plain", "Origin": "https://evil.example"})
    assert r.status_code >= 400
    assert client.get(f"/api/availability?date={open_day()}").json()["taken"] == []


def test_no_permissive_cors(client):
    r = client.options("/api/bookings", headers={
        "Origin": "https://evil.example",
        "Access-Control-Request-Method": "POST",
        "Access-Control-Request-Headers": "content-type",
    })
    assert "access-control-allow-origin" not in r.headers
    r = client.get("/api/admin/bookings", headers={**ADMIN, "Origin": "https://evil.example"})
    assert "access-control-allow-origin" not in r.headers


# ---------------------------------------------------------- authentication
def test_admin_requires_password(client):
    assert client.get("/api/admin/bookings").status_code == 401
    assert client.get("/api/admin/bookings", headers={"Authorization": "Bearer wrong"}).status_code == 401
    assert client.get("/api/admin/bookings", headers={"Authorization": "test-admin-password-123x"}).status_code == 401
    assert client.patch("/api/admin/bookings/LR-AAAAA", json={"status": "cancelled"}).status_code == 401


def test_admin_lockout_also_blocks_the_correct_password(client):
    """Otherwise a locked-out attacker still learns when a guess is right."""
    for _ in range(10):
        client.get("/api/admin/bookings", headers={"Authorization": "Bearer guess"})
    assert client.get("/api/admin/bookings", headers={"Authorization": "Bearer guess"}).status_code == 429
    assert client.get("/api/admin/bookings", headers=ADMIN).status_code == 429


def test_spoofed_forwarded_for_does_not_bypass_rate_limit(client):
    codes = []
    for i in range(7):
        r = client.post("/api/bookings",
                        json=booking(time=f"{9 + i:02d}:00", phone=f"0803123456{i}"),
                        headers={"X-Forwarded-For": f"10.0.0.{i}"})
        codes.append(r.status_code)
    assert 429 in codes, codes


def test_admin_lockout_cannot_be_bypassed_with_forwarded_for(client):
    for i in range(12):
        client.get("/api/admin/bookings", headers={"Authorization": "Bearer guess", "X-Forwarded-For": f"10.1.0.{i}"})
    assert client.get("/api/admin/bookings", headers={"Authorization": "Bearer guess"}).status_code == 429


def test_one_phone_cannot_take_every_slot(client):
    limit = getattr(appmod, "MAX_LIVE_BOOKINGS_PER_PHONE", None)
    assert limit, "no per-phone cap: one number can book the whole calendar"
    codes = [client.post("/api/bookings", json=booking(time=f"{9 + i:02d}:00")).status_code for i in range(limit + 1)]
    assert codes[:limit] == [201] * limit and codes[limit] == 409, codes


# ---------------------------------------------------------- exposure / headers
def test_api_schema_not_public(client):
    for path in ("/docs", "/redoc", "/openapi.json"):
        assert client.get(path).status_code == 404, path


@pytest.mark.parametrize("path", ["/.env.local", "/server/app.py", "/..%2fserver%2fapp.py", "/data/bookings.db", "/%2e%2e/pyproject.toml"])
def test_private_files_not_served(client, path):
    assert client.get(path).status_code == 404


def test_security_headers(client):
    for path in ("/", "/api/availability?date=" + open_day()):
        h = client.get(path).headers
        assert h.get("x-content-type-options") == "nosniff", path
        assert "frame-ancestors 'none'" in h.get("content-security-policy", ""), path
        assert "script-src 'self'" in h.get("content-security-policy", ""), path
        assert h.get("referrer-policy") == "strict-origin-when-cross-origin", path
        assert h.get("x-frame-options") == "DENY", path


def test_admin_responses_not_cached(client):
    r = client.get("/api/admin/bookings", headers=ADMIN)
    assert "no-store" in r.headers.get("cache-control", "")


def test_server_errors_do_not_leak_internals(client, monkeypatch):
    def boom(*a, **k):
        raise RuntimeError("secret connection string postgres://user:pw@host")
    monkeypatch.setattr(appmod, "db", boom)
    r = client.get(f"/api/availability?date={open_day()}")
    assert r.status_code == 500
    assert "postgres://" not in r.text and "Traceback" not in r.text
