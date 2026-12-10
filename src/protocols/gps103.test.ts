// Ported from Traccar's Gps103ProtocolDecoderTest (Apache-2.0, modified; see NOTICE).

import { describe, expect, test } from "bun:test";

import { detectProtocol } from "../detect.js";
import type { DeviceMessage } from "../types.js";
import { decodeGps103Frame, extractGps103Frames } from "./gps103.js";

const decode = (text: string) => decodeGps103Frame(Buffer.from(text, "ascii"), { serverTime: 1_700_000_000_000 });

function onlyPosition(message: DeviceMessage) {
  if (message.kind !== "positions") throw new Error(`expected positions, got ${JSON.stringify(message)}`);
  expect(message.positions).toHaveLength(1);
  return message.positions[0]!;
}

describe("GPS103 decoder", () => {
  test("detects the login, a report and a bare-IMEI heartbeat", () => {
    expect(detectProtocol(Buffer.from("##,imei:359586015829802,A;", "ascii"))).toBe("gps103");
    expect(detectProtocol(Buffer.from("imei:359710049092324,tracker,", "ascii"))).toBe("gps103");
    expect(detectProtocol(Buffer.from("359586015829802;", "ascii"))).toBe("gps103");
  });

  test("splits a stream into sentences", () => {
    const { frames, remainder } = extractGps103Frames(
      Buffer.from("##,imei:359586015829802,A;359586015829802;imei:3595", "ascii"),
    );
    expect(frames.map((f) => f.toString("ascii"))).toEqual(["##,imei:359586015829802,A;", "359586015829802;"]);
    expect(remainder.toString("ascii")).toBe("imei:3595");
  });

  test("answers the login with LOAD and the heartbeat with ON", () => {
    expect(decode("##,imei:359586015829802,A;")).toEqual({
      kind: "login",
      imei: "359586015829802",
      ack: Buffer.from("LOAD", "ascii"),
    });
    expect(decode("359586015829802;")).toEqual({
      kind: "heartbeat",
      imei: "359586015829802",
      ack: Buffer.from("ON", "ascii"),
    });
  });

  test("decodes tracker reports, correcting the local clock to UTC", () => {
    const p = onlyPosition(
      decode("imei:359710049092324,tracker,151027025958,,F,235957.000,A,2429.5156,N,04424.5828,E,0.01,27.91,,0,0,,,;"),
    );
    expect(p.deviceImei).toBe("359710049092324");
    expect(p.fixTime).toBe(Date.parse("2015-10-26T23:59:57Z"));
    expect(p.lat).toBeCloseTo(24.49193, 5);
    expect(p.lon).toBeCloseTo(44.40971, 5);
    expect(p.valid).toBe(true);
    expect(p.headingDeg).toBe(28);
    expect(p.protocol).toBe("gps103");

    const lithuania = onlyPosition(
      decode("imei:359710045559474,tracker,151030080103,,F,000101.000,A,5443.3834,N,02512.9071,E,0.00,0;"),
    );
    expect(lithuania.fixTime).toBe(Date.parse("2015-10-30T00:01:01Z"));
    expect(lithuania.lat).toBeCloseTo(54.72306, 5);
    expect(lithuania.lon).toBeCloseTo(25.21512, 5);
  });

  test("decodes Chilean reports and the yy/mm/dd hh:mm local time format", () => {
    const chile = onlyPosition(
      decode("imei:012497000208821,tracker,1301080525,,F,212511.000,A,2228.5279,S,06855.6328,W,18.62,268.98,"),
    );
    expect(chile.fixTime).toBe(Date.parse("2013-01-07T21:25:11Z"));
    expect(chile.lat).toBeCloseTo(-22.475465, 5);
    expect(chile.lon).toBeCloseTo(-68.927213, 5);
    expect(chile.speedKph).toBeCloseTo(18.62 * 1.852, 1);

    const slashed = onlyPosition(
      decode("imei:359710040656622,tracker,13/02/27 23:40,,F,125952.000,A,3450.9430,S,13828.6753,E,0.00,0"),
    );
    expect(slashed.fixTime).toBe(Date.parse("2013-02-27T12:59:52Z"));
  });

  test("reads ignition from acc on/off reports", () => {
    const p = onlyPosition(
      decode("imei:864180036029895,acc on,180508145653,,F,065645.000,A,4729.1497,N,01904.2342,E,0.00,0,,1,,0.00%,,;"),
    );
    expect(p.ignition).toBe(true);
    expect(p.attributes).toEqual({ event: "acc on" });
  });

  test("handles a heartbeat glued to a report", () => {
    const p = onlyPosition(
      decode("359769031878322imei:359769031878322,tracker,1602160718,2,F,221811.000,A,1655.2193,S,14546.6722,E,0.00,,"),
    );
    expect(p.fixTime).toBe(Date.parse("2016-02-15T22:18:11Z"));
    expect(p.lat).toBeCloseTo(-16.920322, 5);
  });

  test("does not invent a position without a GPS fix, but confirms SOS", () => {
    expect(decode("imei:359586015829802,tracker,000000000,13554900601,L,;")).toEqual({
      kind: "unknown",
      imei: "359586015829802",
      ack: null,
    });
    expect(decode("imei:359710049075097,help me,,,L,,,113b,,558f,,,,,0,0,,,")).toEqual({
      kind: "unknown",
      imei: "359710049075097",
      ack: Buffer.from("**,imei:359710049075097,E;", "ascii"),
    });
  });
});
