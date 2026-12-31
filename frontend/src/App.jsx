import { useEffect, useMemo, useRef, useState } from "react";
import * as XLSX from "xlsx";

const API_BASE = (import.meta.env.VITE_API_URL || "").replace(/\/+$/, "");

const DEFAULT_TEMPLATE =
  "Dear {{1}}, this is a reminder that your balance payment of {{2}} is pending. Kindly pay at the earliest. Thank you.";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function parseCSV(text) {
  const rows = [];
  let row = [];
  let cell = "";
  let q = false;
  const clean = text.replace(/^\uFEFF/, "");
  const first = clean.split(/\r?\n/)[0] || "";
  const delim =
    first.split(";").length > first.split(",").length
      ? ";"
      : first.split("\t").length > first.split(",").length
      ? "\t"
      : ",";

  for (let i = 0; i < clean.length; i++) {
    const c = clean[i];
    if (q) {
      if (c === '"') {
        if (clean[i + 1] === '"') {
          cell += '"';
          i++;
        } else {
          q = false;
        }
      } else {
        cell += c;
      }
    } else if (c === '"') {
      q = true;
    } else if (c === delim) {
      row.push(cell);
      cell = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && clean[i + 1] === "\n") i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else {
      cell += c;
    }
  }
  if (cell !== "" || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

function guessMap(headers) {
  const find = (re, not) =>
    headers.findIndex((x) => re.test(x) && !(not && not.test(x)));
  const m = {
    name: find(/name|party|customer|member|client/i),
    phone: find(
      /whats|mobile|phone|contact|cell|number|\bno\b/i,
      /name|invoice|bill|account/i
    ),
    amount: find(/balance|amount|pending|outstanding|due|payable/i, /date/i),
  };
  if (m.name < 0) m.name = 0;
  return m;
}

function phoneOf(raw, ccValue) {
  let d = String(raw || "")
    .replace(/\D/g, "")
    .replace(/^00/, "");
  if (d.length === 11 && d[0] === "0") d = d.slice(1);
  if (d.length === 10) d = String(ccValue || "91").replace(/\D/g, "") + d;
  return { num: d, ok: d.length >= 11 && d.length <= 15 };
}

function amountText(raw) {
  const t = String(raw || "").replace(/rs\.?|inr|₹|,|\s|\/-/gi, "");
  return t !== "" && !isNaN(t)
    ? "₹" + parseFloat(t).toLocaleString("en-IN", { maximumFractionDigits: 2 })
    : String(raw || "");
}

const cellAt = (row, i) => (i >= 0 && i < row.length ? row[i] : "");

export default function App() {
  // Step 1: WAHA & Message Settings (no access token!)
  const [senderPhone, setSenderPhone] = useState("+91 816 956 3052");
  const [wahaUrl, setWahaUrl] = useState("https://mhm-waha.onrender.com");
  const [wahaSession, setWahaSession] = useState("default");
  const [n8nWebhookUrl, setN8nWebhookUrl] = useState("");
  const [tplBody, setTplBody] = useState(DEFAULT_TEMPLATE);
  const [wahaStatus, setWahaStatus] = useState({
    checked: false,
    connected: false,
    status: "Checking...",
    note: "",
  });

  // Step 2: CSV/Excel State
  const [headers, setHeaders] = useState([]);
  const [data, setData] = useState([]);
  const [colMap, setColMap] = useState({ name: 0, phone: 1, amount: 2 });
  const [cc, setCc] = useState("91");
  const [fileLabel, setFileLabel] = useState("or drop it here");
  const [dragOver, setDragOver] = useState(false);

  // Step 3: Sending & Scheduling State
  const [result, setResult] = useState({});
  const [busy, setBusy] = useState(false);
  const stopRef = useRef(false);
  const [testNum, setTestNum] = useState("");
  const [statusMsg, setStatusMsg] = useState({ text: "", err: false });
  const [confirmState, setConfirmState] = useState({
    open: false,
    retry: false,
    viaN8n: false,
  });

  // Automation / Schedule state
  const [scheduleType, setScheduleType] = useState("once");
  const [sendAt, setSendAt] = useState("");
  const [dailyTime, setDailyTime] = useState("10:00");
  const [scheduleMode, setScheduleMode] = useState("waha");
  const [schedules, setSchedules] = useState([]);

  const fileInputRef = useRef(null);
  const tplRef = useRef(null);

  const say = (text, err = false) => setStatusMsg({ text, err });

  const checkWahaStatus = async (urlOverride, sessionOverride) => {
    const targetUrl = urlOverride ?? wahaUrl;
    const targetSession = sessionOverride ?? wahaSession;
    setWahaStatus((prev) => ({ ...prev, status: "Checking...", note: "" }));
    try {
      const qs = new URLSearchParams({
        wahaUrl: targetUrl,
        session: targetSession,
      });
      const res = await fetch(`${API_BASE}/api/waha/status?${qs.toString()}`);
      const j = await res.json();
      setWahaStatus({
        checked: true,
        connected: Boolean(j.connected),
        status: j.status || "UNKNOWN",
        note: j.me?.id ? `Connected: ${j.me.id.replace("@c.us", "")}` : j.note || "",
      });
    } catch {
      setWahaStatus({
        checked: true,
        connected: false,
        status: "BACKEND_OFFLINE",
        note: "Start the backend server to check WAHA",
      });
    }
  };

  const loadSchedules = async () => {
    try {
      const res = await fetch(`${API_BASE}/api/schedules`);
      if (res.ok) {
        const list = await res.json();
        setSchedules(Array.isArray(list) ? list : []);
      }
    } catch {
      // Backend may not be running yet
    }
  };

  useEffect(() => {
    (async () => {
      try {
        const res = await fetch(`${API_BASE}/api/config`);
        if (res.ok) {
          const cfg = await res.json();
          if (cfg.senderPhone) setSenderPhone(cfg.senderPhone);
          if (cfg.wahaUrl) setWahaUrl(cfg.wahaUrl);
          if (cfg.wahaSession) setWahaSession(cfg.wahaSession);
          if (cfg.n8nWebhookUrl) setN8nWebhookUrl(cfg.n8nWebhookUrl);
          checkWahaStatus(cfg.wahaUrl, cfg.wahaSession);
        } else {
          checkWahaStatus();
        }
      } catch {
        checkWahaStatus();
      }
      loadSchedules();
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const takeTable = (rows, fileName) => {
    const cleaned = rows
      .map((r) => r.map((v) => String(v == null ? "" : v).trim()))
      .filter((r) => r.some((v) => v !== ""));

    if (cleaned.length < 2) {
      setFileLabel(
        "That file has no rows under the heading row. Check the file and try again."
      );
      return;
    }

    const width = Math.max(...cleaned.map((r) => r.length));
    const hdrs = Array.from(
      { length: width },
      (_, i) => cleaned[0][i] || `Column ${i + 1}`
    );
    const bodyRows = cleaned
      .slice(1)
      .map((r) => Array.from({ length: width }, (_, i) => r[i] || ""));

    setHeaders(hdrs);
    setData(bodyRows);
    setColMap(guessMap(hdrs));
    setResult({});
    setFileLabel(`${fileName} · ${bodyRows.length} rows`);
    say("");
  };

  const handleFile = (f) => {
    if (!f || busy) return;
    const isCsv = /\.csv$/i.test(f.name) || f.type === "text/csv";
    const reader = new FileReader();
    reader.onerror = () =>
      setFileLabel(
        "Could not read that file. Try saving it again as .xlsx or .csv."
      );

    if (isCsv) {
      reader.onload = () => takeTable(parseCSV(String(reader.result)), f.name);
      reader.readAsText(f);
    } else {
      reader.onload = () => {
        try {
          const wb = XLSX.read(new Uint8Array(reader.result), { type: "array" });
          const sheetRows = XLSX.utils.sheet_to_json(
            wb.Sheets[wb.SheetNames[0]],
            { header: 1, raw: true, defval: "" }
          );
          takeTable(sheetRows, f.name);
        } catch {
          setFileLabel(
            "Could not open that Excel file. Try saving it as CSV and upload the CSV."
          );
        }
      };
      reader.readAsArrayBuffer(f);
    }
  };

  const people = useMemo(() => {
    return data.map((row, i) => {
      const p = phoneOf(cellAt(row, colMap.phone), cc);
      const name = cellAt(row, colMap.name);
      const amount = amountText(cellAt(row, colMap.amount));
      const ok = p.ok && name !== "" && amount !== "";
      return {
        i,
        row,
        p: { name, amount, num: p.num, ok },
      };
    });
  }, [data, colMap, cc]);

  const fillBody = (personObj, rawRow = []) => {
    let text = tplBody
      .replace(/\{\{1\}\}|\{\{name\}\}/gi, personObj.name)
      .replace(/\{\{2\}\}|\{\{amount\}\}|\{\{balance\}\}/gi, personObj.amount);

    headers.forEach((h, idx) => {
      const safeHeader = h.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const val = cellAt(rawRow, idx);
      text = text.replace(new RegExp(`\\{\\{${safeHeader}\\}\\}`, "gi"), val);
    });
    return text;
  };

  const stats = useMemo(() => {
    const bad = people.filter((x) => !x.p.ok).length;
    const sent = people.filter((x) => result[x.i]?.ok).length;
    const fail = people.filter((x) => result[x.i] && !result[x.i].ok).length;
    return { total: people.length, sent, fail, bad };
  }, [people, result]);

  const getPending = (retry) =>
    people.filter((x) =>
      x.p.ok && (retry ? result[x.i] && !result[x.i].ok : !result[x.i])
    );

  const pendingList = getPending(false);
  const firstValid = people.find((x) => x.p.ok);

  const domToWhatsApp = (node) => {
    if (!node) return "";
    if (node.nodeType === Node.TEXT_NODE) {
      return node.nodeValue || "";
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return "";

    const tag = node.tagName.toLowerCase();
    if (tag === "br") return "\n";

    let inner = "";
    node.childNodes.forEach((child, idx) => {
      const childTag =
        child.nodeType === Node.ELEMENT_NODE ? child.tagName.toLowerCase() : "";
      const isBlock = childTag === "div" || childTag === "p";
      if (isBlock && idx > 0 && !inner.endsWith("\n")) {
        inner += "\n";
      }
      inner += domToWhatsApp(child);
    });

    const wrapMarker = (marker, text) => {
      if (!text.trim()) return text;
      const lead = text.match(/^\s*/)[0];
      const trail = text.match(/\s*$/)[0];
      const core = text.slice(lead.length, text.length - trail.length);
      return `${lead}${marker}${core}${marker}${trail}`;
    };

    if (tag === "b" || tag === "strong") return wrapMarker("*", inner);
    if (tag === "i" || tag === "em") return wrapMarker("_", inner);
    if (tag === "s" || tag === "strike" || tag === "del") {
      return wrapMarker("~", inner);
    }
    if (tag === "code") return wrapMarker("```", inner);
    if (tag === "u") {
      return [...inner]
        .map((ch) => (ch === "\n" || ch === "\r" ? ch : ch + "\u0332"))
        .join("");
    }
    return inner;
  };

  const fixWordBoundaries = (text) =>
    text
      .replace(/([A-Za-z0-9])(\*[^*\n]+\*|_[^_\n]+_|~[^~\n]+~)/g, "$1\u200B$2")
      .replace(/(\*[^*\n]+\*|_[^_\n]+_|~[^~\n]+~)([A-Za-z0-9])/g, "$1\u200B$2");

  const syncEditorToTemplate = () => {
    if (!tplRef.current) return;
    const raw = domToWhatsApp(tplRef.current).replace(/\u00A0/g, " ");
    setTplBody(fixWordBoundaries(raw));
  };

  useEffect(() => {
    if (tplRef.current && !tplRef.current.textContent) {
      tplRef.current.textContent = DEFAULT_TEMPLATE;
    }
  }, []);

  const insertToken = (token) => {
    const el = tplRef.current;
    if (!el) {
      setTplBody((prev) => prev + token);
      return;
    }
    el.focus();
    const sel = window.getSelection();
    if (sel && sel.rangeCount > 0 && el.contains(sel.anchorNode)) {
      const range = sel.getRangeAt(0);
      range.deleteContents();
      const textNode = document.createTextNode(token);
      range.insertNode(textNode);
      range.setStartAfter(textNode);
      range.collapse(true);
      sel.removeAllRanges();
      sel.addRange(range);
    } else {
      el.appendChild(document.createTextNode(token));
    }
    syncEditorToTemplate();
  };

  const applyFormat = (type) => {
    const el = tplRef.current;
    if (!el) return;
    el.focus();
    if (type === "bold") document.execCommand("bold", false, null);
    else if (type === "italic") document.execCommand("italic", false, null);
    else if (type === "underline") document.execCommand("underline", false, null);
    else if (type === "strike") document.execCommand("strikeThrough", false, null);
    else if (type === "mono") {
      const sel = window.getSelection();
      const selectedText = sel ? sel.toString() : "";
      document.execCommand(
        "insertHTML",
        false,
        `<code>${selectedText || "code"}</code>`
      );
    }
    syncEditorToTemplate();
  };

  const handleEditorKeyDown = (e) => {
    if (!(e.ctrlKey || e.metaKey)) return;
    const key = e.key.toLowerCase();
    if (key === "b") {
      e.preventDefault();
      applyFormat("bold");
    } else if (key === "i") {
      e.preventDefault();
      applyFormat("italic");
    } else if (key === "u") {
      e.preventDefault();
      applyFormat("underline");
    }
  };

  const renderWhatsAppFormatted = (text) => {
    const parts = [];
    const regex = /(```[^`]+```|\*[^*\n]+\*|_[^_\n]+_|~[^~\n]+~)/g;
    let lastIndex = 0;
    let match;
    let key = 0;
    while ((match = regex.exec(text)) !== null) {
      if (match.index > lastIndex) {
        parts.push(text.slice(lastIndex, match.index));
      }
      const token = match[0];
      if (token.startsWith("```")) {
        parts.push(<code key={key++}>{token.slice(3, -3)}</code>);
      } else if (token.startsWith("*")) {
        parts.push(<strong key={key++}>{token.slice(1, -1)}</strong>);
      } else if (token.startsWith("_")) {
        parts.push(<em key={key++}>{token.slice(1, -1)}</em>);
      } else if (token.startsWith("~")) {
        parts.push(<del key={key++}>{token.slice(1, -1)}</del>);
      }
      lastIndex = regex.lastIndex;
    }
    if (lastIndex < text.length) {
      parts.push(text.slice(lastIndex));
    }
    return parts;
  };

  const sendOne = async (num, message) => {
    try {
      const res = await fetch(`${API_BASE}/api/send`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          phone: num,
          message,
          session: wahaSession.trim() || "default",
          wahaUrl: wahaUrl.trim(),
        }),
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok || !j.ok) {
        return { ok: false, note: j.note || `Server error ${res.status}` };
      }
      return { ok: true, note: j.note || "Sent" };
    } catch {
      return {
        ok: false,
        note: "Could not reach backend server. Make sure backend is running.",
      };
    }
  };

  const runSendQueue = async (list) => {
    setBusy(true);
    stopRef.current = false;
    let done = 0;

    for (const x of list) {
      if (stopRef.current) break;
      say(`Sending ${done + 1} of ${list.length}: ${x.p.name}`);
      const msgText = fillBody(x.p, x.row);
      const r = await sendOne(x.p.num, msgText);
      setResult((prev) => ({ ...prev, [x.i]: r }));
      done++;
      await sleep(500);
    }

    setBusy(false);
    setResult((latest) => {
      const failedCount = list.filter(
        (x) => latest[x.i] && !latest[x.i].ok
      ).length;
      say(
        `${stopRef.current ? "Stopped. " : "Finished. "}${
          done - failedCount
        } sent via WAHA, ${failedCount} failed.${
          failedCount ? " The reason is shown beside each failed row." : ""
        }`,
        failedCount > 0
      );
      return latest;
    });
  };

  const runViaN8n = async (list) => {
    if (!n8nWebhookUrl.trim()) {
      say("Enter your n8n Webhook URL in Step 1 first.", true);
      return;
    }
    setBusy(true);
    say(`Sending ${list.length} contacts to n8n workflow...`);
    try {
      const contacts = list.map((x) => ({
        name: x.p.name,
        phone: x.p.num,
        amount: x.p.amount,
        message: fillBody(x.p, x.row),
      }));
      const res = await fetch(`${API_BASE}/api/send-n8n`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          n8nWebhookUrl: n8nWebhookUrl.trim(),
          session: wahaSession.trim() || "default",
          senderPhone,
          template: tplBody,
          contacts,
        }),
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok || !j.ok) {
        say(`n8n error: ${j.note || res.status}`, true);
      } else {
        const marked = {};
        list.forEach((x) => {
          marked[x.i] = { ok: true, note: "Queued in n8n" };
        });
        setResult((prev) => ({ ...prev, ...marked }));
        say(`Triggered n8n workflow for ${list.length} contacts.`);
      }
    } catch {
      say("Could not reach backend to trigger n8n.", true);
    } finally {
      setBusy(false);
    }
  };

  const handleTestSend = async () => {
    const t = phoneOf(testNum, cc);
    if (!t.ok) {
      say("Enter a valid WhatsApp number for the test.", true);
      return;
    }
    const sample = firstValid || {
      p: { name: "Test Name", amount: "₹1,000" },
      row: [],
    };
    const msgText = fillBody(sample.p, sample.row);
    setBusy(true);
    say(`Sending test to +${t.num} from ${senderPhone}...`);
    const r = await sendOne(t.num, msgText);
    setBusy(false);
    say(
      r.ok
        ? `Test sent via WAHA to +${t.num}. Check that phone.`
        : `Test failed: ${r.note}`,
      !r.ok
    );
  };

  const handleSchedule = async () => {
    const valid = people.filter((x) => x.p.ok);
    if (!valid.length) {
      say("Load a CSV/Excel list with valid rows before scheduling.", true);
      return;
    }
    if (scheduleType === "once" && !sendAt) {
      say("Pick a date and time for the scheduled send.", true);
      return;
    }
    if (scheduleType === "daily" && !dailyTime) {
      say("Pick a daily time for automated reminders.", true);
      return;
    }
    if (scheduleMode === "n8n" && !n8nWebhookUrl.trim()) {
      say("Enter your n8n Webhook URL in Step 1 to schedule via n8n.", true);
      return;
    }

    const contacts = valid.map((x) => ({
      name: x.p.name,
      phone: x.p.num,
      amount: x.p.amount,
      message: fillBody(x.p, x.row),
    }));

    try {
      const res = await fetch(`${API_BASE}/api/schedules`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          contacts,
          recurring: scheduleType === "daily",
          sendAt: scheduleType === "once" ? new Date(sendAt).toISOString() : null,
          dailyTime: scheduleType === "daily" ? dailyTime : null,
          mode: scheduleMode,
          n8nWebhookUrl: n8nWebhookUrl.trim(),
          wahaUrl: wahaUrl.trim(),
          session: wahaSession.trim() || "default",
          senderPhone,
          template: tplBody,
        }),
      });
      const j = await res.json();
      if (!res.ok || !j.ok) {
        say(j.note || "Could not create schedule.", true);
      } else {
        say(
          scheduleType === "daily"
            ? `Automated daily reminder scheduled at ${dailyTime} for ${contacts.length} people.`
            : `Scheduled ${contacts.length} messages for ${new Date(sendAt).toLocaleString()}.`
        );
        loadSchedules();
      }
    } catch {
      say("Could not reach backend server to save schedule.", true);
    }
  };

  const cancelSchedule = async (id) => {
    try {
      await fetch(`${API_BASE}/api/schedules/${id}`, { method: "DELETE" });
      loadSchedules();
    } catch {
      // ignore
    }
  };

  const downloadReport = () => {
    const q = (v) => `"${String(v).replace(/"/g, '""')}"`;
    const lines = ["Name,WhatsApp,Balance,Status,Detail"].concat(
      people.map((x) => {
        const r = result[x.i];
        return [
          x.p.name,
          x.p.num ? `+${x.p.num}` : cellAt(x.row, colMap.phone),
          x.p.amount,
          !x.p.ok
            ? "Check row"
            : !r
            ? "Not sent"
            : r.ok
            ? "Sent"
            : "Failed",
          r ? r.note : "",
        ]
          .map(q)
          .join(",");
      })
    );
    const a = document.createElement("a");
    a.href = URL.createObjectURL(
      new Blob(["\uFEFF" + lines.join("\r\n")], { type: "text/csv" })
    );
    a.download = "whatsapp-reminder-report.csv";
    document.body.appendChild(a);
    a.click();
    a.remove();
  };

  return (
    <>
      <header className="top">
        <h1>WhatsApp automatic balance reminders</h1>
        <p>
          Upload any CSV or Excel list, customize your dynamic message, and send
          reminders automatically from your connected WhatsApp number{" "}
          <b>{senderPhone}</b> via WAHA &amp; n8n.
        </p>
      </header>

      <main className="wrap">
        <div className="col">
          {/* STEP 1 */}
          <section className="card">
            <h2>
              <span>STEP 1</span>Connect your WhatsApp number (WAHA)
            </h2>
            <p className="hint">
              Messages are sent from your active WAHA session—no Meta Access
              Token required.
            </p>

            <div className="status-bar">
              <div>
                <b>WAHA Session:</b>{" "}
                <span
                  className={`pill ${
                    wahaStatus.connected ? "sent" : "fail"
                  }`}
                >
                  {wahaStatus.status}
                </span>
                {wahaStatus.note && (
                  <span className="hint" style={{ marginLeft: 8 }}>
                    {wahaStatus.note}
                  </span>
                )}
              </div>
              <button
                type="button"
                className="btn sm"
                onClick={() => checkWahaStatus()}
              >
                Refresh status
              </button>
            </div>

            <div className="fields">
              <label>
                Sender WhatsApp number
                <input
                  type="text"
                  value={senderPhone}
                  onChange={(e) => setSenderPhone(e.target.value)}
                  placeholder="+91 816 956 3052"
                />
              </label>
              <label>
                WAHA session name
                <input
                  type="text"
                  value={wahaSession}
                  onChange={(e) => setWahaSession(e.target.value)}
                  placeholder="default"
                />
              </label>
              <label className="wide">
                WAHA server URL
                <input
                  type="text"
                  value={wahaUrl}
                  onChange={(e) => setWahaUrl(e.target.value)}
                  placeholder="https://mhm-waha.onrender.com"
                />
              </label>
              <label className="wide">
                n8n Webhook URL (optional, for n8n workflow)
                <input
                  type="text"
                  value={n8nWebhookUrl}
                  onChange={(e) => setN8nWebhookUrl(e.target.value)}
                  placeholder="http://localhost:5678/webhook/whatsapp-reminder"
                />
              </label>
            </div>

            <div style={{ marginTop: 14 }}>
              <label>
                Editable dynamic message ({"{{1}}"} = Name, {"{{2}}"} = Balance
                amount)
              </label>
              <div className="fmt-toolbar" role="toolbar" aria-label="Message formatting">
                <button
                  type="button"
                  className="fmt-btn"
                  title="Bold (Ctrl+B)"
                  onClick={() => applyFormat("bold")}
                >
                  <b>B</b>
                </button>
                <button
                  type="button"
                  className="fmt-btn"
                  title="Italic (Ctrl+I)"
                  onClick={() => applyFormat("italic")}
                >
                  <i>I</i>
                </button>
                <button
                  type="button"
                  className="fmt-btn"
                  title="Underline (Ctrl+U)"
                  onClick={() => applyFormat("underline")}
                >
                  <u>U</u>
                </button>
                <button
                  type="button"
                  className="fmt-btn"
                  title="Strikethrough"
                  onClick={() => applyFormat("strike")}
                >
                  <s>S</s>
                </button>
                <span className="fmt-sep" />
                <button
                  type="button"
                  className="fmt-btn"
                  title="Monospace"
                  onClick={() => applyFormat("mono")}
                >
                  {"</>"}
                </button>
                <span className="fmt-hint">Select text &amp; click format</span>
              </div>
              <div
                ref={tplRef}
                className="tpl-editor-rich"
                contentEditable
                suppressContentEditableWarning
                onInput={syncEditorToTemplate}
                onKeyDown={handleEditorKeyDown}
              />
              <div className="chips">
                <span className="hint" style={{ margin: 0 }}>
                  Insert variable:
                </span>
                <button
                  type="button"
                  className="chip"
                  onClick={() => insertToken("{{1}}")}
                >
                  + {"{{1}}"} Name
                </button>
                <button
                  type="button"
                  className="chip"
                  onClick={() => insertToken("{{2}}")}
                >
                  + {"{{2}}"} Balance
                </button>
                {headers.map((h) => (
                  <button
                    key={h}
                    type="button"
                    className="chip"
                    onClick={() => insertToken(`{{${h}}}`)}
                  >
                    + {`{{${h}}}`}
                  </button>
                ))}
              </div>
            </div>
          </section>

          {/* STEP 2 */}
          <section className="card">
            <h2>
              <span>STEP 2</span>Load your list
            </h2>
            <p className="hint">
              CSV or Excel with columns for name, WhatsApp number and balance
              amount. The first row must be the headings.
            </p>
            <div
              className={`drop${dragOver ? " over" : ""}`}
              onDragEnter={(e) => {
                e.preventDefault();
                setDragOver(true);
              }}
              onDragOver={(e) => {
                e.preventDefault();
                setDragOver(true);
              }}
              onDragLeave={(e) => {
                e.preventDefault();
                setDragOver(false);
              }}
              onDrop={(e) => {
                e.preventDefault();
                setDragOver(false);
                handleFile(e.dataTransfer.files[0]);
              }}
            >
              <input
                ref={fileInputRef}
                type="file"
                accept=".csv,.xlsx,.xls,text/csv"
                hidden
                onChange={(e) => {
                  handleFile(e.target.files[0]);
                  e.target.value = "";
                }}
              />
              <button
                className="btn primary"
                type="button"
                onClick={() => fileInputRef.current?.click()}
              >
                Choose file
              </button>
              <span className="filename">{fileLabel}</span>
            </div>

            <pre>
              {`Name,WhatsApp Number,Balance Amount
Example Person A,9000000001,12500
Example Person B,9000000002,4800`}
            </pre>

            <div className="fields">
              <label>
                Name column
                <select
                  value={colMap.name}
                  onChange={(e) => {
                    if (busy) return;
                    setColMap((m) => ({ ...m, name: +e.target.value }));
                    setResult({});
                  }}
                >
                  {colMap.name < 0 && <option value="-1">Choose a column</option>}
                  {headers.map((h, i) => (
                    <option key={i} value={i}>
                      {h}
                    </option>
                  ))}
                </select>
              </label>

              <label>
                WhatsApp number column
                <select
                  value={colMap.phone}
                  onChange={(e) => {
                    if (busy) return;
                    setColMap((m) => ({ ...m, phone: +e.target.value }));
                    setResult({});
                  }}
                >
                  {colMap.phone < 0 && (
                    <option value="-1">Choose a column</option>
                  )}
                  {headers.map((h, i) => (
                    <option key={i} value={i}>
                      {h}
                    </option>
                  ))}
                </select>
              </label>

              <label>
                Balance amount column
                <select
                  value={colMap.amount}
                  onChange={(e) => {
                    if (busy) return;
                    setColMap((m) => ({ ...m, amount: +e.target.value }));
                    setResult({});
                  }}
                >
                  {colMap.amount < 0 && (
                    <option value="-1">Choose a column</option>
                  )}
                  {headers.map((h, i) => (
                    <option key={i} value={i}>
                      {h}
                    </option>
                  ))}
                </select>
              </label>

              <label>
                Country code for 10-digit numbers
                <input
                  type="text"
                  inputMode="numeric"
                  value={cc}
                  onChange={(e) => {
                    if (!busy) setCc(e.target.value);
                  }}
                />
              </label>
            </div>
          </section>
        </div>

        <div className="col">
          {/* STEP 3 */}
          <section className="card">
            <h2>
              <span>STEP 3</span>Send &amp; Automate
            </h2>
            <div className="stats">
              <div className="stat">
                <b>{stats.total}</b>
                <small>people</small>
              </div>
              <div className="stat">
                <b>{stats.sent}</b>
                <small>sent</small>
              </div>
              <div className="stat">
                <b>{stats.fail}</b>
                <small>failed</small>
              </div>
              <div className="stat">
                <b>{stats.bad}</b>
                <small>numbers to fix</small>
              </div>
            </div>

            <div className="preview">
              {firstValid
                ? renderWhatsAppFormatted(fillBody(firstValid.p, firstValid.row))
                : people.length
                ? "No row has a name, a valid number and an amount yet."
                : "Load a list to see the live message preview."}
            </div>

            <div className="test">
              <label>
                Send a test to this number first
                <input
                  type="text"
                  inputMode="tel"
                  placeholder="Your own WhatsApp number"
                  value={testNum}
                  onChange={(e) => setTestNum(e.target.value)}
                />
              </label>
              <button
                className="btn"
                type="button"
                disabled={busy}
                onClick={handleTestSend}
              >
                Send test
              </button>
            </div>

            <div className="bar">
              <button
                className="btn primary big"
                type="button"
                disabled={busy || pendingList.length === 0}
                onClick={() =>
                  setConfirmState({ open: true, retry: false, viaN8n: false })
                }
              >
                {pendingList.length
                  ? `Send to ${pendingList.length} ${
                      pendingList.length === 1 ? "person" : "people"
                    }`
                  : "Send to everyone"}
              </button>

              {n8nWebhookUrl.trim() && (
                <button
                  className="btn"
                  type="button"
                  disabled={busy || pendingList.length === 0}
                  onClick={() =>
                    setConfirmState({ open: true, retry: false, viaN8n: true })
                  }
                >
                  Send via n8n
                </button>
              )}

              {busy && (
                <button
                  className="btn"
                  type="button"
                  onClick={() => {
                    stopRef.current = true;
                    say("Stopping after the current message.");
                  }}
                >
                  Stop
                </button>
              )}

              {!busy && stats.fail > 0 && (
                <button
                  className="btn"
                  type="button"
                  onClick={() =>
                    setConfirmState({ open: true, retry: true, viaN8n: false })
                  }
                >
                  Retry failed
                </button>
              )}

              <button
                className="btn"
                type="button"
                disabled={people.length === 0}
                onClick={downloadReport}
              >
                Download report
              </button>
            </div>

            {confirmState.open && (
              <div className="confirm">
                <span>
                  This sends {getPending(confirmState.retry).length} WhatsApp{" "}
                  {getPending(confirmState.retry).length === 1
                    ? "message"
                    : "messages"}{" "}
                  now from <b>{senderPhone}</b>{" "}
                  {confirmState.viaN8n ? "via n8n workflow" : "via WAHA"}.
                </span>
                <button
                  className="btn primary"
                  type="button"
                  onClick={() => {
                    const list = getPending(confirmState.retry);
                    const viaN8n = confirmState.viaN8n;
                    setConfirmState({ open: false, retry: false, viaN8n: false });
                    if (!busy && list.length) {
                      if (viaN8n) runViaN8n(list);
                      else runSendQueue(list);
                    }
                  }}
                >
                  Yes, send now
                </button>
                <button
                  className="btn"
                  type="button"
                  onClick={() =>
                    setConfirmState({ open: false, retry: false, viaN8n: false })
                  }
                >
                  Cancel
                </button>
              </div>
            )}

            {statusMsg.text && (
              <div className={`msg${statusMsg.err ? " err" : ""}`}>
                {statusMsg.text}
              </div>
            )}

            {/* Automated Time Scheduling */}
            <div className="schedule-box">
              <div style={{ fontWeight: 600, fontSize: 14 }}>
                Automated Time Schedule
              </div>
              <p className="hint" style={{ marginTop: 2 }}>
                Schedule these messages to go automatically at a specific time
                or daily.
              </p>
              <div className="schedule-row">
                <label>
                  Frequency
                  <select
                    value={scheduleType}
                    onChange={(e) => setScheduleType(e.target.value)}
                  >
                    <option value="once">One-time date &amp; time</option>
                    <option value="daily">Daily at fixed time</option>
                  </select>
                </label>

                {scheduleType === "once" ? (
                  <label>
                    Date &amp; time
                    <input
                      type="datetime-local"
                      value={sendAt}
                      onChange={(e) => setSendAt(e.target.value)}
                    />
                  </label>
                ) : (
                  <label>
                    Daily time
                    <input
                      type="time"
                      value={dailyTime}
                      onChange={(e) => setDailyTime(e.target.value)}
                    />
                  </label>
                )}

                <label>
                  Send engine
                  <select
                    value={scheduleMode}
                    onChange={(e) => setScheduleMode(e.target.value)}
                  >
                    <option value="waha">Direct WAHA</option>
                    <option value="n8n">n8n Webhook</option>
                  </select>
                </label>

                <button
                  type="button"
                  className="btn"
                  disabled={busy || people.filter((x) => x.p.ok).length === 0}
                  onClick={handleSchedule}
                >
                  Schedule
                </button>
              </div>

              {schedules.length > 0 && (
                <div style={{ marginTop: 10 }}>
                  {schedules.slice(0, 5).map((job) => (
                    <div key={job.id} className="job-item">
                      <div>
                        <b>
                          {job.recurring
                            ? `Daily at ${job.dailyTime}`
                            : new Date(job.sendAt).toLocaleString()}
                        </b>{" "}
                        · {job.contacts?.length || 0} people ({job.mode}) ·{" "}
                        <span className="pill wait">{job.status}</span>
                        {job.lastResult && (
                          <div className="hint" style={{ marginTop: 2 }}>
                            {job.lastResult}
                          </div>
                        )}
                      </div>
                      <button
                        type="button"
                        className="btn sm"
                        onClick={() => cancelSchedule(job.id)}
                      >
                        Remove
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </section>

          {/* PEOPLE LIST */}
          <section className="card">
            <h2>People</h2>
            <div className="rows">
              {!people.length ? (
                <div className="hint">
                  Your list will appear here after you load a file.
                </div>
              ) : (
                people.map((x) => {
                  const r = result[x.i];
                  const pillClass = !x.p.ok
                    ? "bad"
                    : !r
                    ? "wait"
                    : r.ok
                    ? "sent"
                    : "fail";
                  const pillText = !x.p.ok
                    ? "Check row"
                    : !r
                    ? "Waiting"
                    : r.ok
                    ? "Sent"
                    : "Failed";
                  const sub =
                    r && !r.ok
                      ? r.note
                      : x.p.num
                      ? `+${x.p.num}`
                      : cellAt(x.row, colMap.phone) || "No number";

                  return (
                    <div key={x.i} className="row">
                      <div className="who">
                        <b>{x.p.name || "No name"}</b>
                        <small>{sub}</small>
                      </div>
                      <div className="amt">{x.p.amount}</div>
                      <div>
                        <span className={`pill ${pillClass}`}>{pillText}</span>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </section>
        </div>
      </main>
    </>
  );
}
