# Punches straight from the BioMax machines

`fkweb.py` runs on the same server as the CRM. It receives punches from the BioMax N-series
machines, keeps each one in its own SQLite file, and hands it to the CRM until the CRM says it is
saved. SmartOffice is not needed (owner, 2026-12-31). It needs Python 3.11 or newer and nothing else.

    machine --(port 8082, plain HTTP)--> fkweb.py --(this server only)--> CRM --> Attendance > Machine punches

**Status (2026-12-31):** real punches from two office machines were saved, in the format below
(library `FKDataHS102`). Handing punches to the CRM is tested with made-up punches only. Still to
check: whether a machine resends a punch after our server was down.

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

`io_mode` and `verify_mode` are saved as sent, and not used: what this machine puts there for in
and out is not known. The CRM takes the first punch of the day and the last.

## Settings

In `/etc/sbd-biomax.env` (root only, mode 600):

| Variable | Meaning |
|---|---|
| `BIO_DEVICES` | Cloud IDs allowed to send, separated by commas |
| `BIO_BIND`, `BIO_PORT` | Where to listen; `127.0.0.1` and `8082` if left out |
| `BIO_CRM_URL` | `http://127.0.0.1:3001/api/bio/punches`; only this same computer is accepted |
| `BIO_CRM_KEY` | A long random string, the same as `BIO_KEY` in the CRM's `/etc/sbd/api.env` |
| `BIO_UPSTREAM` | `host:port` of SmartOffice, to pass everything on to it as well. While it cannot be reached the machine is answered from here, and it misses those punches. Leave out for none |

`BIO_DB`, the path of the SQLite file, is set in `sbd-biomax.service`.

Keep the Cloud IDs, the offices' addresses and the key out of this repository.

## Setting it up

1. Deploy the CRM with `BIO_KEY` in `/etc/sbd/api.env`.
2. Put `fkweb.py` in `/opt/sbd-biomax/`, `sbd-biomax.service` in `/etc/systemd/system/`, and the
   settings in place with `BIO_BIND=0.0.0.0`. Restart `sbd-biomax`. Punches saved before
   `BIO_CRM_URL` was set go to the CRM too.
3. Open the port in both the Oracle security list and the server's firewall, for each office's
   public address only, and save the firewall so that a restart keeps it. The Cloud ID is the
   machine's only proof of who it is and the traffic is not encrypted, so never open the port to
   everyone. An office whose internet address changes is cut off until the new one is let in.

## Adding a machine

1. Add its Cloud ID to `BIO_DEVICES` and its office's public address to both firewalls. Restart
   `sbd-biomax`.
2. Write down the machine's current ServerIP and ServerPort. Change them to our server's address
   and port, and restart the machine: it keeps the old address until then.
3. Punch once. It shows in the CRM under Attendance > Machine punches. If not, look at
   `journalctl -u sbd-biomax`: `unknown machine` means the Cloud ID there is not in `BIO_DEVICES`.
4. In Match employees, give the machine a name and a branch.

## Whose number it is

A number means the same person on every machine. In Match employees, upload the office's list (Code,
Employee Name, Designation). People whose code and name both agree with a CRM account are linked
together with one button; the others are picked by hand. Someone without an account needs nothing
more: their punches show under the name in the list. For a new employee, enter the digits of their
SBD code on the machine, so the two agree from the first day.

## When something is down

- **The CRM:** punches wait here and go when it is back. The log says so once.
- **This receiver, or the internet:** the machine is not told `OK`. Whether it then sends the punch
  again is not known yet: stop `sbd-biomax`, punch, start it, and see.
- **A machine:** the CRM shows "Not heard from since", and warns when its clock looks wrong.
- With `BIO_UPSTREAM` set, never send a made-up punch: it would reach SmartOffice.
