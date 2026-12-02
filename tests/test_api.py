"""Functional tests for the public booking API and Rita's admin API."""

from datetime import timedelta

from conftest import ADMIN, appmod, booking, open_day


# ---------------------------------------------------------------- availability
def test_availability_empty(client):
    day = open_day()
    r = client.get(f"/api/availability?date={day}")
    assert r.status_code == 200
    assert r.json() == {"date": day, "taken": []}


def test_availability_shows_taken_slot_without_personal_data(client):
    client.post("/api/bookings", json=booking(time="11:00"))
    r = client.get(f"/api/availability?date={open_day()}")
    assert r.json()["taken"] == ["11:00"]
    assert "Amaka" not in r.text and "0803" not in r.text


def test_availability_rejects_bad_date(client):
    assert client.get("/api/availability?date=tomorrow").status_code == 400
    assert client.get("/api/availability").status_code == 400


# -------------------------------------------------------------------- bookings
def test_create_booking(client):
    r = client.post("/api/bookings", json=booking(service="hybrid", note="  first time  "))
    assert r.status_code == 201, r.text
    b = r.json()
    assert b["id"].startswith("LR-") and len(b["id"]) == 8
    assert b["price"] == 4000 and b["service_name"] == "Hybrid"
    assert b["phone"] == "08031234567"
    assert b["note"] == "first time"
    assert b["status"] == "pending"


def test_price_comes_from_server_not_client(client):
    r = client.post("/api/bookings", json=booking(price=1))
    assert r.json()["price"] == 3000


def test_double_booking_same_slot_is_refused(client):
    assert client.post("/api/bookings", json=booking()).status_code == 201
    r = client.post("/api/bookings", json=booking(name="Someone Else", phone="08091112222"))
    assert r.status_code == 409


def test_phone_formats(client):
    for i, p in enumerate(["+234 803 123 4567", "2348031234567", "803-123-4567"]):
        r = client.post("/api/bookings", json=booking(phone=p, time=f"{10 + i}:00"))
        assert r.status_code == 201, (p, r.text)
        assert r.json()["phone"] == "08031234567"


def test_validation_errors_are_friendly(client):
    cases = [
        booking(phone="12345"),
        booking(name="   "),
        booking(name="1234"),
        booking(service="mega-volume"),
        booking(time="08:00"),
        booking(time="10:30"),
        booking(date="not-a-date"),
    ]
    for body in cases:
        r = client.post("/api/bookings", json=body)
        assert r.status_code == 400, (body, r.text)
        assert isinstance(r.json()["detail"], str)


def test_closed_past_and_far_future_days_refused(client):
    today = appmod.now_lagos().date()
    sunday = today + timedelta(days=(6 - today.weekday()) % 7 or 7)
    for d in [sunday, today - timedelta(days=1), today + timedelta(days=appmod.BOOKING_WINDOW_DAYS)]:
        r = client.post("/api/bookings", json=booking(date=d.isoformat()))
        assert r.status_code == 400, (d, r.text)


def test_honeypot_stores_nothing(client):
    r = client.post("/api/bookings", json=booking(website="http://spam.example"))
    assert r.status_code == 201
    assert client.get(f"/api/availability?date={open_day()}").json()["taken"] == []


# ----------------------------------------------------------------------- admin
def test_admin_list_and_status_flow(client):
    ref = client.post("/api/bookings", json=booking()).json()["id"]
    r = client.get("/api/admin/bookings", headers=ADMIN)
    assert r.status_code == 200
    assert [b["id"] for b in r.json()["bookings"]] == [ref]

    r = client.patch(f"/api/admin/bookings/{ref}", json={"status": "confirmed"}, headers=ADMIN)
    assert r.status_code == 200 and r.json()["status"] == "confirmed"

    # cancelling frees the slot
    client.patch(f"/api/admin/bookings/{ref}", json={"status": "cancelled"}, headers=ADMIN)
    assert client.get(f"/api/availability?date={open_day()}").json()["taken"] == []

    # restoring after someone else took the slot is refused
    client.post("/api/bookings", json=booking(name="Second Client", phone="08091112222"))
    r = client.patch(f"/api/admin/bookings/{ref}", json={"status": "pending"}, headers=ADMIN)
    assert r.status_code == 409


def test_admin_unknown_booking_and_bad_status(client):
    assert client.patch("/api/admin/bookings/LR-NOPE1", json={"status": "confirmed"}, headers=ADMIN).status_code == 404
    ref = client.post("/api/bookings", json=booking()).json()["id"]
    assert client.patch(f"/api/admin/bookings/{ref}", json={"status": "deleted"}, headers=ADMIN).status_code == 400


# -------------------------------------------------------------------- messages
def message(**over):
    body = {"name": "Chioma", "phone": "0812 345 6789", "message": "Do you do lash removal?"}
    body.update(over)
    return body


def test_contact_message_saved_and_visible_to_admin(client):
    r = client.post("/api/messages", json=message())
    assert r.status_code == 201
    out = r.json()
    assert out["status"] == "received" and out["id"].startswith("MS-")
    assert "Chioma" not in r.text  # nothing personal echoed back

    msgs = client.get("/api/admin/messages", headers=ADMIN).json()["messages"]
    assert len(msgs) == 1 and msgs[0]["message"] == "Do you do lash removal?" and msgs[0]["status"] == "new"
    assert msgs[0]["phone"] == "08123456789"

    r = client.patch(f"/api/admin/messages/{out['id']}", json={"status": "read"}, headers=ADMIN)
    assert r.status_code == 200 and r.json()["status"] == "read"


def test_contact_message_validation(client):
    for body in [message(message=" "), message(phone="123"), message(name=""), message(message="x" * 1001), {"name": "A"}]:
        r = client.post("/api/messages", json=body)
        assert r.status_code == 400, (body, r.text)
        assert isinstance(r.json()["detail"], str)


def test_contact_honeypot_and_rate_limit(client):
    assert client.post("/api/messages", json=message(website="spam")).status_code == 201
    assert client.get("/api/admin/messages", headers=ADMIN).json()["messages"] == []
    codes = [client.post("/api/messages", json=message()).status_code for _ in range(5)]
    assert codes == [201, 201, 201, 201, 429]


def test_admin_messages_require_password(client):
    assert client.get("/api/admin/messages").status_code == 401
    assert client.patch("/api/admin/messages/MS-AAAAA", json={"status": "read"}).status_code == 401
    assert client.patch("/api/admin/messages/MS-AAAAA", json={"status": "read"}, headers=ADMIN).status_code == 404


# ------------------------------------------------------- email, location, window
def test_booking_saves_email_and_location(client):
    r = client.post("/api/bookings", json=booking(location="kaduna"))
    assert r.status_code == 201, r.text
    b = r.json()
    assert b["email"] == "amaka.obi@gmail.com"
    assert b["location"] == "kaduna" and b["location_name"] == "Kaduna"
    listed = client.get("/api/admin/bookings", headers=ADMIN).json()["bookings"][0]
    assert listed["email"] == "amaka.obi@gmail.com" and listed["location_name"] == "Kaduna"


def test_email_and_location_are_required_and_checked(client):
    for body in [booking(email="not-an-email"), booking(email="a b@c.com"), booking(email=""),
                 booking(location="lagos"), booking(location="")]:
        r = client.post("/api/bookings", json=body)
        assert r.status_code == 400, (body, r.text)
        assert isinstance(r.json()["detail"], str)
    no_email = booking(); no_email.pop("email")
    no_location = booking(); no_location.pop("location")
    assert client.post("/api/bookings", json=no_email).status_code == 400
    assert client.post("/api/bookings", json=no_location).status_code == 400


def test_availability_window_lists_taken_times_only(client):
    client.post("/api/bookings", json=booking(time="12:00"))
    r = client.get("/api/availability/window")
    assert r.status_code == 200
    data = r.json()
    today = appmod.now_lagos().date()
    assert data["first"] == today.isoformat()
    assert data["last"] == (today + timedelta(days=appmod.BOOKING_WINDOW_DAYS - 1)).isoformat()
    assert data["taken"] == {open_day(): ["12:00"]}
    assert "Amaka" not in r.text and "gmail" not in r.text and "0803" not in r.text


def test_old_database_gets_new_columns(client, tmp_path, monkeypatch):
    import sqlite3
    old = tmp_path / "old.db"
    raw = sqlite3.connect(old)
    raw.executescript("""CREATE TABLE bookings (id TEXT PRIMARY KEY, name TEXT NOT NULL, phone TEXT NOT NULL,
        service TEXT NOT NULL, price INTEGER NOT NULL, date TEXT NOT NULL, time TEXT NOT NULL,
        note TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'pending', created_at TEXT NOT NULL);
        INSERT INTO bookings VALUES ('LR-OLD11','Old Client','08030000000','classic',2500,'2026-01-05','10:00','','pending','x');""")
    raw.commit(); raw.close()
    monkeypatch.setattr(appmod, "DB_PATH", old)
    monkeypatch.setattr(appmod, "_schema_ready", False)
    rows = client.get("/api/admin/bookings?scope=all", headers=ADMIN).json()["bookings"]
    assert rows[0]["email"] == "" and rows[0]["location_name"] == ""
    assert client.post("/api/bookings", json=booking()).status_code == 201


def test_clear_messages_for_past_day_and_bad_availability_date(client):
    yesterday = (appmod.now_lagos().date() - timedelta(days=1)).isoformat()
    r = client.post("/api/bookings", json=booking(date=yesterday))
    assert r.status_code == 400 and "already passed" in r.json()["detail"]
    r = client.get("/api/availability?date=2026-12-22' OR 1=1--")
    assert r.status_code == 400 and r.json()["detail"] == "Please pick a valid day."
