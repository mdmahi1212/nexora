import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { Sha256, sha256Hex } from "./sha256";

const enc = (s: string) => new TextEncoder().encode(s);
const node = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");

describe("sha256", () => {
  it("matches known vectors", () => {
    expect(sha256Hex(enc(""))).toBe("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
    expect(sha256Hex(enc("abc"))).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  });
  it("matches node:crypto for many lengths, incrementally fed", () => {
    for (const len of [1, 55, 56, 63, 64, 65, 119, 120, 1000, 262_144 + 7]) {
      const data = new Uint8Array(len).map((_, i) => (i * 31 + len) & 255);
      const h = new Sha256();
      for (let i = 0; i < len; i += 777) h.update(data.subarray(i, i + 777));
      expect(h.hex()).toBe(node(data));
    }
  });
});
