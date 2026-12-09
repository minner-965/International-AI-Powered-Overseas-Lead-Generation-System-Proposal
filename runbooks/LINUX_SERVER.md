# SIM on one Linux server without Docker

For a cloud server with Docker use `docs/deploy/CLOUD_MIGRATION.md` (scripts/cloud/) instead.
This page is for a single Ubuntu server or sandbox where Docker is not available (tested on an Altare
sandbox: Ubuntu 26.04, PostgreSQL 18, no systemd, 1 CPU, about 4.4 GB memory). Everything
runs as root through `scripts/linux/sim-server.sh`; every step can be run again and none
deletes data.

## What runs

| Process (pm2 name) | Same as compose service | Notes |
|---|---|---|
| PostgreSQL | `postgres` | Data in `/var/lib/postgresql/data`, listens on 127.0.0.1:5432 only |
| `sim-web` | `demo-dashboard` | Listens on `0.0.0.0:DASHBOARD_PORT` |
| `sim-category-worker`, `sim-outreach-worker`, `sim-data-worker` | the three workers | Same queue allowlists and fixed settings (`scripts/linux/ecosystem.config.cjs`) |
| `sim-searxng` | `searxng` | Same pinned SearXNG version, run unmodified from source in `/opt/searxng`, 127.0.0.1:8080 only |

Not run here: Ollama (needs more memory than the server has; use an API model on the API keys
page), LibreTranslate (translation falls back to the configured AI model) and n8n (the
two webhook URLs stay empty, as in the local Docker setup, which does not start n8n either).

Memory in the test run: about 125 MB per Node process and 35 MB for SearXNG.

## First install

```bash
cd /opt && git clone --branch claude/gifted-hypatia-59rtaf https://github.com/minner-965/International-AI-Powered-Overseas-Lead-Generation-System-Proposal.git sim
cd /opt/sim
SIM_PORT=<web port> bash scripts/linux/sim-server.sh install   # packages, npm, SearXNG, pm2, .env
bash scripts/linux/sim-server.sh db-init     # cluster, role, database, every migration file, ledger
bash scripts/linux/sim-server.sh admin       # first administrator (asks e-mail and password)
bash scripts/linux/sim-server.sh start
bash scripts/linux/sim-server.sh autostart   # optional, see below
```

`<web port>` is the port opened for the server (on Altare: console → Network → new allocation).
The settings file is `/opt/sim/.env` (mode 600, never committed). Keep a copy of
`MERCHANT_SECRET_KEY`: losing it makes saved mailbox passwords, two-step sign-in secrets, WeCom
webhooks, API keys and the system mailbox password unreadable.

### Moving an existing system here

The new install must reuse the old `MERCHANT_SECRET_KEY` (and `SESSION_SECRET`, tokens, API keys).
Unpack the migration bundle (from `scripts/cloud/export-from-windows.ps1` or `export-bundle.sh`), then:

```bash
SIM_FROM_ENV=/root/sim-migration-<time>/env SIM_PORT=<web port> bash scripts/linux/sim-server.sh install
bash scripts/linux/sim-server.sh db-init
bash scripts/linux/sim-server.sh restore /root/sim-migration-<time>/db/<database>.dump --files /root/sim-migration-<time>/volumes/phase7_runtime.tgz
bash scripts/linux/sim-server.sh start
```

`SIM_FROM_ENV` takes an old `.env` or the bundle's `env/` folder and carries every setting except
this server's own database, port and service addresses. `restore` replaces the freshly initialised
database (saving it first; type RESTORE to confirm), applies newer migrations, starts SIM and runs `scripts/cloud/verify.sh`
checks, including that the key decrypts the stored secrets. Skip `admin`: the old accounts move along.

## Daily use

```bash
bash scripts/linux/sim-server.sh status    # processes, health, SearXNG
bash scripts/linux/sim-server.sh logs
bash scripts/linux/sim-server.sh update    # git pull, npm ci, migrations, restart
bash scripts/linux/sim-server.sh restart
bash scripts/linux/sim-server.sh backup    # database + data-exchange files to /opt/sim/backups (14 days kept)
bash scripts/linux/sim-server.sh restore /opt/sim/backups/sim-<db>-<time>.dump [--files sim-files-<time>.tgz]
bash scripts/linux/sim-server.sh export    # migration bundle for a move to a Docker cloud server
```

For a nightly backup add a cron line (where cron exists):
`17 3 * * * root bash /opt/sim/scripts/linux/sim-server.sh backup >> /var/log/sim-backup.log 2>&1`.

## Sandbox notes

- PostgreSQL data directory is created by the postgres user itself. On the Altare file system a
  directory that root chowns to postgres still reports root as owner to root, and PostgreSQL
  refuses to start with "data directory has wrong ownership".
- Socket logins report the peer as `container`, so `peer` authentication fails. Everything uses
  passwords (`scram-sha-256`); `db-init` opens a trust rule for the postgres superuser only for
  the few seconds it needs to create or re-password the application role.
- No systemd and no startup hook: a sandbox restart stops every process. `autostart` adds one
  line to `/root/.bashrc` that starts SIM on the next root login when `sim-web` is not running.
- For an HTTPS address, add an HTTPS name for the web port in the console, then set
  `TRUST_PROXY=1` and `ALLOWED_ORIGINS=<that host name>` in `.env` and run `restart`.
