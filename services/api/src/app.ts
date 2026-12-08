import { randomUUID } from "node:crypto";
import cors from "cors";
import express, { type ErrorRequestHandler } from "express";
import helmet from "helmet";
import { prisma } from "./db/prisma.js";
import { authRouter, organizationRouter } from "./auth/auth-router.js";
import { platformRouter } from "./platform/platform-router.js";

export const app = express();

app.disable("x-powered-by");
app.use(helmet());
app.use(
  cors({
    origin: process.env.WEB_ORIGIN ?? "http://localhost:3001",
    credentials: true,
  }),
);
app.use(express.json({ limit: "1mb" }));

app.use((req, res, next) => {
  const suppliedRequestId = req.header("x-request-id");
  const requestId =
    suppliedRequestId && /^[\w-]{1,100}$/.test(suppliedRequestId)
      ? suppliedRequestId
      : randomUUID();

  res.setHeader("x-request-id", requestId);
  res.locals.requestId = requestId;
  next();
});

app.get("/api/v1/health/live", (_req, res) => {
  res.status(200).json({ data: { status: "ok" } });
});

app.get("/api/v1/health/ready", async (_req, res) => {
  try {
    await prisma.$queryRaw`SELECT 1`;
    res.status(200).json({ data: { status: "ready" } });
  } catch {
    res.status(503).json({
      error: {
        code: "NOT_READY",
        message: "A required service is not ready.",
        requestId: res.locals.requestId,
      },
    });
  }
});

app.use("/api/v1/auth", authRouter);
app.use("/api/v1/organizations", organizationRouter);
app.use("/api/v1/platform", platformRouter);

app.use((_req, res) => {
  res.status(404).json({
    error: {
      code: "NOT_FOUND",
      message: "The requested resource was not found.",
      requestId: res.locals.requestId,
    },
  });
});

const errorHandler: ErrorRequestHandler = (error, _req, res, _next) => {
  // Do not return exception details to clients. Add structured server-side logging
  // when the application logger is introduced.
  void error;
  res.status(500).json({
    error: {
      code: "INTERNAL_ERROR",
      message: "An unexpected error occurred.",
      requestId: res.locals.requestId,
    },
  });
};

app.use(errorHandler);
