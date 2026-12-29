import { describe, expect, it } from "vitest";
import { resolveEnrollmentUpdate } from "./enrollmentUpdatePolicy.js";

const owner = { _id: "u1", role: "PARTICIPANT" };
const stranger = { _id: "u2", role: "PARTICIPANT" };
const admin = { _id: "a1", role: "ADMIN" };
const enrollment = { userId: "u1" };

describe("resolveEnrollmentUpdate", () => {
  it("blocks a participant from marking their own course complete", () => {
    const result = resolveEnrollmentUpdate({
      user: owner,
      enrollment,
      body: { status: "COMPLETED", progressPct: 100 },
    });
    expect(result.allowed).toBe(false);
  });

  it("blocks a participant from changing progress alone", () => {
    expect(resolveEnrollmentUpdate({ user: owner, enrollment, body: { progressPct: 50 } }).allowed).toBe(false);
  });

  it("lets a participant withdraw", () => {
    expect(resolveEnrollmentUpdate({ user: owner, enrollment, body: { status: "WITHDRAWN" } })).toEqual({
      allowed: true,
      updates: { status: "WITHDRAWN" },
    });
  });

  it("denies other participants", () => {
    expect(resolveEnrollmentUpdate({ user: stranger, enrollment, body: { status: "WITHDRAWN" } }).allowed).toBe(false);
  });

  it("lets admins set status and progress", () => {
    expect(
      resolveEnrollmentUpdate({ user: admin, enrollment, body: { status: "ACTIVE", progressPct: 40 } })
    ).toEqual({ allowed: true, updates: { status: "ACTIVE", progressPct: 40 } });
  });
});
