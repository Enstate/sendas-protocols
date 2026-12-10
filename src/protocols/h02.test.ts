// Ported from Traccar's H02ProtocolDecoderTest (Apache-2.0, modified; see NOTICE).

import { describe, expect, test } from "bun:test";

import { detectProtocol } from "../detect.js";
import type { DeviceMessage } from "../types.js";
import { decodeH02Frame, encodeH02Command, encodeH02V1, extractH02Frames } from "./h02.js";

const decode = (text: string) => decodeH02Frame(Buffer.from(text, "ascii"), { serverTime: Date.UTC(2026, 11, 8, 12, 0, 0) });

function onlyPosition(message: DeviceMessage) {
  if (message.kind !== "positions") throw new Error(`expected positions, got ${JSON.stringify(message)}`);
  expect(message.positions).toHaveLength(1);
  return message.positions[0]!;
}

describe("H02 decoder", () => {
  test("detects *HQ, *hq and *TH sentences", () => {
    expect(detectProtocol(Buffer.from("*HQ,4210051415,V1,", "ascii"))).toBe("h02");
    expect(detectProtocol(Buffer.from("*hq,356327080425330,VP1,", "ascii"))).toBe("h02");
    expect(detectProtocol(Buffer.from("*TH,2020916012,V1,", "ascii"))).toBe("h02");
  });

  test("decodes a V1 report (Costa Rica) and answers with V4", () => {
    const raw = Buffer.from("*HQ,4210051415,V1,164549,A,0956.3869,N,08406.7068,W,000.00,000,221215,FFFFFBFF,712,01,0,0,6#", "ascii");
    const { frames, remainder } = extractH02Frames(raw);
    expect(frames).toHaveLength(1);
    expect(remainder.length).toBe(0);

    const decoded = decode(frames[0]!.toString("ascii"));
    expect(decoded.kind).toBe("positions");
    if (decoded.kind !== "positions") return;
    expect(decoded.imei).toBe("4210051415");
    expect(decoded.ack?.toString("ascii")).toBe("*HQ,4210051415,V4,V1,20261208120000#");
    const p = decoded.positions[0]!;
    expect(p.fixTime).toBe(Date.parse("2015-12-22T16:45:49Z"));
    expect(p.lat).toBeCloseTo(9.93978, 5);
    expect(p.lon).toBeCloseTo(-84.11178, 5);
    expect(p.valid).toBe(true);
    expect(p.protocol).toBe("h02");
  });

  test("decodes the coordinate formats H02 firmware sends", () => {
    const dashed = onlyPosition(decode("*HQ,1451316409,V1,030149,A,-23-29.0095,S,-46-51.5852,W,2.4,065,070315,FFFFFFFF#"));
    expect(dashed.fixTime).toBe(Date.parse("2015-03-07T03:01:49Z"));
    expect(dashed.lat).toBeCloseTo(-23.48349, 5);
    expect(dashed.lon).toBeCloseTo(-46.85975, 5);
    expect(dashed.speedKph).toBeCloseTo(2.4 * 1.852, 1);

    const packed = onlyPosition(decode("*HQ,5905101893,V1,105759,A,37573392,S,145037022,E,000.00,173,280122,FF7FFBFF,,,9059e2c,8232,4#"));
    expect(packed.lat).toBeCloseTo(-37.955653, 5);
    expect(packed.lon).toBeCloseTo(145.061703, 5);

    const v8 = onlyPosition(decode("*HQ,1234567890,V8,112806,A,3832.7803,N,9.9068,W,64.14,67,310826,FFFFF9FF,214,3,18106,9261854,20,21,126,0#"));
    expect(v8.fixTime).toBe(Date.parse("2026-08-31T11:28:06Z"));
    expect(v8.lat).toBeCloseTo(38.54634, 5);
    expect(v8.lon).toBeCloseTo(-0.16511, 5);
  });

  test("decodes V19 reports and an empty validity flag", () => {
    const argentina = onlyPosition(
      decode("*HQ,4109179024,V19,181519,V,3853.2587,S,06205.9175,W,000.00,000,090217,,5492932630888,8954315265044716555?,FFFFFBFF#"),
    );
    expect(argentina.lat).toBeCloseTo(-38.887645, 5);
    expect(argentina.lon).toBeCloseTo(-62.098625, 5);
    expect(argentina.valid).toBe(false);

    const noFlag = decode("*HQ,355488020119695,V1,050418,,2827.61232,N,07703.84822,E,0.00,0,031015,FFFEFBFF#");
    const p = onlyPosition(noFlag);
    expect(p.fixTime).toBe(Date.parse("2015-10-03T05:04:18Z"));
    expect(p.valid).toBe(false);
    expect(p.lat).toBeCloseTo(28.460205, 5);
    expect(p.lon).toBeCloseTo(77.06414, 5);
  });

  test("decodes HTBT heartbeats", () => {
    expect(decode("*HQ,135790246811220,HTBT,100#")).toEqual({
      kind: "heartbeat",
      imei: "135790246811220",
      ack: Buffer.from("*HQ,135790246811220,HTBT#", "ascii"),
      batteryPct: 100,
    });
  });

  test("surfaces V4 command replies with command code and sent time as command id", () => {
    expect(
      decode("*TH,2020916012,V4,S20,DONE,130305,050316,A,2212.8745,N,11346.6574,E,14.28,028,220902,F7FFFBFF#"),
    ).toEqual({
      kind: "command_response",
      imei: "2020916012",
      commandId: "S20:130305",
      text: "S20,DONE,130305",
      ack: null,
    });
    const configured = decode("*TH,2020916012,V4,S23,165.165.33.250:8800,130305,050316,A,2212.8745,N,11346.6574,E,14.28,028,220902,FFFFFBFF#");
    expect(configured).toMatchObject({ kind: "command_response", commandId: "S23:130305" });
  });

  test("does not invent a position from a report without a fix", () => {
    expect(
      decode("*HQ,353588020068342,V1,000000,V,0.0000,0,0.0000,0,0.00,0.00,000000,ffffffff,000106,000002,000203,004c87,16#"),
    ).toEqual({ kind: "unknown", imei: "353588020068342", ack: null });
    expect(decode("*HQ,1600068860,LINK,112137,20,8,67,0,0,081116,FFFFFBFF#").kind).toBe("unknown");
  });

  test("round-trips the V1 encoder and encodes commands with the time stamp the reply echoes", () => {
    const p = onlyPosition(
      decodeH02Frame(
        encodeH02V1({
          imei: "860000000000401",
          fixTime: Date.UTC(2026, 11, 8, 16, 15, 30),
          lat: -33.4489,
          lon: -70.6693,
          speedKph: 55.5,
          headingDeg: 180,
          valid: true,
        }),
      ),
    );
    expect(p.lat).toBeCloseTo(-33.4489, 4);
    expect(p.lon).toBeCloseTo(-70.6693, 4);
    expect(p.speedKph).toBeCloseTo(55.5, 0);
    expect(p.headingDeg).toBe(180);

    expect(encodeH02Command("860000000000401", "S20,1,1", "130305").toString("ascii")).toBe(
      "*HQ,860000000000401,S20,130305,1,1#",
    );
  });
});
