import { TreasuryDaemon } from "../src/daemon/treasuryDaemon.js";

async function main() {
  const port = Number(process.env.PORT ?? 3000);
  console.log(`Starting BizArc Autonomous Treasury Daemon on port ${port}...`);

  const daemon = new TreasuryDaemon({
    httpPort: port,
    enableBlockchainListener: process.env.DISABLE_BLOCKCHAIN_LISTENER !== "true",
    enableScheduler: process.env.DISABLE_SCHEDULER !== "true",
    schedulerIntervalMs: process.env.SCHEDULER_INTERVAL_MS
      ? Number(process.env.SCHEDULER_INTERVAL_MS)
      : undefined,
  });

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`\n[BizArc] Received ${signal}. Gracefully shutting down TreasuryDaemon...`);
    try {
      await daemon.stop();
      process.exit(0);
    } catch (err) {
      console.error("[BizArc] Error during graceful shutdown:", err);
      process.exit(1);
    }
  };

  process.once("SIGINT", () => {
    void shutdown("SIGINT");
  });
  process.once("SIGTERM", () => {
    void shutdown("SIGTERM");
  });

  const { httpPort, status } = await daemon.start();
  console.log(`[BizArc Backend API] TreasuryDaemon (${status}) listening at http://localhost:${httpPort}`);
}

main().catch((err) => {
  console.error("Failed to start TreasuryDaemon:", err);
  process.exit(1);
});
