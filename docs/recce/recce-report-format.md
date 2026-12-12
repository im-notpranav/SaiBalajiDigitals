# Recce report format (for approval)

Status: built into the app on 12-12-2026 (round 2). The PDF and PPT are now the plain format in
"PDF (A4 portrait)" and "PPT (16:9)" below. The version 3 samples are kept only for comparison.

Samples (dummy data, real layout):

- `samples/RCE260042_OPPO_Celekt-Mobiles_Hanumakonda_12-12-2026.pdf`: A4 portrait, 7 pages (2 + one per work + 1)
- `samples/RCE260042_OPPO_Celekt-Mobiles_Hanumakonda_12-12-2026.pptx`: 16:9, 9 slides (4 + one per work + 1)
- `samples/v1/`, `samples/v2/`: earlier versions, kept for comparison.
  - v1 review: pages looked forced (text placed on top of the theme pictures).
  - v2 review: the navy cover and closing pages were too dark, "what happens next" on the last page was not needed, and there were too many pages.

Decided on 12-12-2026: PDF is A4 portrait, PPT is 16:9. One work per page or slide. Sizes and SFT are shown, rates and amounts are not.

## Brand system

The theme slides are not used as backgrounds. Every page is drawn from these elements:

- Every page is white or light. Navy `#1E2357` is used for text and small highlights only (total SFT tile, table header, name badges). Blue `#0A8BD6` supports. Orange `#F5A01A` is the accent (work numbers, client CSM).
- The logo's two arcs (blue outside, orange inside) are the visual motif. They are drawn around the store front photo on the cover and around the logo on the last page.
- Every page has the logo top-left, the recce number top-right, the footer with client, store, area and date, the page number, and the faint SB logo bleeding off the bottom-right corner.
- Photos sit in rounded frames. Icons sit in round discs. Contact people get round initials badges.
- No accent stripes, title underlines or full-width bars.
- Font: Calibri (on the Linux server: Carlito, which has the same widths).

## Photo orientation

Every photo is shown whole, the way it was taken: a landscape photo stays landscape, a portrait photo stays portrait. Nothing is cropped or rotated to fit a fixed slot. The layout follows the photo:

- Cover, landscape store photo: the photo runs across the page under the store name (PDF), or fills the right panel (PPT).
- Cover, portrait store photo: the store name is on the left and the photo stands on the right.
- Inside 1 and Inside 2: placed side by side at the same height, each in its own shape. If both are wide and would get too small, they go one above the other (PDF).
- Work page, landscape photo: the photo is wider, the size sketch gets more room, and qty and SFT stack on the right.
- Work page, portrait photo: the photo is taller; qty and SFT sit next to the sketch.

The orientation is read from the photo after the phone's EXIF rotation is applied, at upload.

## File names

```
<Recce No>_<Client short name>_<Store>_<Area>_<DD-MM-YYYY>.pdf
<Recce No>_<Client short name>_<Store>_<Area>_<DD-MM-YYYY>.pptx
```

Example: `RCE260042_OPPO_Celekt-Mobiles_Hanumakonda_12-12-2026.pdf`

Rules:

- Recce No: `RCE` + 2-digit year + 4-digit running number (`RCE260042`). This follows the order number style (`ORD26` + 4 digits).
- Client short name comes from the client master (`Client.short_name`). If it is empty, use the first word of the client name in capitals.
- Spaces become `-`. The characters `/ \ : * ? " < > |` are removed.
- Date is the recce date, not the download date.
- Admin bulk export of several recces:
  - `Recce-Export_<N>-recces_<DD-MM-YYYY>.pdf` (all selected recces in one PDF, each one starting on a new page)
  - `Recce-Export_<N>-recces_<DD-MM-YYYY>.xlsx`

## PDF (A4 portrait)

Plain pages, so everybody can read them (owner, 12-12-2026, round 2). No charts, QR codes or art.
Every page has the logo and "RECCE REPORT" with the recce number at the top, "Page n of N" at the
bottom, and the badge logo large, faint (5 %) and centred behind the content.

| Page | Content |
|---|---|
| 1. Details | "Store Recce Report", store and area. A details table: recce number, date, client, store, area, address, location (with an "Open in Google Maps" link), store manager, client CSM, recce person, works. Then the outside photo. |
| 2. Inside the store | Inside 1 and Inside 2: side by side when both are portrait, one above the other otherwise. |
| 3 onward. One page per work | "Work NN of NN", the marked photo, and a small table: media, size (inches and feet), qty, SFT (highlighted), placement. |
| Last. All works | Table of every work (#, media, placement, W x H, qty, SFT) with a totals row, continuing on the next page when long. Site notes. Sign lines for the recce person, client CSM and store manager. |

Photos are never cropped; they keep their own shape.

## PPT (16:9)

The same plain content as the PDF, slide by slide: details + outside photo, inside photos, one
slide per work (photo + facts table), and the all-works table (10 rows per slide, then a totals
row and the notes). The badge logo sits large, faint and centred on the slide layout. Tables
are native PowerPoint tables, so they can be edited.

## How it works in the app (round 2, 12-12-2026)

- **Who:** pasters make recces. Shortcut: the "Start a recce" card on My Work, and Recce in the
  phone's bottom tab bar (in place of Leave, which stays in the menu).
- **Steps:** Store (client, store, area, address optional, manager, location), Photos (outside,
  inside 1, inside 2, camera or gallery), Works (marked photo, media, placement, W, H, qty),
  Review (edit any part, then submit; locked after submit).
- **Marking tool:** full screen. Box, circle, line, arrow, pen and text, in yellow, red, white or
  blue. Move lets the paster drag a mark or pull its blue dot to resize it. The bottom band where
  the location tag goes is shaded, so marks are put above it.
- **Location and address:** Take location watches the GPS for up to 25 seconds, keeps the
  best reading and stops once it is within 15 m, showing the accuracy as it sharpens. The
  address (and the area, if empty) then fills in from Google Maps on the server
  (`GOOGLE_MAPS_API_KEY`, Geocoding API only). The paster can correct it; typed text is never
  overwritten. Without the key the address is typed by hand.
- **New area:** an area not in the Locations list is allowed and shown as "New area". Linking the
  recce to an order sends the area to the Admin for approval in the Master Library first.
- **Files made on tap:** after submit, the paster, the Admin and the client's CSM tap Make PDF or
  Make PPT. The file is made on the server in a few seconds, then Download or Share (the phone's
  share sheet) without leaving the app.
- **Midnight clean-up:** at midnight (India time) every recce photo and file of the day is deleted
  from the server, drafts' photos too. The recce details stay, so older recces show
  "Photos cleared" and can still go into Excel. The merged PDF takes only same-day recces, up to 30.
- **Hidden copy:** when the Admin sets the recce copy email in Settings, the PDF of every
  submitted recce is emailed there at submit. That email is the lasting copy.

## Location tag on every photo

The tag is burned into the photo when it is uploaded, so it shows in the PDF, PPT, Excel and anywhere else the photo is used. It contains:

- store and area
- address (from the location taken in step 1)
- latitude, longitude and accuracy
- date, time, recce person, and which photo it is (Outside, Inside 1, Work 03 and so on)

The phone's rotation (EXIF) is applied before the tag is drawn, so photos never come out sideways.

## SFT

`SFT = Width (in) x Height (in) / 144 x Qty`, rounded to 2 decimals. This is the same rule as the order line items.

## Learned from the old Recce app (videos of 10-12-2026)

- After Submit, the paster's phone showed a spinner for more than 6 minutes while the PDF was made. In our app the server makes the file in a few seconds, only when someone taps for it.
- The old app had a fixed grid of 9 measurement slots. Ours allows any number of works.
- The old app's media list was its own short list. Ours uses the Media master library.
- The old admin export was Excel only, one row per measurement. Ours adds a merged, formatted PDF of all the selected recces.
- The old app logged recce persons in with 4-digit codes. Ours uses normal app logins.

## Decided

- Only pasters make recces.
- A recce stands alone and can be linked to an order later (Admin or CSM).
- The hidden copy email is set by the Admin in Settings; nothing is sent while it is empty.
- The paster edits on the review screen; after submit the recce is locked.
