import express from "express";
import cors from "cors";
import dotenv from "dotenv";
import cron from "node-cron";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = process.env.PORT || 5000;
const DEFAULT_WAHA_URL = (process.env.WAHA_URL || "https://mhm-waha.onrender.com").replace(/\/+$/, "");
const DEFAULT_SESSION = process.env.WAHA_SESSION || "default";
const DEFAULT_SENDER = process.env.SENDER_PHONE || "+91 816 956 3052";
const WAHA_API_KEY = process.env.WAHA_API_KEY || "";
const DEFAULT_N8N_WEBHOOK = process.env.N8N_WEBHOOK_URL || "";

app.use(cors());
app.use(express.json({ limit: "5mb" }));

const DATA_DIR = path.join(__dirname, "data");
const SCHEDULES_FILE = path.join(DATA_DIR, "schedules.json");

function ensureDataDir() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  if (!fs.existsSync(SCHEDULES_FILE)) {
    fs.writeFileSync(SCHEDULES_FILE, "[]", "utf8");
  }
}

function loadSchedules() {
  ensureDataDir();
  try {
    return JSON.parse(fs.readFileSync(SCHEDULES_FILE, "utf8"));
  } catch {
    return [];
  }
}

function saveSchedules(list) {
  ensureDataDir();
  fs.writeFileSync(SCHEDULES_FILE, JSON.stringify(list, null, 2), "utf8");
}

function wahaHeaders() {
  const headers = { "Content-Type": "application/json" };
  if (WAHA_API_KEY) {
    headers["X-Api-Key"] = WAHA_API_KEY;
  }
  return headers;
}

function normalizeDigits(raw) {
  return String(raw || "").replace(/\D/g, "");
}

async function sendViaWaha({ wahaUrl, session, phone, message }) {
  const baseUrl = (wahaUrl || DEFAULT_WAHA_URL).replace(/\/+$/, "");
  const activeSession = session || DEFAULT_SESSION;
  const digits = normalizeDigits(phone);

  if (!digits || digits.length < 10) {
    return { ok: false, note: "Invalid phone number" };
  }

  const chatId = `${digits}@c.us`;
  try {
    const res = await fetch(`${baseUrl}/api/sendText`, {
      method: "POST",
      headers: wahaHeaders(),
      body: JSON.stringify({
        chatId,
        text: message,
        session: activeSession,
      }),
    });

    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const errMsg = data?.message || data?.error || `WAHA returned HTTP ${res.status}`;
      return { ok: false, note: errMsg };
    }

    return {
      ok: true,
      note: data?.id?._serialized || data?.id || "Sent via WAHA",
      data,
    };
  } catch (err) {
    return {
      ok: false,
      note: `Could not reach WAHA at ${baseUrl}: ${err.message}`,
    };
  }
}

async function sendBatchViaN8n({ n8nUrl, contacts, session, senderPhone, template }) {
  const target = (n8nUrl || DEFAULT_N8N_WEBHOOK).trim();
  if (!target) {
    return { ok: false, note: "n8n Webhook URL is not configured." };
  }

  try {
    const res = await fetch(target, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        senderPhone: senderPhone || DEFAULT_SENDER,
        session: session || DEFAULT_SESSION,
        template,
        contacts,
        triggeredAt: new Date().toISOString(),
      }),
    });

    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      return { ok: false, note: data?.message || `n8n returned HTTP ${res.status}` };
    }
    return { ok: true, note: "Triggered n8n workflow", data };
  } catch (err) {
    return { ok: false, note: `Could not reach n8n: ${err.message}` };
  }
}

/* ---------- API Routes ---------- */

app.get("/api/health", (_req, res) => {
  res.json({ ok: true, service: "whatsapp-reminder-backend", time: new Date().toISOString() });
});

app.get("/api/config", (_req, res) => {
  res.json({
    senderPhone: DEFAULT_SENDER,
    wahaUrl: DEFAULT_WAHA_URL,
    wahaSession: DEFAULT_SESSION,
    n8nWebhookUrl: DEFAULT_N8N_WEBHOOK,
  });
});

app.get("/api/waha/status", async (req, res) => {
  const baseUrl = (req.query.wahaUrl || DEFAULT_WAHA_URL).toString().replace(/\/+$/, "");
  const sessionName = (req.query.session || DEFAULT_SESSION).toString();

  try {
    const response = await fetch(`${baseUrl}/api/sessions?all=true`, {
      headers: wahaHeaders(),
    });
    if (!response.ok) {
      return res.json({
        connected: false,
        status: "ERROR",
        note: `WAHA returned HTTP ${response.status}`,
      });
    }
    const sessions = await response.json();
    const list = Array.isArray(sessions) ? sessions : [];
    const match = list.find((s) => s.name === sessionName) || list[0];

    if (!match) {
      return res.json({
        connected: false,
        status: "NO_SESSION",
        note: `Session "${sessionName}" not found on WAHA`,
      });
    }

    res.json({
      connected: match.status === "WORKING",
      status: match.status,
      session: match.name,
      me: match.me || null,
    });
  } catch (err) {
    res.json({
      connected: false,
      status: "UNREACHABLE",
      note: `Cannot reach WAHA at ${baseUrl} (${err.message})`,
    });
  }
});

app.post("/api/send", async (req, res) => {
  const { phone, message, session, wahaUrl } = req.body || {};
  if (!phone || !message) {
    return res.status(400).json({ ok: false, note: "phone and message are required" });
  }
  const result = await sendViaWaha({ wahaUrl, session, phone, message });
  res.json(result);
});

app.post("/api/send-n8n", async (req, res) => {
  const { n8nWebhookUrl, contacts, session, senderPhone, template } = req.body || {};
  if (!Array.isArray(contacts) || contacts.length === 0) {
    return res.status(400).json({ ok: false, note: "contacts array is required" });
  }
  const result = await sendBatchViaN8n({
    n8nUrl: n8nWebhookUrl,
    contacts,
    session,
    senderPhone,
    template,
  });
  res.json(result);
});

/* ---------- Scheduler ---------- */

const activeTimers = new Map();
const activeCrons = new Map();

async function executeScheduledJob(jobId) {
  const schedules = loadSchedules();
  const idx = schedules.findIndex((j) => j.id === jobId);
  if (idx === -1) return;

  const job = schedules[idx];
  if (job.status === "cancelled") return;

  job.status = "running";
  job.lastRunAt = new Date().toISOString();
  saveSchedules(schedules);

  let sent = 0;
  let failed = 0;

  if (job.mode === "n8n" && job.n8nWebhookUrl) {
    const r = await sendBatchViaN8n({
      n8nUrl: job.n8nWebhookUrl,
      contacts: job.contacts,
      session: job.session,
      senderPhone: job.senderPhone,
      template: job.template,
    });
    if (r.ok) sent = job.contacts.length;
    else failed = job.contacts.length;
    job.lastResult = r.note;
  } else {
    for (const c of job.contacts) {
      const r = await sendViaWaha({
        wahaUrl: job.wahaUrl,
        session: job.session,
        phone: c.phone,
        message: c.message,
      });
      if (r.ok) sent++;
      else failed++;
      await new Promise((resolve) => setTimeout(resolve, 1200));
    }
    job.lastResult = `${sent} sent, ${failed} failed`;
  }

  const fresh = loadSchedules();
  const freshIdx = fresh.findIndex((j) => j.id === jobId);
  if (freshIdx !== -1) {
    fresh[freshIdx].status = fresh[freshIdx].recurring ? "scheduled" : "completed";
    fresh[freshIdx].lastRunAt = job.lastRunAt;
    fresh[freshIdx].lastResult = job.lastResult;
    fresh[freshIdx].sentCount = sent;
    fresh[freshIdx].failedCount = failed;
    saveSchedules(fresh);
  }
}

function armJob(job) {
  if (job.status === "cancelled" || job.status === "completed") return;

  if (job.recurring && job.dailyTime) {
    const [hh, mm] = job.dailyTime.split(":").map(Number);
    if (Number.isInteger(hh) && Number.isInteger(mm)) {
      const expr = `${mm} ${hh} * * *`;
      const task = cron.schedule(expr, () => {
        executeScheduledJob(job.id);
      });
      activeCrons.set(job.id, task);
    }
    return;
  }

  if (job.sendAt) {
    const delay = new Date(job.sendAt).getTime() - Date.now();
    if (delay <= 0) {
      executeScheduledJob(job.id);
    } else {
      const timer = setTimeout(() => {
        activeTimers.delete(job.id);
        executeScheduledJob(job.id);
      }, Math.min(delay, 2147483647));
      activeTimers.set(job.id, timer);
    }
  }
}

app.get("/api/schedules", (_req, res) => {
  res.json(loadSchedules());
});

app.post("/api/schedules", (req, res) => {
  const { contacts, sendAt, dailyTime, recurring, mode, n8nWebhookUrl, session, wahaUrl, senderPhone, template } =
    req.body || {};

  if (!Array.isArray(contacts) || contacts.length === 0) {
    return res.status(400).json({ ok: false, note: "contacts array is required" });
  }
  if (!recurring && !sendAt) {
    return res.status(400).json({ ok: false, note: "sendAt or dailyTime is required" });
  }

  const job = {
    id: `job_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    createdAt: new Date().toISOString(),
    sendAt: recurring ? null : sendAt,
    dailyTime: recurring ? dailyTime : null,
    recurring: Boolean(recurring),
    mode: mode || "waha",
    n8nWebhookUrl: n8nWebhookUrl || DEFAULT_N8N_WEBHOOK,
    wahaUrl: wahaUrl || DEFAULT_WAHA_URL,
    session: session || DEFAULT_SESSION,
    senderPhone: senderPhone || DEFAULT_SENDER,
    template: template || "",
    contacts,
    status: "scheduled",
    lastResult: "",
  };

  const schedules = loadSchedules();
  schedules.unshift(job);
  saveSchedules(schedules);
  armJob(job);

  res.json({ ok: true, job });
});

app.delete("/api/schedules/:id", (req, res) => {
  const { id } = req.params;
  if (activeTimers.has(id)) {
    clearTimeout(activeTimers.get(id));
    activeTimers.delete(id);
  }
  if (activeCrons.has(id)) {
    activeCrons.get(id).stop();
    activeCrons.delete(id);
  }
  const schedules = loadSchedules().filter((j) => j.id !== id);
  saveSchedules(schedules);
  res.json({ ok: true });
});

/* ---------- Serve React Frontend in Production ---------- */
const frontendDist = path.join(__dirname, "..", "frontend", "dist");
if (fs.existsSync(frontendDist)) {
  app.use(express.static(frontendDist));
  app.get("*", (_req, res) => {
    res.sendFile(path.join(frontendDist, "index.html"));
  });
}

// Re-arm persisted schedules on startup
for (const job of loadSchedules()) {
  if (job.status === "scheduled") {
    armJob(job);
  }
}

app.listen(PORT, () => {
  console.log(`WhatsApp Reminder Backend running on http://localhost:${PORT}`);
  console.log(`Default WAHA URL: ${DEFAULT_WAHA_URL} (session: ${DEFAULT_SESSION})`);
  console.log(`Default Sender Phone: ${DEFAULT_SENDER}`);
});
