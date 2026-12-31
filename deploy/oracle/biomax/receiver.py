"""Loopback-only PoC for decoded FKRealTimeLog events. No native device commands."""
import datetime as dt
import hmac
import json
import os
import re
import sqlite3
from http.server import BaseHTTPRequestHandler, HTTPServer


def identifier(value):
    if type(value) not in (str, int) or not re.fullmatch(r"[A-Za-z0-9_-]{1,48}", str(value)):
        raise ValueError
    return str(value)


def unique_fields(pairs):
    if len(pairs) != len(dict(pairs)):
        raise ValueError
    return dict(pairs)


def ingest(db, device, payload):
    event = json.loads(payload.decode("utf8"), object_pairs_hook=unique_fields)
    if not isinstance(event, dict) or set(event) - {
        "SerialNo", "log_id", "user_id", "io_time", "io_mode", "verify_mode",
        "device_port", "fk_device_id", "emergency", "is_support_string_id"
    }:
        raise ValueError
    if identifier(event["SerialNo"]) != device:
        return 403
    stamp = event["io_time"]
    if not isinstance(stamp, str) or not re.fullmatch("[0-9]{14}", stamp):
        raise ValueError
    local = dt.datetime.strptime(stamp, "%Y%m%d%H%M%S")
    utc = local.replace(tzinfo=dt.timezone(dt.timedelta(minutes=330))).astimezone(dt.timezone.utc)
    row = (device, identifier(event["log_id"]), identifier(event["user_id"]),
           utc.isoformat(), identifier(event["io_mode"]) if "io_mode" in event else None)
    with db:
        if db.execute("INSERT INTO punches VALUES(?,?,?,?,?) ON CONFLICT DO NOTHING", row).rowcount:
            return 201
        old = db.execute("SELECT * FROM punches WHERE device=? AND log_id=?", row[:2]).fetchone()
        return 200 if old == row else 409


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_POST(self):
        if self.path != "/punch":
            return self.reply(404)
        if not hmac.compare_digest(self.headers.get("Authorization", "").encode(),
                                   self.server.auth):
            return self.reply(401)
        if self.headers.get_content_type() != "application/json":
            return self.reply(415)
        lengths = self.headers.get_all("Content-Length", [])
        if ("Transfer-Encoding" in self.headers or len(lengths) != 1
                or not re.fullmatch("[0-9]{1,4}", lengths[0]) or int(lengths[0]) > 4096):
            return self.reply(413)
        try:
            data = self.rfile.read(int(lengths[0]))
            if len(data) != int(lengths[0]):
                raise ValueError
            status = ingest(self.server.db, self.server.device, data)
        except (KeyError, ValueError, RecursionError, OverflowError):
            status = 400
        except sqlite3.Error:
            status = 503
        self.reply(status)

    def reply(self, status):
        self.send_response(status)
        self.send_header("Content-Length", "0")
        self.end_headers()


class Receiver(HTTPServer):
    def __init__(self, db, device, token, port=0):
        if not re.fullmatch("[a-f0-9]{64}", token):
            raise ValueError("Use a random 32-byte hex token")
        self.auth = ("Bearer " + token).encode()
        self.device = identifier(device)
        self.db = db
        db.execute("""CREATE TABLE IF NOT EXISTS punches(
            device TEXT, log_id TEXT, employee_code TEXT, utc TEXT, mode TEXT,
            PRIMARY KEY(device,log_id))""")
        super().__init__(("127.0.0.1", port), Handler)

    def get_request(self):
        sock, addr = super().get_request()
        sock.settimeout(3)
        return sock, addr


if __name__ == "__main__":
    os.umask(0o077)
    connection = sqlite3.connect(os.environ["POC_DB"])
    try:
        with Receiver(connection, os.environ["POC_DEVICE"], os.environ["POC_TOKEN"]) as server:
            print("Local callback port", server.server_port, flush=True)
            server.serve_forever()
    finally:
        connection.close()
