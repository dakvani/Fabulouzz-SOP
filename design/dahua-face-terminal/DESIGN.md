# Dahua Face Terminal — design system

Consolidated from the four captures supplied in `Designmd-Dahua/` (the device web UI
at 10.41.1.16: Home page, Log-in window, Menu 1, Menu 2-4). One token set drives:

- **the terminal's own screens** (standby, verify result, admin log-in, menu, records, settings) — CSS scope `.dht`
- **SOP's Time & Attendance console** (Attendance → Today / Daily / Monthly / Import) — CSS scope `.dh`

Live reference: open `/dahua-ds.html` on the SOP server (signed in).
Implementation: `webroot/dahua-ds.css`. Tokens: `tokens.json`, `variables.css` in this folder.

## Principles (from the captures)

1. **Dark, low-luminance canvas.** Pure black `#000000` canvas, raised surfaces `#272727`. Light
   surfaces (`#f0f2f5`, `#ffffff`) only for the browser-admin variant.
2. **One accent per screen.** Accents are ranked and never compete:
   cyan `#2ab5fc` = primary action / focus · blue `#1890ff` = links, selected nav ·
   green `#52c41a` = verified · red `#f5222d` = denied / error · orange `#fcac15` = warning (and the home-page CTA).
   A screen that shows a green result shows no cyan button.
3. **Flat.** Hairlines (`#808e9d` at ~28 %) and fills, no shadows. The 18/50 overlay shadow is for
   transient dialogs only.
4. **Near-square geometry.** Cards 4 px (home), menu tiles 3 px, controls 8 px. The 25 px pill is
   reserved for the single log-in CTA.
5. **2 px spacing module**: 2, 4, 6, 8, 10, 12, 14, 16, 20, 28, 48.
6. **System sans** (`-apple-system, Segoe UI, Roboto`). Light weights for large numerals (clock 56/200),
   400 for body, 700 only for section titles and the recognised name.

## Type scale

| Role | Size / weight | Use |
|---|---|---|
| Clock | 56 / 200 | standby time, tabular figures |
| Heading | 34 / 400 | log-in title, console clock |
| Title | 28 / 400 | KPI numbers, result headline |
| Section | 20 / 700 | screen header, recognised name |
| Body | 15–16 / 400 | prompts ("Please look at the camera") |
| Label | 14 / 400, ash `#a6adb4` | field labels, metadata |
| Caption | 12 / 400, ash | status bar, IP, version |

## Screens

| Screen | Anatomy | Accent |
|---|---|---|
| Standby / verify | status bar · clock + date · face frame (4 corner brackets + scan line) · one hint line · brand footer | cyan |
| Recognised | result card rising from the bottom, 4 px left rule, photo 72×88, "Verified", name, ID · time · method | green |
| Not recognised | same card, red rule, always offers a fallback (card / PIN) | red |
| Admin log-in | title 28, two fields on `#272727`, cyan pill CTA (weight 200), keypad 3×4 | cyan |
| Main menu | header with back chevron, 3-up grid of square tiles, soft-blue `#81b6fc` line icons, selected = 2 px inset ring | soft blue |
| Records | hairline list, name + "ID · method · Pass/Fail", time right-aligned | green/red words only |
| Settings | rows with toggles; only the active toggle is cyan | cyan |

## Attendance status language (shared by terminal and SOP)

| Status | Code | Colour |
|---|---|---|
| Present | P | green |
| Late | L | orange |
| No check-out | M | orange |
| Absent | A | red |
| Leave / holiday | LV / H | blue |
| Weekend | W | muted |
| Worked day off | OT | green |

Colour is never the only signal: tags carry the word, the monthly grid carries the letter code.

## Integration (how punches reach SOP)

| Terminal | Protocol | Set up in SOP |
|---|---|---|
| Dahua face terminals (ASI / DHI-ASA series) | SOP pulls records over HTTP API (`recordFinder.cgi`, digest auth) | Attendance → Devices → protocol "Dahua HTTP API", IP, port, admin user/password → Test → Download punches. Optional auto pull: setting `tna_auto_sync_min` |
| ZKTeco (ADMS / cloud server) | terminal pushes to `/iclock/cdata` | protocol "ZKTeco ADMS push", serial no.; on the terminal set Cloud Server = SOP address and port |
| Any other system / middleware | POST JSON to the device's private webhook `/hook/attendance/<token>` | protocol "Webhook" — URL shown on the device page |
| Offline / export | CSV / TSV upload | Attendance → Import punches |

Employees are matched by **Terminal user ID** (employee record) = the user ID enrolled on the terminal.
