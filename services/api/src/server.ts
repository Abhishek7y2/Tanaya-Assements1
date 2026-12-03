import "dotenv/config";
import { app } from "./app.js";
import { prisma } from "./db/prisma.js";

const port = Number(process.env.API_PORT ?? 4000);

const server = app.listen(port, "0.0.0.0", () => {
  console.log(JSON.stringify({ level: "info", message: "api_started", port }));
});

function shutdown(signal: string) {
  console.log(
    JSON.stringify({ level: "info", message: "api_shutdown_started", signal }),
  );
  server.close(async (error) => {
    await prisma.$disconnect();
    if (error) {
      console.error(
        JSON.stringify({ level: "error", message: "api_shutdown_failed" }),
      );
      process.exitCode = 1;
    }
  });
}

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));
