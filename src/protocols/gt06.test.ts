// Ported from Traccar's Gt06ProtocolDecoderTest (Apache-2.0, modified; see NOTICE).

import { describe, expect, it } from "bun:test";

import { detectProtocol } from "../detect.js";
import type { DeviceMessage } from "../types.js";
import { decodeGt06Frame, encodeGt06Ack, encodeGt06Location, encodeGt06Login, extractGt06Frames } from "./gt06.js";

const IMEI = "123456789012345";
const decode = (hex: string) => decodeGt06Frame(Buffer.from(hex, "hex"), { imei: IMEI, serverTime: 1_700_000_000_000 });

function onlyPosition(message: DeviceMessage) {
  if (message.kind !== "positions") throw new Error(`expected positions, got ${message.kind}`);
  expect(message.positions).toHaveLength(1);
  return message.positions[0]!;
}

describe("GT06 decoder", () => {
  it("detects GT06 from first bytes", () => {
    expect(detectProtocol(Buffer.from("78780d01", "hex"))).toBe("gt06");
    expect(detectProtocol(Buffer.from("7979000d", "hex"))).toBe("gt06");
  });

  it("decodes Traccar login frames and builds the serial ACK", () => {
    const raw = Buffer.from("78780D01012345678901234500018CDD0D0A", "hex");
    const { frames, remainder } = extractGt06Frames(raw);
    expect(frames).toHaveLength(1);
    expect(remainder.length).toBe(0);
    const decoded = decodeGt06Frame(frames[0]!);
    expect(decoded).toEqual({ kind: "login", imei: "123456789012345", ack: Buffer.from("787805010001d9dc0d0a", "hex") });

    const concox = decode("78780D01086471700328358100093F040D0A");
    expect(concox.kind).toBe("login");
    if (concox.kind === "login") expect(concox.imei).toBe("864717003283581");

    const extendedLogin = decode("787811010863586038760942a0010000010aa4000d0a");
    expect(extendedLogin.kind).toBe("login");
    if (extendedLogin.kind === "login") expect(extendedLogin.imei).toBe("863586038760942");
  });

  it("decodes GPS (0x10) and GPS+LBS (0x12) positions", () => {
    const gps = onlyPosition(decode("787819100B031A0B1B31CC027AC7FD0C4657BF0115210001001CC6070D0A"));
    expect(gps.deviceImei).toBe(IMEI);
    expect(gps.fixTime).toBe(Date.parse("2011-03-26T11:27:49Z"));
    expect(gps.lat).toBeCloseTo(23.111678, 5);
    expect(gps.lon).toBeCloseTo(114.409208, 5);
    expect(gps.speedKph).toBe(1);
    expect(gps.valid).toBe(true);
    expect(gps.protocol).toBe("gt06");

    const traccar = onlyPosition(decode("78781f120b081d112e10cc027ac7eb0c46584900148f01cc00287d001fb8000373770d0a"));
    expect(traccar.fixTime).toBe(Date.UTC(2011, 7, 29, 17, 46, 16));
    expect(traccar.lat).toBeCloseTo(23.111682, 4);
    expect(traccar.lon).toBeCloseTo(114.409285, 4);
    expect(traccar.headingDeg).toBe(143);
    expect(traccar.satellites).toBe(12);

    const brazil = onlyPosition(decode("7878241216040e102c22cf00915ffb04c6016300195a02d402283b00753f400571040001dda4880d0a"));
    expect(brazil.fixTime).toBe(Date.parse("2022-04-14T16:44:34Z"));
    expect(brazil.lat).toBeCloseTo(-5.292939, 5);
    expect(brazil.lon).toBeCloseTo(-44.491859, 5);
  });

  it("decodes GPS+LBS+status (0x16, 0x26), 0x22 and 4G (0xA0) positions", () => {
    const status1 = onlyPosition(decode("78782516110819110208d402f264dc08289a4058d4c70901944600d300c0954606040600014057e90d0a"));
    expect(status1.fixTime).toBe(Date.parse("2017-08-25T17:02:08Z"));
    expect(status1.lat).toBeCloseTo(27.466647, 5);
    expect(status1.lon).toBeCloseTo(76.043698, 5);
    expect(status1.speedKph).toBe(88);

    const status2 = onlyPosition(decode("7878252612030C063816C3026C10540C38C9700144030901CC002866000EEE0C06040302000DA2DB0D0A"));
    expect(status2.fixTime).toBe(Date.parse("2018-03-12T06:56:22Z"));
    expect(status2.lat).toBeCloseTo(22.575833, 5);

    const lbs2 = onlyPosition(decode("787822220F0C1D023305C9027AC8180C46586000140001CC00287D001F71000001000820860D0A"));
    expect(lbs2.fixTime).toBe(Date.parse("2015-12-29T02:51:05Z"));
    expect(lbs2.lat).toBeCloseTo(23.111693, 5);
    expect(lbs2.lon).toBeCloseTo(114.409298, 5);

    const lte = onlyPosition(decode("787829a01707150f2d0ecd01635100041e96d000087c02d4020000912e000000000718798d000e0006ed3ce50d0a"));
    expect(lte.fixTime).toBe(Date.parse("2023-07-21T15:45:14Z"));
    expect(lte.lat).toBeCloseTo(-12.936676, 5);
    expect(lte.lon).toBeCloseTo(-38.396418, 5);
    expect(lte.valid).toBe(false);
  });

  it("decodes a status (0x13) heartbeat", () => {
    const decoded = decode("78780a13440604000201baaf540d0a");
    expect(decoded.kind).toBe("heartbeat");
    if (decoded.kind !== "heartbeat") return;
    expect(decoded.imei).toBeNull();
    expect(decoded.ignition).toBe(false);
    expect(decoded.ack?.readUInt16BE(4)).toBe(0x01ba);
  });

  it("surfaces 0x15 and 0x21 command replies with the server flag as command id", () => {
    const ascii = decode(
      "78782d152500000000437574206f666620746865206675656c20737570706c793a2053756363657373210002013b898a0d0a",
    );
    expect(ascii).toMatchObject({
      kind: "command_response",
      imei: null,
      commandId: "0",
      text: "Cut off the fuel supply: Success!",
    });

    const utf16 = decode("797900262100000000020043006f006d006d0061006e00640020006500720072006f0072002100236e850d0a");
    expect(utf16).toEqual({ kind: "command_response", imei: null, commandId: "0", text: "Command error!", ack: null });
  });

  it("answers extended (0x79 0x79) frames with an extended-header ACK", () => {
    const decoded = decode("79790008940000ed0289d6860d0a");
    expect(decoded.kind).toBe("unknown");
    if (decoded.kind !== "unknown") return;
    expect(decoded.ack).toEqual(encodeGt06Ack(0x94, 0x0289, true));
    expect(decoded.ack?.subarray(0, 5).toString("hex")).toBe("7979000594");
  });

  it("rejects corrupted CRC frames", () => {
    expect(decode("78780d0101234567890123450001ffff0d0a")).toEqual({ kind: "error", reason: "crc_mismatch" });
  });

  it("round-trips southern/western LATAM coordinates (Santiago, Chile)", () => {
    const login = decodeGt06Frame(encodeGt06Login("358492010000001", 7));
    expect(login.kind).toBe("login");
    if (login.kind === "login") expect(login.imei).toBe("358492010000001");

    const fixTime = Date.UTC(2026, 11, 8, 15, 30, 0);
    const loc = encodeGt06Location(
      { fixTime, lat: -33.4489, lon: -70.6693, speedKph: 62, headingDeg: 215, satellites: 10, ignition: true },
      8,
    );
    const position = onlyPosition(decodeGt06Frame(loc, { imei: "358492010000001", serverTime: fixTime + 500 }));
    expect(position.lat).toBeCloseTo(-33.4489, 5);
    expect(position.lon).toBeCloseTo(-70.6693, 5);
    expect(position.speedKph).toBe(62);
    expect(position.headingDeg).toBe(215);
    expect(position.ignition).toBe(true);
    expect(position.valid).toBe(true);
  });

  it("handles concatenated and fragmented TCP frames", () => {
    const f1 = encodeGt06Login("358492010000001", 1);
    const f2 = encodeGt06Login("358492010000002", 2);
    const part1 = extractGt06Frames(Buffer.concat([f1, f2.subarray(0, 6)]));
    expect(part1.frames).toHaveLength(1);
    expect(part1.remainder.length).toBe(6);

    const part2 = extractGt06Frames(Buffer.concat([part1.remainder, f2.subarray(6)]));
    expect(part2.frames).toHaveLength(1);
    expect(part2.remainder.length).toBe(0);
  });
});
