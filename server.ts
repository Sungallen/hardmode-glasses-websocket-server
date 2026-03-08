import express from "express";
import http from "http";
import { WebSocketServer } from "ws";
import { AppServer, AppSession } from "@mentra/sdk";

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

    // PSEUDOCODE:
    // replace this with the actual Mentra camera API from the camera example app
    session.camera?.onFrame?.((frame: any) => {
      broadcast({
        type: "frame",
        mimeType: frame.mimeType ?? "image/jpeg",
        data: frame.dataBase64,   // or however Mentra provides it
      });
    });

    session.camera?.start?.();
  }
}

const mentraApp = new MyMentraApp();

server.listen(3000, async () => {
  console.log("UI at http://localhost:3000");
  await mentraApp.start();
});