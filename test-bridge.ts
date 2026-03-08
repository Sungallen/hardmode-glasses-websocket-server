/**
 * Standalone test bridge server — serves sunflower test images on port 7001
 * without needing Mentra glasses connected.
 *
 * Also receives GOTO/context commands from core_loop.py (POST /command)
 * and streams them to the browser via SSE (/events).
 *
 * Usage:
 *   bun run test-bridge.ts
 *
 * Then:
 *   Open http://localhost:7001 in browser
 *   python core_loop.py --bridge http://localhost:7001 \
 *     --http-agents http://localhost:7001
 */

import express from "express";
import http from "http";
import fs from "fs";
import path from "path";

const PORT = parseInt(process.env.BRIDGE_PORT || "7001", 10);
const GLASSES_USER = process.env.GLASSES_USER || "a0975671396@gmail.com";
const DISK_FRAME_PATH = path.join(import.meta.dir, GLASSES_USER, "latest.jpg");
const DISK_FRAME_MAX_AGE_MS = 10_000; // fall back to demo if file older than 10s

/** Read live glasses frame from disk if fresh, otherwise null. */
function getDiskFrame(): Buffer | null {
  try {
    const stat = fs.statSync(DISK_FRAME_PATH);
    if (Date.now() - stat.mtimeMs < DISK_FRAME_MAX_AGE_MS) {
      return fs.readFileSync(DISK_FRAME_PATH);
    }
  } catch {}
  return null;
}

// --- Test images (fallback for demo mode) ---
const testImages: { buffer: Buffer; name: string }[] = [];

const customImage = process.env.TEST_IMAGE;
if (customImage) {
  testImages.push({
    buffer: fs.readFileSync(customImage),
    name: path.basename(customImage),
  });
} else {
  const candidates = ["test_sunflower.jpg", "test_sunflower_field.jpg"];
  for (const filename of candidates) {
    const filepath = path.join(import.meta.dir, filename);
    if (fs.existsSync(filepath)) {
      testImages.push({ buffer: fs.readFileSync(filepath), name: filename });
    }
  }
}

if (testImages.length === 0) {
  console.error("No test images found. Place test_sunflower.jpg in project root or set TEST_IMAGE env var.");
  process.exit(1);
}

console.log(`Loaded ${testImages.length} test image(s): ${testImages.map((i) => i.name).join(", ")}`);

// 30 seconds per image — matches demo script scene timing (0-30s, 30-60s)
const IMAGE_HOLD_MS = 30_000;

function getCurrentImage(): { buffer: Buffer; name: string } {
  const idx = Math.floor(Date.now() / IMAGE_HOLD_MS) % testImages.length;
  return testImages[idx];
}

// --- SSE event streaming ---
type SSEClient = { id: number; res: any };
let sseClientId = 0;
const sseClients: SSEClient[] = [];

function broadcastSSE(event: string, data: any) {
  const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const client of sseClients) {
    client.res.write(payload);
  }
}

// --- Express app ---
const app = express();
app.use(express.json({ limit: "10mb" }));

// SSE endpoint — browser subscribes to this for live events
app.get("/events", (_req: any, res: any) => {
  res.set({
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache",
    Connection: "keep-alive",
  });
  res.flushHeaders();

  const client: SSEClient = { id: ++sseClientId, res };
  sseClients.push(client);
  console.log(`[SSE] Client ${client.id} connected (${sseClients.length} total)`);

  res.write(`event: connected\ndata: ${JSON.stringify({ id: client.id })}\n\n`);

  (_req as any).on("close", () => {
    const idx = sseClients.indexOf(client);
    if (idx !== -1) sseClients.splice(idx, 1);
    console.log(`[SSE] Client ${client.id} disconnected (${sseClients.length} total)`);
  });
});

// POST /command — receives GOTO/context/system commands from core_loop.py
// Matches the CommandBus HTTP fallback contract: topic in X-Reachy-Topic header
app.post("/command", (req: any, res: any) => {
  const topic = req.headers["x-reachy-topic"] || "unknown";
  const payload = req.body;

  const ts = new Date().toLocaleTimeString();
  console.log(`[${ts}] ${topic}: ${payload.type} ${payload.object ? "→ " + payload.object : ""}`);

  // Forward to SSE clients
  broadcastSSE("command", { topic, ...payload, _receivedAt: new Date().toISOString() });

  res.json({ status: "ok" });
});

// POST /log — arbitrary log messages from agents or scripts
app.post("/log", (req: any, res: any) => {
  const payload = req.body;
  const ts = new Date().toLocaleTimeString();
  console.log(`[${ts}] LOG: ${payload.agent || "?"} — ${payload.message || JSON.stringify(payload)}`);

  broadcastSSE("log", { ...payload, _receivedAt: new Date().toISOString() });
  res.json({ status: "ok" });
});

// --- Bridge endpoints ---
app.get("/status", (_req, res) => {
  const diskFrame = getDiskFrame();
  res.json({ status: "ok", source: diskFrame ? "glasses" : "demo" });
});

app.get("/photo", (_req, res) => {
  // Try live glasses frame from disk first
  const diskFrame = getDiskFrame();
  if (diskFrame) {
    res.set("Content-Type", "image/jpeg");
    res.set("Cache-Control", "no-cache, no-store");
    res.set("X-Frame-Source", "glasses");
    res.send(diskFrame);
    return;
  }
  // Fallback: static demo images
  const { buffer } = getCurrentImage();
  res.set("Content-Type", "image/jpeg");
  res.set("Cache-Control", "no-cache, no-store");
  res.set("X-Frame-Source", "demo");
  res.send(buffer);
});

// --- Dashboard viewer ---
app.get("/", (_req, res) => {
  res.set("Content-Type", "text/html");
  res.send(VIEWER_HTML);
});

const VIEWER_HTML = `<!DOCTYPE html>
<html><head>
<title>Glasses Bridge — Dashboard</title>
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body { background: #0d1117; color: #c9d1d9; font-family: 'SF Mono', 'Menlo', monospace; height: 100vh; display: flex; flex-direction: column; }
  header { padding: 12px 20px; background: #161b22; border-bottom: 1px solid #30363d; display: flex; align-items: center; gap: 16px; }
  header h1 { font-size: 14px; color: #58a6ff; font-weight: 600; }
  header .status { font-size: 12px; color: #8b949e; }
  header .status.ok { color: #3fb950; }
  .main { flex: 1; display: flex; overflow: hidden; }

  /* Left panel — camera feed */
  .camera-panel { width: 45%; display: flex; flex-direction: column; border-right: 1px solid #30363d; }
  .camera-panel h2 { font-size: 11px; text-transform: uppercase; letter-spacing: 1px; color: #8b949e; padding: 10px 16px; background: #161b22; border-bottom: 1px solid #30363d; }
  .camera-feed { flex: 1; display: flex; align-items: center; justify-content: center; padding: 16px; background: #010409; }
  .camera-feed img { max-width: 100%; max-height: 100%; border-radius: 6px; border: 1px solid #30363d; }
  .camera-info { padding: 8px 16px; font-size: 11px; color: #8b949e; background: #161b22; border-top: 1px solid #30363d; }

  /* Right panel — logs */
  .log-panel { flex: 1; display: flex; flex-direction: column; }
  .log-panel h2 { font-size: 11px; text-transform: uppercase; letter-spacing: 1px; color: #8b949e; padding: 10px 16px; background: #161b22; border-bottom: 1px solid #30363d; }

  /* Claude Vision section */
  .vision-section { border-bottom: 1px solid #30363d; max-height: 35%; overflow-y: auto; }
  .vision-card { margin: 10px 16px; padding: 12px; background: #1c2333; border: 1px solid #2d4a7a; border-radius: 6px; }
  .vision-card .label { font-size: 10px; text-transform: uppercase; letter-spacing: 1px; color: #58a6ff; margin-bottom: 6px; }
  .vision-card .object-name { font-size: 18px; font-weight: 700; color: #f0f6fc; }
  .vision-card .description { font-size: 12px; color: #8b949e; margin-top: 4px; }
  .vision-card .meta { font-size: 11px; color: #6e7681; margin-top: 8px; display: flex; gap: 12px; flex-wrap: wrap; }
  .vision-card .meta span { background: #21262d; padding: 2px 8px; border-radius: 3px; }
  .vision-empty { padding: 20px 16px; color: #484f58; font-size: 12px; text-align: center; }

  /* Log stream */
  .log-stream { flex: 1; overflow-y: auto; padding: 8px 0; }
  .log-entry { padding: 4px 16px; font-size: 12px; line-height: 1.6; border-left: 3px solid transparent; }
  .log-entry:hover { background: #161b22; }
  .log-entry .ts { color: #484f58; }
  .log-entry .topic { font-weight: 600; }
  .log-entry.goto { border-left-color: #f0883e; }
  .log-entry.goto .topic { color: #f0883e; }
  .log-entry.context { border-left-color: #a371f7; }
  .log-entry.context .topic { color: #a371f7; }
  .log-entry.event { border-left-color: #3fb950; }
  .log-entry.event .topic { color: #3fb950; }
  .log-entry.log { border-left-color: #8b949e; }
  .log-entry.log .topic { color: #8b949e; }
  .log-entry.system { border-left-color: #f85149; }
  .log-entry.system .topic { color: #f85149; }
  .log-empty { padding: 20px 16px; color: #484f58; font-size: 12px; text-align: center; }
</style>
</head><body>

<header>
  <h1>Glasses Bridge Dashboard</h1>
  <div class="status" id="sse-status">Connecting...</div>
  <div class="status" id="frame-info">—</div>
</header>

<div class="main">
  <div class="camera-panel">
    <h2>Camera Feed</h2>
    <div class="camera-feed"><img id="frame" /></div>
    <div class="camera-info" id="camera-info">Polling /photo...</div>
  </div>

  <div class="log-panel">
    <h2>Claude Vision</h2>
    <div class="vision-section" id="vision-section">
      <div class="vision-empty" id="vision-empty">Waiting for Claude Vision analysis...</div>
    </div>

    <h2>Agent Activity</h2>
    <div class="log-stream" id="log-stream">
      <div class="log-empty" id="log-empty">Waiting for commands and events...</div>
    </div>
  </div>
</div>

<script>
const img = document.getElementById('frame');
const cameraInfo = document.getElementById('camera-info');
const sseStatus = document.getElementById('sse-status');
const frameInfo = document.getElementById('frame-info');
const visionSection = document.getElementById('vision-section');
const visionEmpty = document.getElementById('vision-empty');
const logStream = document.getElementById('log-stream');
const logEmpty = document.getElementById('log-empty');

// --- Frame polling ---
let frameCount = 0;
const started = Date.now();

async function pollFrame() {
  try {
    const res = await fetch('/photo');
    if (res.ok) {
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const old = img.src;
      img.src = url;
      if (old.startsWith('blob:')) URL.revokeObjectURL(old);
      frameCount++;
      const elapsed = ((Date.now() - started) / 1000).toFixed(0);
      cameraInfo.textContent = 'Frame #' + frameCount + ' | ' + elapsed + 's elapsed';
      frameInfo.textContent = (blob.size / 1024).toFixed(0) + ' KB';
    }
  } catch {}
  setTimeout(pollFrame, 500);
}
pollFrame();

// --- SSE event stream ---
function connectSSE() {
  const es = new EventSource('/events');

  es.addEventListener('connected', (e) => {
    sseStatus.textContent = 'Connected';
    sseStatus.className = 'status ok';
  });

  es.addEventListener('command', (e) => {
    const data = JSON.parse(e.data);
    if (logEmpty) logEmpty.remove();

    // GOTO commands have Claude Vision results
    if (data.type === 'goto') {
      if (visionEmpty) visionEmpty.remove();
      renderVisionCard(data);
    }

    addLogEntry(data);
  });

  es.addEventListener('log', (e) => {
    const data = JSON.parse(e.data);
    if (logEmpty) logEmpty.remove();
    addLogEntry({ type: 'log', ...data });
  });

  es.onerror = () => {
    sseStatus.textContent = 'Reconnecting...';
    sseStatus.className = 'status';
  };
}
connectSSE();

// --- Render Claude Vision card ---
function renderVisionCard(data) {
  const card = document.createElement('div');
  card.className = 'vision-card';

  let actionsHtml = '';
  if (data.suggested_actions && data.suggested_actions.length) {
    actionsHtml = '<span>Try: ' + data.suggested_actions.join(', ') + '</span>';
  }

  card.innerHTML =
    '<div class="label">Claude Vision — Interaction #' + (data.interaction_id || '?') + '</div>' +
    '<div class="object-name">' + esc(data.object || 'Unknown') + '</div>' +
    '<div class="description">' + esc(data.description || '') + '</div>' +
    '<div class="meta">' +
      '<span>' + esc(data.category || '') + '</span>' +
      '<span>' + esc(data.location_hint || '') + '</span>' +
      '<span>' + (data.focus_duration ? data.focus_duration.toFixed(1) + 's focus' : '') + '</span>' +
      actionsHtml +
    '</div>';

  visionSection.prepend(card);

  // Keep max 10 cards
  while (visionSection.children.length > 10) {
    visionSection.lastChild.remove();
  }
}

// --- Add log entry ---
function addLogEntry(data) {
  const entry = document.createElement('div');
  const type = data.type || 'log';
  entry.className = 'log-entry ' + type;

  const ts = data._receivedAt ? new Date(data._receivedAt).toLocaleTimeString() : new Date().toLocaleTimeString();
  const topic = data.topic || type;

  let detail = '';
  if (type === 'goto') {
    detail = data.object + (data.source ? ' (from ' + data.source + ')' : '');
  } else if (type === 'context') {
    detail = 'scene: ' + (data.scene_id || '?');
  } else if (type === 'shutdown') {
    detail = 'System shutdown';
  } else if (data.agent) {
    detail = data.agent + ': ' + (data.message || data.event || JSON.stringify(data));
  } else if (data.message) {
    detail = data.message;
  } else {
    detail = JSON.stringify(data).slice(0, 120);
  }

  entry.innerHTML = '<span class="ts">' + ts + '</span> <span class="topic">[' + esc(topic) + ']</span> ' + esc(detail);
  logStream.prepend(entry);

  // Keep max 200 entries
  while (logStream.children.length > 200) {
    logStream.lastChild.remove();
  }
}

function esc(s) { const d = document.createElement('div'); d.textContent = s; return d.innerHTML; }
</script>
</body></html>`;

const server = http.createServer(app);
server.listen(PORT, () => {
  console.log(`Test bridge server at http://localhost:${PORT}`);
  console.log(`  GET  /        → Dashboard viewer`);
  console.log(`  GET  /status  → {"status": "ok"}`);
  console.log(`  GET  /photo   → JPEG (30s per image, matches demo scenes)`);
  console.log(`  GET  /events  → SSE stream`);
  console.log(`  POST /command → Receive GOTO/context commands`);
  console.log(`  POST /log     → Receive log messages`);
});
