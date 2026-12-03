import { describe, expect, it } from "vitest";
import request from "supertest";
import { app } from "./app.js";

describe("API foundation", () => {
  it("returns liveness and a request ID", async () => {
    const response = await request(app).get("/api/v1/health/live");

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ data: { status: "ok" } });
    expect(response.headers["x-request-id"]).toBeTruthy();
  });

  it("preserves a valid caller request ID", async () => {
    const response = await request(app)
      .get("/api/v1/health/live")
      .set("x-request-id", "assessment-test-01");

    expect(response.headers["x-request-id"]).toBe("assessment-test-01");
  });

  it("returns a safe, consistent 404 response", async () => {
    const response = await request(app).get("/api/v1/not-a-route");

    expect(response.status).toBe(404);
    expect(response.body.error).toMatchObject({
      code: "NOT_FOUND",
      message: "The requested resource was not found.",
    });
    expect(response.body.error.requestId).toBeTruthy();
  });
});
