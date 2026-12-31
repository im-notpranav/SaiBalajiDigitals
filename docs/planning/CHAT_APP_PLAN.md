# SBD Chat: Android app linked to the staff chat

Plan written 2026-12-29. Nothing here is built yet.

## The rule everything follows

There is one chat. The app is a second screen on the staff chat that already exists, not a new
chat system. It uses the same API (`/api/chat`), the same tables (`ChatRoom`, `ChatMember`,
`ChatMessage`) and the same logins. A message sent in the app appears on the website, and the
other way round.

| Already on the website | In the app |
|---|---|
| Personal chats and groups | The same ones, there on first sign-in |
| Admin approval of groups, roles that join by themselves | Same rules, checked by the server |
| Unread counts, ticks, "Read by" | Shared: reading in one place clears the other |
| Replies, tags, reactions, edit, delete, forward, pin, mute, search | Same endpoints |
| Voice messages | Same recordings (`ChatVoice`) |
| Text deleted 15 days after sending | Same; the app also removes it from the phone |
| Clients have no chat | Same |

## Owner's decisions, 2026-12-29

1. Photos and videos open in the Android app only. The website shows "Photo: open in SBD Chat".
2. Photos and videos stay on each phone after 15 days. Text is still deleted after 15 days.
3. Any member of an approved group may start a group call. Muted groups do not ring.

Decision 1 replaces the 2026-12-27 rule of no photos in chat, for the app only.

### What decision 1 means in practice

People on a computer or an iPhone never see chat photos. Before sending, the app names who will
not get the file: "Ravi does not have SBD Chat and will not see this photo."

## Photos and videos

The server never holds a file it can open, and holds the locked copy for 7 days at most.

1. The sender's phone shrinks the file (photo to about 2,000 px, video to 720p, 50 MB at most).
2. It locks the file with a new random key (AES-256-GCM), then locks that key once for each
   recipient's phone, using that phone's public key.
3. It asks the API for an upload address and sends the locked file straight to Cloudflare R2,
   so the file does not pass through the API server.
4. It sends the message. `ChatMessage.body` holds "📷 Photo" or "🎬 Video", as voice messages do
   now, so the chat list and alerts work on the website without changes.
5. Each recipient's phone downloads, unlocks and saves the file, then tells the API.
6. When every recipient's phone has it, or after 7 days, the locked copy is deleted.

Details to keep:

- Recipients are the members who have a registered phone at the time of sending. People without
  the app do not hold up the deletion.
- A phone that stays off for more than 7 days misses the file. The sender sees who did not get
  it and can send it again.
- Someone who changes phones gets their chats back, but not old photos.
- "Delete for everyone" removes the locked copy at once and tells each phone to remove its file.
  A copy someone saved to their gallery stays.
- Forwarding sends the file again from the forwarder's phone.
- An R2 lifecycle rule on `chat-relay/` deletes leftovers, in case the hourly clean-up fails.
- The server hands out the phones' public keys, so this protects against someone reading stored
  files, not against someone who controls the server and swaps keys.

## Calls

LiveKit (open source) runs on the Oracle server. The API stays in charge of who may join.

- A call belongs to a `ChatRoom`. The API gives a short-lived LiveKit pass only to someone who is
  in that chat now, using the same check as reading its messages.
- The chat shows a grey line for everyone, website included: "Asha started a voice call", then
  its length.
- Phones ring through Firebase. Answering or declining on one screen stops the others.
- Removing a member from the group during a call also removes them from the call.
- Nothing is recorded.
- The website shows "Call in progress". Joining from the website can follow later.
- Voice first. Video only after a load test, because the server also runs BMS and its database.
  Estimate for 10 people: voice about 4 Mbps up, video about 45 Mbps.

## Changes to the existing project

### Database (one migration per phase, additive only)

| Table | Holds |
|---|---|
| `ChatDevice` | One phone per person: user, token hash, public key, Firebase address, last seen |
| `ChatMedia` | Message, kind, size, width, height, seconds, R2 key, expiry, time of deletion |
| `ChatMediaCopy` | Media, device, locked key, time received |
| `ChatCall` | Chat, who started it, voice or video, start, end |

### API

- `middlewares/auth.middleware.ts`: today it reads only the cookie, which lasts 7 days by default
  (`JWT_EXPIRES_IN`). A phone signed out each week would miss calls. The app gets its own
  long-lived token, stored hashed as `TrackSession` does, valid only for chat routes. It stops
  when the login is switched off, the password changes, or an Admin removes the phone.
- `OPS_HEAD_WRITES` in the same file: allow the new `/api/chat/devices` and `/api/chat/calls`
  routes, or the Operations Head cannot use the app.
- `services/live.service.ts`: the live line now sends only "bell". Add "chat" and "call" events.
  The website then uses them too, in place of asking every 3 seconds, with a slower check kept
  as a fallback.
- `services/chat.ts`: `alertMembers` also sends to `ChatDevice` through Firebase. The Firebase
  message carries only ids; the phone fetches the words from the API, so Google does not see them.
- No double alerts: people with SBD Chat get no chat alerts from SBD One, BMS or Field Force on an
  Android phone. Their computer still gets them.
- `controllers/chat.controller.ts`: media in `deliver`, `removeMessage`, `forward` and
  `messageOut`; `edit` refuses media messages; `search` skips them, as it does voice messages.
- `deleteOldChat`: also clears expired media. The R2 file is deleted before its row, so a failed
  delete is tried again.
- `utils/object-store.ts`: add signed upload and download addresses.

### Website

- A photo, video or call line in `Conversation.tsx`, with "Open in SBD Chat".
- A "Get SBD Chat" link in the chat page.

### Android

- A new project in `android-chat/`, written in Kotlin. The present apps only open the website, so
  this is separate from their flavours. Package `com.saibalajidigitals.chat`, same signing key.
- Text is kept in a local database for 15 days, so chats open without a signal.
- Tapping an order number opens the order in BMS.

### Server

- LiveKit as its own service with a memory and CPU limit, so a call cannot starve BMS.
- `call.saibalajidigitals.com`, plus LiveKit's ports in both the Oracle console and `iptables`.
  Only 80 and 443 are open now.

## Phases

Each one can go live by itself, and the website chat keeps working throughout.

| Phase | Result | Done when |
|---|---|---|
| 1. Linked text app | Sign-in, all chats, text, voice messages, alerts, live updates | A message, edit, reaction, read tick and delete made on either side shows on the other within 2 seconds |
| 2. Photos and videos | Locked relay, saving to the phone, website line | R2 is empty after the last phone receives; a 7-day-old copy is gone; the file in R2 cannot be opened |
| 3. Voice calls | Personal and group calls that ring | 10 people talk for 30 minutes while BMS stays responsive; a removed member is cut off |
| 4. Video calls | Same calls with cameras | A load test sets the limit on people per call |

Existing chat tests (`apps/api/tests/api/dec27-chat*.test.ts`, `dec28-chat-photo.test.ts`) must
pass unchanged in every phase. That is the check that the website chat was not broken.

## Needed from the owner

- Before phase 1: a Firebase project (free) for phone alerts.
- Before phase 3: the `call` DNS record in GoDaddy and the ports in the Oracle console.
- Real phones for testing, including the brands staff use: some close apps in the background,
  which stops calls from ringing.

## Not included

iPhone app, photos on the website, call recording, and text kept only on phones.
