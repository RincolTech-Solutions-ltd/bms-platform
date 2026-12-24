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
import unittest
from unittest import mock

FOLDER = pathlib.Path(__file__).resolve().parents[1] / "pi-watchdog"
SCRIPT = FOLDER / "pi-online-alert.py"
MINUTE = 60
START = 1_700_000_000


class Fake(http.server.BaseHTTPRequestHandler):
    """GET is the site, POST is the bridge."""

    site, bridge, sent = 200, True, []

    def do_GET(self):
        self.send_response(Fake.site)
        self.end_headers()

    def do_POST(self):
        Fake.sent.append(json.loads(self.rfile.read(int(self.headers["Content-Length"]))))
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

    def run_at(self, minute):
        with mock.patch("time.time", return_value=START + minute * MINUTE), mock.patch("time.sleep"), \
                mock.patch.dict(os.environ, {}, clear=True), contextlib.redirect_stdout(io.StringIO()):
            self.script.main()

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
        self.run_at(11)
        self.run_at(12)
        self.assertEqual(2, len(Fake.sent))
        Fake.site, Fake.bridge = 200, False
        self.run_at(20)
        Fake.bridge = True
        self.run_at(21)
        self.run_at(22)
        self.assertEqual(4, len(Fake.sent))
        self.assertIn("back online", self.texts()[3])

    def test_a_damaged_state_file_starts_afresh(self):
        pathlib.Path(self.state).write_text("{")
        self.run_at(0)
        self.assertTrue(json.loads(pathlib.Path(self.state).read_text())["online"])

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
