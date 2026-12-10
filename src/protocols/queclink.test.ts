// Ported from Traccar's Gl200TextProtocolDecoderTest (Apache-2.0, modified; see NOTICE).

import { describe, expect, test } from "bun:test";

import { detectProtocol } from "../detect.js";
import { decodeQueclinkFrame, encodeQueclinkCommand, encodeQueclinkFri, extractQueclinkFrames } from "./queclink.js";

const decode = (text: string) => decodeQueclinkFrame(Buffer.from(text, "ascii"), { serverTime: 1_700_000_000_000 });

describe("Queclink decoder", () => {
  test("detects Queclink from leading '+' byte", () => {
    expect(detectProtocol(Buffer.from("+RESP:GTFRI,8020210200,866714080144081", "ascii"))).toBe("queclink");
  });

  test("decodes a GV30CAU +RESP:GTFRI from Chile and returns +SACK", () => {
    const raw = Buffer.from(
      "+RESP:GTFRI,8020210200,866714080144081,GV30CAU,,41,1,1,18.1,122,599.8,-68.151580,-33.254391,20261130131947,0722,0007,0429,0BE40E3E,00,155.3,,,,,100,220100,,,,20261130101947,0246$",
      "ascii",
    );
    const { frames, remainder } = extractQueclinkFrames(raw);
    expect(frames).toHaveLength(1);
    expect(remainder.length).toBe(0);

    const decoded = decodeQueclinkFrame(frames[0]!, { serverTime: 1_700_000_000_000 });
    expect(decoded.kind).toBe("positions");
    if (decoded.kind !== "positions") return;
    expect(decoded.imei).toBe("866714080144081");
    expect(decoded.ack?.toString("ascii")).toBe("+SACK:0246$");
    expect(decoded.positions).toHaveLength(1);
    const p = decoded.positions[0]!;
    expect(p.fixTime).toBe(Date.parse("2026-11-30T13:19:47Z"));
    expect(p.lat).toBeCloseTo(-33.254391, 6);
    expect(p.lon).toBeCloseTo(-68.15158, 6);
    expect(p.speedKph).toBeCloseTo(18.1, 1);
    expect(p.headingDeg).toBe(122);
    expect(p.altitudeM).toBe(600);
    expect(p.valid).toBe(true);
    expect(p.protocol).toBe("queclink");
  });

  test("keeps every point of a multi-point GTFRI", () => {
    const four = decode(
      "+RESP:GTFRI,1A0900,860599000306845,G3-313,0,0,4,1,2.1,0,426.7,8.611466,47.681639,20181214134603,0228,0001,077F,4812,25.2,1,5.7,34,437.3,8.611600,47.681846,20181214134619,0228,0001,077F,4812,25.2,1,4.4,62,438.2,8.611893,47.681983,20181214134633,0228,0001,077F,4812,25.2,1,4.8,78,436.6,8.612236,47.682040,20181214134648,0228,0001,077F,4812,25.2,83,20181214134702,0654$",
    );
    expect(four.kind).toBe("positions");
    if (four.kind !== "positions") return;
    expect(four.positions.map((p) => new Date(p.fixTime).toISOString())).toEqual([
      "2018-12-14T13:46:03.000Z",
      "2018-12-14T13:46:19.000Z",
      "2018-12-14T13:46:33.000Z",
      "2018-12-14T13:46:48.000Z",
    ]);
    expect(four.positions[3]!.lat).toBeCloseTo(47.68204, 6);
    expect(four.positions[3]!.lon).toBeCloseTo(8.612236, 6);

    const fifteen = decode(
      "+RESP:GTFRI,970208,861106050000000,GL30MEU,0,0,15,1,0.0,160,32.0,121.348430,31.163302,20260302072532,1,0.0,160,32.0,121.348430,31.163302,20260302072533,1,0.0,160,32.0,121.348430,31.163302,20260302072534,1,0.0,160,32.0,121.348430,31.163302,20260302072535,1,0.0,160,32.0,121.348430,31.163302,20260302072536,1,0.0,160,32.0,121.348430,31.163302,20260302072537,1,0.0,160,32.0,121.348430,31.163302,20260302072538,1,0.0,160,32.0,121.348430,31.163302,20260302072539,1,0.0,160,32.0,121.348430,31.163302,20260302072540,1,0.0,160,32.0,121.348430,31.163302,20260302072541,1,0.0,160,32.0,121.348430,31.163302,20260302072542,1,0.0,160,32.0,121.348430,31.163302,20260302072543,1,0.0,160,32.0,121.348430,31.163302,20260302072544,1,0.0,160,32.0,121.348430,31.163302,20260302072545,1,0.0,160,32.0,121.348430,31.163302,20260302072546,0001,0001,0001,01A2D001,14,0,4132,100,1,,,20260302072548,1971$",
    );
    expect(fifteen.kind).toBe("positions");
    if (fifteen.kind !== "positions") return;
    expect(fifteen.positions).toHaveLength(15);
    expect(fifteen.positions[14]!.fixTime).toBe(Date.parse("2026-03-02T07:25:46Z"));
  });

  test("decodes buffered and SOS reports", () => {
    const buffered = decode(
      "+BUFF:GTFRI,8020040200,866314060249032,,12194,10,1,3,0.0,0,20.1,-71.596533,-33.524718,20230926200338,0730,0001,772A,052B253E,02,0,0.0,,,,,0,420000,,,,20230926200340,1549$",
    );
    expect(buffered.kind).toBe("positions");
    if (buffered.kind === "positions") {
      expect(buffered.positions[0]!.lat).toBeCloseTo(-33.524718, 6);
      expect(buffered.positions[0]!.lon).toBeCloseTo(-71.596533, 6);
      expect(buffered.ack?.toString("ascii")).toBe("+SACK:1549$");
    }

    const sos = decode(
      "+RESP:GTSOS,DF0200,868487004358800,cv100,,00,1,1,0.0,0,138.0,114.015465,22.537372,20210714115224,0460,0001,25F8,061A7D02,,,20210714195224,20210714195224,03A6$",
    );
    expect(sos.kind).toBe("positions");
    if (sos.kind === "positions") expect(sos.positions[0]!.fixTime).toBe(Date.parse("2021-07-14T11:52:24Z"));
  });

  test("acknowledges a report with no location block without inventing a position", () => {
    expect(decode("+RESP:GTFRI,210102,354524044925825,,1,1,1,,,,,,,,310,410,51bc,ca1dae6,10800,1,20170318214333,0002$")).toEqual({
      kind: "unknown",
      imei: "354524044925825",
      ack: Buffer.from("+SACK:0002$", "ascii"),
    });
  });

  test("decodes +ACK:GTHBD heartbeats and answers with the protocol version", () => {
    expect(decode("+ACK:GTHBD,1A0401,135790246811220,,20100214093254,11F0$")).toEqual({
      kind: "heartbeat",
      imei: "135790246811220",
      ack: Buffer.from("+SACK:GTHBD,1A0401,11F0$", "ascii"),
    });
  });

  test("surfaces command acknowledgements with the echoed serial as command id", () => {
    const reply = decode("+ACK:GTJDC,0A0102,135790246811220,,0016,20090214093254,11F0$");
    expect(reply).toMatchObject({ kind: "command_response", imei: "135790246811220", commandId: "0016", ack: null });

    const geo = decode("+ACK:GTGEO,1A0102,135790246811220,,0,0008,20100310172830,11F0$");
    expect(geo).toMatchObject({ kind: "command_response", commandId: "0008" });
  });

  test("round-trips the encoder", () => {
    const encoded = encodeQueclinkFri({
      imei: "860000000000302",
      fixTime: Date.UTC(2026, 11, 8, 15, 0, 0),
      lat: -33.4489,
      lon: -70.6693,
      speedKph: 61.2,
      headingDeg: 270,
      count: "0009",
    });
    const decoded = decodeQueclinkFrame(encoded);
    expect(decoded.kind).toBe("positions");
    if (decoded.kind === "positions") {
      expect(decoded.positions[0]!.lat).toBeCloseTo(-33.4489, 4);
      expect(decoded.positions[0]!.lon).toBeCloseTo(-70.6693, 4);
    }
    expect(encodeQueclinkCommand("gv55", "GTOUT").toString("ascii")).toBe("AT+GTOUT=gv55,,,,0001$");
  });
});
