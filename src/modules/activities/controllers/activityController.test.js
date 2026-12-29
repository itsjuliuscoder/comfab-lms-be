import { beforeEach, describe, expect, it, vi } from "vitest";

const mocked = vi.hoisted(() => ({
  logActivity: vi.fn(),
}));

vi.mock("../services/activityService.js", () => ({
  default: {
    logActivity: mocked.logActivity,
  },
}));

const { createActivity } = await import("./activityController.js");

const signedInAdmin = {
  _id: "admin-user-1",
  name: "Codex Admin",
  email: "codex.admin@example.com",
  role: "ADMIN",
};

const createRes = () => {
  const res = {};
  res.status = vi.fn(() => res);
  res.json = vi.fn(() => res);
  return res;
};

describe("activityController.createActivity", () => {
  beforeEach(() => {
    mocked.logActivity.mockReset();
  });

  it("accepts backend-supported auth activity names", async () => {
    mocked.logActivity.mockResolvedValue({
      _id: "activity-1",
      action: "USER_LOGOUT",
    });

    const req = {
      body: {
        action: "USER_LOGOUT",
        actor: {
          userId: "admin-user-1",
          name: "Codex Admin",
          email: "codex.admin@example.com",
          role: "ADMIN",
        },
        target: {
          type: "USER",
          model: "User",
        },
        context: {
          description: "User logged out",
          source: "WEB_APP",
        },
      },
      user: signedInAdmin,
      ip: "127.0.0.1",
      get: vi.fn(() => "vitest"),
    };
    const res = createRes();

    await createActivity(req, res);

    expect(mocked.logActivity).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "USER_LOGOUT",
        actor: expect.objectContaining({ role: "ADMIN" }),
        target: expect.objectContaining({ type: "USER" }),
      })
    );
    expect(res.status).toHaveBeenCalledWith(201);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        ok: true,
        data: expect.objectContaining({ action: "USER_LOGOUT" }),
      })
    );
  });

  it("takes the actor from the signed-in user, not the request body", async () => {
    mocked.logActivity.mockResolvedValue({ _id: "activity-2", action: "LESSON_VIEWED" });
    const req = {
      body: {
        action: "START_LESSON",
        actor: { name: "Someone Else", email: "spoof@example.com", role: "SUPER_ADMIN" },
        target: { type: "LESSON", id: "6b3363711396ad7f1b711d66", model: "Lesson" },
      },
      user: { ...signedInAdmin, role: "PARTICIPANT" },
      ip: "127.0.0.1",
      get: vi.fn(() => "vitest"),
    };
    const res = createRes();

    await createActivity(req, res);

    expect(mocked.logActivity).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "LESSON_VIEWED",
        actor: expect.objectContaining({ email: "codex.admin@example.com", role: "PARTICIPANT" }),
      })
    );
  });

  it("accepts but does not record unknown actions", async () => {
    const req = {
      body: { action: "LOGOUT", target: { type: "USER", model: "User" } },
      user: signedInAdmin,
      ip: "127.0.0.1",
      get: vi.fn(() => "vitest"),
    };
    const res = createRes();

    await createActivity(req, res);

    expect(mocked.logActivity).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(202);
  });

  it("returns a server error when persistence fails", async () => {
    mocked.logActivity.mockResolvedValue(null);
    const req = {
      body: { action: "USER_LOGOUT", target: { type: "USER", model: "User" } },
      user: signedInAdmin,
      ip: "127.0.0.1",
      get: vi.fn(() => "vitest"),
    };
    const res = createRes();

    await createActivity(req, res);

    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        ok: false,
        error: expect.objectContaining({ message: "Failed to create activity" }),
      })
    );
  });
});
