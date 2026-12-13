# PrintQ — Privacy-First QR-Based Printing Shop Management Platform

> **“Scan. Upload. Print. Gone.”**  
> **PRINTQ — Your files. Your privacy. Your prints.**

PrintQ eliminates WhatsApp, Bluetooth, and USB drives at printing counters. Every registered printing shop receives a unique QR code and counter poster. Walk-in customers scan the QR code on their phone (zero login required), upload photos/documents/ZIPs, and receive a live tracking reference (`PQ-XXXXXX`). Shop owners preview, edit photos, build passport grids, configure per-file print settings, print an entire order with one click, and automatically purge temporary files.

---

## Architecture Overview

- **`apps/web`** — React + TypeScript + Vite + Tailwind CSS + Framer Motion + `pdfjs-dist` frontend (deployable to **Vercel**).
- **`apps/api`** — Node.js + Express + TypeScript + WebSockets (`ws`) + `sharp` + `pdf-lib` + `yauzl` + PostgreSQL backend (deployable to **Render** via `apps/api/Dockerfile` with headless LibreOffice).
- **`apps/print-agent`** — Lightweight authenticated Local Print Agent CLI for Mode B silent local OS printer dispatch.
- **`packages/shared`** — Shared TypeScript DTOs, paper dimensions, and Zod validation schemas.

---

## Local Development (Zero External Setup Required)

When `DATABASE_URL` is omitted locally, PrintQ automatically runs **PGlite** (an embedded PostgreSQL engine) and stores AES-256-GCM encrypted temporary files in your OS temp directory.

```bash
# 1. Install all workspace dependencies
npm install

# 2. Build shared types
npm --workspace=@printq/shared run build

# 3. Start both API (http://localhost:4000) and Web (http://localhost:5173)
npm run dev
```

### Run Backend Integration Tests & Typecheck

```bash
npm run typecheck
npm test
```

---

## Deploying to GitHub + Render (API & Postgres) + Vercel (Frontend)

### 1. Push to GitHub
Initialize git in the `printq` root, commit, and push to your GitHub repository.

### 2. Deploy Backend + PostgreSQL on Render
1. In Render, click **New → Blueprint** and connect your GitHub repo (`render.yaml` is pre-configured!).
2. Render automatically provisions **PostgreSQL (`printq-db`)** and builds **`printq-api`** using `apps/api/Dockerfile` (which includes headless **LibreOffice** for DOC/DOCX/PPT/PPTX/XLS/XLSX PDF conversion).
3. After your Vercel URL is ready, set `APP_ORIGIN=https://your-app.vercel.app` in Render's Environment Variables.

### 3. Deploy Frontend on Vercel
1. In Vercel, import the same GitHub repository.
2. Set **Root Directory** to `apps/web`.
3. Build Command: `cd ../.. && npm install && npm --workspace=@printq/shared run build && npm --workspace=@printq/web run build` (or configure monorepo build).
4. Output Directory: `dist`.
5. Environment Variables on Vercel:
   - `VITE_API_URL=https://your-printq-api.onrender.com`
   - `VITE_WS_URL=wss://your-printq-api.onrender.com`

---

## Local Print Agent (Mode B — Optional Direct Printing)

1. Open **Owner Dashboard → Printer Settings → Pair Local Print Agent**.
2. Copy the generated `PRINTQ_PRINTER_ID` and `PRINTQ_AGENT_TOKEN`.
3. Run the agent on the shop counter computer:

```bash
PRINTQ_API_URL=https://your-printq-api.onrender.com \
PRINTQ_PRINTER_ID=... \
PRINTQ_AGENT_TOKEN=... \
npm --workspace=@printq/print-agent run dev
```

---

## Privacy & Security Architecture

- **Tenant Isolation**: Every shop's jobs and encrypted temp blobs are strictly scoped to the authenticated shop owner (`shop_id`).
- **AES-256-GCM Ephemeral Vault**: Customer uploads are inspected by magic bytes (`file-type`), scanned for blocked executables/scripts/Zip-Slip/zip-bombs, encrypted with random per-file IVs, and never placed in public directories or the owner's Downloads folder.
- **Automatic Deletion**:
  - Immediate overwrite & unlink on print completion (when enabled).
  - Background expiration sweeper every 30 seconds removes expired/abandoned orders even if the browser is closed.
- **Honest Limitation Disclosure**: While PrintQ erases all temporary server files upon completion or expiry, your operating system print spooler, browser print preview, or printer hardware memory may temporarily buffer rendered pages outside the web application's control.
