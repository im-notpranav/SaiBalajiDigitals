import http.client
import json
import platform
import secrets
import sqlite3
import tempfile
from pathlib import Path

from receiver import Receiver


def exercise(path, cases):
    token = secrets.token_hex(32)
    with sqlite3.connect(path) as db:
        with Receiver(db, "TEST", token) as server:
            server.timeout = 4
            for event, expected in cases:
                client = http.client.HTTPConnection(*server.server_address, timeout=4)
                headers = {"Content-Type": "application/json", "Authorization": "Bearer " + token}
                if expected == 401:
                    del headers["Authorization"]
                client.request("POST", "/punch", json.dumps(event), headers)
                server.handle_request()
                actual = client.getresponse().status
                client.close()
                if actual != expected:
                    raise RuntimeError((actual, expected))
        rows = db.execute("SELECT employee_code,utc FROM punches ORDER BY utc").fetchall()
        if rows != [("001", "2026-12-30T19:00:00+00:00"), ("001", "2026-12-31T12:30:00+00:00")]:
            raise RuntimeError("Unexpected stored events")
    db.close()


first = dict(SerialNo="TEST", user_id="001", log_id="1", io_time="20261231003000", io_mode=0)
last = dict(first, log_id="2", io_time="20261231180000", io_mode=1)
with tempfile.TemporaryDirectory() as folder:
    path = Path(folder) / "synthetic.sqlite"
    exercise(path, [
        (first, 401), (dict(first, SerialNo="OTHER"), 403),
        (dict(first, image="excluded"), 400), (dict(first, io_time="20261232003000"), 400),
        (dict(first, user_id="x"*5000), 413), (last, 201), (first, 201),
        (first, 200), (dict(first, user_id="002"), 409)
    ])
    exercise(path, [(first, 200), (last, 200)])
print(platform.system(), platform.machine(), "PASS 11 loopback requests, 2 rows after restart")
