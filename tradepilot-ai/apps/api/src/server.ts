import express from "express";
import cors from "cors";
import helmet from "helmet";
import { env } from "./config/env.js";
import { router } from "./routes/index.js";
import { configureAutopilot, runAutonomousCycle } from "./orchestration/autopilot.js";
import { startFulfillmentLoop } from "./orchestration/fulfillment.js";

const app = express();
app.use(helmet());
app.use(cors({ origin: env.webOrigin.split(",").map((x) => x.trim()), credentials: true }));
app.use(express.json({ limit: "1mb" }));
app.use("/api", router);

app.use((error: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  const err = error as Error & { issues?: unknown; attempts?: unknown };
  const status = err.name === "ZodError" ? 400 : 500;
  res.status(status).json({
    error: err.message || "Internal server error",
    ...(err.issues ? { issues: err.issues } : {}),
    ...(err.attempts ? { attempts: err.attempts } : {})
  });
});

process.on("unhandledRejection", (reason) => console.error("Unhandled rejection:", reason));

app.listen(env.port, () => {
  console.log(`TradePilot API listening on http://localhost:${env.port}`);

  // Autopilot starts itself on boot, so a restart never silently stops the business.
  if (env.autopilotEnabled) {
    configureAutopilot({ enabled: true, intervalMinutes: env.autopilotIntervalMinutes });
    setTimeout(() => runAutonomousCycle().catch((error) => console.error("Autopilot cycle failed:", error)), 30_000);
    console.log(`Autopilot enabled: research every ${env.autopilotIntervalMinutes} min, auto-publish ${env.autoPublishEnabled ? "ON" : "off"}.`);
  }
  if (env.autoFulfillEnabled) {
    startFulfillmentLoop();
    console.log(
      `Auto-fulfillment enabled: every ${env.fulfillIntervalMinutes} min, caps $${env.fulfillMaxOrderCostUsd}/order and $${env.fulfillDailySpendCapUsd}/day.`
    );
    if (!env.apiAdminToken) console.warn("API_ADMIN_TOKEN is not set: anyone who can reach this API can trigger actions that spend money.");
  }
});
