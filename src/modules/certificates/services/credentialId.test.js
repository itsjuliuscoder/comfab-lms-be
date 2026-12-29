import { describe, expect, it } from "vitest";
import { generateCredentialId, isCredentialIdFormat } from "./credentialId.js";

describe("credential IDs", () => {
  it("uses the year and six unambiguous characters", () => {
    const id = generateCredentialId(new Date("2026-12-29"), () => Buffer.from([0, 1, 2, 3, 4, 30]));
    expect(id).toBe("CNF-26-23456Z");
    expect(isCredentialIdFormat(id)).toBe(true);
  });

  it("generates valid, varied IDs", () => {
    const ids = new Set(Array.from({ length: 200 }, () => generateCredentialId()));
    expect(ids.size).toBeGreaterThan(195);
    for (const id of ids) expect(isCredentialIdFormat(id)).toBe(true);
  });

  it("rejects malformed IDs (so lookups never hit the database)", () => {
    expect(isCredentialIdFormat("CNF-26-OOOOOO")).toBe(false);
    expect(isCredentialIdFormat("../etc")).toBe(false);
    expect(isCredentialIdFormat("")).toBe(false);
  });
});
