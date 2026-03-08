import express from "express";
import http from "http";
import fs from "fs";
import path from "path";
import { WebSocketServer } from "ws";
import { AppServer, AppSession } from "@mentra/sdk";
import { FrameBridgeManager, createBridgeServer } from "./frame-bridge";

const GLASSES_USER = process.env.GLASSES_USER || "a0975671396@gmail.com";

const app = express();
app.use(express.static("public"));

const server = http.createServer(app);
const wss = new WebSocketServer({ server });

function broadcast(obj: any) {
  const msg = JSON.stringify(obj);
  for (const client of wss.clients) {
    if (client.readyState === 1) client.send(msg);
  }
}

const bridgeManager = new FrameBridgeManager(
  parseInt(process.env.BRIDGE_FRAME_INTERVAL_MS || "500", 10)
);

class MyMentraApp extends AppServer {
  constructor() {
    super({
      packageName: process.env.PACKAGE_NAME!,
      apiKey: process.env.MENTRAOS_API_KEY!,
      port: 0, // let Express own the port if needed
    });
  }

  protected async onSession(session: AppSession): Promise<void> {
    session.layouts.showTextWall("Camera app ready");

    // Create user folder for storing frames
    const userDir = path.resolve(GLASSES_USER);
    fs.mkdirSync(userDir, { recursive: true });
    const latestPath = path.join(userDir, "latest.jpg");
    console.log(`[Glasses] Saving frames to ${latestPath}`);

    session.camera?.onFrame?.((frame: any) => {
      // Broadcast to WebSocket clients
      broadcast({
        type: "frame",
        mimeType: frame.mimeType ?? "image/jpeg",
        data: frame.dataBase64,
      });

      if (frame.dataBase64) {
        const buffer = Buffer.from(frame.dataBase64, "base64");

        // Save to disk: {email}/latest.jpg
        fs.writeFile(latestPath, buffer, (err) => {
          if (err) console.warn(`[Glasses] Write failed: ${err.message}`);
        });

        // Store in bridge for HTTP polling by core_loop.py
        bridgeManager.storeFrame(buffer, frame.mimeType ?? "image/jpeg");
      }
    });

    session.camera?.start?.();

    // Start bridge frame capture (uses requestPhoto on a timer)
    bridgeManager.setSession(session);
  }
}

const mentraApp = new MyMentraApp();

server.listen(3000, async () => {
  console.log("UI at http://localhost:3000");
  await mentraApp.start();
});

// Bridge HTTP server for core_loop.py integration
const BRIDGE_PORT = parseInt(process.env.BRIDGE_PORT || "7001", 10);
const BRIDGE_ENABLED = process.env.BRIDGE_ENABLED !== "false";

if (BRIDGE_ENABLED) {
  const bridgeServer = createBridgeServer(bridgeManager);
  bridgeServer.listen(BRIDGE_PORT, () => {
    console.log(`Bridge server at http://localhost:${BRIDGE_PORT}`);
    console.log(`  core_loop.py: python core_loop.py --bridge http://localhost:${BRIDGE_PORT}`);
  });
}