"""python3 -B -m unittest test_fkweb  (made-up punches, this computer only)"""
import http.client
import json
import tempfile
import threading
import unittest
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from unittest import mock

import fkweb

DEVICE = "TESTDEVICE000001"
PUNCH = {"user_id": "7", "io_time": "20261231003000", "io_mode": 16777216, "verify_mode": 1,
         "fk_bin_data_lib": "FKDataHS102"}


def message(data, photo=b""):
    text = json.dumps(data).encode() + b"\0"
    out = len(text).to_bytes(4, "little") + text
    return out + (len(photo).to_bytes(4, "little") + photo if photo else b"")


class SmartOffice(BaseHTTPRequestHandler):
    """Stands in for the SmartOffice server and remembers what reached it."""

    def do_POST(self):
        body = self.rfile.read(int(self.headers["Content-Length"]))
        self.server.got.append((self.path, dict(self.headers), body))
        self.send_response(200)
        for name, value in (("response_code", "OK"), ("cmd_id", "41"), ("cmd_code", "SET_TIME"),
                            ("Content-Length", "5")):
            self.send_header(name, value)
        self.end_headers()
        self.wfile.write(b"hello")

    def log_message(self, *args):
        pass


class Case(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.path = Path(folder.name) / "punches.sqlite"
        self.notes = []
        patch = mock.patch.object(fkweb.Handler, "note", lambda _, text: self.notes.append(text))
        patch.start()
        self.addCleanup(patch.stop)
        self.start()

    def start(self, upstream=None):
        self.store = fkweb.Store(self.path)
        self.addCleanup(self.store.close)
        self.server = self.run_server(fkweb.Server(("127.0.0.1", 0), self.store, [DEVICE], upstream))

    def run_server(self, server):
        threading.Thread(target=server.serve_forever, args=(0.01,), daemon=True).start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        return server

    def smart_office(self):
        office = HTTPServer(("127.0.0.1", 0), SmartOffice)
        office.got = []
        return self.run_server(office)

    def post(self, code, body=b"", path="/hdata.aspx", **headers):
        client = http.client.HTTPConnection(*self.server.server_address, timeout=5)
        try:
            client.request("POST", path, body, {"request_code": code, "dev_id": DEVICE,
                                                "blk_no": "0", **headers})
            reply = client.getresponse()
            return reply.status, reply.getheader("response_code"), reply.read(), reply
        finally:
            client.close()

    def rows(self):
        return self.store.db.execute(
            "SELECT device,user_id,punched_at,io_mode FROM punches ORDER BY id").fetchall()

    def test_punch_is_saved_once_in_utc_without_its_photo(self):
        for _ in range(2):
            status, code, _, reply = self.post("realtime_glog", message(PUNCH, b"JPEGDATA"), cmd_id="9")
            self.assertEqual((status, code, reply.getheader("cmd_id")), (200, "OK", "9"))
        self.assertEqual(self.rows(), [(DEVICE, "7", "2026-12-30T19:00:00+00:00", "16777216")])
        self.assertNotIn(b"JPEGDATA", self.path.read_bytes())

    def test_repeat_after_a_restart_is_still_one_punch(self):
        self.post("realtime_glog", message(PUNCH))
        self.start()
        self.assertEqual(self.post("realtime_glog", message(PUNCH))[1], "OK")
        self.assertEqual(len(self.rows()), 1)

    def test_a_message_in_parts(self):
        whole = message(PUNCH, b"x" * 5000)
        self.assertEqual(self.post("realtime_glog", whole[:20], blk_no="1")[1], "OK")
        self.assertEqual(self.post("realtime_glog", whole[20:900], blk_no="2")[1], "OK")
        self.assertEqual(self.rows(), [])
        self.assertEqual(self.post("realtime_glog", whole[900:])[1], "OK")
        self.assertEqual(len(self.rows()), 1)

    def test_a_missing_part_is_refused_and_can_be_sent_again(self):
        whole = message(PUNCH)
        self.post("realtime_glog", whole[:20], blk_no="1")
        self.assertEqual(self.post("realtime_glog", whole[20:], blk_no="3")[1], "ERROR_ADD_BLOCK_DATA")
        self.post("realtime_glog", whole[:20], blk_no="1")
        self.assertEqual(self.post("realtime_glog", whole[20:])[1], "OK")
        self.assertEqual(len(self.rows()), 1)

    def test_not_a_persons_punch(self):
        for change in ({"user_id": "0"}, {"user_id": ""}, {"io_mode": 553648128}):
            self.assertEqual(self.post("realtime_glog", message({**PUNCH, **change}))[1], "OK")
        self.assertEqual(self.rows(), [])

    def test_bad_punches_are_never_answered_ok(self):
        for time in ("20261332003000", "", None, "yesterday", "00010101000000"):
            self.assertEqual(self.post("realtime_glog", message({**PUNCH, "io_time": time}))[1],
                             "ERROR_INVALID_IO_TIME")
        self.assertEqual(self.post("realtime_glog", message({"user_id": "7"}))[1], "ERROR_INVALID_LIB_NAME")
        for body in (b"", b"\xff\xff\xff\x7fabc", b"\x03\x00\x00\x00{x}", message([1])):
            status, code, *_ = self.post("realtime_glog", body)
            self.assertEqual((status, code), (503, None))
        self.assertEqual(self.rows(), [])

    def test_machine_is_never_given_a_command(self):
        status, code, body, reply = self.post("receive_cmd", message({"fk_info": {}}))
        self.assertEqual((status, code, body, reply.getheader("cmd_code")), (200, "ERROR_NO_CMD", b"", ""))
        self.assertEqual(self.store.db.execute("SELECT device FROM devices").fetchall(), [(DEVICE,)])

    def test_strangers(self):
        self.assertEqual(self.post("realtime_glog", message(PUNCH), dev_id="OTHER")[0], 403)
        self.assertEqual(self.post("realtime_glog", message(PUNCH), path="/other")[0], 404)
        self.assertEqual(self.post("realtime_glog", **{"Content-Length": "9999999"})[0], 413)
        self.assertEqual(self.post("realtime_glog", **{"Transfer-Encoding": "chunked"})[0], 411)
        self.assertEqual(self.post("format_disk")[1], "ERROR_INVLAID_REQUEST_CODE")
        self.assertEqual(self.rows(), [])

    def test_relay_gives_smartoffice_the_same_message_and_the_machine_its_answer(self):
        office = self.smart_office()
        self.start(office.server_address)
        body = message(PUNCH, b"JPEGDATA")
        status, code, data, reply = self.post("realtime_glog", body)
        self.assertEqual((status, code, data, reply.getheader("cmd_code")), (200, "OK", b"hello", "SET_TIME"))
        path, headers, got = office.got[0]
        self.assertEqual((path, got, headers["dev_id"], headers["request_code"]),
                         ("/hdata.aspx", body, DEVICE, "realtime_glog"))
        self.assertEqual(len(self.rows()), 1)

    def test_relay_passes_on_what_it_does_not_know_without_saving_it(self):
        office = self.smart_office()
        self.start(office.server_address)
        self.assertEqual(self.post("realtime_glog", message(PUNCH), dev_id="OTHER")[1], "OK")
        self.assertEqual(self.post("realtime_glog", message(PUNCH), path="/other")[1], "OK")
        self.assertEqual([got[0] for got in office.got], ["/hdata.aspx", "/other"])
        self.assertEqual(self.rows(), [])
        self.assertEqual(len(self.notes), 2)

    def test_relay_still_serves_smartoffice_when_saving_here_fails(self):
        office = self.smart_office()
        self.start(office.server_address)
        self.store.db.execute("DROP TABLE punches")
        self.assertEqual(self.post("realtime_glog", message(PUNCH))[1], "OK")
        self.assertEqual(len(office.got), 1)
        self.assertTrue(self.notes)

    def test_relay_does_not_say_ok_when_smartoffice_is_down(self):
        closed = HTTPServer(("127.0.0.1", 0), SmartOffice)
        address = closed.server_address
        closed.server_close()
        self.start(address)
        status, code, *_ = self.post("realtime_glog", message(PUNCH))
        self.assertEqual((status, code), (502, None))


if __name__ == "__main__":
    unittest.main()
