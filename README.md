# SOP — a Fabulouzz Product

**by Fabulouzz Technologies.** This is the multi-company version of Fabulouzz ERP (Phase 1).
It has the same documents, letterhead, Arabic translation and numbering as Phase 1. Every company
gets its **own database**, and people sign in with their **own accounts and roles**.

The Phase 1 app in `..\erp` is untouched and still works as before.

## Running it

Double-click **`start.bat`**, then open <http://localhost:4100>.
The first time it runs it installs one component (`pg`, the PostgreSQL driver).

Needs **Node.js 22.5 or newer** (built-in SQLite).

### First run

On the computer running SOP, open <http://localhost:4100/setup>. Create the first administrator
there. The home company database **Fabulouzz Technologies** is created at the same time, with the
Fabulouzz logo already on its letterhead.

For safety, setup only opens from that computer itself. For a hosted install, use the
`SOP_ADMIN_EMAIL` and `SOP_ADMIN_PASSWORD` environment variables instead (see DEPLOY.md).

## Companies and databases

**Fabulouzz Platform → Companies & Databases → Create a new company database** creates a new,
separate database. It has every table, every setting and every feature. You can copy setup from
an existing company:

| Copied when ticked | Never copied |
|---|---|
| Numbering patterns, default terms, VAT rate, document colours, translation engine and key | Company name, address, phones, VAT/CR numbers |
| Items & services | Bank details and bank logo |
| Customers | Letterhead logo, default QR |
| Arabic glossary | Documents |

You can name an **owner** for the new company. If they have no account yet, one is made with a
temporary password, shown once. They are asked to change it the first time they sign in.

Where each company's data lives:

| Storage | Control database | Each company |
|---|---|---|
| SQLite (default) | `data\platform.db` | `data\companies\<short-name>.db` |
| PostgreSQL (`DATABASE_URL` set) | schema `sop_platform` | schema `sop_co_<short-name>` |

A company can be **suspended**, which locks its members out but deletes nothing, and reactivated
later. Companies are never deleted from the app.

## Users and roles

| Role | Documents & master data | Delete | Settings | Team | Backup & activity log |
|---|---|---|---|---|---|
| Owner | create / edit | ✓ | ✓ | ✓ (can appoint owners) | ✓ |
| Administrator | create / edit | ✓ | ✓ | ✓ | ✓ |
| Accountant | create / edit | ✓ | — | — | ✓ |
| Sales | create / edit | — | — | — | — |
| Viewer | view only | — | — | — | — |

* One person can belong to several companies with a different role in each. They switch with the
  **Company** box at the top of the sidebar.
* **Platform administrators** can open every company and manage all users and companies.
* Company owners and administrators manage their own people under **Company → Team & Access**.
* The server checks every permission. Hidden buttons are only a convenience.
* Passwords are stored as scrypt hashes. Sessions are server-side and last 14 days. Changing a
  password, or disabling a user, signs them out everywhere.
* Every change is recorded: **Activity Log** for each company, **Platform Log** for sign-ins,
  companies, users and access.

The roles also carry three module permissions: **accounts** (owner, administrator, accountant),
**approve** expenses (owner, administrator, accountant) and **hr** for attendance (owner, administrator).

## Modules

The sidebar keeps one icon per module. Each module's own pages are the tabs across the top.
The **sidebar** hides and comes back with one click (the panel button, or Ctrl+B), and SOP
remembers your choice.

| Group | Module | What it covers |
|---|---|---|
| Overview | **Dashboard** | sales vs costs for 12 months, receivables and payables, the lead pipeline, the next 7 days, active projects, top customers, today's attendance, quick-create buttons |
| Sales | **Sales** | quotations, VAT invoices, proforma invoices, receipts, delivery notes, items, glossary |
| | **CRM** | Customer 360 (sales, balance, leads, projects, tickets, contacts and activities per customer), customers, contacts, activities |
| | **Leads** | lead board (new → contacted → qualified → site survey → proposal → negotiation → won/lost), follow-ups with a due list. One click turns a lead into a customer, a quotation, a site-survey work order or a project |
| Operations | **Service & help desk** | **Work order tracker** (open, overdue, on site, waiting for data entry or a signature, ready to close, closed this month), **maintenance work orders**, the **help desk inbox** and a **blank sheet** to print. See *Work orders* and *Help desk* below |
| | **Projects** | **Dashboards** (live project display, see below), project board with tasks (kanban), milestones (invoice a milestone in one click), work orders, purchases, expenses and site updates; progress is worked out from the tasks |

### Work orders

A work order needs only the customer **or** a lead (for a prospect's site visit) and where the
request came from: customer request, lead, project, help desk, customer portal, after-sales,
contract or warranty. Everything else is filled after the visit. Two ways of working:

* **Paper first.** Print the site visit report, take it to site, the customer signs it, then
  type it in and tick *Signed on paper* (attach a photo of the signed sheet).
  SOP stamps when it was printed, and the tracker shows printed sheets that still need data entry.
* **System first.** Go to site, do the work, enter everything, and let the customer sign on screen,
  or print the finished report for a signature.

The buttons follow the visit: **Start visit → Work done → (signature) → Close**. You can also use
**Put on hold**, **Reopen**, **Schedule follow-up visit** and **Create invoice**. A work order closes only once the work performed is
entered and it is signed. Closing a work order that came from a ticket resolves the ticket.
**Blank sheet → Print numbered sheet** is for a walk-in or call-out with no work order yet: it reserves the next work order number and prints it with the date and time of issue. The team fills in the rest on site, and the office enters the customer and the sheet under that number (the tracker lists it as *customer not entered yet*). **Print without a number** is for when SOP cannot be reached.

### Help desk

One inbox for IT support, field service and sales requests. Tickets carry a queue, a service-level
deadline to reply and to resolve (urgent 1 h / 8 h, high 4 h / 24 h, normal 8 h / 72 h,
low 24 h / 120 h, changeable in Settings as `sla_respond_<priority>` and `sla_resolve_<priority>`),
and a conversation. Public replies go to the customer. **Internal notes** never leave SOP.
A ticket turns into a work order in one click. New tickets, portal messages and assignments ring
the **bell** at the top (with a desktop notification if allowed).

### Customer portal

Under **CRM → Portal access** (or the Portal card on Customer 360) staff choose who at a customer
may sign in, and what they may see: tickets, projects, documents, payments. **Send access**
makes a one-time password that the person must change at first sign-in. **Revoke** signs them
out everywhere. The portal is at `/portal/<company>/` and shows only that customer's
records: overview, help desk (IT, service, site visit and quotation requests, which become leads),
projects with their live dashboard, site visits with the signed reports, documents and payments.

### Project dashboards

**Projects → Dashboards** is the live display of each running project: progress against plan,
health, S-curve, burn-down, timeline, milestones, ongoing works, safety index, site weather,
activity feed, money (staff only) and more. Choose the widgets and one of five themes for each
project. **Full screen** and **Rotate on wall** run it on a monitor. Switching on **Wall display**
gives a private link that a client's screen can open without signing in; it never shows money or
internal updates, and **New link** retires the old one. **Report** prints an A4 status report.

Projects from Fabulouzz SightLine come in with
`node tools/import-sightline.js --company <slug> [--create-customers] [--dry-run]`.
| Finance | **Purchase** | suppliers, purchase orders (print, receive, turn into a bill), supplier bills, supplier payments |
| | **Expenses** | expense claims with receipts, submit → approve / reject → paid, summary by category and project |
| | **Accounts** | chart of accounts, journal entries, trial balance, profit & loss, balance sheet, ledger, VAT return, receivables and payables by age. Invoices, receipts, bills, payments and approved expenses post themselves |
| People | **Attendance** | today's live board, daily and monthly reports, employees, departments, shifts, leave, holidays, terminals and punches, CSV import |

### Connecting attendance terminals

Add the terminal under **Attendance → Devices** and pick its protocol. The device page then shows
the exact addresses to use.

* **Dahua face terminals (HTTP API).** SOP pulls the access records from the terminal using its
  IP address, port and admin login. Press **Test connection**, then **Download punches**. To pull
  automatically, set `tna_auto_sync_min` in Settings (for example `10`).
* **ZKTeco (ADMS push).** On the terminal, set Cloud Server to SOP's address and port. Punches
  arrive as they happen, at `/iclock/cdata`.
* **Webhook.** Other systems POST JSON to the device's private address,
  `/hook/attendance/<token>`.
* **CSV.** Import an export file under **Attendance → Import punches**.

Each employee's **Terminal user ID** must match the user ID enrolled on the terminal. The
terminal's screen design system is in `design\dahua-face-terminal\`. It also shows live at
`/dahua-ds.html`.

## Security & cameras

**People → Security & cameras** is for owners and administrators. It manages face terminals
(with access control) and IP cameras:

* **Cameras & terminals.** Add each device with its IP address and admin user. Dahua devices use
  the HTTP API; Hikvision devices use ISAPI. **Test connection** reads the model and serial number.
  Device passwords are stored but never sent back to the browser.
* **Live view.** Pictures refresh every few seconds on the dashboard and on the Live view page.
  SOP fetches the pictures itself, so the browser never sees the camera's password. Face
  terminals have **Open** and **Close** door buttons. The RTSP address for a VLC or NVR video wall
  is on each camera's page.
* **Device settings.** Reads a settings page from the device (motion, smart rules, face
  recognition, access control and others), lets you edit it, and saves the changes back.
  **Push analytics to device** switches the device's AI features to match the ticks in SOP.
* **Events.** With **Receive events in real time** ticked, SOP keeps an event stream open to the
  device. An NVR or VMS can also post events to `/hook/camera/<token>`, as JSON or Hikvision XML.
  Events are sorted into AI face analytics, human behaviour, intrusion, motion, activity,
  occupancy, face ID match, human detection, and access.
* **Automatic attendance.** Set a terminal's **Use for attendance** to Entrance, Exit or both, and
  set its hours. A recognised face then records an IN or OUT punch for that employee. A repeat
  within a few minutes is ignored.
* **Automations.** A rule can open or close a door, record an IN or OUT punch, raise an alert,
  open a service ticket, or call a webhook. Rules can be limited by event type, camera, known
  staff or stranger, people count, days and hours.
* **AI analytics** shows the eight event types over time, occupancy by zone, face ID and
  attendance counts, events by hour, face attributes, and how often each rule ran.

Every camera has a **Simulate event** button, which runs the full flow without hardware. Demo
cameras show a simulated picture.

### Live video

Browsers cannot open a camera's RTSP stream, so SOP relays it. Each camera's **Live video** section
chooses how:

* **Full-motion video.** SOP reads the camera's H.264 or H.265 stream and passes it to the browser
  without re-encoding. You get the camera's full resolution and frame rate, the browser decodes in
  hardware, and the server uses almost no CPU.
  * This needs **FFmpeg** on the SOP server. Install it with `winget install Gyan.FFmpeg`. SOP
    finds it there by itself. Or put `ffmpeg.exe` in `sop\tools\ffmpeg\`, or on the PATH, or set
    `SOP_FFMPEG` to its full path. Then restart SOP. The startup screen shows "Live video: FFmpeg …"
    when it is found.
  * H.265 plays directly in browsers that support it (Edge and Safari, usually). Other browsers get
    it converted to H.264, which uses server CPU. **H.265 cameras** controls this.
* **MJPEG.** Without FFmpeg, SOP relays the camera's own motion-JPEG stream.
  * Dahua: `mjpg/video.cgi`. Hikvision: `httpPreview`.
  * Most cameras need their sub stream set to MJPEG first.
* **Still pictures** are used when neither of the above works.

Grids and the dashboard use the light **sub stream**; the large view uses the **main stream**.
The large view also has:

* an HD/SD switch and a full-screen button;
* **Picture**, which saves the current frame;
* the stream's codec, resolution, frames per second, bit rate and delay.

One connection to each camera stream is shared by everyone watching it. It closes a few seconds
after the last viewer leaves. Streams pause when they scroll off screen or the browser tab is
hidden.

The camera's page shows its main and sub stream encoding: codec, resolution, FPS, bit rate and
key-frame interval. Two buttons change the camera's own settings:

* **Tune for full-motion video** sets H.264 with a key frame every second. Video then starts
  almost at once and runs with little delay.
* **Sub stream as MJPEG** is for live view without FFmpeg.

These settings are saved on the camera, so they also apply to its recordings.

## Import & export

**Company → Import & export** (owners and administrators):

* **Export** downloads one JSON file with every table, exactly as stored, plus the company's users
  and roles. Ticking the options adds device passwords and API keys (needs the settings right) and
  password hashes (platform admin only).
* **Import** first checks the file against this database: every table and column must match. It
  then replaces all of the company's data, after you type the company's short name to confirm.
  SQLite and PostgreSQL use one schema, so a file from either loads into either. Users from the
  file get their roles back. A platform admin can also create accounts that are missing, with
  their saved passwords.
* **Tables** gives a CSV download, an empty template, and a CSV import for each table, using the
  table's exact column names.

## Demo data

**Company → Demo data → Load** fills every module with about 200 sample records:

* customers, leads, quotations and invoices;
* projects, work orders, purchases and expenses;
* employees and attendance;
* four demo cameras with events and automations.

All names are fictional. **Remove demo data** deletes exactly those records, the journal entries
posted from them, and any numbering that only they used. Records you entered yourself stay.
Remove it before going live. Don't load it into a company that holds real data you will report on.

## The database design

One schema definition (`lib\store\schema.js`) produces the SQL for both SQLite and PostgreSQL.
The database enforces the rules itself, not just the app:

* **Typed columns**: `NUMERIC(18,4)` amounts, `DATE`, `TIMESTAMPTZ`, `BOOLEAN`, `JSONB`, `UUID`
  ids on PostgreSQL
* **Foreign keys**: a customer with documents cannot be deleted; deleting a document removes its
  lines; deleting an item keeps the text on old documents
* **Checks**: document type, status, item kind and role only accept their allowed values
* **Unique indexes**: part numbers (any upper/lower case), document numbers per type, user emails
* **Transactions**: a document and its lines are saved together or not at all
* **Atomic numbering**: two people saving at the same moment never get the same number

The generated SQL is in `sql\postgres-schema.sql` and `sql\sqlite-schema.sql`, for reference.
The app creates and upgrades its tables itself.

## Bringing in the Phase 1 data

To bring the Supply Stars database in as a company of its own, with its logo, maroon and gold
colours, documents and numbering:

```bat
node tools\import-phase1.js ..\erp\data\erp.db --name "Supply Stars for Trade Est." --slug supply-stars
```

Add `--owner someone@example.com` to make an existing SOP user its owner. The Phase 1 file is only
read, never changed.

## Settings for each company

Everything from Phase 1 is still there: company details, bank, default ZATCA QR, translation
engine, numbering and default terms. There is a new **Branding** section: the letterhead logo and
three colours for the printed documents, so each company prints on its own letterhead.

## Backups

* **Settings → Backup** downloads the current company. On SQLite that is its database file; on
  PostgreSQL it is a JSON export of every table.
* **Companies & Databases → Backup** does the same for any company.
* With SQLite you can also copy the whole `data` folder while SOP is stopped.

## Tests

```bat
npm install
npm test
```

The tests run the storage layer, the full HTTP API and every module flow against both SQLite
and PostgreSQL. The module flow covers lead to project, work order to invoice, purchase to bill
to payment, expenses, the accounts reports and attendance punches. The security test covers
camera events, face-ID attendance, door rules, demo data load and removal, and an export loaded
into another company, including a SQLite export loaded into PostgreSQL. The operations test
covers both work order flows and their close rules, the help desk, the customer portal (sign-in,
one customer never seeing another's records) and the project dashboards and wall display.
PostgreSQL is provided by PGlite, an in-process engine, so no server is needed.

## Folder map

```
server.js              web server, sign-in, permissions, every API endpoint
lib\platform.js        companies, users, roles, sessions, default settings
lib\store\schema.js    the typed schema (one source for both SQL dialects)
lib\store\repo.js      table operations, type checks, friendly constraint errors
lib\store\sqlite.js    SQLite connection (one file per database)
lib\store\postgres.js  PostgreSQL connection (one schema per database)
lib\store\index.js     picks SQLite or PostgreSQL, creates company databases
lib\docs.js            the printable A4 page, with each company's logo and colours
webroot\               the web app; webroot\brand\ holds the SOP and Fabulouzz logos
tools\                 Phase 1 import, schema printer
sql\                   generated reference SQL
test\                  automated tests
data\                  your databases (created on first run, never committed)
```

## Brand files

* `webroot\brand\sop-logo.svg`: SOP logo for light backgrounds
* `webroot\brand\sop-logo-dark.svg`: for dark backgrounds
* `webroot\brand\sop-mark.svg`: square app icon
* `webroot\brand\fabulouzz-technologies.png`: the Fabulouzz Technologies logo

The "sop" wordmark is drawn on the Fabulouzz grid: lowercase, wide rounded-rectangle letters
with the same stroke weight, Fabulouzz green `#27BB36`, and the **o** in black the way the
**u** is in "fabulouzz". The tagline **a Fabulouzz Product** sits underneath in a thin face, as
"technologies" does.
