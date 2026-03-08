import express from "express";
import http from "http";
import type { AppSession } from "@mentra/sdk";

interface LatestFrame {
  buffer: Buffer;
  mimeType: string;
  timestamp: number;
}

export class FrameBridgeManager {
  private latestFrame: LatestFrame | null = null;
  private captureInterval: ReturnType<typeof setInterval> | null = null;
  private capturing = false;
  private session: AppSession | null = null;
  private intervalMs: number;

  constructor(intervalMs: number = 500) {
    this.intervalMs = intervalMs;
  }

  setSession(session: AppSession): void {
    this.clearSession();
    this.session = session;
    this.start();
  }

  clearSession(): void {
    this.stop();
    this.session = null;
    this.latestFrame = null;
  }

  private start(): void {
    if (this.captureInterval) return;
    this.captureInterval = setInterval(() => {
      void this.captureOne();
    }, this.intervalMs);
    console.log(
      `[FrameBridge] Started capture (~${(1000 / this.intervalMs).toFixed(1)} FPS)`
    );
  }

  private async captureOne(): Promise<void> {
    if (this.capturing || !this.session) return;
    this.capturing = true;
    try {
      const photo = await (this.session as any).camera.requestPhoto();
      this.latestFrame = {
        buffer: photo.buffer,
        mimeType: photo.mimeType ?? "image/jpeg",
        timestamp: Date.now(),
      };
    } catch (err) {
      console.warn(
        `[FrameBridge] Capture failed:`,
        err instanceof Error ? err.message : err
      );
    } finally {
      this.capturing = false;
    }
  }

  /** Store a frame directly (used as fallback when requestPhoto isn't available) */
  storeFrame(buffer: Buffer, mimeType: string = "image/jpeg"): void {
    this.latestFrame = { buffer, mimeType, timestamp: Date.now() };
  }

  getLatestFrame(): LatestFrame | null {
    return this.latestFrame;
  }

  isReady(): boolean {
    return this.session !== null && this.latestFrame !== null;
  }

  private stop(): void {
    if (this.captureInterval) {
      clearInterval(this.captureInterval);
      this.captureInterval = null;
      console.log(`[FrameBridge] Stopped capture`);
    }
  }

  destroy(): void {
    this.clearSession();
  }
}

export function createBridgeServer(bridge: FrameBridgeManager): http.Server {
  const app = express();

  app.get("/status", (_req, res) => {
    if (bridge.isReady()) {
      res.json({ status: "ok" });
    } else {
      res.status(503).json({ status: bridge.getLatestFrame() ? "no_session" : "waiting_for_frame" });
    }
  });

  app.get("/photo", (_req, res) => {
    const frame = bridge.getLatestFrame();
    if (!frame) {
      res.status(503).send("No frame available");
      return;
    }
    res.set("Content-Type", frame.mimeType);
    res.set("Cache-Control", "no-cache, no-store");
    res.send(frame.buffer);
  });

  return http.createServer(app);
}
