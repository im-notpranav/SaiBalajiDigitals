"""Receives punches straight from a BioMax N-series machine (its "ServerIP / ServerPort" push).

The machine POSTs to /hdata.aspx with its details in headers (request_code, dev_id, cmd_id,
blk_no). A body is a 4-byte little-endian length, JSON text ending in a zero byte, then
optionally a second length and a photo. See README.md for how this was worked out.

With BIO_CRM_URL set, each saved punch is handed to the CRM, and again until the CRM has it.

With BIO_UPSTREAM set, every request is also passed to that server (SmartOffice) and the
machine gets that server's own answer, so SmartOffice keeps working as before. While SmartOffice
cannot be reached the machine is answered from here: no punch waits for it, and SmartOffice
misses what was sent in that time.

It never makes up a command for the machine and never stores photos or fingerprints.
"""
import datetime as dt
import http.client
import json
import os
import re
import sqlite3
import sys
import threading
import time
import urllib.parse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

IST = dt.timezone(dt.timedelta(minutes=330))
MAX_BODY = 1024 * 1024
MAX_MESSAGE = 8 * MAX_BODY
DOOR_OPENED = "553648128"  # io_mode of a door opened by hand: not a person's punch
BATCH = 500
RETRY = 10
REACH = 5  # seconds to reach SmartOffice before the machine is answered from here
SIGN_OF_LIFE = 60  # seconds between two reports to the CRM when nobody punches
HOP_BY_HOP = {"connection", "keep-alive", "proxy-connection", "te", "trailer",
              "transfer-encoding", "upgrade", "content-length"}


class BadMessage(ValueError):
    """The body is not what the machine is known to send."""


def read_json(body):
    if len(body) < 4:
        raise BadMessage("short body")
    size = int.from_bytes(body[:4], "little")
    if not 0 < size <= len(body) - 4:
        raise BadMessage("bad length")
    try:
        data = json.loads(body[4:4 + size].removesuffix(b"\0").decode("utf-8"))
    except (ValueError, RecursionError) as error:
        raise BadMessage("bad JSON") from error
    if not isinstance(data, dict):
        raise BadMessage("not an object")
    return data


def read_time(value):
    """The machine's own clock, YYYYMMDDhhmmss in India time, as UTC."""
    text = str(value)
    if not re.fullmatch("[0-9]{14}", text):
        raise ValueError("bad time")
    local = dt.datetime.strptime(text, "%Y%m%d%H%M%S")
    return local.replace(tzinfo=IST).astimezone(dt.timezone.utc).isoformat()


def text_or_none(value):
    return None if value is None else str(value)[:64]


def now():
    return dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds")


class Store:
    def __init__(self, path):
        self.lock = threading.Lock()
        self.db = sqlite3.connect(path, check_same_thread=False)
        self.db.executescript("""
            CREATE TABLE IF NOT EXISTS punches(
              id INTEGER PRIMARY KEY, device TEXT NOT NULL, user_id TEXT NOT NULL,
              punched_at TEXT NOT NULL, io_mode TEXT, verify_mode TEXT, work_code TEXT,
              library TEXT, received_at TEXT NOT NULL,
              UNIQUE(device, user_id, punched_at));
            CREATE TABLE IF NOT EXISTS devices(device TEXT PRIMARY KEY, last_seen TEXT NOT NULL);
        """)
        # A file from before punches went to the CRM: all of its punches still have to go.
        if "sent" not in [c[1] for c in self.db.execute("PRAGMA table_info(punches)")]:
            with self.db:
                self.db.execute("ALTER TABLE punches ADD COLUMN sent INTEGER NOT NULL DEFAULT 0")
        self.db.execute("CREATE INDEX IF NOT EXISTS unsent ON punches(id) WHERE sent=0")

    def unsent(self):
        """The machines, and the oldest punches the CRM does not have yet."""
        with self.lock:
            machines = self.db.execute("SELECT device,last_seen FROM devices").fetchall()
            punches = self.db.execute(
                "SELECT id,device,user_id,punched_at,received_at,io_mode,verify_mode FROM punches "
                "WHERE sent=0 ORDER BY id LIMIT ?", (BATCH,)).fetchall()
        return machines, punches

    def mark_sent(self, punches):
        with self.lock, self.db:
            self.db.executemany("UPDATE punches SET sent=1 WHERE id=?", [(p[0],) for p in punches])

    def close(self):
        self.db.close()

    def seen(self, device):
        with self.lock, self.db:
            self.db.execute("INSERT INTO devices VALUES(?,?) ON CONFLICT(device) "
                            "DO UPDATE SET last_seen=excluded.last_seen", (device, now()))

    def punch(self, device, event):
        """Saves one punch and returns the code to answer with. A repeat is saved once."""
        library = event.get("fk_bin_data_lib")
        if not library:
            return "ERROR_INVALID_LIB_NAME"
        try:
            punched_at = read_time(event.get("io_time"))
        except (ValueError, OverflowError):
            return "ERROR_INVALID_IO_TIME"
        user = str(event.get("user_id") or "").strip()
        # A face or finger it did not know, or the door button: nothing to record.
        if user in ("", "0") or str(event.get("io_mode")) == DOOR_OPENED:
            return "OK"
        with self.lock, self.db:
            self.db.execute(
                "INSERT INTO punches(device,user_id,punched_at,io_mode,verify_mode,work_code,"
                "library,received_at) VALUES(?,?,?,?,?,?,?,?) "
                "ON CONFLICT(device,user_id,punched_at) DO NOTHING",
                (device, user[:64], punched_at, text_or_none(event.get("io_mode")),
                 text_or_none(event.get("verify_mode")), text_or_none(event.get("work_code")),
                 text_or_none(library), now()))
        return "OK"


class Crm(threading.Thread):
    """Hands saved punches to the CRM. One is marked as sent only once the CRM has said it is
    saved, so a CRM that is down or being updated loses nothing."""

    def __init__(self, store, url, key):
        super().__init__(daemon=True)
        parts = urllib.parse.urlsplit(url)
        # The key goes in the clear, so only to this same computer.
        if parts.scheme != "http" or parts.hostname not in ("127.0.0.1", "localhost") or not key:
            raise ValueError("BIO_CRM_URL must be http://127.0.0.1:<port>/..., with BIO_CRM_KEY set")
        self.store, self.key, self.path = store, key, parts.path
        self.address = parts.hostname, parts.port or 80
        self.wake, self.stopped, self.problem = threading.Event(), False, None

    def deliver(self):
        """Sends one batch. True when more may be waiting."""
        machines, punches = self.store.unsent()
        body = json.dumps({
            "machines": [{"cloud_id": d, "last_seen": seen} for d, seen in machines],
            "punches": [{"cloud_id": d, "number": user, "at": at, "received_at": got,
                         "io_mode": io, "verify_mode": verify}
                        for _, d, user, at, got, io, verify in punches]})
        client = http.client.HTTPConnection(*self.address, timeout=20)
        try:
            client.request("POST", self.path, body, {"Content-Type": "application/json",
                                                     "x-bio-key": self.key})
            reply = client.getresponse()
            answer = reply.read(300)
        finally:
            client.close()
        if reply.status != 200:
            raise OSError(f"answer {reply.status} {answer!r}")
        self.store.mark_sent(punches)
        return len(punches) == BATCH

    def run(self):
        while not self.stopped:
            self.wake.clear()
            try:
                while self.deliver():
                    pass
                self.tell(None)
            except (OSError, http.client.HTTPException, sqlite3.Error) as error:
                self.tell(f"the CRM did not take the punches, trying again: {error}")
                time.sleep(RETRY)  # a new punch does not cut this short, or each would be a retry
                continue
            self.wake.wait(SIGN_OF_LIFE)

    def tell(self, problem):
        """Logs a problem once, not every ten seconds, and once more when it is over."""
        if bool(problem) != bool(self.problem):
            print(now(), problem or "the CRM takes punches again", file=sys.stderr, flush=True)
        self.problem = problem


class Blocks:
    """Long messages arrive in parts numbered 1, 2, 3 and so on; the last part is number 0."""

    def __init__(self):
        self.lock = threading.Lock()
        self.parts = {}

    def add(self, device, number, body):
        with self.lock:
            last, data = self.parts.pop(device, (None, b""))
            if number == 1:
                last, data = 0, b""
            if not body or last != number - 1 or len(data) + len(body) > MAX_MESSAGE:
                return False
            self.parts[device] = (number, data + body)
            return True

    def finish(self, device, body):
        with self.lock:
            return self.parts.pop(device, (0, b""))[1] + body


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    timeout = 30

    def log_message(self, *args):
        pass

    def log_error(self, text, *args):
        self.note(repr(text % args)[:200])

    def note(self, message):
        print(now(), message, file=sys.stderr, flush=True)

    def do_POST(self):
        length = self.headers.get("Content-Length", "0")
        if "Transfer-Encoding" in self.headers or not re.fullmatch("[0-9]{1,8}", length):
            return self.refuse(411, "no usable length")
        if int(length) > MAX_BODY:
            return self.refuse(413, "body too large")
        body = self.rfile.read(int(length))
        if len(body) != int(length):
            self.close_connection = True
            return
        device = self.headers.get("dev_id", "")
        problem = None
        if self.path.split("?")[0].lower() != "/hdata.aspx":
            problem = 404, f"unknown path {self.path[:80]!r}"
        elif device not in self.server.devices:
            problem = 403, f"unknown machine {device[:40]!r}"
        if problem and self.server.upstream:
            # Not ours to save, but SmartOffice may know it.
            self.note(f"passed on without saving: {problem[1]}")
            return self.relay(body)
        if problem:
            return self.refuse(*problem)

        try:
            code = self.take(device, body)
        except sqlite3.Error as error:
            self.note(f"could not save: {error}")
            code = None
        if self.server.upstream:
            # SmartOffice is still asked when saving here failed, so the punch is kept somewhere.
            if self.relay(body, ours=True):
                return
        if code is None:
            # No "OK", so the machine can keep the punch and send it again.
            return self.send(503, [], b"")
        self.answer(code)

    def take(self, device, body):
        code = self.headers.get("request_code", "")
        self.server.store.seen(device)
        try:
            number = int(self.headers.get("blk_no") or 0)
        except ValueError:
            number = -1
        if number < 0:
            return "ERROR_INVLAID_BLOCK_NO"  # the vendor's own spelling
        if number > 0:
            return "OK" if self.server.blocks.add(device, number, body) else "ERROR_ADD_BLOCK_DATA"
        body = self.server.blocks.finish(device, body)
        if code == "realtime_glog":
            try:
                result = self.server.store.punch(device, read_json(body))
            except BadMessage as error:
                self.note(f"unreadable punch ({error}, {len(body)} bytes)")
                return None
            if result != "OK":
                self.note(f"punch refused: {result}")
            elif self.server.crm:
                self.server.crm.wake.set()
            return result
        if code == "receive_cmd":
            return "ERROR_NO_CMD"
        if code in ("realtime_enroll_data", "realtime_slog", "send_cmd_result"):
            return "OK"  # fingerprints, machine settings and command results are not kept
        return "ERROR_INVLAID_REQUEST_CODE"

    def answer(self, code):
        command = self.headers.get("cmd_id", "") if code != "ERROR_NO_CMD" else ""
        if not re.fullmatch("[A-Za-z0-9_-]{0,64}", command):
            command = ""
        self.send(200, [("response_code", code), ("cmd_id", command), ("cmd_code", ""),
                        ("Content-Type", "application/octet-stream")], b"")

    def relay(self, body, ours=False):
        """False when SmartOffice cannot be reached and the machine is ours to answer."""
        headers = {k: v for k, v in self.headers.items() if k.lower() not in HOP_BY_HOP}
        client = http.client.HTTPConnection(*self.server.upstream, timeout=REACH)
        try:
            client.connect()
            client.sock.settimeout(20)
            client.request("POST", self.path, body, headers)
            reply = client.getresponse()
            data = reply.read()
            kept = [(k, v) for k, v in reply.getheaders() if k.lower() not in HOP_BY_HOP]
        except (OSError, http.client.HTTPException) as error:
            self.note(f"SmartOffice did not answer: {error}")
            if ours:
                return False
            self.send(502, [], b"")
            return True
        finally:
            client.close()
        self.send(reply.status, kept, data)
        return True

    def refuse(self, status, reason):
        self.note(f"refused {status}: {reason}")
        self.close_connection = True
        self.send(status, [("Connection", "close")], b"")

    def send(self, status, headers, body):
        self.send_response_only(status)
        for name, value in headers:
            self.send_header(name, value)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


class Server(ThreadingHTTPServer):
    daemon_threads = True

    def __init__(self, address, store, devices, upstream=None, crm=None):
        if not devices or not all(re.fullmatch("[A-Za-z0-9]{1,18}", d) for d in devices):
            raise ValueError("BIO_DEVICES must hold the Cloud ID of each machine")
        self.store, self.devices, self.upstream = store, frozenset(devices), upstream
        self.crm = crm
        self.blocks = Blocks()
        super().__init__(address, Handler)


def main():
    os.umask(0o077)
    upstream = None
    if os.environ.get("BIO_UPSTREAM"):
        host, _, port = os.environ["BIO_UPSTREAM"].rpartition(":")
        if not host or not port.isdecimal():
            raise SystemExit("BIO_UPSTREAM must be host:port")
        upstream = (host, int(port))
    devices = [d.strip() for d in os.environ["BIO_DEVICES"].split(",") if d.strip()]
    address = (os.environ.get("BIO_BIND", "127.0.0.1"), int(os.environ.get("BIO_PORT", "8082")))
    store = Store(os.environ["BIO_DB"])
    try:
        crm = None
        if os.environ.get("BIO_CRM_URL"):
            crm = Crm(store, os.environ["BIO_CRM_URL"], os.environ.get("BIO_CRM_KEY", ""))
        with Server(address, store, devices, upstream, crm) as server:
            print("Listening on", *server.server_address,
                  "and handing punches to the CRM" if crm else "",
                  "and passing on to SmartOffice" if upstream else "", flush=True)
            if crm:
                crm.start()
            server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        store.close()


if __name__ == "__main__":
    main()
