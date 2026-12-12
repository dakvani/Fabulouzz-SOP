# Deploying SOP

| | Local (default) | PostgreSQL server | Hosted (Vercel + Supabase) |
|---|---|---|---|
| Databases | SQLite files in `data\` | schemas on your server | schemas on Supabase |
| Switched by | nothing set | `DATABASE_URL` | `DATABASE_URL` on Vercel |
| First admin | `/setup` on this PC | `/setup` on this PC, or env vars | env vars |

## 1. On the office network

Double-click `start.bat`. Other machines use `http://<this-pc-ip>:4100`. When Windows asks, allow
Node.js on Private networks. Set `BIND=127.0.0.1` to keep SOP to this PC only, and `PORT` to change
the port.

## 2. On a PostgreSQL server

Works with any PostgreSQL 13 or newer. Create an empty database and a login that may create
schemas in it, then:

```bat
set DATABASE_URL=postgres://sop_user:password@db-host:5432/sop
node server.js
```

SOP creates schema `sop_platform` plus one `sop_co_<company>` schema per company. If the server
needs TLS, add `PGSSL=require`, or `PGSSL=no-verify` for self-signed certificates.

> Use a database of its own. Do not point SOP at another application's database, such as Odoo's.

## 3. Hosted: Vercel + Supabase

1. In Supabase, open **Project Settings → Database → Connection string** and copy the
   **Transaction pooler** URI (port 6543).
2. Push the `sop` folder to a private GitHub repository. `.gitignore` already keeps out `data\`,
   `node_modules` and `.env`.
3. In Vercel, **Add New → Project**, pick the repository, and choose the framework preset **Other**.
4. Set these environment variables:

| Name | Value |
|---|---|
| `DATABASE_URL` | the Supabase pooler URI |
| `PGSSL` | `no-verify` |
| `SOP_ADMIN_EMAIL` | the first administrator's email |
| `SOP_ADMIN_PASSWORD` | their starting password (change it after signing in) |
| `SOP_COMPANY_NAME` | *(optional)* defaults to `Fabulouzz Technologies` |

The admin variables are only used while no user exists yet. Afterwards they do nothing, and you
can remove them.

Without `DATABASE_URL`, a hosted copy refuses to start: there is no disk on Vercel to keep data on.
Setup through the browser is switched off when hosted, unless you set `SOP_SETUP_TOKEN` and open
`/setup?token=<that value>`.

## Moving Phase 1 data to a hosted install

Run the import with `DATABASE_URL` set, and the company is created on the server:

```bat
set DATABASE_URL=postgres://...
set PGSSL=no-verify
node tools\import-phase1.js ..\erp\data\erp.db --name "Supply Stars for Trade Est." --slug supply-stars
```
