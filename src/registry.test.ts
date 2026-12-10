import { describe, expect, it } from "bun:test";

import { encodeGt06Login } from "./protocols/gt06.js";
import { encodeSuntechStt } from "./protocols/suntech.js";
import { encodeTeltonikaAvl, encodeTeltonikaImei } from "./protocols/teltonika.js";
import { createProtocolRegistry, decodeChunk, defaultRegistry } from "./registry.js";
import type { ProtocolCodec } from "./types.js";

describe("protocol registry", () => {
  it("decodes chunks across built-in protocols without caller-side branching", () => {
    const gt06 = decodeChunk(encodeGt06Login("123456789012345", 1));
    expect(gt06?.protocol).toBe("gt06");
    expect(gt06?.messages[0]?.kind).toBe("login");

    const suntech = decodeChunk(
      encodeSuntechStt({
        imei: "205123456",
        fixTime: 1_700_000_000_000,
        lat: -23.5505,
        lon: -46.6333,
        speedKph: 48,
        headingDeg: 120,
      }),
    );
    expect(suntech?.protocol).toBe("suntech");
    expect(suntech?.messages[0]?.kind).toBe("positions");

    const teltonikaStream = Buffer.concat([
      encodeTeltonikaImei("356307042441013"),
      encodeTeltonikaAvl([
        {
          fixTime: 1_700_000_000_000,
          lat: -33.4489,
          lon: -70.6693,
          speedKph: 60,
          headingDeg: 90,
        },
      ]),
    ]);
    const teltonika = decodeChunk(teltonikaStream);
    expect(teltonika?.protocol).toBe("teltonika");
    expect(teltonika?.messages.map((m) => m.kind)).toEqual(["login", "positions"]);
  });

  it("supports registering custom protocols without modifying built-in code", () => {
    const customCodec: ProtocolCodec<"custom"> = {
      name: "custom",
      detect: (chunk) => chunk.length >= 4 && chunk.subarray(0, 4).toString() === "PING",
      extract: (buffer) => ({ frames: [buffer], remainder: Buffer.alloc(0) }),
      decode: (frame) => ({
        kind: "heartbeat",
        imei: frame.subarray(5).toString("ascii"),
        ack: Buffer.from("PONG", "ascii"),
      }),
    };

    const registry = defaultRegistry.with(customCodec);
    const decoded = registry.decodeChunk(Buffer.from("PING:358492010000099", "ascii"));
    expect(decoded?.protocol).toBe("custom");
    expect(decoded?.messages).toEqual([
      {
        kind: "heartbeat",
        imei: "358492010000099",
        ack: Buffer.from("PONG", "ascii"),
      },
    ]);
    expect(defaultRegistry.get("custom")).toBeUndefined();
  });

  it("returns null for unknown payloads and supports empty custom registries", () => {
    expect(decodeChunk(Buffer.from([0xfe, 0xed, 0xfa, 0xce]))).toBeNull();
    const empty = createProtocolRegistry([]);
    expect(empty.detect(encodeGt06Login("123456789012345", 1))).toBeUndefined();
  });
});
