# Recce report format

Status: built into the app on 12-12-2026 (round 3). The PPT is the reference layout and the PDF
matches it page for page (both 16:9). Earlier versions are kept in `samples/v1/` and `samples/v2/`
only for comparison.

Samples (dummy data, real layout):

- `samples/RCE260042 Celekt Mobiles Hanumakonda.pptx`: 16:9, 8 slides (2 + one per measurement + all measurements + contact page)
- `samples/RCE260042 Celekt Mobiles Hanumakonda.pdf`: the same 8 pages as a PDF
- `samples/v1/`, `samples/v2/`: earlier versions, kept for comparison.
  - v1 review: pages looked forced (text placed on top of the theme pictures).
  - v2 review: the navy cover and closing pages were too dark, "what happens next" on the last page was not needed, and there were too many pages.
  - Round 2 (plain A4 PDF + separate PPT) was replaced on 12-12-2026: the owner asked for the PDF to be the PPT converted, with a bigger logo, brand lines and a watermark.

Decided on 12-12-2026: the PPT and the PDF are the same 16:9 pages. One work per page with a Before and an After box. Sizes are shown in inches only; feet, SFT, rates and amounts are not (13-12-2026).

## Brand frame (every page)

Both files are drawn from one page plan (`apps/api/src/services/recce/deck.ts`), so they cannot drift apart.

- The round SB logo, large and faint (10 %, picked by the owner from previews on 13-12-2026), in the middle of the page: 6.8 in on the 7.5 in page, its centre 3.95 in from the top. Size measured from the owner's reference slide (12-12-2026).
- The page title in blue at the top left, a grey line under it, and the small round logo (1.2 in) at the top right, centred on the brand lines, inside a blue outer ring and an orange inner ring that the lines run into (14-12-2026).
- Two brand lines (blue, then orange) straight across the page under the title, running into the small logo's round edge like a badge (13-12-2026), and two more (orange, then blue) above the footer, as on the company letterhead.
- Footer: client, store, area and date at the left; a faint "SAI BALAJI DIGITALS PVT LTD" watermark at the right; the page number.
- Boxes and table rows are see-through, so the big logo stays visible behind them.
- Font: Calibri (on the Linux server the PDF uses Carlito, which has the same widths).

In the PPT the frame sits on the slide layouts, so the CSM can edit a slide without moving it.

## Pages

| Page | Content |
|---|---|
| 1. Store details | Details table (recce number, date, client, store, area, address, location, store manager, client CSM, recce by, measurements). For a client with no CSM of its own (its CSM is "Sai Balaji Digitals"), the Admin picked in Settings stands in as the client CSM and gets the new-recce alert (13-12-2026). A blue "Open in Google Maps" button with a pin, and the latitude/longitude in the table are also a link to the map (13-12-2026). The outside photo on the right. |
| 2. Inside the store | Inside 1 and Inside 2 side by side. |
| 3 onward. One page per work | "Measurement NN of NN". Two boxes of the same size: **Before work** (the paster's marked photo) and **After work** (empty, for the installation photo). Under them, across the page, the media details in this order: Media, Height (Inch), Width (Inch), Qty, Remarks. No feet and no SFT. In the PPT the After box is a picture box: click its icon to add the photo. |
| All measurements | Table of every work (#, Media, Height (Inch), Width (Inch), Qty, Remarks; no SFT), 10 rows a page, totals on the last. Site notes under it, or on their own page when long. |
| Last. Contact us | "Thank you for choosing Sai Balaji Digitals Pvt Ltd" and the contact details the Admin sets in Settings (company, phone, email, website, address; empty ones are left out), plus the client's CSM (or the stand-in Admin). Under them, "Follow us" and round linked icons for Instagram, X, LinkedIn, YouTube and Facebook (links set in Settings, defaults from saibalajidigitals.com; an empty link hides its icon; clicking an icon opens the page in the PDF and the PPT). |

Photos are never cropped or rotated; they keep their own shape inside their box.

## Photo orientation

Every photo is shown whole, the way it was taken: a landscape photo stays landscape, a portrait photo stays portrait, centred in its box. The orientation is read from the photo after the phone's EXIF rotation is applied, at upload.

## File names

```
<Recce No> <Store> <Area>.pdf
<Recce No> <Store> <Area>.pptx
```

Example: `RCE260042 Celekt Mobiles Hanumakonda.pdf` (simpler since 13-12-2026; before it was
`RCE260042_OPPO_Celekt-Mobiles_Hanumakonda_12-12-2026.pdf`).

Rules:

- Recce No: `RCE` + 2-digit year + 4-digit running number (`RCE260042`). This follows the order number style (`ORD26` + 4 digits).
- Spaces stay; the characters `/ \ : * ? " < > |` are removed.
- Admin bulk export of several recces:
  - `Recce-Export_<N>-recces_<DD-MM-YYYY>.pdf` (all selected recces in one PDF, each one starting on a new page)
  - `Recce-Export_<N>-recces_<DD-MM-YYYY>.pptx` (the same as one PPT, each page keeping its own recce's footer; 13-12-2026)
  - `Recce-Export_<N>-recces_<DD-MM-YYYY>.xlsx`
- Monthly email: `Recces_<Mon>-<YYYY>.xlsx` and `Recces_<Mon>-<YYYY>_summary.pdf`.

## How it works in the app (rounds 2 and 3, 12-12-2026)

- **Who:** pasters make recces. Shortcut: the "Start a recce" card on My Work, and Recce in the
  phone's bottom tab bar (in place of Leave, which stays in the menu).
- **Steps:** Store (client, store, area, address optional, manager, location), Photos (outside,
  inside 1, inside 2, camera or gallery), Works (marked photo, media, placement, W, H, qty),
  Review (edit any part, then submit; locked after submit).
- **Marking tool:** full screen. Box, circle, line, arrow, pen and text, in yellow, red, white or
  blue. Move lets the paster drag a mark or pull its blue dot to resize it. The bottom band where
  the location tag goes is shaded, so marks are put above it.
- **Location and address:** the GPS starts as soon as the Store step opens and sharpens while the
  paster fills in the form: up to 25 seconds, stopping once it is within 15 m, showing the
  accuracy as it goes. "Take again" starts over. The address (and the area, if empty) then fills
  in from Google Maps on the server (`GOOGLE_MAPS_API_KEY`, Geocoding API only, within the free
  monthly allowance). The location itself comes from the phone's GPS through the browser and
  costs nothing. The paster can correct the address; typed text is never overwritten. Without the
  key the address is typed by hand.
- **New area:** an area not in the Locations list is allowed and shown as "New area". Linking the
  recce to an order sends the area to the Admin for approval in the Master Library first.
- **Files made on tap:** after submit, the paster, the Admin and the client's CSM tap Make PDF or
  Make PPT. The file is made on the server in a few seconds, then Download or Share (the phone's
  share sheet) without leaving the app. A made file is kept until midnight; after that the next
  tap makes it again from the photos.
- **60 days:** the photos are kept for 60 days after the recce is submitted (drafts: 60 days after
  the photo was taken), checked every midnight India time. Until then the PDF and PPT can be made
  at any time. After that the recce shows "Photos cleared"; its details stay and still go into
  Excel.
- **Hidden copy:** when the Admin sets the recce copy email in Settings, the PDF of every
  submitted recce is emailed there at submit.
- **Monthly email:** on the 1st of each month, the same hidden address gets the month before: the
  Excel of every recce submitted that month and a summary PDF in the same brand frame (totals per
  client, every recce, every work; no photos, so it fits in one email). The server remembers the
  month it sent, so a restart never sends it twice and a server that was down on the 1st catches up.

## Location tag on every photo

The tag is burned into the photo when it is uploaded, so it shows in the PDF, PPT, Excel and anywhere else the photo is used. It contains:

- store and area
- address (from the location taken in step 1)
- latitude, longitude and accuracy
- date, time, recce person, and which photo it is (Outside, Inside 1, Work 03 and so on)

The phone's rotation (EXIF) is applied before the tag is drawn, so photos never come out sideways.

## SFT

`SFT = Width (in) x Height (in) / 144 x Qty`, rounded to 2 decimals. This is the same rule as the order line items. It is kept in the Excel exports and the app, not in the PDF or PPT.

## Learned from the old Recce app (videos of 10-12-2026)

- After Submit, the paster's phone showed a spinner for more than 6 minutes while the PDF was made. In our app the server makes the file in a few seconds, only when someone taps for it.
- The old app had a fixed grid of 9 measurement slots. Ours allows any number of works.
- The old app's media list was its own short list. Ours uses the Media master library.
- The old admin export was Excel only, one row per measurement. Ours adds a merged, formatted PDF of all the selected recces.
- The old app logged recce persons in with 4-digit codes. Ours uses normal app logins.

## Decided

- Only pasters make recces.
- A recce stands alone and can be linked to an order later (Admin or CSM).
- The hidden copy email, the report contact details and the social links are set by the Admin in Settings (saving the details or links clears the files already made that day, so the next tap shows the change); nothing is emailed while the address is empty.
- The paster edits on the review screen; after submit the recce is locked.
- The PDF is drawn to match the PPT (not converted with LibreOffice): fast, nothing extra on the server.
- Photos are kept 60 days after submit; made files are not kept past midnight.
- Monthly email: Excel + summary PDF without photos (full photo PDFs would need hundreds of emails a month).

## Changes of 13-12-2026

- Tables: the Height, Width and Qty columns (and the counts in the monthly summary) are centred.
- Social icons on the Contact us page: company orange circles with white marks.
- Excel (bulk export and monthly email): one sheet, one row per measurement, in the order upload
  template's layout. The template's 13 columns come first (S.No, Date, Client Name, Location,
  Store Name, Order No, Media, Size (W) Inches, Size (H) Inches, Qty, Total SFT, Rate, Amount;
  Rate and Amount left empty), so those columns can be copied into the template. Then the Recce's
  own details: Placement / Remark, Recce No, Area, Address, Map link, Store manager, Manager phone,
  Recce by, Client CSM, Notes. ("Placement / Remark" is not the template's Remark column.)
- App: Placement / Remark is asked last in a measurement; sizes take at most 2 decimals (the
  server refuses more); "Recce" is written with a capital R everywhere on screen.
- Store location: "Use my location" (GPS, as before) or "Type the address" (Google Places
  Autocomplete (New) suggests addresses; picking one fills the address, an empty Area and the map
  point). Needs "Places API (New)" switched on for the same Google key.
- Marking a photo: a shape stays picked after it is drawn and can be dragged or resized by any of
  its four corner dots from any tool.
- After submit the paster checks the measurements and must share or download the PDF or PPT
  before leaving the page (for 12 hours after submit).
- Admin and CSM: PDF and PPT buttons on each row of the Recces list, and "One PPT" beside "One PDF".

## Changes of 14-12-2026

- Background redrawn from the owner's reference ("SBD - PPT Background", 4:3) on the 16:9 page:
  two 5 pt brand lines (#009CDC blue, #F7AE0A orange), blue over orange under the title and orange
  over blue above the footer; the small logo (1.1 in, no rings) sits just above the top lines,
  which stop either side of it; faint blue and orange triangles at the top left and bottom right.
- Each measurement has its own number, the Recce number and its place: RCE260042-01. It shows on
  the measurement page, in the All measurements tables (report and monthly summary) and in Excel
  ("Measurement No", after "Placement / Remark").
- Client names: the short name when the client has one, otherwise the whole name (never cut to the
  first word). The store details table shows the whole company name, up to 3 lines.
- One PDF / One PPT: every Recce's pages one after another and a single "Thank you" page at the end.
- Share PPT sends a signed download link (phones will not share a .pptx file); it works without
  signing in until the photos are cleared, 60 days after submit.
