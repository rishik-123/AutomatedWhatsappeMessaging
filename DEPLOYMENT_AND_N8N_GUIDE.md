# WhatsApp Balance Reminder — Setup, n8n Workflow & Free Render Deployment Guide

Sender WhatsApp Number: **`+91 816 956 3052`**  
Architecture: **React (`frontend/`) → Express Backend (`backend/`) → WAHA (`localhost:3000` or Render) / n8n Webhook**

---

## 1. Run Locally (Development)

### A. Make sure WAHA is running on `localhost:3000`

Your WAHA session (`default`) should be `WORKING` with `+91 816 956 3052` linked.
If starting via Docker:

```bash
docker run -it --rm -p 3000:3000 --name waha devlikeapro/waha
```

### B. Start the Backend (`http://localhost:5000`)

```bash
cd backend
cp .env.example .env
npm install
npm start
```

### C. Start the React Frontend (`http://localhost:5173`)

```bash
cd frontend
npm install
npm run dev
```

Open `http://localhost:5173`:

- **Step 1**: Verify WAHA session status shows `WORKING` (no Meta Access Token needed). Edit the dynamic message template (`{{1}}` = Name, `{{2}}` = Balance Amount, or any CSV column `{{ColumnName}}`).
- **Step 2**: Attach any `.csv` or `.xlsx` file (e.g., `balance-reminder-sample.csv`). Rows load immediately.
- **Step 3**: Preview the live WhatsApp message, send a test, **Send to everyone**, **Send via n8n**, or **Schedule** an automated one-time / daily reminder!

---

## 2. n8n Workflow — What to Put Inside Each Node

Import [`n8n/whatsapp-balance-reminder-workflow.json`](n8n/whatsapp-balance-reminder-workflow.json) into n8n (**Workflows → Import from File**).

Here is what goes inside each node:

### Node 1: `Webhook` (Trigger)

- **HTTP Method**: `POST`
- **Path**: `whatsapp-reminder`
- **Respond**: `Using 'Respond to Webhook' Node`
- **Resulting URL**:
  - Local n8n: `http://localhost:5678/webhook/whatsapp-reminder`
  - Production/Render n8n: `https://<your-n8n-url>/webhook/whatsapp-reminder`
- Paste this URL into **Step 1 → n8n Webhook URL** in the React app.

### Node 2: `Prepare Contacts` (Code Node — JavaScript)

Normalizes phone numbers into WhatsApp `chatId` (`919930419195@c.us`) and formats the dynamic message for each row:

```javascript
const payload = $input.first().json.body || $input.first().json;
const contacts = Array.isArray(payload.contacts) ? payload.contacts : [];
const session = payload.session || 'default';
const senderPhone = payload.senderPhone || '+91 816 956 3052';
const defaultTpl =
  payload.template ||
  'Dear {{1}}, this is a reminder that your balance payment of {{2}} is pending. Kindly pay at the earliest. Thank you.';

return contacts.map((c) => {
  const digits = String(c.phone || '').replace(/\D/g, '');
  const text = c.message
    ? c.message
    : defaultTpl
        .replace(/\{\{1\}\}|\{\{name\}\}/gi, c.name || '')
        .replace(/\{\{2\}\}|\{\{amount\}\}|\{\{balance\}\}/gi, c.amount || '');
  return {
    json: {
      name: c.name || '',
      phone: digits,
      chatId: `${digits}@c.us`,
      amount: c.amount || '',
      text,
      session,
      senderPhone,
    },
  };
});
```

### Node 3: `Loop Over Contacts` (`Split In Batches`)

- **Batch Size**: `1`
- Connects **done** output (top) → `Respond to Webhook`
- Connects **loop** output (bottom) → `Send WhatsApp via WAHA`

### Node 4: `Send WhatsApp via WAHA` (`HTTP Request`)

- **Method**: `POST`
- **URL**: `={{ ($env.WAHA_URL || 'http://localhost:3000').replace(/\/+$/, '') + '/api/sendText' }}`
  *(If n8n and WAHA are on Render, set n8n environment variable `WAHA_URL` to your WAHA Render URL, or paste `https://your-waha-service.onrender.com/api/sendText` directly.)*
- **Headers**:
  - `Content-Type`: `application/json`
  - *(Optional if you set `WAHA_API_KEY`)*: `X-Api-Key`: `your-api-key`
- **Body Content Type**: `JSON`
- **Specify Body**: `Using JSON`
- **JSON Body**:

  ```json
  ={{ JSON.stringify({ chatId: $json.chatId, text: $json.text, session: $json.session }) }}
  ```

### Node 5: `Wait 2 Seconds` (`Wait`)

- **Wait Amount**: `2`
- **Unit**: `Seconds`
- Connects back into `Loop Over Contacts` to avoid WhatsApp rate limits.

### Node 6: `Respond to Webhook`

- **Respond With**: `JSON`
- **Response Body**:

  ```json
  ={{ JSON.stringify({ ok: true, message: 'All WhatsApp reminders sent via WAHA' }) }}
  ```

---

## 3. Deploy 100% Free on Render (No Credit Card Required)

Render's **Free Web Service** and **Free Docker Web Service** do **not** require a credit card.

### Option A: Deploy via Docker (`Dockerfile`) on Render (Recommended)

1. Push this repo to GitHub (`rishik-123/AutomatedWhatsappeMessaging`).
2. Go to [dashboard.render.com](https://dashboard.render.com) → **New +** → **Web Service**.
3. Connect your GitHub repo.
4. Set:
   - **Language / Runtime**: `Docker`
   - **Plan**: `Free`
   - **Dockerfile Path**: `./Dockerfile` (auto-detected)
5. Add these **Environment Variables** (only the required ones):
   - `WAHA_URL` = `https://mhm-waha.onrender.com`
   - `WAHA_API_KEY` = `waha-mhm-secret-2026`
   - `WAHA_SESSION` = `default`
   - `SENDER_PHONE` = `+91 816 956 3052`
   - `N8N_WEBHOOK_URL` = *(optional, paste your n8n webhook URL if using n8n)*
6. Click **Deploy Web Service**. Render builds the React frontend and Express backend inside one container and serves the UI + API at your `https://<your-app>.onrender.com` URL.

### Option B: Run Locally with Docker

```bash
docker build -t whatsapp-reminder-app .
docker run -d -p 5000:5000 --env-file backend/.env --name whatsapp-reminder whatsapp-reminder-app
```

Open `http://localhost:5000`.

### Option C: One-Click Blueprint (`render.yaml`)

1. Go to [dashboard.render.com](https://dashboard.render.com) → **New +** → **Blueprint**.
2. Connect your GitHub repo (`rishik-123/AutomatedWhatsappeMessaging`).
3. Render reads `render.yaml` and creates `whatsapp-reminder-app` pointing to `https://mhm-waha.onrender.com`.
4. Add `WAHA_API_KEY` = `waha-mhm-secret-2026` in the service's **Environment** tab on Render.

> **Important Free-Tier Note**: Render Free Web Services sleep after 15 minutes of inactivity. To keep both `mhm-waha.onrender.com` and your app awake for free, add a free 5-minute HTTP monitor on [UptimeRobot](https://uptimerobot.com) pointing to `https://<your-app>.onrender.com/api/health`.

### Option B: Free n8n Without a Credit Card

- **Local n8n (100% Free forever)**:

  ```bash
  npx n8n
  ```

  Opens at `http://localhost:5678`. Import `n8n/whatsapp-balance-reminder-workflow.json`, activate the workflow, and use `http://localhost:5678/webhook/whatsapp-reminder`.
- **On Render Free Docker Web Service**:
  1. Render Dashboard → **New +** → **Web Service** → **Deploy an existing image from a registry**.
  2. Image URL: `docker.io/n8nio/n8n:latest`
  3. Plan: **Free** (no card needed).
  4. Environment Variables:
     - `N8N_SECURE_COOKIE=false`
     - `WAHA_URL=https://waha-whatsapp-api.onrender.com` (your WAHA Render URL)
