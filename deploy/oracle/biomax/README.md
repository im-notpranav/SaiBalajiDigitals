# Punches straight from the BioMax machine

`fkweb.py` receives punches from a BioMax N-series machine and saves them in its own SQLite file.
It needs Python 3.11 or newer and nothing else. It does not touch the CRM database or payroll.

**Status (2026-12-31): one real punch from an office machine was saved here and shown in
SmartOffice**, in the format below (library `FKDataHS102`). Still to check: whether the machine
resends a punch after an outage. The tests use made-up punches.

    python3 -B -m unittest test_fkweb

`receiver.py` and `test_receiver.py` are an earlier test with a format of our own (`/punch`).
A machine cannot talk to them.

## What the machine sends

Read from BioMax's own Linux server package (DMPS, `DMPS.Api.dll`, class `HDataMiddleware`),
without running it, then confirmed with a real punch.

- `POST /hdata.aspx` over plain HTTP. The details are in headers: `request_code`, `dev_id`
  (the Cloud ID), `cmd_id`, `blk_no`.
- Body: 4-byte little-endian length, JSON text ending in a zero byte, then optionally a second
  length and a photo.
- Long messages come in parts, `blk_no` 1, 2, 3 and so on. The last part is `blk_no` 0.
- The answer is in headers too: `response_code`, `cmd_id`, `cmd_code`.

| `request_code` | Meaning | Our answer |
|---|---|---|
| `realtime_glog` | A punch: `user_id`, `io_time` (YYYYMMDDhhmmss, machine's clock), `io_mode`, `verify_mode` | `OK` once saved |
| `receive_cmd` | "Any command for me?" | `ERROR_NO_CMD`, always |
| `realtime_enroll_data`, `realtime_slog`, `send_cmd_result` | Fingerprints, settings, command results | `OK`, nothing kept |

`io_mode` and `verify_mode` are saved as sent. Do not use them for in or out until real punches
show what this machine puts there.

## Settings

| Variable | Meaning |
|---|---|
| `BIO_DB` | Path of the SQLite file |
| `BIO_DEVICES` | Cloud IDs allowed to send, separated by commas |
| `BIO_BIND`, `BIO_PORT` | Where to listen; `127.0.0.1` and `8082` if left out |
| `BIO_UPSTREAM` | `host:port` of SmartOffice, to pass everything on to it |

Keep the Cloud ID and the SmartOffice address out of this repository.

## Keeping SmartOffice working

The machine's Network screen has one ServerIP and one ServerPort, so it cannot send to two places.
With `BIO_UPSTREAM` set, the machine sends to us, we pass the same bytes to SmartOffice, and the
machine gets SmartOffice's own answer, commands included.

- If saving here fails, SmartOffice still gets the punch. The same goes for anything the machine
  sends that we do not know; it is noted in `journalctl -u sbd-biomax`.
- If SmartOffice does not answer, the machine is not told `OK`. Whether this firmware then sends
  the punch again is not known.
- If our server is down, SmartOffice gets nothing until it is back or the old address is put back.
- SmartOffice will see our server's address instead of the office's. If it only accepts the office
  address, the relay will not work.

## Trying it with the real machine

This changes a setting on the live machine, so do it outside punching hours with the owner's OK.

1. Write down the machine's current ServerIP and ServerPort.
2. On the server, put `fkweb.py` in `/opt/sbd-biomax/`, `sbd-biomax.service` in
   `/etc/systemd/system/`, and the settings in `/etc/sbd-biomax.env` (root only, mode 600), with
   `BIO_UPSTREAM` set to those two values and `BIO_BIND=0.0.0.0`. Start `sbd-biomax`. Never send
   it a made-up punch: it would reach SmartOffice.
3. Open the port in both the Oracle security list and the server's firewall, for the office's
   public address only. The Cloud ID is the machine's only proof of who it is and the traffic is
   not encrypted, so never open the port to everyone.
4. Change ServerIP and ServerPort on the machine to our server, and restart the machine: it kept
   the old address until then. If the log says `unknown machine`, add that Cloud ID to `BIO_DEVICES`.
5. Punch once. Check that it shows in both SmartOffice and `punches`, with the right time.
6. Stop `sbd-biomax`, punch, start it again, and see whether that punch arrives.
7. Put the old ServerIP and ServerPort back, and check one more punch in SmartOffice.

## Not done yet

- Backups, and an alert when a machine goes quiet (`devices.last_seen`).
- Matching the machine's user numbers to employees, and feeding payroll.
