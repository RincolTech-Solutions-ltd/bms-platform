#!/usr/bin/env python3
"""Tests for deploy/pi-watchdog/pi-online-alert.py (ADR-225). Nobody is messaged: the site and the WhatsApp bridge are one
small web server on this machine, and the recipient is made up. Run: python3 deploy/tests/pi-online-alert-test.py"""
import contextlib
import http.server
import importlib.util
import io
import json
import os
import pathlib
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from unittest import mock

FOLDER = pathlib.Path(__file__).resolve().parents[1] / "pi-watchdog"
SCRIPT = FOLDER / "pi-online-alert.py"
MINUTE = 60
START = 1_700_000_000


class Fake(http.server.BaseHTTPRequestHandler):
    """GET is the site, POST is the bridge."""

    # bridge: True and False are its "success"; None takes the message and hangs up without an answer.
    site, bridge, sent = 200, True, []

    def do_GET(self):
        self.send_response(Fake.site)
        self.end_headers()

    def do_POST(self):
        Fake.sent.append(json.loads(self.rfile.read(int(self.headers["Content-Length"]))))
        if Fake.bridge is None:
            return
        self.send_response(200)
        self.end_headers()
        self.wfile.write(json.dumps({"success": Fake.bridge}).encode())

    def log_message(self, *args):
        pass


class PiOnlineAlertTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.server = http.server.HTTPServer(("localhost", 0), Fake)
        threading.Thread(target=cls.server.serve_forever, daemon=True).start()

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()

    def setUp(self):
        Fake.site, Fake.bridge, Fake.sent = 200, True, []
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.state = os.path.join(folder.name, "state.json")
        base = "http://localhost:%d" % self.server.server_port
        # The whole environment is replaced, so no setting or proxy of the machine can reach the script.
        env = {"URL": base + "/version", "BRIDGE": base + "/api/send", "ALERT_TO": "made-up", "STATE": self.state}
        with mock.patch.dict(os.environ, env, clear=True):
            spec = importlib.util.spec_from_file_location("pi_online_alert", SCRIPT)
            self.script = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(self.script)

    def run_at(self, minute, env=None):
        """One run. A run that ends with an error is what systemd would see as a failed unit, so it returns that."""
        # Linux keeps the zone Python started with until tzset, so it is read again now and once the environment is back.
        try:
            return self.run_with(minute, env)
        finally:
            time.tzset()

    def run_with(self, minute, env):
        with mock.patch("time.time", return_value=START + minute * MINUTE), mock.patch("time.sleep"), \
                mock.patch.dict(os.environ, env or {}, clear=True), contextlib.redirect_stdout(io.StringIO()):
            time.tzset()
            try:
                self.script.main()
            except (Exception, SystemExit) as e:
                return e

    def texts(self):
        return [m["message"] for m in Fake.sent]

    def test_online_sends_nothing(self):
        self.run_at(0)
        self.run_at(1)
        self.assertEqual([], Fake.sent)

    def test_one_message_after_ten_minutes_and_one_when_back(self):
        Fake.site = 530
        for minute in range(0, 10):
            self.run_at(minute)
        self.assertEqual([], Fake.sent)
        for minute in range(10, 40):
            self.run_at(minute)
        self.assertEqual(1, len(Fake.sent))
        self.assertEqual("made-up", Fake.sent[0]["recipient"])
        self.assertIn("offline since", self.texts()[0])
        Fake.site = 200
        self.run_at(40)
        self.run_at(41)
        self.assertEqual("Your Pi is back online. It was off for 40 minutes.", self.texts()[1])
        self.assertEqual(2, len(Fake.sent))

    def test_a_short_outage_sends_nothing(self):
        Fake.site = 530
        for minute in range(0, 9):
            self.run_at(minute)
        Fake.site = 200
        self.run_at(9)
        Fake.site = 530
        self.run_at(10)
        self.run_at(19)
        self.assertEqual([], Fake.sent, "the ten minutes start again after an answer")

    def test_a_message_the_bridge_refused_is_sent_again(self):
        Fake.site, Fake.bridge = 530, False
        self.run_at(0)
        self.run_at(10)
        Fake.bridge = True
        self.run_at(14)
        self.assertEqual(1, len(Fake.sent), "not before 5 minutes")
        self.run_at(15)
        self.run_at(16)
        self.assertEqual(2, len(Fake.sent))
        Fake.site, Fake.bridge = 200, False
        self.run_at(20)
        Fake.bridge = True
        self.run_at(25)
        self.run_at(26)
        self.assertEqual(4, len(Fake.sent))
        self.assertEqual("Your Pi is back online. It was off for 20 minutes.", self.texts()[3])

    def test_a_bridge_that_answers_too_late_gets_few_tries_and_not_one_a_minute(self):
        Fake.site, Fake.bridge = 530, None
        for minute in range(0, 100):
            self.run_at(minute)
        # At 10 minutes, then 5, 10, 20 and 40 minutes later.
        self.assertEqual(5, len(Fake.sent))
        Fake.site = 200
        for minute in range(100, 160):
            self.run_at(minute)
        self.assertEqual(4, len(Fake.sent[5:]))
        self.assertEqual({"Your Pi is back online. It was off for 100 minutes."}, set(self.texts()[5:]))

    def test_back_follows_a_message_that_may_have_arrived(self):
        Fake.site, Fake.bridge = 530, None
        self.run_at(0)
        self.run_at(10)
        Fake.site, Fake.bridge = 200, True
        self.run_at(12)
        self.assertIn("back online", self.texts()[-1])

    def test_offline_again_before_the_back_message_went_out(self):
        Fake.site = 530
        self.run_at(0)
        self.run_at(10)
        Fake.site, Fake.bridge = 200, False
        self.run_at(20)
        Fake.site, Fake.bridge = 530, True
        self.run_at(21)
        self.assertEqual(2, len(Fake.sent), "the owner still thinks it is offline, which is right")
        Fake.site = 200
        self.run_at(30)
        self.run_at(31)
        self.assertEqual("Your Pi is back online. It was off for 30 minutes.", self.texts()[2])
        self.assertEqual(3, len(Fake.sent))

    def test_a_site_that_goes_up_and_down_does_not_start_the_wait_again(self):
        Fake.site = 530
        self.run_at(0)
        self.run_at(10)
        Fake.bridge, Fake.sent = None, []
        for minute in range(11, 71):
            Fake.site = 200 if minute % 2 else 530
            self.run_at(minute)
        self.assertEqual(4, len(Fake.sent), "back online: the first, then after at least 5, 10 and 20 minutes")

    def test_no_message_when_the_state_cannot_be_saved(self):
        Fake.site = 530
        self.run_at(0)
        os.mkdir(self.state + ".new")  # the new state can no longer be written, as on a full disk
        for minute in range(10, 20):
            self.assertIsNotNone(self.run_at(minute), "the run fails, so the journal shows it")
        self.assertEqual([], Fake.sent)
        os.rmdir(self.state + ".new")
        self.run_at(20)
        self.assertEqual(1, len(Fake.sent))
        Fake.site = 200
        os.mkdir(self.state + ".new")
        for minute in range(21, 30):
            self.run_at(minute)
        self.assertEqual(1, len(Fake.sent), "the same for the back online message")

    def test_the_clock_in_the_message_is_in_the_time_zone_of_the_settings(self):
        Fake.site = 530
        self.run_at(0, {"TZ": "EAT-3"})
        self.run_at(10, {"TZ": "EAT-3"})
        self.assertIn("offline since 1:13 AM EAT,", self.texts()[0])  # START is 10:13 PM UTC

    def test_only_a_200_counts_as_an_answer(self):
        for status in (204, 304, 404, 530):
            Fake.site, Fake.sent = status, []
            pathlib.Path(self.state).unlink(missing_ok=True)
            self.run_at(0)
            self.run_at(10)
            self.assertEqual(1, len(Fake.sent), status)

    def test_a_damaged_state_file_starts_afresh(self):
        for damaged in ("{", "null", "[]", "7", '"told"', '{"told": true}', '{"told": true, "since": "x"}', '{"since": null}',
                        '{"told": true, "since": NaN}', '{"told": true, "since": 1e300}', '{"tries": 1}',
                        '{"since": 1, "tries": "x"}', '{"since": 1, "tries": 1, "tried": []}'):
            for site in (200, 530):
                Fake.site = site
                pathlib.Path(self.state).write_text(damaged)
                self.assertIsNone(self.run_at(0), damaged)
                state = json.loads(pathlib.Path(self.state).read_text())
                self.assertEqual(site == 200, state["online"], damaged)
        self.assertEqual([], Fake.sent)

    def test_without_its_settings_it_fails_and_names_the_missing_one(self):
        for env, name in (({}, "ALERT_TO"), ({"ALERT_TO": "made-up"}, "BRIDGE"),
                          ({"ALERT_TO": "<recipient WhatsApp id>", "BRIDGE": "http://localhost:1/"}, "ALERT_TO")):
            run = subprocess.run([sys.executable, str(SCRIPT)], env=dict(env, STATE=self.state),
                                 capture_output=True, text=True)
            self.assertEqual(1, run.returncode)
            self.assertIn(name + " is not set", run.stderr)

    def test_the_example_file_holds_placeholders_only(self):
        lines = (FOLDER / "pi-online-alert.env.example").read_text().splitlines()
        values = dict(line.split("=", 1) for line in lines if line and not line.startswith("#"))
        self.assertEqual({"ALERT_TO", "BRIDGE", "TZ"}, set(values))
        self.assertIn("<", values["ALERT_TO"])
        self.assertIn("<", values["BRIDGE"])


if __name__ == "__main__":
    unittest.main()
