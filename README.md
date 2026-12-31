# WhatsApp Automatic Balance Reminders

Automated WhatsApp balance reminder web app powered by **React**, **Node.js / Express**, **WAHA (WhatsApp HTTP API)**, and **n8n** — with zero Meta Business API access tokens required.

## Features

- **Direct WAHA Connection**: Sends messages from your linked WhatsApp number (`+91 816 956 3052`) via your WAHA session (`default`), with live session status checks (`WORKING`, `SCAN_QR_CODE`, etc.).
- **CSV & Excel Upload**: Drag-and-drop or browse any `.csv`, `.xlsx`, or `.xls` file. Auto-maps Name, WhatsApp Number, and Balance Amount columns with manual override and country code support.
- **Editable Dynamic Message Template**: Customize the reminder text directly in the UI using `{{1}}` / `{{name}}`, `{{2}}` / `{{amount}}`, or any CSV column header (`{{ColumnName}}`), with a live WhatsApp bubble preview.
- **Test, Send, Retry & Export**: Send a test message first, bulk-send with progress tracking, stop mid-run, retry failed rows, and download a CSV status report.
- **Automated Scheduling**: Schedule one-time (`datetime-local`) or recurring daily (`HH:MM`) reminders via Direct WAHA or an n8n Webhook.
- **n8n Workflow Included**: Importable workflow JSON in [`n8n/whatsapp-balance-reminder-workflow.json`](n8n/whatsapp-balance-reminder-workflow.json) with rate-limited looping.

---

## Project Structure

```text
├── frontend/                              # React + Vite UI
├── backend/                               # Express API, WAHA proxy, & cron scheduler
├── n8n/whatsapp-balance-reminder-workflow.json  # Importable n8n workflow
├── Dockerfile                             # Multi-stage build (React + Express)
├── render.yaml                            # Render Blueprint config
├── balance-reminder-sample.csv            # Sample CSV input
└── DEPLOYMENT_AND_N8N_GUIDE.md            # Detailed n8n node & deployment guide
```

---

## Quick Start (Local Development)

### 1. Backend (`http://localhost:5000`)
```bash
cd backend
cp .env.example .env
# Edit backend/.env with your WAHA_URL and WAHA_API_KEY
npm install
npm start
```

### 2. Frontend (`http://localhost:5173`)
```bash
cd frontend
npm install
npm run dev
```

---

## Docker (Local or Render Free Tier)

Build and run both the React frontend and Express backend in a single container:

```bash
docker build -t whatsapp-reminder-app .
docker run -d -p 5000:5000 --env-file backend/.env --name whatsapp-reminder whatsapp-reminder-app
```

### Deploy on Render (Free Tier, No Card Required)
1. Create a **New Web Service** on [Render](https://dashboard.render.com) connected to this repo.
2. Set **Runtime** to `Docker`, leave **Root Directory** blank, and keep **Dockerfile Path** as `./Dockerfile`.
3. Add the required **Environment Variables**:
   - `WAHA_URL` = `https://mhm-waha.onrender.com`
   - `WAHA_API_KEY` = `your-waha-api-key`
   - `WAHA_SESSION` = `default`
   - `SENDER_PHONE` = `+91 816 956 3052`
   - `TZ` = `Asia/Kolkata` *(recommended so daily schedules run in IST)*
   - `N8N_WEBHOOK_URL` = *(optional)*

> **Note on Render Free Tier:** Free services sleep after 15 minutes of inactivity. Use a free 5-minute monitor (such as UptimeRobot) on `/api/health` to keep scheduled jobs active.

---

## n8n Workflow & Detailed Guide

See [`DEPLOYMENT_AND_N8N_GUIDE.md`](DEPLOYMENT_AND_N8N_GUIDE.md) for node-by-node n8n configuration (`Webhook` → `Prepare Contacts` → `Loop Over Contacts` → `Send WhatsApp via WAHA` → `Wait 2 Seconds` → `Respond to Webhook`).
