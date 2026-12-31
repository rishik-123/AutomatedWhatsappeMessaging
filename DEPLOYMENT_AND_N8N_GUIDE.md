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

### Option A: One-Click Blueprint (`render.yaml`)
1. Push this repo to GitHub.
2. Go to [dashboard.render.com](https://dashboard.render.com) → **New +** → **Blueprint**.
3. Connect your GitHub repo (`rishik-123/AutomatedWhatsappeMessaging`).
4. Render reads `render.yaml` and creates:
   - **`waha-whatsapp-api`** (Free Docker service running `devlikeapro/waha:latest`)
   - **`whatsapp-reminder-app`** (Free Node service building React + serving Backend & Frontend together)
5. Once `waha-whatsapp-api` is live:
   - Open its URL `/dashboard` (or check logs for QR code) and scan the QR code with **`+91 816 956 3052`**.
   - Open `whatsapp-reminder-app` URL — your React UI is live and connected!

> **Important Free-Tier Note**: Render Free Web Services sleep after 15 minutes of inactivity and use ephemeral storage (so if `waha-whatsapp-api` restarts, you may need to re-scan the QR code). To keep it awake for free, add a free 5-minute HTTP monitor on [UptimeRobot](https://uptimerobot.com) pointing to your `/api/health` and WAHA URL, OR run WAHA locally on your PC and expose it via a free Cloudflare Tunnel (`cloudflared tunnel --url http://localhost:3000`).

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
