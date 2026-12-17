"""Integration tests: real HTTP server, real SQLite, audio disabled."""

from __future__ import annotations

import http.cookiejar
import json
import shutil
import tempfile
import threading
import time
import unittest
import urllib.error
import urllib.request
from pathlib import Path

from unzzz.audio import build_beep
from unzzz.auth import Auth
from unzzz.db import Store
from unzzz.engine import Engine
from unzzz.web import App

PASSWORD = "correct-horse-battery"


class Client:
    def __init__(self, base: str) -> None:
        self.base = base
        self.jar = http.cookiejar.CookieJar()
        self.opener = urllib.request.build_opener(
            urllib.request.HTTPCookieProcessor(self.jar)
        )

    def request(self, method: str, path: str, body=None, csrf: bool = True, headers=None):
        data = None if body is None else json.dumps(body).encode()
        hdrs = {"Accept": "application/json"}
        if data is not None:
            hdrs["Content-Type"] = "application/json"
        if csrf and method != "GET":
            hdrs["X-Unzzz-Csrf"] = "1"
        hdrs.update(headers or {})
        req = urllib.request.Request(self.base + path, data=data, headers=hdrs, method=method)
        try:
            resp = self.opener.open(req, timeout=8)
            status, raw = resp.status, resp.read()
            resp_headers = dict(resp.headers)
        except urllib.error.HTTPError as exc:
            status, raw = exc.code, exc.read()
            resp_headers = dict(exc.headers)
            exc.close()
        try:
            payload = json.loads(raw) if raw else None
        except (UnicodeDecodeError, json.JSONDecodeError):
            payload = raw.decode("utf-8", "replace")
        return status, payload, resp_headers

    def request_bytes(self, method: str, path: str, data: bytes | None = None,
                      content_type: str | None = None, csrf: bool = True, headers=None):
        hdrs = {"Accept": "application/json"}
        if content_type:
            hdrs["Content-Type"] = content_type
        if csrf and method != "GET":
            hdrs["X-Unzzz-Csrf"] = "1"
        hdrs.update(headers or {})
        req = urllib.request.Request(self.base + path, data=data, headers=hdrs, method=method)
        try:
            resp = self.opener.open(req, timeout=8)
            return resp.status, resp.read(), dict(resp.headers)
        except urllib.error.HTTPError as exc:
            body = exc.read()
            headers = dict(exc.headers)
            exc.close()
            return exc.code, body, headers


class ServerFixture:
    def __init__(self) -> None:
        self.tmp = Path(tempfile.mkdtemp(prefix="unzzz-test-"))
        self.store = Store(self.tmp / "test.sqlite3")
        self.auth = Auth(self.store)
        self.engine = Engine(self.store, self.tmp, audio_command="none")
        self.app = App(self.store, self.engine, self.auth, self.tmp)
        self.httpd = self.app.make_server("127.0.0.1", 0)
        self.port = self.httpd.server_address[1]
        self.engine.start()
        self.thread = threading.Thread(
            target=self.httpd.serve_forever, kwargs={"poll_interval": 0.2}, daemon=True
        )
        self.thread.start()
        self.client = Client(f"http://127.0.0.1:{self.port}")

    def close(self) -> None:
        self.httpd.shutdown()
        self.httpd.server_close()
        self.engine.stop()
        self.store.close()
        self.thread.join(timeout=3)
        shutil.rmtree(self.tmp, ignore_errors=True)

    # helpers -------------------------------------------------------------
    def setup_admin(self) -> None:
        status, data, _ = self.client.request(
            "POST", "/api/setup", {"password": PASSWORD}
        )
        assert status == 200, (status, data)

    def add_user(self, name: str) -> dict:
        status, data, _ = self.client.request("POST", "/api/users", {"name": name})
        assert status == 201, (status, data)
        return data["user"]

    def create_alarm(self, **over) -> dict:
        payload = {
            "label": "Wake up",
            "time": "07:30",
            "days": [1, 2, 3, 4, 5],
            "once_date": None,
            "enabled": True,
            "mode": "standard",
            "difficulty": "normal",
            "snooze_minutes": 9,
            "max_snoozes": 2,
            "max_ring_minutes": 15,
        }
        payload.update(over)
        status, data, _ = self.client.request("POST", "/api/alarms", payload)
        assert status == 201, (status, data)
        return data["alarm"]

    def state(self) -> dict:
        status, data, _ = self.client.request("GET", "/api/state")
        assert status == 200, (status, data)
        return data

    def ring(self, alarm_id: int) -> dict:
        status, data, _ = self.client.request(
            "POST", f"/api/alarms/{alarm_id}/ring", {}
        )
        assert status == 201, (status, data)
        return data["event"]

    def solve(self, token: str) -> dict:
        status, data, _ = self.client.request("GET", f"/api/s/{token}")
        assert status == 200, (status, data)
        question = data["challenge"]["question"]
        expression = question.replace("×", "*").replace("−", "-")
        answer = int(eval(expression, {"__builtins__": {}}, {}))
        return self.answer(token, str(answer))

    def answer(self, token: str, value: str) -> dict:
        status, data, _ = self.client.request(
            "POST", f"/api/s/{token}/answer", {"answer": value}
        )
        assert status == 200, (status, data)
        return data

    def add_question(self, question: str, answer: str,
                     kind: str = "text", options=None) -> dict:
        status, data, _ = self.client.request(
            "POST", "/api/questions",
            {"question": question, "answer": answer, "kind": kind,
             "options": options or []},
        )
        assert status == 201, (status, data)
        return data["question"]


class ApiBase(unittest.TestCase):
    def setUp(self) -> None:
        self.fx = ServerFixture()

    def tearDown(self) -> None:
        self.fx.close()


class AuthTests(ApiBase):
    def test_setup_login_csrf_and_logout(self) -> None:
        status, data, _ = self.fx.client.request("GET", "/api/state")
        self.assertEqual(status, 200)
        self.assertTrue(data["needs_setup"])

        status, _data, _ = self.fx.client.request(
            "POST", "/api/alarms", {"label": "x", "time": "07:30", "days": [1]}
        )
        self.assertEqual(status, 401)

        status, _data, _ = self.fx.client.request(
            "POST", "/api/setup", {"password": "short"}
        )
        self.assertEqual(status, 400)

        self.fx.setup_admin()
        state = self.fx.state()
        self.assertTrue(state["authenticated"])
        self.assertFalse(state["needs_setup"])

        status, _data, _ = self.fx.client.request(
            "POST", "/api/alarms", {"label": "x"}, csrf=False
        )
        self.assertEqual(status, 403)

        status, _data, _ = self.fx.client.request(
            "POST",
            "/api/alarms",
            {"label": "x"},
            headers={"Origin": "http://evil.example"},
        )
        self.assertEqual(status, 403)

        status, _data, _ = self.fx.client.request("POST", "/api/logout", {})
        self.assertEqual(status, 200)
        status, _data, _ = self.fx.client.request("GET", "/api/state")
        self.assertEqual(status, 401)

        status, _data, _ = self.fx.client.request(
            "POST", "/api/login", {"password": "wrong"}
        )
        self.assertEqual(status, 401)
        status, _data, _ = self.fx.client.request(
            "POST", "/api/login", {"password": PASSWORD}
        )
        self.assertEqual(status, 200)
        self.assertEqual(self.fx.state()["authenticated"], True)

    def test_login_throttle(self) -> None:
        self.fx.setup_admin()
        self.fx.client.request("POST", "/api/logout", {})
        for _ in range(4):
            status, _data, _ = self.fx.client.request(
                "POST", "/api/login", {"password": "nope"}
            )
            self.assertEqual(status, 401)
        status, data, headers = self.fx.client.request(
            "POST", "/api/login", {"password": "nope"}
        )
        self.assertEqual(status, 429)
        self.assertIn("Retry-After", headers)
        status, _data, _ = self.fx.client.request(
            "POST", "/api/login", {"password": PASSWORD}
        )
        self.assertEqual(status, 429)

    def test_password_change(self) -> None:
        self.fx.setup_admin()
        status, _data, _ = self.fx.client.request(
            "POST", "/api/password", {"current": "wrong", "new": "new-password-123"}
        )
        self.assertEqual(status, 403)
        status, _data, _ = self.fx.client.request(
            "POST", "/api/password", {"current": PASSWORD, "new": "new-password-123"}
        )
        self.assertEqual(status, 200)
        # Existing session survives; other sessions would not.
        self.assertTrue(self.fx.state()["authenticated"])


class UserTests(ApiBase):
    def test_user_crud_and_alarm_selection_limit(self) -> None:
        self.fx.setup_admin()
        ada = self.fx.add_user("Ada")
        self.assertEqual(ada["name"], "Ada")
        status, data, _ = self.fx.client.request("POST", "/api/users", {"name": " ada "})
        self.assertEqual(status, 409)

        for name in ["Bob", "Cy", "Dee", "Eve", "Fay", "Gus"]:
            self.fx.add_user(name)

        state = self.fx.state()
        self.assertEqual(len(state["users"]), 7)
        self.assertEqual(state["limits"]["max_users"], 200)
        self.assertEqual(state["limits"]["max_alarm_users"], 6)

        status, data, _ = self.fx.client.request(
            "POST",
            "/api/alarms",
            {
                "label": "Too many",
                "time": "07:30",
                "days": [1, 2, 3, 4, 5],
                "mode": "challenge",
                "participants": list(range(1, 8)),
                "enabled": True,
            },
        )
        self.assertEqual(status, 400)
        self.assertIn("at most 6", data["error"])

        status, data, _ = self.fx.client.request(
            "PUT", f"/api/users/{ada['id']}", {"name": "Ada L."}
        )
        self.assertEqual(status, 200)
        self.assertEqual(data["user"]["name"], "Ada L.")
        status, data, _ = self.fx.client.request(
            "PUT", f"/api/users/{ada['id']}", {"active": False}
        )
        self.assertEqual(status, 200)
        self.assertEqual(data["user"]["active"], 0)

        status, _data, _ = self.fx.client.request(
            "DELETE", f"/api/users/{ada['id']}"
        )
        self.assertEqual(status, 200)
        status, _data, _ = self.fx.client.request(
            "DELETE", f"/api/users/{ada['id']}"
        )
        self.assertEqual(status, 404)


class ChallengeFlowTests(ApiBase):
    def test_full_challenge_flow(self) -> None:
        self.fx.setup_admin()
        self.fx.add_user("Ada")
        self.fx.add_user("Bob")
        self.fx.add_user("Cy")
        alarm = self.fx.create_alarm(mode="challenge", label="Morning")
        event = self.fx.ring(alarm["id"])
        self.assertEqual(event["state"], "ringing")
        self.assertEqual(event["total"], 3)

        state = self.fx.state()
        active = state["active_events"][0]
        self.assertEqual(active["mode"], "challenge")
        self.assertEqual(active["total"], 3)
        self.assertEqual(len(active["challenges"]), 3)
        for ch in active["challenges"]:
            self.assertTrue(ch["url"].startswith("http://127.0.0.1:"))
            self.assertIn("/s/", ch["url"])
            self.assertGreaterEqual(len(ch["token"]), 20)

        tokens = [ch["token"] for ch in active["challenges"]]
        # The page itself is public, capability-token protected.
        status, _data, headers = self.fx.client.request("GET", f"/s/{tokens[0]}")
        self.assertEqual(status, 200)
        self.assertIn("challenge.js", _data)
        self.assertIn("Content-Security-Policy", headers)

        # A challenge cannot be dismissed normally, and a user mid-answer
        # cannot be deleted out from under the event.
        status, data, _ = self.fx.client.request(
            "POST", f"/api/events/{event['id']}/stop", {"force": False}
        )
        self.assertEqual(status, 409)
        status, data, _ = self.fx.client.request(
            "DELETE", f"/api/users/{active['challenges'][0]['user_id']}"
        )
        self.assertEqual(status, 409)

        # Wrong answers are rejected and a fresh question is issued.
        status, data, _ = self.fx.client.request(
            "POST", f"/api/s/{tokens[0]}/answer", {"answer": "-999"}
        )
        self.assertEqual(status, 200)
        self.assertEqual(data["status"], "wrong")
        self.assertEqual(data["answer"]["attempts"], 1)

        first = self.fx.solve(tokens[0])
        self.assertEqual(first["status"], "correct")
        self.assertFalse(first["all_done"])
        self.assertEqual(first["answer"]["answered_count"], 1)

        second = self.fx.solve(tokens[1])
        self.assertFalse(second["all_done"])
        self.assertEqual(second["answer"]["answered_count"], 2)

        third = self.fx.solve(tokens[2])
        self.assertTrue(third["all_done"])
        self.assertEqual(third["answer"]["state"], "completed")
        self.assertEqual(third["answer"]["stop_reason"], "answered by all users")

        deadline = time.time() + 3
        while self.fx.engine.rings and time.time() < deadline:
            time.sleep(0.05)
        self.assertEqual(self.fx.engine.rings, {})

        state = self.fx.state()
        self.assertEqual(state["active_events"], [])
        self.assertEqual(state["history"][0]["state"], "completed")
        self.assertEqual(state["history"][0]["answered"], 3)

        # The shortlink becomes a read-only completion page.
        status, data, _ = self.fx.client.request("GET", f"/api/s/{tokens[0]}")
        self.assertEqual(status, 200)
        self.assertEqual(data["challenge"]["state"], "completed")
        self.assertIsNone(data["challenge"]["question"])

        status, data, _ = self.fx.client.request(
            "POST", f"/api/s/{tokens[0]}/answer", {"answer": "1"}
        )
        self.assertEqual(data["status"], "already")

        # Unknown tokens are 404.
        status, _data, _ = self.fx.client.request("GET", "/api/s/abcdefghijklmnop")
        self.assertEqual(status, 404)

    def test_emergency_stop_is_logged(self) -> None:
        self.fx.setup_admin()
        self.fx.add_user("Ada")
        alarm = self.fx.create_alarm(mode="challenge")
        event = self.fx.ring(alarm["id"])
        status, data, _ = self.fx.client.request(
            "POST", f"/api/events/{event['id']}/stop", {"force": True}
        )
        self.assertEqual(status, 200)
        self.assertEqual(data["event"]["state"], "stopped")
        state = self.fx.state()
        self.assertEqual(state["history"][0]["stop_reason"], "emergency stop by admin")

    def test_challenge_requires_active_user(self) -> None:
        self.fx.setup_admin()
        status, data, _ = self.fx.client.request(
            "POST",
            "/api/alarms",
            {
                "label": "Challenge",
                "time": "07:30",
                "days": [1, 2, 3, 4, 5],
                "mode": "challenge",
                "difficulty": "easy",
                "enabled": True,
            },
        )
        self.assertEqual(status, 400)
        self.assertIn("active user", data["error"])


class StandardAlarmTests(ApiBase):
    def test_standard_alarm_snooze_and_stop(self) -> None:
        self.fx.setup_admin()
        alarm = self.fx.create_alarm(max_snoozes=1, snooze_minutes=1)
        event = self.fx.ring(alarm["id"])
        self.assertEqual(event["mode"], "standard")
        status, data, _ = self.fx.client.request(
            "DELETE", f"/api/alarms/{alarm['id']}"
        )
        self.assertEqual(status, 409)

        status, data, _ = self.fx.client.request(
            "POST", f"/api/events/{event['id']}/snooze", {}
        )
        self.assertEqual(status, 200)
        self.assertEqual(data["event"]["state"], "snoozed")
        self.assertEqual(data["event"]["snooze_count"], 1)

        status, data, _ = self.fx.client.request(
            "POST", f"/api/events/{event['id']}/snooze", {}
        )
        self.assertEqual(status, 409)

        status, data, _ = self.fx.client.request(
            "POST", f"/api/events/{event['id']}/stop", {"force": False}
        )
        self.assertEqual(status, 200)
        self.assertEqual(data["event"]["state"], "stopped")

        status, data, _ = self.fx.client.request(
            "POST", f"/api/alarms/{alarm['id']}/ring", {}
        )
        self.assertEqual(status, 201)
        status, data, _ = self.fx.client.request(
            "POST", f"/api/alarms/{alarm['id']}/ring", {}
        )
        self.assertEqual(status, 409)

    def test_snooze_refires_on_tick(self) -> None:
        self.fx.setup_admin()
        alarm = self.fx.create_alarm(max_snoozes=1, snooze_minutes=1)
        event = self.fx.ring(alarm["id"])
        self.fx.client.request("POST", f"/api/events/{event['id']}/snooze", {})
        now = time.time()
        self.fx.store.set_event_state(
            event["id"], "snoozed", snooze_until=now - 2, snooze_count=1
        )
        self.fx.engine.tick(now)
        refreshed = self.fx.store.get_event(event["id"])
        self.assertEqual(refreshed["state"], "ringing")
        self.fx.engine.stop_event(event["id"], "test cleanup")

    def test_alarm_validation_errors(self) -> None:
        self.fx.setup_admin()
        for payload, needle in [
            ({"label": "x", "time": "7:30", "days": [1]}, "HH:MM"),
            ({"label": "x", "time": "07:30", "days": [1], "once_date": "2030-01-01"}, "not both"),
            ({"label": "x", "time": "07:30", "days": []}, "repeat days"),
            ({"label": "", "time": "07:30", "days": [1]}, "Label"),
        ]:
            status, data, _ = self.fx.client.request("POST", "/api/alarms", payload)
            self.assertEqual(status, 400, (payload, data))
            self.assertIn(needle, data["error"])


class SchedulerTests(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = Path(tempfile.mkdtemp(prefix="unzzz-sched-"))
        self.store = Store(self.tmp / "test.sqlite3")
        self.engine = Engine(self.store, self.tmp, audio_command="none")

    def tearDown(self) -> None:
        self.engine.stop()
        self.store.close()
        shutil.rmtree(self.tmp, ignore_errors=True)

    def make_alarm(self, **over) -> dict:
        now = time.time()
        data = {
            "label": "Direct",
            "time": "07:30",
            "days_mask": 0b1111111,
            "once_date": None,
            "enabled": 1,
            "mode": "standard",
            "difficulty": "normal",
            "snooze_minutes": 9,
            "max_snoozes": 2,
            "max_ring_minutes": 15,
            "next_fire": now - 5,
        }
        data.update(over)
        return self.store.create_alarm(data)

    def test_due_alarm_fires_and_times_out(self) -> None:
        alarm = self.make_alarm()
        now = time.time()
        self.engine.tick(now)
        events = self.store.list_events(10)
        self.assertEqual(events[0]["state"], "ringing")
        self.assertEqual(events[0]["alarm_id"], alarm["id"])
        refreshed = self.store.get_alarm(alarm["id"])
        self.assertEqual(refreshed["enabled"], 1)  # daily alarms stay enabled
        self.assertGreater(refreshed["next_fire"], now)

        event_id = events[0]["id"]
        self.store.set_event_state(event_id, "ringing", ends_at=now - 1)
        self.engine.tick(now)
        self.assertEqual(self.store.get_event(event_id)["state"], "expired")

    def test_skip_next_occurrence(self) -> None:
        alarm = self.make_alarm()
        self.store.set_alarm_skip(alarm["id"], True)
        now = time.time()
        self.engine.tick(now)
        events = self.store.list_events(10)
        skipped = next(e for e in events if e["state"] == "skipped")
        self.assertEqual(skipped["alarm_id"], alarm["id"])
        self.assertIn("skipped", skipped["stop_reason"])
        self.assertEqual(self.store.get_alarm(alarm["id"])["skip_next"], 0)
        self.assertGreater(self.store.get_alarm(alarm["id"])["next_fire"], now)
        self.assertEqual(self.engine.rings, {})

    def test_missed_alarm_is_recorded_and_one_shot_disabled(self) -> None:
        now = time.time()
        alarm = self.make_alarm(
            days_mask=0, once_date="2026-10-25", next_fire=now - 1000
        )
        self.engine.tick(now)
        events = self.store.list_events(10)
        self.assertEqual(events[0]["state"], "missed")
        refreshed = self.store.get_alarm(alarm["id"])
        self.assertEqual(refreshed["enabled"], 0)
        self.assertIsNone(refreshed["next_fire"])

    def test_real_ticker_fires_a_due_alarm(self) -> None:
        alarm = self.make_alarm(next_fire=time.time() + 1.0)
        self.engine.start()
        found = None
        deadline = time.time() + 5
        while time.time() < deadline:
            events = self.store.list_events(10)
            if events and events[0]["state"] == "ringing":
                found = events[0]
                break
            time.sleep(0.1)
        self.assertIsNotNone(found, "ticker did not fire the alarm")
        self.assertEqual(found["alarm_id"], alarm["id"])
        self.engine.stop_event(found["id"], "test cleanup")

    def test_snooze_rearms_and_is_limited(self) -> None:
        alarm = self.make_alarm(max_snoozes=1)
        event = self.engine.fire_alarm(alarm["id"], manual=True)
        snoozed = self.engine.snooze_event(event["id"])
        self.assertEqual(snoozed["state"], "snoozed")
        with self.assertRaises(Exception):
            self.engine.snooze_event(event["id"])

        self.fx_now = time.time()
        self.store.set_event_state(
            event["id"], "snoozed", snooze_until=self.fx_now - 2, snooze_count=1
        )
        self.engine.tick(self.fx_now)
        again = self.store.get_event(event["id"])
        self.assertEqual(again["state"], "ringing")
        self.engine.stop_event(event["id"], "done")
        self.assertEqual(self.store.get_event(event["id"])["state"], "stopped")


class SettingsTests(ApiBase):
    def test_timezone_base_url_and_audio(self) -> None:
        self.fx.setup_admin()
        status, data, _ = self.fx.client.request(
            "POST", "/api/settings", {"timezone": "Mars/Olympus", "base_url": ""}
        )
        self.assertEqual(status, 400)
        status, data, _ = self.fx.client.request(
            "POST",
            "/api/settings",
            {"timezone": "Europe/Berlin", "base_url": "http://x/y"},
        )
        self.assertEqual(status, 400)

        status, data, _ = self.fx.client.request(
            "POST",
            "/api/settings",
            {"timezone": "Europe/Berlin", "base_url": "http://alarm.local:8888"},
        )
        self.assertEqual(status, 200)
        state = self.fx.state()
        self.assertEqual(state["timezone"], "Europe/Berlin")
        self.assertEqual(state["settings"]["effective_base_url"], "http://alarm.local:8888")

        self.fx.add_user("Ada")
        alarm = self.fx.create_alarm(mode="challenge")
        self.fx.ring(alarm["id"])
        state = self.fx.state()
        url = state["active_events"][0]["challenges"][0]["url"]
        self.assertTrue(url.startswith("http://alarm.local:8888/s/"))

        status, data, _ = self.fx.client.request("POST", "/api/audio/test", {})
        self.assertEqual(status, 400)
        self.assertIn("disabled", data["error"])

    def test_bad_json_and_methods(self) -> None:
        self.fx.setup_admin()
        status, data, _ = self.fx.client.request("GET", "/api/nope")
        self.assertEqual(status, 404)
        status, data, _ = self.fx.client.request(
            "POST", "/api/alarms", {"x": 1}, headers={"Content-Type": "text/plain"}
        )
        # Client always sets application/json after our header? It merges headers
        # last, so text/plain wins.
        self.assertEqual(status, 415)


if __name__ == "__main__":
    unittest.main()


class ParticipantTests(ApiBase):
    def test_only_selected_users_get_challenges(self) -> None:
        self.fx.setup_admin()
        for name in ["Ada", "Bob", "Cy", "Dee", "Eve", "Fay", "Gus"]:
            self.fx.add_user(name)
        alarm = self.fx.create_alarm(
            mode="challenge",
            participants=[2, 4, 5],
            completion_mode="all",
        )
        state = self.fx.state()
        stored = next(a for a in state["alarms"] if a["id"] == alarm["id"])
        self.assertEqual(stored["participant_ids"], [2, 4, 5])
        self.assertEqual([p["name"] for p in stored["participants"]], ["Bob", "Dee", "Eve"])
        self.assertTrue(stored["slug"])

        event = self.fx.ring(alarm["id"])
        self.assertEqual(event["total"], 3)
        state = self.fx.state()
        names = [c["user_name"] for c in state["active_events"][0]["challenges"]]
        self.assertEqual(names, ["Bob", "Dee", "Eve"])
        self.fx.client.request("POST", f"/api/events/{event['id']}/stop", {"force": True})


class CompletionTargetTests(ApiBase):
    def test_stops_after_fixed_number_of_answers(self) -> None:
        self.fx.setup_admin()
        for name in ["Ada", "Bob", "Cy"]:
            self.fx.add_user(name)
        alarm = self.fx.create_alarm(
            mode="challenge",
            participants=[1, 2, 3],
            completion_mode="count",
            target_count=2,
        )
        event = self.fx.ring(alarm["id"])
        state = self.fx.state()
        tokens = [c["token"] for c in state["active_events"][0]["challenges"]]
        first = self.fx.solve(tokens[0])
        self.assertFalse(first["all_done"])
        second = self.fx.solve(tokens[1])
        self.assertTrue(second["all_done"])
        self.assertEqual(second["answer"]["state"], "completed")
        self.assertEqual(second["answer"]["stop_reason"], "answered by 2 of 3 users")
        # The third link is closed because the target was reached.
        status, data, _ = self.fx.client.request(
            "POST", f"/api/s/{tokens[2]}/answer", {"answer": "1"}
        )
        self.assertEqual(status, 200)
        self.assertEqual(data["status"], "closed")
        state = self.fx.state()
        self.assertEqual(state["active_events"], [])
        self.assertEqual(state["history"][0]["completion_mode"], "count")
        self.assertEqual(state["history"][0]["target_count"], 2)
        self.assertEqual(state["history"][0]["stop_reason"], "answered by 2 of 3 users")


class SingleSnoozeTests(ApiBase):
    def test_single_user_challenge_can_snooze(self) -> None:
        self.fx.setup_admin()
        self.fx.add_user("Ada")
        alarm = self.fx.create_alarm(mode="challenge", participants=[1])
        event = self.fx.ring(alarm["id"])
        status, data, _ = self.fx.client.request(
            "POST", f"/api/events/{event['id']}/snooze", {}
        )
        self.assertEqual(status, 200)
        self.assertEqual(data["event"]["state"], "snoozed")
        self.assertTrue(data["event"]["snooze_allowed"])
        self.fx.client.request("POST", f"/api/events/{event['id']}/stop", {"force": False})

    def test_multi_user_challenge_cannot_snooze(self) -> None:
        self.fx.setup_admin()
        self.fx.add_user("Ada")
        self.fx.add_user("Bob")
        alarm = self.fx.create_alarm(mode="challenge", participants=[1, 2])
        event = self.fx.ring(alarm["id"])
        status, data, _ = self.fx.client.request(
            "POST", f"/api/events/{event['id']}/snooze", {}
        )
        self.assertEqual(status, 409)
        self.assertIn("more than one", data["error"])
        self.fx.client.request("POST", f"/api/events/{event['id']}/stop", {"force": True})


class CustomQuestionTests(ApiBase):
    def test_custom_text_question_flow(self) -> None:
        self.fx.setup_admin()
        self.fx.add_user("Ada")
        self.fx.add_user("Bob")
        self.fx.add_question("What is 猫 in English?", "Cat")
        alarm = self.fx.create_alarm(
            mode="challenge",
            participants=[1, 2],
            question_source="custom",
        )
        event = self.fx.ring(alarm["id"])
        state = self.fx.state()
        ch = state["active_events"][0]["challenges"][0]
        status, data, _ = self.fx.client.request("GET", f"/api/s/{ch['token']}")
        self.assertEqual(data["challenge"]["answer_type"], "text")
        self.assertEqual(data["challenge"]["question"], "What is 猫 in English?")
        wrong = self.fx.answer(ch["token"], "Dog")
        self.assertEqual(wrong["status"], "wrong")
        correct = self.fx.answer(ch["token"], "  CAT ")
        self.assertEqual(correct["status"], "correct")

    def test_question_crud(self) -> None:
        self.fx.setup_admin()
        q = self.fx.add_question("Q1", "A1")
        status, data, _ = self.fx.client.request(
            "PUT", f"/api/questions/{q['id']}", {"question": "Q2", "answer": "A2"}
        )
        self.assertEqual(status, 200)
        self.assertEqual(data["question"]["question"], "Q2")
        status, data, _ = self.fx.client.request("GET", "/api/questions")
        self.assertEqual(len(data["questions"]), 1)
        status, _data, _ = self.fx.client.request("DELETE", f"/api/questions/{q['id']}")
        self.assertEqual(status, 200)
        status, _data, _ = self.fx.client.request("DELETE", f"/api/questions/{q['id']}")
        self.assertEqual(status, 404)


class MusicTests(ApiBase):
    def test_upload_stream_and_use_music(self) -> None:
        self.fx.setup_admin()
        wav = self.fx.tmp / "test.wav"
        build_beep(wav)
        raw = wav.read_bytes()
        status, body, headers = self.fx.client.request_bytes(
            "POST", "/api/music?name=sunrise.wav&display=Sunrise", raw, "audio/wav"
        )
        self.assertEqual(status, 201, body)
        music = json.loads(body)["music"]
        self.assertEqual(music["name"], "Sunrise")
        music_id = music["id"]

        status, part, headers = self.fx.client.request_bytes(
            "GET", f"/api/music/{music_id}/file", headers={"Range": "bytes=0-99"}
        )
        self.assertEqual(status, 206)
        self.assertEqual(len(part), 100)
        self.assertIn("bytes 0-99/", headers.get("Content-Range", ""))

        alarm = self.fx.create_alarm(music_id=music_id)
        event = self.fx.ring(alarm["id"])
        state = self.fx.state()
        self.assertEqual(state["active_events"][0]["music_name"], "Sunrise")
        status, data, _ = self.fx.client.request(
            "DELETE", f"/api/music/{music_id}"
        )
        self.assertEqual(status, 409)
        self.assertIn("still used", data["error"])
        self.fx.client.request("POST", f"/api/events/{event['id']}/stop", {"force": False})
        self.fx.client.request("DELETE", f"/api/alarms/{alarm['id']}")
        status, _data, _ = self.fx.client.request("DELETE", f"/api/music/{music_id}")
        self.assertEqual(status, 200)
        self.assertEqual(self.fx.state()["music"], [])

    def test_rejects_unsupported_upload(self) -> None:
        self.fx.setup_admin()
        status, body, _ = self.fx.client.request_bytes(
            "POST", "/api/music?name=evil.exe", b"MZ", "application/octet-stream"
        )
        self.assertEqual(status, 400)
        self.assertIn("Unsupported", json.loads(body)["error"])


class ShortlinkTests(ApiBase):
    def test_public_link_claim_and_qr(self) -> None:
        self.fx.setup_admin()
        self.fx.add_user("Ada")
        self.fx.add_user("Bob")
        alarm = self.fx.create_alarm(
            mode="challenge",
            participants=[1, 2],
            slug="alarmmorning",
        )
        self.assertEqual(alarm["link"], f"http://127.0.0.1:{self.fx.port}/alarmmorning")

        status, body, headers = self.fx.client.request_bytes("GET", "/alarmmorning")
        self.assertEqual(status, 200)
        self.assertIn("alarm.js", body.decode())

        status, body, headers = self.fx.client.request_bytes("GET", "/qr/alarmmorning.svg")
        self.assertEqual(status, 200)
        self.assertEqual(headers.get("Content-Type"), "image/svg+xml")
        self.assertIn(b"<svg", body)

        status, data, _ = self.fx.client.request("GET", "/api/alarm/alarmmorning")
        self.assertEqual(status, 200)
        self.assertEqual(data["state"], "idle")
        self.assertEqual(len(data["participants"]), 2)

        status, data, _ = self.fx.client.request(
            "POST",
            "/api/alarms",
            {
                "label": "Duplicate",
                "time": "08:00",
                "days": [1, 2, 3, 4, 5],
                "mode": "challenge",
                "participants": [1],
                "slug": "alarmmorning",
                "enabled": True,
            },
        )
        self.assertEqual(status, 400)
        self.assertIn("already in use", data["error"])

        status, data, _ = self.fx.client.request(
            "POST",
            "/api/alarms",
            {
                "label": "Reserved",
                "time": "08:01",
                "days": [1, 2, 3, 4, 5],
                "mode": "challenge",
                "participants": [1],
                "slug": "api",
                "enabled": True,
            },
        )
        self.assertEqual(status, 400)
        self.assertIn("reserved", data["error"])

        event = self.fx.ring(alarm["id"])
        status, data, _ = self.fx.client.request("GET", "/api/alarm/alarmmorning")
        self.assertEqual(status, 200)
        self.assertEqual(data["state"], "ringing")
        self.assertNotIn("token", data["event"]["challenges"][0])

        status, data, _ = self.fx.client.request(
            "POST", "/api/alarm/alarmmorning/claim", {"user_id": 1}
        )
        self.assertEqual(status, 200)
        token1 = data["url"].rsplit("/", 1)[1]
        self.assertTrue(self.fx.answer(token1, self._answer_for(token1))["status"] == "correct")

        # The first identity's IP is now remembered; use the admin-side
        # challenge token to finish the second identity in this integration test.
        state = self.fx.state()["active_events"][0]
        token2 = next(
            c["token"] for c in state["challenges"] if c["user_id"] == 2
        )
        result = self.fx.answer(token2, self._answer_for(token2))
        self.assertTrue(result["all_done"])

        status, data, _ = self.fx.client.request("GET", "/api/alarm/alarmmorning")
        self.assertEqual(data["state"], "idle")
        self.assertEqual(data["last_event"]["state"], "completed")
        status, data, _ = self.fx.client.request(
            "POST", "/api/alarm/alarmmorning/claim", {"user_id": 2}
        )
        self.assertEqual(status, 409)

    def _answer_for(self, token: str) -> str:
        status, data, _ = self.fx.client.request("GET", f"/api/s/{token}")
        assert status == 200
        question = data["challenge"]["question"]
        return str(int(eval(question.replace("×", "*").replace("−", "-"), {"__builtins__": {}}, {})))

    def test_unknown_public_link(self) -> None:
        self.fx.setup_admin()
        status, _data, _ = self.fx.client.request("GET", "/api/alarm/nope")
        self.assertEqual(status, 404)
        status, _body, _ = self.fx.client.request_bytes("GET", "/qr/nope.svg")
        self.assertEqual(status, 404)


class DeviceSettingsTests(ApiBase):
    def test_audio_device_setting_and_detection(self) -> None:
        self.fx.setup_admin()
        status, data, _ = self.fx.client.request("GET", "/api/audio/devices")
        self.assertEqual(status, 200)
        self.assertEqual(data["devices"][0]["value"], "")
        status, data, _ = self.fx.client.request(
            "POST",
            "/api/settings",
            {"timezone": "UTC", "base_url": "", "audio_device": "speaker"},
        )
        self.assertEqual(status, 400)
        status, data, _ = self.fx.client.request(
            "POST",
            "/api/settings",
            {"timezone": "UTC", "base_url": "", "audio_device": "alsa:default"},
        )
        self.assertEqual(status, 200)
        state = self.fx.state()
        self.assertEqual(state["settings"]["audio_device"], "alsa:default")
        self.assertEqual(state["audio"]["device"], "alsa:default")

        status, data, _ = self.fx.client.request(
            "POST",
            "/api/settings",
            {
                "timezone": "UTC", "base_url": "", "audio_backend": "pulse",
                "audio_device": "pulse:test-sink",
            },
        )
        self.assertEqual(status, 200, data)
        state = self.fx.state()
        self.assertEqual(state["settings"]["audio_backend"], "pulse")
        self.assertEqual(state["settings"]["audio_device"], "pulse:test-sink")
        self.assertEqual(state["audio"]["preferred_backend"], "pulse")
        _status, data, _ = self.fx.client.request("GET", "/api/audio/devices")
        self.assertEqual(data["backend"], "pulse")

        status, data, _ = self.fx.client.request(
            "POST",
            "/api/settings",
            {
                "timezone": "UTC", "base_url": "", "audio_backend": "alsa",
                "audio_device": "pulse:test-sink",
            },
        )
        self.assertEqual(status, 400)


class TypedChallengeTests(ApiBase):
    def test_choice_challenge(self) -> None:
        self.fx.setup_admin()
        self.fx.add_user("Ada")
        self.fx.add_question(
            "Which colour is the sky?", "Blue", "choice",
            ["Red", "Blue", "Green", "Yellow"],
        )
        alarm = self.fx.create_alarm(
            mode="challenge", participants=[1], challenge_type="choice"
        )
        event = self.fx.ring(alarm["id"])
        self.assertEqual(event["challenge_type"], "choice")
        state = self.fx.state()
        ch = state["active_events"][0]["challenges"][0]
        status, data, _ = self.fx.client.request("GET", f"/api/s/{ch['token']}")
        self.assertEqual(data["challenge"]["challenge_type"], "choice")
        self.assertEqual(
            data["challenge"]["payload"]["options"],
            ["Red", "Blue", "Green", "Yellow"],
        )
        wrong = self.fx.answer(ch["token"], "Green")
        self.assertEqual(wrong["status"], "wrong")
        self.assertEqual(wrong["correct_answer"], "Blue")
        correct = self.fx.answer(ch["token"], "Blue")
        self.assertEqual(correct["status"], "correct")
        self.assertTrue(correct["all_done"])

    def test_color_challenge(self) -> None:
        self.fx.setup_admin()
        self.fx.add_user("Ada")
        alarm = self.fx.create_alarm(
            mode="challenge", participants=[1], challenge_type="color"
        )
        self.fx.ring(alarm["id"])
        ch = self.fx.state()["active_events"][0]["challenges"][0]
        status, data, _ = self.fx.client.request("GET", f"/api/s/{ch['token']}")
        payload = data["challenge"]["payload"]
        self.assertEqual(len(payload["options"]), 4)
        wrong = next(c["key"] for c in payload["options"] if c["key"] != payload["target"]["key"])
        self.assertEqual(self.fx.answer(ch["token"], wrong)["status"], "wrong")
        # A fresh colour question was issued; fetch its target.
        status, data, _ = self.fx.client.request("GET", f"/api/s/{ch['token']}")
        target = data["challenge"]["payload"]["target"]["key"]
        result = self.fx.answer(ch["token"], target)
        self.assertEqual(result["status"], "correct")
        self.assertTrue(result["all_done"])

    def test_pattern_challenge(self) -> None:
        self.fx.setup_admin()
        self.fx.add_user("Ada")
        alarm = self.fx.create_alarm(
            mode="challenge", participants=[1], challenge_type="pattern"
        )
        self.fx.ring(alarm["id"])
        ch = self.fx.state()["active_events"][0]["challenges"][0]
        status, data, _ = self.fx.client.request("GET", f"/api/s/{ch['token']}")
        payload = data["challenge"]["payload"]
        self.assertEqual(payload["size"], 3)
        self.assertFalse(self.fx.answer(ch["token"], payload["target"][:-1])["status"] == "correct")
        # Wrong answers rotate the pattern; read the new one and paint it.
        status, data, _ = self.fx.client.request("GET", f"/api/s/{ch['token']}")
        target = data["challenge"]["payload"]["target"]
        result = self.fx.answer(ch["token"], target)
        self.assertEqual(result["status"], "correct")
        self.assertTrue(result["all_done"])

    def test_choice_question_validation(self) -> None:
        self.fx.setup_admin()
        for payload in [
            {"question": "Q", "answer": "A", "kind": "choice", "options": ["A"]},
            {"question": "Q", "answer": "A", "kind": "choice", "options": ["B", "C"]},
            {"question": "Q", "answer": "A", "kind": "choice", "options": ["A", "A"]},
            {"question": "Q", "answer": "A", "kind": "nope", "options": ["A", "B"]},
        ]:
            status, _data, _ = self.fx.client.request("POST", "/api/questions", payload)
            self.assertEqual(status, 400, payload)


class SkipNextTests(ApiBase):
    def test_skip_next_api_flag(self) -> None:
        self.fx.setup_admin()
        alarm = self.fx.create_alarm()
        status, data, _ = self.fx.client.request(
            "POST", f"/api/alarms/{alarm['id']}/skip", {"skip": True}
        )
        self.assertEqual(status, 200)
        self.assertTrue(data["alarm"]["skip_next"])
        status, data, _ = self.fx.client.request(
            "POST", f"/api/alarms/{alarm['id']}/skip", {"skip": False}
        )
        self.assertEqual(status, 200)
        self.assertFalse(data["alarm"]["skip_next"])


class StaticAssetTests(ApiBase):
    def test_i18n_asset_is_served(self) -> None:
        status, body, headers = self.fx.client.request("GET", "/i18n.js")
        self.assertEqual(status, 200)
        self.assertIn("unzzz.lang", body)
        self.assertIn("data-lang-select", body)
        self.assertIn("javascript", headers.get("Content-Type", "").lower())


class LinkRetentionTests(ApiBase):
    def test_links_retire_after_configured_minutes(self) -> None:
        self.fx.setup_admin()
        self.fx.add_user("Ada")
        alarm = self.fx.create_alarm(
            mode="challenge", participants=[1], challenge_type="math",
            slug="retention-test",
        )
        event = self.fx.ring(alarm["id"])
        ch = event["challenges"][0]
        self.assertEqual(self.fx.answer(ch["token"], "999999999")["status"], "wrong")
        # Get a fresh, solvable question and complete it.
        status, data, _ = self.fx.client.request("GET", f"/api/s/{ch['token']}")
        self.assertEqual(status, 200)
        # Use a one-answer event; solve by reading the generated arithmetic.
        question = data["challenge"]["question"]
        answer = str(eval(question.replace("×", "*").replace("−", "-")))
        result = self.fx.answer(ch["token"], answer)
        self.assertEqual(result["status"], "correct")
        status, data, _ = self.fx.client.request("GET", f"/api/s/{ch['token']}")
        self.assertEqual(status, 200)
        self.assertEqual(data["challenge"]["state"], "completed")

        state = self.fx.state()
        self.assertEqual(state["settings"]["link_retention_minutes"], 30)
        status, _data, _ = self.fx.client.request(
            "POST", "/api/settings",
            {"timezone": state["timezone"], "base_url": "",
             "audio_device": "", "link_retention_minutes": 0},
        )
        self.assertEqual(status, 200)
        status, data, _ = self.fx.client.request("GET", f"/api/s/{ch['token']}")
        self.assertEqual(status, 410)
        self.assertIn("expired", data["error"].lower())
        status, data, _ = self.fx.client.request("GET", "/api/alarm/retention-test")
        self.assertEqual(status, 200)
        self.assertIsNone(data["last_event"])

    def test_retention_validation(self) -> None:
        self.fx.setup_admin()
        state = self.fx.state()
        status, _data, _ = self.fx.client.request(
            "POST", "/api/settings",
            {"timezone": state["timezone"], "base_url": "",
             "audio_device": "", "link_retention_minutes": 99999},
        )
        self.assertEqual(status, 400)


class MusicPreviewTests(ApiBase):
    def test_server_preview_start_stop(self) -> None:
        self.fx.setup_admin()
        music = self.fx.store.add_music("Preview", "preview.wav", "audio/wav", 1)
        path = self.fx.tmp / "music" / "preview.wav"
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(b"RIFF")
        audio = self.fx.engine.audio
        preview_player = self.fx.tmp / "preview-player.sh"
        preview_player.write_text("#!/bin/sh\nsleep 10\n")
        preview_player.chmod(0o755)
        audio.mode = "custom"
        audio.custom_argv = [str(preview_player)]
        status, data, _ = self.fx.client.request(
            "POST", f"/api/music/{music['id']}/test", {}
        )
        self.assertEqual(status, 200, data)
        self.assertTrue(data["music_preview"]["playing"])
        self.assertEqual(
            self.fx.state()["music_preview"]["music_id"], music["id"]
        )
        status, data, _ = self.fx.client.request(
            "POST", f"/api/music/{music['id']}/stop", {}
        )
        self.assertEqual(status, 200, data)
        self.assertFalse(data["music_preview"]["playing"])


class VolumeSettingsTests(ApiBase):
    def test_target_volume_validation_and_state(self) -> None:
        self.fx.setup_admin()
        state = self.fx.state()
        self.assertEqual(state["volume"]["target"], 80)
        status, _data, _ = self.fx.client.request(
            "POST", "/api/settings",
            {"timezone": state["timezone"], "base_url": "",
             "audio_device": "", "target_volume": 55},
        )
        self.assertEqual(status, 200)
        self.assertEqual(self.fx.state()["volume"]["target"], 55)
        status, _data, _ = self.fx.client.request(
            "POST", "/api/settings",
            {"timezone": state["timezone"], "base_url": "",
             "audio_device": "", "target_volume": 101},
        )
        self.assertEqual(status, 400)


class QuestionImportTests(ApiBase):
    def test_import_multiple_choice_csv(self) -> None:
        self.fx.setup_admin()
        csv = (
            "question,option a,option b,option c,option d,correct answer\n"
            "Which one is a colour?,Red,Green,Blue,Yellow,b\n"
            "2+2?,3,4,5,6,b\n"
        )
        status, data, _ = self.fx.client.request(
            "POST", "/api/questions/import", {"csv": csv}
        )
        self.assertEqual(status, 201, data)
        self.assertEqual(data["imported"], 2)
        question_set = data["question_set"]
        self.assertEqual(question_set["question_count"], 2)
        self.assertEqual(question_set["kind"], "choice")
        state = self.fx.state()
        self.assertEqual(len(state["questions"]), 0)
        self.assertEqual(len(state["question_sets"]), 1)
        self.assertEqual(state["question_counts"]["choice"], 2)
        status, listing, _ = self.fx.client.request(
            "GET", f"/api/question-sets/{question_set['id']}/questions"
        )
        self.assertEqual(status, 200, listing)
        imported = next(
            q for q in listing["questions"] if q["question"].startswith("Which")
        )
        self.assertEqual(imported["kind"], "choice")
        self.assertEqual(imported["options"], ["Red", "Green", "Blue", "Yellow"])
        self.assertEqual(imported["answer"], "Green")
        # Imported question sets are available to challenge alarms.
        self.fx.add_user("Ada")
        alarm = self.fx.create_alarm(
            mode="challenge", participants=[1], challenge_type="choice",
            slug="set-alarm",
        )
        event = self.fx.ring(alarm["id"])
        token = event["challenges"][0]["token"]
        _s, challenge_state, _ = self.fx.client.request("GET", f"/api/s/{token}")
        self.assertEqual(challenge_state["challenge"]["challenge_type"], "choice")
        stored = self.fx.store.get_challenge_by_token(token)
        result = self.fx.answer(token, stored["answer"])
        self.assertTrue(result["all_done"])
        # Rename and delete the set.
        status, renamed, _ = self.fx.client.request(
            "PUT", f"/api/question-sets/{question_set['id']}",
            {"name": "Colours"},
        )
        self.assertEqual(status, 200, renamed)
        self.assertEqual(renamed["question_set"]["name"], "Colours")
        status, _data, _ = self.fx.client.request(
            "DELETE", f"/api/question-sets/{question_set['id']}"
        )
        self.assertEqual(status, 200)
        self.assertEqual(self.fx.store.count_questions(), 0)

    def test_import_rejects_bad_answer(self) -> None:
        self.fx.setup_admin()
        status, data, _ = self.fx.client.request(
            "POST", "/api/questions/import",
            {"csv": "Q,a,b,c,d,z\n"},
        )
        self.assertEqual(status, 400)
        self.assertIn("correct answer", data["error"])


class ChallengeCountTests(ApiBase):
    def test_participant_must_pass_multiple_challenges(self) -> None:
        self.fx.setup_admin()
        self.fx.add_user("Ada")
        alarm = self.fx.create_alarm(
            mode="challenge", participants=[1], challenge_type="math",
            challenge_count=2, slug="two-challenges",
        )
        event = self.fx.ring(alarm["id"])
        ch = event["challenges"][0]
        for expected_solved, final in ((1, False), (2, True)):
            status, data, _ = self.fx.client.request("GET", f"/api/s/{ch['token']}")
            self.assertEqual(data["challenge"]["required"], 2)
            question = data["challenge"]["question"]
            answer = str(eval(question.replace("×", "*").replace("−", "-")))
            result = self.fx.answer(ch["token"], answer)
            self.assertEqual(result["status"], "correct")
            self.assertEqual(result["answer"]["solved"], expected_solved)
            self.assertEqual(result["all_done"], final)
        status, data, _ = self.fx.client.request("GET", f"/api/s/{ch['token']}")
        self.assertEqual(data["challenge"]["state"], "completed")

    def test_challenge_count_validation(self) -> None:
        self.fx.setup_admin()
        self.fx.add_user("Ada")
        status, _data, _ = self.fx.client.request(
            "POST", "/api/alarms",
            {"label": "Bad count", "time": "07:30", "days": [1],
             "mode": "challenge", "participants": [1],
             "challenge_type": "math", "challenge_count": 11, "slug": "badcount"},
        )
        self.assertEqual(status, 400)


class RandomChoiceTests(ApiBase):
    def test_random_choice_uses_shared_first_question(self) -> None:
        self.fx.setup_admin()
        self.fx.add_user("Ada")
        self.fx.add_user("Bob")
        self.fx.add_question("Q1", "A", "choice", ["A", "B", "C", "D"])
        self.fx.add_question("Q2", "B", "choice", ["A", "B", "C", "D"])
        alarm = self.fx.create_alarm(
            mode="challenge", participants=[1, 2],
            challenge_type="random_choice", challenge_count=2,
            slug="random-choice",
        )
        event = self.fx.ring(alarm["id"])
        self.assertEqual(event["challenge_type"], "random_choice")
        state = self.fx.state()["active_events"][0]
        tokens = [c["token"] for c in state["challenges"]]
        states = []
        for token in tokens:
            _status, data, _ = self.fx.client.request("GET", f"/api/s/{token}")
            states.append(data["challenge"])
        self.assertEqual(states[0]["question"], states[1]["question"])
        self.assertEqual(states[0]["payload"], states[1]["payload"])
        self.assertEqual(states[0]["required"], 2)
        stored = self.fx.store.get_event(event["id"])
        shared = json.loads(stored["shared_questions"])
        self.assertEqual(len(shared), 2)
        challenge = self.fx.store.get_challenge_by_token(tokens[0])
        result = self.fx.answer(tokens[0], challenge["answer"])
        self.assertEqual(result["status"], "correct")
        self.assertFalse(result["all_done"])
        self.assertEqual(result["answer"]["solved"], 1)
        _status, next_question, _ = self.fx.client.request("GET", f"/api/s/{tokens[0]}")
        self.assertEqual(next_question["challenge"]["question"], shared[1]["question"])
        _status, other_question, _ = self.fx.client.request("GET", f"/api/s/{tokens[1]}")
        self.assertEqual(other_question["challenge"]["question"], shared[0]["question"])


class PublicStandardLinkTests(ApiBase):
    def test_standard_alarm_link_can_stop(self) -> None:
        self.fx.setup_admin()
        alarm = self.fx.create_alarm()
        self.assertTrue(alarm["slug"])
        event = self.fx.ring(alarm["id"])
        status, data, _ = self.fx.client.request(
            "GET", f"/api/alarm/{alarm['slug']}"
        )
        self.assertEqual(status, 200, data)
        self.assertEqual(data["event"]["mode"], "standard")
        before = time.time()
        status, data, _ = self.fx.client.request(
            "POST", f"/api/alarm/{alarm['slug']}/stop", {}
        )
        self.assertEqual(status, 200, data)
        self.assertEqual(data["event"]["state"], "stopped")
        alarm = self.fx.store.get_alarm(alarm["id"])
        self.assertIsNone(alarm["link_expires_at"])

        status, _data, _ = self.fx.client.request(
            "POST", f"/api/alarms/{alarm['id']}/toggle", {"enabled": False}
        )
        self.assertEqual(status, 200)
        alarm = self.fx.store.get_alarm(alarm["id"])
        self.assertGreaterEqual(alarm["link_expires_at"], before + 6 * 3600 - 2)

        self.fx.store.set_alarm_link_expiry(alarm["id"], time.time() - 1)
        status, data, _ = self.fx.client.request(
            "GET", f"/api/alarm/{alarm['slug']}"
        )
        self.assertEqual(status, 410)

    def test_standard_alarm_link_can_snooze(self) -> None:
        self.fx.setup_admin()
        alarm = self.fx.create_alarm(max_snoozes=1, snooze_minutes=1)
        self.fx.ring(alarm["id"])
        status, data, _ = self.fx.client.request(
            "POST", f"/api/alarm/{alarm['slug']}/snooze", {}
        )
        self.assertEqual(status, 200, data)
        self.assertEqual(data["event"]["state"], "snoozed")

    def test_link_can_be_modified_and_listed(self) -> None:
        self.fx.setup_admin()
        alarm = self.fx.create_alarm()
        state = self.fx.state()
        item = next(x for x in state["links"] if x["kind"] == "alarm")
        self.assertEqual(item["slug"], alarm["slug"])
        new_slug = "my-new-link"
        expiry = time.time() + 7200
        status, data, _ = self.fx.client.request(
            "PUT", f"/api/links/alarm/{alarm['id']}",
            {"slug": new_slug, "expires_at": expiry},
        )
        self.assertEqual(status, 200, data)
        state = self.fx.state()
        item = next(x for x in state["links"] if x["kind"] == "alarm")
        self.assertEqual(item["slug"], new_slug)
        self.assertAlmostEqual(item["expires_at"], expiry, delta=2)
        status, _data, _ = self.fx.client.request("GET", f"/api/alarm/{alarm['slug']}")
        self.assertEqual(status, 404)
        status, _data, _ = self.fx.client.request("GET", f"/{new_slug}")
        self.assertEqual(status, 200)

    def test_deleted_alarm_link_remains_for_six_hours(self) -> None:
        self.fx.setup_admin()
        alarm = self.fx.create_alarm()
        slug = alarm["slug"]
        status, _data, _ = self.fx.client.request("DELETE", f"/api/alarms/{alarm['id']}")
        self.assertEqual(status, 200)
        status, body, _ = self.fx.client.request("GET", f"/{slug}")
        self.assertEqual(status, 200)
        self.assertIn("was removed", str(body))
        retired = self.fx.store.get_retired_link(slug)
        self.assertIsNotNone(retired)
        self.assertGreater(retired["expires_at"], time.time() + 6 * 3600 - 5)
        with self.fx.store.tx() as c:
            c.execute(
                "UPDATE retired_links SET expires_at=? WHERE slug=?",
                (time.time() - 1, slug),
            )
        status, _body, _ = self.fx.client.request("GET", f"/{slug}")
        self.assertEqual(status, 410)


class AllInOneLinkTests(ApiBase):
    def _location(self) -> str:
        import urllib.error
        import urllib.request

        class NoRedirect(urllib.request.HTTPRedirectHandler):
            def redirect_request(self, *args, **kwargs):
                return None

        opener = urllib.request.build_opener(NoRedirect)
        try:
            opener.open(self.fx.client.base + "/all", timeout=5)
            self.fail("expected a redirect")
        except urllib.error.HTTPError as exc:
            location = exc.headers.get("Location")
            self.assertEqual(exc.code, 302)
            exc.close()
            return location
        return ""

    def test_all_link_redirects_to_next_scheduled_alarm(self) -> None:
        self.fx.setup_admin()
        later = self.fx.create_alarm(label="Later", slug="later-alarm")
        sooner = self.fx.create_alarm(label="Sooner", slug="sooner-alarm")
        now = time.time()
        self.fx.store.set_next_fire(later["id"], now + 3600)
        self.fx.store.set_next_fire(sooner["id"], now + 600)
        status, data, _ = self.fx.client.request(
            "POST", "/api/links/all", {"slug": "all"}
        )
        self.assertEqual(status, 201, data)
        self.assertEqual(self._location(), "/sooner-alarm")

    def test_all_link_rechecks_the_next_alarm_on_every_access(self) -> None:
        self.fx.setup_admin()
        first = self.fx.create_alarm(label="First", slug="first-alarm")
        second = self.fx.create_alarm(label="Second", slug="second-alarm")
        now = time.time()
        self.fx.store.set_next_fire(first["id"], now + 300)
        self.fx.store.set_next_fire(second["id"], now + 900)
        self.fx.client.request("POST", "/api/links/all", {"slug": "all"})
        self.assertEqual(self._location(), "/first-alarm")
        self.fx.store.set_next_fire(first["id"], now + 1800)
        self.assertEqual(self._location(), "/second-alarm")

    def test_all_link_prefers_active_alarm_over_schedule(self) -> None:
        self.fx.setup_admin()
        user = self.fx.add_user("Ada")
        active = self.fx.create_alarm(
            mode="challenge", participants=[user["id"]],
            challenge_type="math", slug="active-ring",
        )
        upcoming = self.fx.create_alarm(label="Upcoming", slug="upcoming-ring")
        now = time.time()
        self.fx.store.set_next_fire(active["id"], now + 1800)
        self.fx.store.set_next_fire(upcoming["id"], now + 60)
        self.fx.ring(active["id"])
        self.fx.client.request("POST", "/api/links/all", {"slug": "all"})
        self.assertEqual(self._location(), "/active-ring")

    def test_all_link_skips_disabled_alarms(self) -> None:
        self.fx.setup_admin()
        disabled = self.fx.create_alarm(label="Disabled", slug="disabled-alarm")
        enabled = self.fx.create_alarm(label="Enabled", slug="enabled-alarm")
        now = time.time()
        self.fx.store.set_next_fire(disabled["id"], now + 100)
        self.fx.store.set_next_fire(enabled["id"], now + 200)
        self.fx.store.set_alarm_enabled(disabled["id"], False, None)
        self.fx.client.request("POST", "/api/links/all", {"slug": "all"})
        self.assertEqual(self._location(), "/enabled-alarm")

    def test_all_link_qr_and_expiry(self) -> None:
        self.fx.setup_admin()
        self.fx.client.request("POST", "/api/links/all", {"slug": "all"})
        status, body, _ = self.fx.client.request("GET", "/qr/all.svg")
        self.assertEqual(status, 200)
        self.assertIn("<svg", body)
        self.fx.client.request(
            "PUT", "/api/links/all", {"slug": "all", "expires_at": time.time() - 1}
        )
        status, _data, _ = self.fx.client.request("GET", "/all")
        self.assertEqual(status, 410)


class OrderedChallengePlanTests(ApiBase):
    def test_plan_runs_in_order_with_pattern_size(self) -> None:
        self.fx.setup_admin()
        user = self.fx.add_user("Ada")
        self.fx.add_question("Pick blue", "Blue", "choice", ["Red", "Blue", "Green", "Yellow"])
        alarm = self.fx.create_alarm(
            mode="challenge", participants=[user["id"]], challenge_count=3,
            challenge_type="color",
            challenge_plan=[
                {"type": "color"},
                {"type": "pattern", "size": 6},
                {"type": "choice"},
            ],
            slug="ordered-plan",
        )
        event = self.fx.ring(alarm["id"])
        token = event["challenges"][0]["token"]
        status, data, _ = self.fx.client.request("GET", f"/api/s/{token}")
        self.assertEqual(data["challenge"]["challenge_type"], "color")
        self.assertEqual(data["challenge"]["challenge_plan"][1]["size"], 6)
        challenge = self.fx.store.get_challenge_by_token(token)
        self.fx.answer(token, challenge["answer"])

        _status, data, _ = self.fx.client.request("GET", f"/api/s/{token}")
        self.assertEqual(data["challenge"]["challenge_type"], "pattern")
        self.assertEqual(data["challenge"]["payload"]["size"], 6)
        challenge = self.fx.store.get_challenge_by_token(token)
        self.fx.answer(token, json.loads(challenge["answer"]))

        _status, data, _ = self.fx.client.request("GET", f"/api/s/{token}")
        self.assertEqual(data["challenge"]["challenge_type"], "choice")
        challenge = self.fx.store.get_challenge_by_token(token)
        result = self.fx.answer(token, challenge["answer"])
        self.assertTrue(result["all_done"])


class MutedAlarmTests(ApiBase):
    def test_muted_alarm_rings_without_audio_session(self) -> None:
        self.fx.setup_admin()
        alarm = self.fx.create_alarm(muted=True)
        event = self.fx.ring(alarm["id"])
        self.assertTrue(event["muted"])
        self.assertNotIn(event["id"], self.fx.engine.rings)
        self.assertEqual(self.fx.state()["active_events"][0]["state"], "ringing")


class IpIdentityMemoryTests(ApiBase):
    def test_same_ip_cannot_claim_second_identity(self) -> None:
        self.fx.setup_admin()
        self.fx.add_user("Ada")
        self.fx.add_user("Bob")
        alarm = self.fx.create_alarm(
            mode="challenge", participants=[1, 2],
            challenge_type="math", slug="ip-memory",
        )
        event = self.fx.ring(alarm["id"])
        status, data, _ = self.fx.client.request(
            "POST", "/api/alarm/ip-memory/claim", {"user_id": 1}
        )
        self.assertEqual(status, 200)
        token = data["url"].rsplit("/", 1)[-1]
        challenge = self.fx.store.get_challenge_by_token(token)
        self.fx.answer(token, challenge["answer"])

        status, data, _ = self.fx.client.request(
            "POST", "/api/alarm/ip-memory/claim", {"user_id": 2}
        )
        self.assertEqual(status, 409)
        self.assertIn("already passed", data["error"])

        _status, data, _ = self.fx.client.request("GET", "/api/alarm/ip-memory")
        self.assertIsNotNone(data["ip_passed"])
        self.assertEqual(data["ip_passed"]["user_name"], "Ada")
        self.assertGreaterEqual(data["ip_passed"]["remaining"], 1)

        state = self.fx.state()["active_events"][0]
        token2 = next(c["token"] for c in state["challenges"] if c["user_id"] == 2)
        challenge2 = self.fx.store.get_challenge_by_token(token2)
        self.fx.answer(token2, challenge2["answer"])

        self.assertIsNone(
            self.fx.store.get_ip_pass(event["id"], "127.0.0.1")
        )
        _status, data, _ = self.fx.client.request("GET", "/api/alarm/ip-memory")
        self.assertIsNone(data["ip_passed"])
        self.assertEqual(data["last_event"]["state"], "completed")


class NewChallengeTypeApiTests(ApiBase):
    def _single_challenge(self, challenge_type: str, **extra):
        self.fx.setup_admin()
        user = self.fx.add_user("Ada")
        alarm = self.fx.create_alarm(
            mode="challenge", participants=[user["id"]],
            challenge_type=challenge_type, slug=f"new-{challenge_type}", **extra,
        )
        event = self.fx.ring(alarm["id"])
        return event["challenges"][0]["token"]

    def test_hold_answer(self) -> None:
        token = self._single_challenge("hold")
        result = self.fx.answer(token, "held")
        self.assertTrue(result["all_done"])

    def test_typing_exact_answer(self) -> None:
        token = self._single_challenge("typing")
        challenge = self.fx.store.get_challenge_by_token(token)
        result = self.fx.answer(token, challenge["answer"])
        self.assertTrue(result["all_done"])

    def test_dice_target(self) -> None:
        token = self._single_challenge("dice")
        challenge = self.fx.store.get_challenge_by_token(token)
        result = self.fx.answer(token, challenge["answer"])
        self.assertTrue(result["all_done"])

    def test_dice_target_stays_fixed_after_wrong_rolls(self) -> None:
        token = self._single_challenge("dice")
        challenge = self.fx.store.get_challenge_by_token(token)
        target = int(challenge["answer"])
        wrong = target % 6 + 1
        for attempt in range(1, 5):
            result = self.fx.answer(token, str(wrong))
            self.assertEqual(result["status"], "wrong")
            self.assertEqual(result["answer"]["attempts"], attempt)
            challenge = self.fx.store.get_challenge_by_token(token)
            self.assertEqual(int(challenge["answer"]), target)
        result = self.fx.answer(token, str(target))
        self.assertTrue(result["all_done"])

    def test_2048_target(self) -> None:
        token = self._single_challenge("game2048")
        result = self.fx.answer(token, "128")
        self.assertTrue(result["all_done"])

    def test_six_by_six_pattern(self) -> None:
        token = self._single_challenge(
            "pattern", challenge_count=1, challenge_plan=[{"type": "pattern", "size": 6}],
        )
        challenge = self.fx.store.get_challenge_by_token(token)
        result = self.fx.answer(token, json.loads(challenge["answer"]))
        self.assertTrue(result["all_done"])


class MinigameChallengeApiTests(ApiBase):
    def _raw_answer(self, challenge: dict):
        ctype = challenge["challenge_type"]
        if ctype in ("tileflip", "breakout", "flappy"):
            return challenge["answer"]
        data = json.loads(challenge["answer"])
        if ctype == "lightsout":
            return data["solution"]
        if ctype == "rhythm":
            return data["beats"]
        if ctype == "sliders":
            return data["target"]
        return data

    def test_every_minigame_generates_and_completes(self) -> None:
        self.fx.setup_admin()
        user = self.fx.add_user("Ada")
        kinds = (
            "simon", "tileflip", "stroop", "schulte", "lightsout",
            "minisudoku", "slidepuzzle", "breakout", "flappy",
            "sortbars", "rhythm", "sliders",
        )
        for kind in kinds:
            alarm = self.fx.create_alarm(
                mode="challenge", participants=[user["id"]],
                challenge_type=kind, slug=f"mini-{kind}",
            )
            event = self.fx.ring(alarm["id"])
            token = event["challenges"][0]["token"]
            status, state, _ = self.fx.client.request("GET", f"/api/s/{token}")
            self.assertEqual(status, 200, (kind, state))
            challenge = state["challenge"]
            self.assertEqual(challenge["challenge_type"], kind)
            stored = self.fx.store.get_challenge_by_token(token)
            self.assertEqual(challenge["payload"], json.loads(stored["payload"]))
            raw = self._raw_answer(stored)
            result = self.fx.answer(token, raw)
            self.assertEqual(result["status"], "correct", (kind, result))
            self.assertTrue(result["all_done"], kind)

    def test_minigame_wrong_answer_rotates_question(self) -> None:
        self.fx.setup_admin()
        user = self.fx.add_user("Ada")
        alarm = self.fx.create_alarm(
            mode="challenge", participants=[user["id"]],
            challenge_type="simon", slug="mini-wrong",
        )
        event = self.fx.ring(alarm["id"])
        token = event["challenges"][0]["token"]
        result = self.fx.answer(token, [9, 9, 9, 9, 9])
        self.assertEqual(result["status"], "wrong")
        stored = self.fx.store.get_challenge_by_token(token)
        sequence = json.loads(stored["payload"])["sequence"]
        correct = self.fx.answer(token, sequence)
        self.assertEqual(correct["status"], "correct")
        self.assertTrue(correct["all_done"])

    def test_minigame_preview_is_playable(self) -> None:
        self.fx.setup_admin()
        for kind in ("lightsout", "rhythm", "sliders", "minisudoku"):
            status, data, _ = self.fx.client.request(
                "POST", "/api/challenges/preview", {"type": kind}
            )
            self.assertEqual(status, 201, (kind, data))
            token = data["url"].rsplit("/", 1)[-1]
            status, state, _ = self.fx.client.request("GET", f"/api/s/{token}")
            self.assertEqual(status, 200, (kind, state))
            self.assertEqual(state["challenge"]["challenge_type"], kind)
            stored = self.fx.store.get_challenge_by_token(token)
            result = self.fx.answer(token, self._raw_answer(stored))
            self.assertEqual(result["status"], "correct", (kind, result))
            self.assertTrue(result["all_done"])


class AlarmEditRegressionTests(ApiBase):
    def test_editing_enabled_alarm_returns_200(self) -> None:
        self.fx.setup_admin()
        alarm = self.fx.create_alarm(label="Before edit")
        status, data, _ = self.fx.client.request(
            "PUT", f"/api/alarms/{alarm['id']}", {"label": "After edit"}
        )
        self.assertEqual(status, 200, data)
        self.assertEqual(data["alarm"]["label"], "After edit")
        self.assertEqual(
            self.fx.store.get_alarm(alarm["id"])["label"], "After edit"
        )

    def test_editing_full_challenge_payload(self) -> None:
        self.fx.setup_admin()
        user = self.fx.add_user("Ada")
        alarm = self.fx.create_alarm(
            mode="challenge", participants=[user["id"]], challenge_count=2,
            challenge_type="math", slug="edit-plan",
        )
        body = {
            "label": "Edited plan",
            "time": alarm["time"],
            "days": alarm["days"],
            "once_date": None,
            "enabled": True,
            "mode": "challenge",
            "challenge_count": 2,
            "challenge_type": "color",
            "challenge_plan": [{"type": "color"}, {"type": "pattern", "size": 6}],
            "muted": True,
            "snooze_minutes": alarm["snooze_minutes"],
            "max_snoozes": alarm["max_snoozes"],
            "max_ring_minutes": alarm["max_ring_minutes"],
            "participants": [user["id"]],
            "completion_mode": "all",
            "target_count": 1,
            "music_id": None,
            "slug": "edit-plan",
        }
        status, data, _ = self.fx.client.request(
            "PUT", f"/api/alarms/{alarm['id']}", body
        )
        self.assertEqual(status, 200, data)
        self.assertEqual(data["alarm"]["label"], "Edited plan")
        self.assertTrue(data["alarm"]["muted"])
        self.assertEqual(data["alarm"]["challenge_plan"][1]["size"], 6)


class RandomChallengePlanTests(ApiBase):
    def test_random_range_and_shuffle(self) -> None:
        self.fx.setup_admin()
        user = self.fx.add_user("Ada")
        alarm = self.fx.create_alarm(
            mode="challenge", participants=[user["id"]], challenge_count=3,
            challenge_type="color",
            challenge_plan=[
                {"type": "color"}, {"type": "hold"}, {"type": "pattern", "size": 6},
            ],
            challenge_order="random", challenge_random_min=2,
            challenge_random_max=3, slug="random-plan",
        )
        self.assertEqual(alarm["challenge_order"], "random")
        self.assertEqual(alarm["challenge_random_min"], 2)
        event = self.fx.ring(alarm["id"])
        self.assertIn(event["challenge_count"], (2, 3))
        self.assertEqual(len(event["challenge_plan"]), event["challenge_count"])
        self.assertEqual(len(event["challenges"]), 1)


class GamePreviewTests(ApiBase):
    def test_preview_snake_is_playable_and_hidden_from_logs(self) -> None:
        self.fx.setup_admin()
        status, data, _ = self.fx.client.request(
            "POST", "/api/challenges/preview", {"type": "snake"}
        )
        self.assertEqual(status, 201, data)
        token = data["url"].rsplit("/", 1)[-1]
        status, state, _ = self.fx.client.request("GET", f"/api/s/{token}")
        self.assertEqual(status, 200, state)
        self.assertEqual(state["challenge"]["challenge_type"], "snake")
        result = self.fx.answer(token, "10")
        self.assertTrue(result["all_done"])
        self.assertNotIn(
            "Preview: snake",
            [event["alarm_label"] for event in self.fx.state()["history"]],
        )


class ServiceLogsTests(ApiBase):
    def test_logs_include_startup_and_alarm_lifecycle(self) -> None:
        self.fx.setup_admin()
        alarm = self.fx.create_alarm(slug="log-alarm")
        event = self.fx.ring(alarm["id"])
        self.fx.client.request("POST", f"/api/events/{event['id']}/stop", {"force": False})
        state = self.fx.state()
        messages = " ".join(entry["message"] for entry in state["service_logs"])
        self.assertIn("Service started", messages)
        self.assertIn("Alarm fired", messages)
        self.assertIn("Alarm closed", messages)


class BackupApiTests(ApiBase):
    def test_backup_download_and_restore_staging(self) -> None:
        self.fx.setup_admin()
        status, payload, headers = self.fx.client.request_bytes("GET", "/api/backup")
        self.assertEqual(status, 200)
        self.assertEqual(headers.get("Content-Type"), "application/zip")
        self.assertIn("zip", headers.get("Content-Disposition", ""))
        status, data, _ = self.fx.client.request_bytes(
            "POST", "/api/restore", payload, "application/zip"
        )
        self.assertEqual(status, 200)
        parsed = json.loads(data)
        self.assertTrue(parsed["ok"])
        self.assertTrue((self.fx.tmp / "restore-pending" / "unzzz.sqlite3").is_file())


class FinishBeepApiTests(ApiBase):
    def test_finish_beep_setting_and_alarm_snapshot(self) -> None:
        self.fx.setup_admin()
        user = self.fx.add_user("Ada")
        alarm = self.fx.create_alarm(
            mode="challenge", participants=[user["id"]],
            challenge_type="math", finish_beep=True, slug="finish-beep",
        )
        self.assertTrue(alarm["finish_beep"])
        event = self.fx.ring(alarm["id"])
        self.assertTrue(event["finish_beep"])
        status, data, _ = self.fx.client.request(
            "POST", "/api/music/finish-beep", {"music_id": None}
        )
        self.assertEqual(status, 200, data)


class ChallengeParameterApiTests(ApiBase):
    def _raw_answer(self, challenge: dict):
        ctype = challenge["challenge_type"]
        answer = challenge["answer"]
        payload = json.loads(challenge["payload"] or "{}")
        if ctype in ("math", "dice"):
            return str(answer)
        if ctype in ("text", "choice", "color"):
            return answer
        if ctype == "typing":
            return payload.get("phrase") or answer
        if ctype == "hold":
            return "held"
        if ctype in (
            "game2048", "snake", "whac", "dino", "tileflip", "breakout", "flappy",
        ):
            return str(answer)
        data = json.loads(answer)
        if ctype == "lightsout":
            return data["solution"]
        if ctype == "rhythm":
            return data["beats"]
        if ctype == "sliders":
            return data["target"]
        if ctype in ("pattern", "simon", "schulte", "minisudoku", "slidepuzzle", "sortbars"):
            return data
        if ctype == "stroop":
            return data
        return answer

    def test_plan_parameters_apply_to_generated_challenges(self) -> None:
        self.fx.setup_admin()
        user = self.fx.add_user("Ada")
        alarm = self.fx.create_alarm(
            mode="challenge", participants=[user["id"]],
            challenge_count=2, challenge_type="snake",
            challenge_plan=[
                {"type": "snake", "param": 25},
                {"type": "pattern", "param": 6},
            ],
            slug="param-plan",
        )
        self.assertEqual(alarm["challenge_plan"][0]["param"], 25)
        self.assertEqual(alarm["challenge_plan"][1]["size"], 6)
        event = self.fx.ring(alarm["id"])
        token = event["challenges"][0]["token"]
        _status, state, _ = self.fx.client.request("GET", f"/api/s/{token}")
        self.assertEqual(state["challenge"]["challenge_type"], "snake")
        self.assertEqual(state["challenge"]["payload"]["target"], 25)
        # A wrong target is rejected and the target stays fixed.
        status, data, _ = self.fx.client.request(
            "POST", f"/api/s/{token}/answer", {"answer": "0"}
        )
        self.assertEqual(status, 400, data)
        stored = self.fx.store.get_challenge_by_token(token)
        self.assertEqual(json.loads(stored["payload"])["target"], 25)
        result = self.fx.answer(token, "25")
        self.assertEqual(result["status"], "correct")
        _status, state, _ = self.fx.client.request("GET", f"/api/s/{token}")
        self.assertEqual(state["challenge"]["challenge_type"], "pattern")
        self.assertEqual(state["challenge"]["payload"]["size"], 6)
        stored = self.fx.store.get_challenge_by_token(token)
        result = self.fx.answer(token, json.loads(stored["answer"]))
        self.assertTrue(result["all_done"])

    def test_2048_custom_target(self) -> None:
        self.fx.setup_admin()
        user = self.fx.add_user("Ada")
        alarm = self.fx.create_alarm(
            mode="challenge", participants=[user["id"]],
            challenge_type="game2048", challenge_count=1,
            challenge_plan=[{"type": "game2048", "param": 256}],
            slug="2048-256",
        )
        self.assertEqual(alarm["challenge_plan"][0]["param"], 256)
        event = self.fx.ring(alarm["id"])
        token = event["challenges"][0]["token"]
        status, data, _ = self.fx.client.request(
            "POST", f"/api/s/{token}/answer", {"answer": "128"}
        )
        self.assertEqual(status, 400, data)
        self.assertIn("256", data["error"])
        result = self.fx.answer(token, "256")
        self.assertEqual(result["status"], "correct")
        self.assertTrue(result["all_done"])

    def test_parameter_validation(self) -> None:
        self.fx.setup_admin()
        user = self.fx.add_user("Ada")
        for plan in (
            [{"type": "snake", "param": 999}],
            [{"type": "pattern", "param": 5}],
            [{"type": "game2048", "param": 100}],
        ):
            status, data, _ = self.fx.client.request(
                "POST", "/api/alarms",
                {"label": "Bad param", "time": "07:30", "days": [1],
                 "mode": "challenge", "participants": [user["id"]],
                 "challenge_type": plan[0]["type"], "challenge_count": 1,
                 "challenge_plan": plan, "slug": f"bad-param-{plan[0]['type']}"},
            )
            self.assertEqual(status, 400, (plan, data))


class RandomPoolChallengeTests(ApiBase):
    def _raw_answer(self, challenge: dict):
        return ChallengeParameterApiTests._raw_answer(self, challenge)

    def test_random_pool_per_person_sampling(self) -> None:
        self.fx.setup_admin()
        self.fx.add_user("Ada")
        self.fx.add_user("Bob")
        pool = [
            {"type": "math"}, {"type": "color"}, {"type": "hold"},
            {"type": "dice"}, {"type": "typing"},
            {"type": "pattern", "param": 6}, {"type": "snake", "param": 15},
            {"type": "flappy", "param": 5}, {"type": "sortbars"},
            {"type": "sliders"},
        ]
        alarm = self.fx.create_alarm(
            mode="challenge", participants=[1, 2], challenge_count=5,
            challenge_type="math", challenge_plan=pool,
            challenge_order="random", challenge_random_min=5,
            challenge_random_max=5, slug="random-pool",
        )
        self.assertEqual(len(alarm["challenge_plan"]), 10)
        event = self.fx.ring(alarm["id"])
        self.assertEqual(event["challenge_count"], 5)
        self.assertEqual(len(event["challenge_plan"]), 5)
        state = self.fx.state()["active_events"][0]
        tokens = [ch["token"] for ch in state["challenges"]]
        self.assertEqual(len(tokens), 2)
        pool_types = {step["type"] for step in pool}
        plans = []
        for token in tokens:
            stored = self.fx.store.get_challenge_by_token(token)
            plan = json.loads(stored["plan"])
            self.assertEqual(len(plan), 5)
            self.assertTrue(all(step["type"] in pool_types for step in plan))
            self.assertEqual(len({step["type"] for step in plan}), 5)
            plans.append(plan)
            status, data, _ = self.fx.client.request("GET", f"/api/s/{token}")
            self.assertEqual(status, 200, data)
            self.assertEqual(data["challenge"]["required"], 5)
            self.assertEqual(data["challenge"]["challenge_plan"], plan)
            self.assertEqual(data["challenge"]["challenge_type"], plan[0]["type"])
        # Advance one participant and confirm the next step comes from their
        # own sampled plan (including any parameter).
        token = tokens[0]
        stored = self.fx.store.get_challenge_by_token(token)
        result = self.fx.answer(token, self._raw_answer(stored))
        self.assertEqual(result["status"], "correct")
        _status, state, _ = self.fx.client.request("GET", f"/api/s/{token}")
        self.assertEqual(state["challenge"]["challenge_type"], plans[0][1]["type"])
        stored = self.fx.store.get_challenge_by_token(token)
        if plans[0][1]["type"] == "pattern":
            self.assertEqual(json.loads(stored["payload"])["size"], 6)
        if plans[0][1]["type"] == "snake":
            self.assertEqual(json.loads(stored["payload"])["target"], 15)
        # Finish all sampled steps for both people; the alarm completes when
        # everyone has passed their own random sequence.
        for index in range(1, 5):
            stored = self.fx.store.get_challenge_by_token(token)
            result = self.fx.answer(token, self._raw_answer(stored))
            self.assertEqual(result["status"], "correct", index)
        self.assertFalse(result["all_done"])
        second = tokens[1]
        for index in range(5):
            stored = self.fx.store.get_challenge_by_token(second)
            result = self.fx.answer(second, self._raw_answer(stored))
            self.assertEqual(result["status"], "correct", index)
        self.assertTrue(result["all_done"])

    def test_random_pool_validation(self) -> None:
        self.fx.setup_admin()
        user = self.fx.add_user("Ada")
        pool = [{"type": "math"}, {"type": "color"}]
        status, data, _ = self.fx.client.request(
            "POST", "/api/alarms",
            {"label": "Bad pool", "time": "07:30", "days": [1],
             "mode": "challenge", "participants": [user["id"]],
             "challenge_count": 3, "challenge_type": "math",
             "challenge_plan": pool, "challenge_order": "random",
             "challenge_random_min": 1, "challenge_random_max": 3,
             "slug": "bad-pool"},
        )
        self.assertEqual(status, 400, data)
        self.assertIn("pool", data["error"].lower())


class RandomMusicTests(ApiBase):
    def test_random_music_pool_and_delete_protection(self) -> None:
        self.fx.setup_admin()
        one = self.fx.store.add_music("One", "one.wav", "audio/wav", 10)
        two = self.fx.store.add_music("Two", "two.mp3", "audio/mpeg", 20)
        alarm = self.fx.create_alarm(
            music_random=True, music_ids=[one["id"], two["id"]],
            slug="random-music",
        )
        self.assertTrue(alarm["music_random"])
        self.assertEqual(sorted(alarm["music_ids"]), [one["id"], two["id"]])
        event = self.fx.ring(alarm["id"])
        self.assertIn(event["music_id"], (one["id"], two["id"]))
        self.assertIn(event["music_name"], ("One", "Two"))
        status, data, _ = self.fx.client.request(
            "DELETE", f"/api/music/{one['id']}"
        )
        self.assertEqual(status, 409, data)
        self.assertIn("still used", data["error"])
        self.fx.client.request(
            "POST", f"/api/events/{event['id']}/stop", {"force": False}
        )
        status, data, _ = self.fx.client.request(
            "POST", "/api/alarms",
            {"label": "Empty random", "time": "07:30", "days": [1],
             "music_random": True, "music_ids": [], "slug": "empty-random-music"},
        )
        self.assertEqual(status, 400, data)

    def test_fixed_music_still_works(self) -> None:
        self.fx.setup_admin()
        one = self.fx.store.add_music("One", "one.wav", "audio/wav", 10)
        alarm = self.fx.create_alarm(music_id=one["id"], slug="fixed-music")
        event = self.fx.ring(alarm["id"])
        self.assertEqual(event["music_id"], one["id"])
        self.assertEqual(event["music_name"], "One")


class FinishSoundTests(ApiBase):
    def test_finish_sounds_are_separate_from_music(self) -> None:
        self.fx.setup_admin()
        wav = self.fx.tmp / "ding.wav"
        build_beep(wav)
        raw = wav.read_bytes()
        # A finish sound uploads into its own collection.
        status, body, _ = self.fx.client.request_bytes(
            "POST", "/api/finish-sounds?name=ding.wav&display=Ding",
            raw, "audio/wav",
        )
        self.assertEqual(status, 201, body)
        sound = json.loads(body)["finish_sound"]
        self.assertEqual(sound["name"], "Ding")
        state = self.fx.state()
        self.assertEqual(len(state["finish_sounds"]), 1)
        self.assertEqual(state["music"], [])
        # Music uploads are not valid finish beep choices.
        status, body, _ = self.fx.client.request_bytes(
            "POST", "/api/music?name=song.wav&display=Song", raw, "audio/wav"
        )
        self.assertEqual(status, 201, body)
        music = json.loads(body)["music"]
        status, data, _ = self.fx.client.request(
            "POST", "/api/music/finish-beep", {"music_id": music["id"]}
        )
        self.assertEqual(status, 400, data)
        # Select the finish sound and resolve its file path.
        status, data, _ = self.fx.client.request(
            "POST", "/api/finish-sounds/select", {"sound_id": sound["id"]}
        )
        self.assertEqual(status, 200, data)
        self.assertEqual(data["sound_id"], sound["id"])
        state = self.fx.state()
        self.assertEqual(state["settings"]["finish_beep_sound_id"], str(sound["id"]))
        stored = self.fx.store.get_finish_sound(sound["id"])
        expected = self.fx.tmp / "finish_sounds" / stored["stored_name"]
        self.assertTrue(expected.is_file())
        self.assertEqual(self.fx.engine._finish_beep_path(), expected)
        status, part, headers = self.fx.client.request_bytes(
            "GET", f"/api/finish-sounds/{sound['id']}/file",
            headers={"Range": "bytes=0-99"},
        )
        self.assertEqual(status, 206)
        self.assertEqual(len(part), 100)
        # Selected sound cannot be deleted until deselected.
        status, data, _ = self.fx.client.request(
            "DELETE", f"/api/finish-sounds/{sound['id']}"
        )
        self.assertEqual(status, 409, data)
        status, data, _ = self.fx.client.request(
            "POST", "/api/finish-sounds/select", {"sound_id": None}
        )
        self.assertEqual(status, 200, data)
        self.assertEqual(
            self.fx.engine._finish_beep_path(),
            self.fx.tmp / "beep_finish.wav",
        )
        status, _data, _ = self.fx.client.request(
            "DELETE", f"/api/finish-sounds/{sound['id']}"
        )
        self.assertEqual(status, 200)
        self.assertEqual(self.fx.state()["finish_sounds"], [])

    def test_large_csv_import_is_a_question_set(self) -> None:
        self.fx.setup_admin()
        lines = ["question,option a,option b,option c,option d,correct answer"]
        for index in range(250):
            lines.append(f"Word {index}?,One,Two,Three,Four,{(index % 4)}"
                         .replace(",0", ",a").replace(",1", ",b")
                         .replace(",2", ",c").replace(",3", ",d"))
        csv = "\n".join(lines)
        status, data, _ = self.fx.client.request(
            "POST", "/api/questions/import", {"csv": csv, "name": "Big set"}
        )
        self.assertEqual(status, 201, data)
        self.assertEqual(data["imported"], 250)
        self.assertEqual(data["question_set"]["name"], "Big set")
        self.assertEqual(data["question_set"]["question_count"], 250)
        state = self.fx.state()
        self.assertEqual(state["questions"], [])
        self.assertEqual(state["question_counts"]["choice"], 250)
        self.assertEqual(len(state["question_sets"]), 1)


class PreviewParameterTests(ApiBase):
    def test_preview_accepts_challenge_parameters(self) -> None:
        self.fx.setup_admin()
        for kind, param, check in (
            ("pattern", 6, lambda p: p["payload"]["size"] == 6),
            ("snake", 25, lambda p: p["payload"]["target"] == 25),
            ("game2048", 256, lambda p: p["payload"]["target"] == 256),
        ):
            status, data, _ = self.fx.client.request(
                "POST", "/api/challenges/preview",
                {"type": kind, "param": param},
            )
            self.assertEqual(status, 201, (kind, data))
            token = data["url"].rsplit("/", 1)[-1]
            status, state, _ = self.fx.client.request("GET", f"/api/s/{token}")
            self.assertEqual(status, 200, (kind, state))
            challenge = self.fx.store.get_challenge_by_token(token)
            self.assertTrue(check(state["challenge"]), (kind, state))
            self.assertEqual(
                json.loads(challenge["payload"])["target" if kind != "pattern" else "size"],
                param,
            )
        status, data, _ = self.fx.client.request(
            "POST", "/api/challenges/preview", {"type": "snake", "param": 999}
        )
        self.assertEqual(status, 400, data)
        self.assertIn("between 5 and 50", data["error"])


class ThemeSettingTests(ApiBase):
    def _base_settings(self, **extra):
        state = self.fx.state()
        payload = {
            "timezone": state["timezone"],
            "base_url": "",
            "audio_backend": "auto",
            "audio_device": "",
            "link_retention_minutes": 30,
            "target_volume": 80,
        }
        payload.update(extra)
        return payload

    def test_fixed_theme_and_public_pages(self) -> None:
        self.fx.setup_admin()
        for theme in ("green", "red", "yellow", "blue", "violet"):
            status, data, _ = self.fx.client.request(
                "POST", "/api/settings", self._base_settings(ui_theme=theme)
            )
            self.assertEqual(status, 200, data)
            state = self.fx.state()
            self.assertEqual(state["settings"]["ui_theme"], theme)
            self.assertEqual(state["settings"]["ui_theme_resolved"], theme)
        self.fx.add_user("Ada")
        alarm = self.fx.create_alarm(
            mode="challenge", participants=[1], challenge_type="math",
            slug="theme-check",
        )
        event = self.fx.ring(alarm["id"])
        token = event["challenges"][0]["token"]
        status, data, _ = self.fx.client.request("GET", f"/api/s/{token}")
        self.assertEqual(status, 200, data)
        self.assertEqual(data["challenge"]["ui_theme"], "violet")
        status, data, _ = self.fx.client.request("GET", "/api/alarm/theme-check")
        self.assertEqual(status, 200, data)
        self.assertEqual(data["ui_theme"], "violet")

    def test_daily_theme_changes_every_day(self) -> None:
        self.fx.setup_admin()
        status, _data, _ = self.fx.client.request(
            "POST", "/api/settings",
            self._base_settings(timezone="UTC", ui_theme="daily"),
        )
        self.assertEqual(status, 200)
        state = self.fx.state()
        self.assertEqual(state["settings"]["ui_theme"], "daily")
        self.assertIn(state["settings"]["ui_theme_resolved"],
                      ("green", "red", "yellow", "blue", "violet"))
        day1 = 1_767_225_600  # 2026-01-01 00:00:00 UTC
        a = self.fx.engine.ui_theme_info(day1)["theme"]
        b = self.fx.engine.ui_theme_info(day1 + 86400)["theme"]
        c = self.fx.engine.ui_theme_info(day1 + 2 * 86400)["theme"]
        self.assertIn(a, ("green", "red", "yellow", "blue", "violet"))
        self.assertNotEqual(a, b)
        self.assertNotEqual(b, c)
        status, data, _ = self.fx.client.request(
            "POST", "/api/settings", self._base_settings(ui_theme="pink")
        )
        self.assertEqual(status, 400, data)

    def test_finish_beep_test_endpoint(self) -> None:
        self.fx.setup_admin()
        self.fx.engine.audio.mode = "custom"
        self.fx.engine.audio.custom_argv = ["/bin/true"]
        status, data, _ = self.fx.client.request(
            "POST", "/api/finish-sounds/test", {"sound_id": None}
        )
        self.assertEqual(status, 200, data)
        self.assertTrue((self.fx.tmp / "beep_finish.wav").is_file())
        status, data, _ = self.fx.client.request(
            "POST", "/api/finish-sounds/test", {"sound_id": 99999}
        )
        self.assertEqual(status, 404, data)


class ChoiceCountAndFallbackTests(ApiBase):
    def _raw_answer(self, challenge: dict):
        return ChallengeParameterApiTests._raw_answer(self, challenge)

    def test_choice_parameter_requires_multiple_correct_answers(self) -> None:
        self.fx.setup_admin()
        user = self.fx.add_user("Ada")
        self.fx.add_question("Q1?", "A", "choice", ["A", "B", "C", "D"])
        self.fx.add_question("Q2?", "B", "choice", ["A", "B", "C", "D"])
        alarm = self.fx.create_alarm(
            mode="challenge", participants=[user["id"]],
            challenge_type="choice", challenge_count=1,
            challenge_plan=[{"type": "choice", "param": 2}],
            slug="choice-two",
        )
        self.assertEqual(alarm["challenge_plan"][0]["param"], 2)
        event = self.fx.ring(alarm["id"])
        token = event["challenges"][0]["token"]
        _status, state, _ = self.fx.client.request("GET", f"/api/s/{token}")
        payload = state["challenge"]["payload"]
        self.assertEqual(payload["choice_total"], 2)
        self.assertEqual(payload["choice_index"], 1)
        self.assertEqual(payload["choice_remaining"], 1)
        stored = self.fx.store.get_challenge_by_token(token)
        wrong = self.fx.answer(token, "C" if stored["answer"] != "C" else "D")
        self.assertEqual(wrong["status"], "wrong")
        self.assertEqual(wrong["correct_answer"], stored["answer"])
        self.assertEqual(wrong["answer"]["payload"]["choice_remaining"], 1)
        # Answer the first question correctly; a second question appears.
        stored = self.fx.store.get_challenge_by_token(token)
        first = self.fx.answer(token, stored["answer"])
        self.assertEqual(first["status"], "correct")
        self.assertFalse(first["all_done"])
        self.assertTrue(first["intermediate"])
        _status, state, _ = self.fx.client.request("GET", f"/api/s/{token}")
        self.assertEqual(state["challenge"]["payload"]["choice_total"], 2)
        self.assertEqual(state["challenge"]["payload"]["choice_index"], 2)
        self.assertEqual(state["challenge"]["payload"]["choice_remaining"], 0)
        self.assertEqual(state["challenge"]["solved"], 0)
        stored = self.fx.store.get_challenge_by_token(token)
        second = self.fx.answer(token, stored["answer"])
        self.assertEqual(second["status"], "correct")
        self.assertTrue(second["all_done"])

    def test_choice_multi_question_steps_pass_each_challenge(self) -> None:
        self.fx.setup_admin()
        user = self.fx.add_user("Ada")
        for index, answer in enumerate("ABCD"):
            self.fx.add_question(
                f"StepQ{index}?", answer, "choice", ["A", "B", "C", "D"]
            )
        alarm = self.fx.create_alarm(
            mode="challenge", participants=[user["id"]],
            challenge_type="choice", challenge_count=2,
            challenge_plan=[
                {"type": "choice", "param": 2},
                {"type": "choice", "param": 2},
            ],
            slug="choice-two-steps",
        )
        event = self.fx.ring(alarm["id"])
        token = event["challenges"][0]["token"]
        stored = self.fx.store.get_challenge_by_token(token)
        first = self.fx.answer(token, stored["answer"])
        self.assertTrue(first["intermediate"])
        self.assertEqual(first["answer"]["solved"], 0)
        self.assertEqual(first["answer"]["challenge_type"], "choice")
        stored = self.fx.store.get_challenge_by_token(token)
        second = self.fx.answer(token, stored["answer"])
        self.assertFalse(second["all_done"])
        self.assertEqual(second["answer"]["solved"], 1)
        self.assertEqual(second["answer"]["challenge_type"], "choice")
        self.assertEqual(second["answer"]["payload"]["choice_total"], 2)
        self.assertEqual(second["answer"]["payload"]["choice_index"], 1)
        stored = self.fx.store.get_challenge_by_token(token)
        third = self.fx.answer(token, stored["answer"])
        self.assertTrue(third["intermediate"])
        self.assertEqual(third["answer"]["solved"], 1)
        stored = self.fx.store.get_challenge_by_token(token)
        fourth = self.fx.answer(token, stored["answer"])
        self.assertEqual(fourth["status"], "correct")
        self.assertTrue(fourth["all_done"])
        self.assertTrue(fourth["answer"]["answered"])
        self.assertEqual(fourth["answer"]["solved"], 2)

    def test_empty_question_preview_shows_notice_fallback(self) -> None:
        self.fx.setup_admin()
        status, data, _ = self.fx.client.request(
            "POST", "/api/challenges/preview", {"type": "choice"}
        )
        self.assertEqual(status, 201, data)
        url = data["url"]
        token = url.split("/")[-1]
        status, state, _ = self.fx.client.request("GET", f"/api/s/{token}")
        self.assertEqual(status, 200, state)
        challenge = state["challenge"]
        self.assertEqual(challenge["payload"]["notice_seconds"], 3)
        self.assertIn("No questions are configured", challenge["payload"]["notice"])
        self.assertNotEqual(challenge["challenge_type"], "choice")
        self.assertTrue(challenge["question"])

    def test_duplicate_alarm_appends_copy_suffix_and_disables(self) -> None:
        self.fx.setup_admin()
        user = self.fx.add_user("Ada")
        alarm = self.fx.create_alarm(
            label="Morning stretch", time="07:15", days=[1, 3, 5],
            enabled=True, mode="challenge", participants=[user["id"]],
            challenge_type="choice", challenge_count=2,
            challenge_plan=[
                {"type": "choice", "param": 2}, {"type": "math"},
            ],
            challenge_order="fixed", completion_mode="count", target_count=1,
            slug="morning-stretch-original", muted=True, finish_beep=True,
        )
        status, data, _ = self.fx.client.request(
            "POST", f"/api/alarms/{alarm['id']}/duplicate", {}
        )
        self.assertEqual(status, 201, data)
        copy = data["alarm"]
        self.assertNotEqual(copy["id"], alarm["id"])
        self.assertEqual(copy["label"], "Morning stretch-copy")
        self.assertFalse(copy["enabled"])
        self.assertIsNone(copy["next_fire"])
        self.assertTrue(copy["slug"])
        self.assertNotEqual(copy["slug"], alarm["slug"])
        self.assertEqual(copy["time"], "07:15")
        self.assertEqual(copy["days"], [1, 3, 5])
        self.assertEqual(copy["participant_ids"], [user["id"]])
        self.assertEqual(copy["challenge_plan"], alarm["challenge_plan"])
        self.assertEqual(copy["challenge_count"], 2)
        self.assertEqual(copy["completion_mode"], "count")
        self.assertTrue(copy["muted"])
        self.assertTrue(copy["finish_beep"])
        remaining = self.fx.store.get_alarm(alarm["id"])
        self.assertTrue(remaining["enabled"])
        self.assertEqual(remaining["label"], "Morning stretch")

    def test_empty_question_pool_shows_notice_then_random_challenge(self) -> None:
        self.fx.setup_admin()
        user = self.fx.add_user("Ada")
        alarm = self.fx.create_alarm(
            mode="challenge", participants=[user["id"]],
            challenge_type="text", challenge_count=1, slug="no-questions",
        )
        event = self.fx.ring(alarm["id"])
        token = event["challenges"][0]["token"]
        _status, state, _ = self.fx.client.request("GET", f"/api/s/{token}")
        challenge = state["challenge"]
        self.assertEqual(challenge["payload"]["notice_seconds"], 3)
        self.assertIn("No questions are configured", challenge["payload"]["notice"])
        self.assertNotEqual(challenge["challenge_type"], "text")
        stored = self.fx.store.get_challenge_by_token(token)
        result = self.fx.answer(token, self._raw_answer(stored))
        self.assertEqual(result["status"], "correct")
        self.assertTrue(result["all_done"])
        # Enabling a custom challenge without questions is allowed too.
        disabled = self.fx.create_alarm(
            label="Later", enabled=False, mode="challenge",
            participants=[user["id"]], challenge_type="choice", slug="later-choice",
        )
        status, data, _ = self.fx.client.request(
            "POST", f"/api/alarms/{disabled['id']}/toggle",
            {"enabled": True},
        )
        self.assertEqual(status, 200, data)

    def test_text_fuzzy_match_and_review_answer(self) -> None:
        self.fx.setup_admin()
        user = self.fx.add_user("Ada")
        self.fx.add_question(
            "English word for 对话?", "Conversation", "text"
        )
        alarm = self.fx.create_alarm(
            mode="challenge", participants=[user["id"]],
            challenge_type="text", challenge_count=1, slug="fuzzy-text",
        )
        event = self.fx.ring(alarm["id"])
        token = event["challenges"][0]["token"]
        wrong = self.fx.answer(token, "completely wrong")
        self.assertEqual(wrong["status"], "wrong")
        self.assertEqual(wrong["correct_answer"], "Conversation")
        partial = self.fx.answer(token, "Conversaton")
        self.assertEqual(partial["status"], "correct")
        self.assertTrue(partial["partial"])
        self.assertEqual(partial["correct_answer"], "Conversation")
        self.assertTrue(partial["all_done"])

class ChallengeRerollTests(ApiBase):
    @staticmethod
    def _raw_answer(challenge: dict):
        ctype = challenge["challenge_type"]
        answer = challenge["answer"]
        if ctype in ("math", "dice"):
            return str(answer)
        if ctype in ("text", "choice", "color"):
            return answer
        if ctype == "hold":
            return "held"
        return answer

    def test_reroll_random_pool_once_per_user_and_alarm(self) -> None:
        self.fx.setup_admin()
        ada = self.fx.add_user("Ada")
        bob = self.fx.add_user("Bob")
        alarm = self.fx.create_alarm(
            label="Random reroll", mode="challenge",
            participants=[ada["id"], bob["id"]],
            challenge_type="math", challenge_count=2,
            challenge_plan=[
                {"type": "math"}, {"type": "color"}, {"type": "hold"},
            ],
            challenge_order="random",
            challenge_random_min=2, challenge_random_max=2,
            slug="reroll-alarm",
        )
        event = self.fx.ring(alarm["id"])
        ada_token = event["challenges"][0]["token"]
        bob_token = event["challenges"][1]["token"]
        _status, state, _ = self.fx.client.request("GET", f"/api/s/{ada_token}")
        self.assertTrue(state["challenge"]["reroll_available"])
        self.assertFalse(state["challenge"]["reroll_used"])
        self.assertEqual(state["challenge"]["challenge_order"], "random")

        # Make progress (one of two challenge steps) before re-rolling.
        stored = self.fx.store.get_challenge_by_token(ada_token)
        first = self.fx.answer(ada_token, self._raw_answer(stored))
        self.assertEqual(first["status"], "correct")
        self.assertEqual(first["answer"]["solved"], 1)
        before = self.fx.store.get_challenge_by_token(ada_token)
        status, data, _ = self.fx.client.request(
            "POST", f"/api/s/{ada_token}/reroll", {}
        )
        self.assertEqual(status, 200, data)
        rerolled = data["challenge"]
        self.assertEqual(rerolled["solved"], 1)
        self.assertEqual(rerolled["required"], 2)
        self.assertFalse(rerolled["reroll_available"])
        self.assertTrue(rerolled["reroll_used"])
        self.assertNotEqual(rerolled["challenge_type"], before["challenge_type"])
        self.assertNotEqual(rerolled["question"], before["question"])
        status, data, _ = self.fx.client.request(
            "POST", f"/api/s/{ada_token}/reroll", {}
        )
        self.assertEqual(status, 409, data)
        self.assertIn("already used", data["error"])

        # The other participant still has their own one-time re-roll.
        _status, bob_state, _ = self.fx.client.request("GET", f"/api/s/{bob_token}")
        self.assertTrue(bob_state["challenge"]["reroll_available"])
        status, data, _ = self.fx.client.request(
            "POST", f"/api/s/{bob_token}/reroll", {}
        )
        self.assertEqual(status, 200, data)
        self.assertFalse(data["challenge"]["reroll_available"])

        # The used flag persists for this user + alarm on the next ring.
        self.fx.client.request(
            "POST", f"/api/events/{event['id']}/stop", {"force": True}
        )
        second_event = self.fx.ring(alarm["id"])
        for challenge in second_event["challenges"]:
            _status, state, _ = self.fx.client.request(
                "GET", f"/api/s/{challenge['token']}"
            )
            self.assertFalse(state["challenge"]["reroll_available"])
            self.assertTrue(state["challenge"]["reroll_used"])

    def test_reroll_rejected_for_fixed_order(self) -> None:
        self.fx.setup_admin()
        user = self.fx.add_user("Ada")
        alarm = self.fx.create_alarm(
            mode="challenge", participants=[user["id"]],
            challenge_type="math", challenge_count=1,
            challenge_plan=[{"type": "math"}],
            challenge_order="fixed", slug="reroll-fixed",
        )
        event = self.fx.ring(alarm["id"])
        token = event["challenges"][0]["token"]
        _status, state, _ = self.fx.client.request("GET", f"/api/s/{token}")
        self.assertFalse(state["challenge"]["reroll_available"])
        status, data, _ = self.fx.client.request(
            "POST", f"/api/s/{token}/reroll", {}
        )
        self.assertEqual(status, 400, data)
        self.assertIn("random", data["error"])
