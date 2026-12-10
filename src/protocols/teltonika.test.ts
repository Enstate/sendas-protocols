// Ported from Traccar's TeltonikaProtocolDecoderTest (Apache-2.0, modified; see NOTICE).

import { describe, expect, it } from "bun:test";

import { crc16Ibm } from "../crc.js";
import { detectProtocol } from "../detect.js";
import {
  decodeTeltonikaAvlFrame,
  decodeTeltonikaImei,
  encodeTeltonikaAvl,
  encodeTeltonikaImei,
  extractTeltonikaFrames,
} from "./teltonika.js";

const IMEI = "356307042441013";
const decode = (hex: string) =>
  decodeTeltonikaAvlFrame(Buffer.from(hex, "hex"), { imei: IMEI, serverTime: 1_700_000_000_000 });

describe("Teltonika decoder", () => {
  it("detects and decodes the IMEI handshake", () => {
    const imeiFrame = Buffer.from("000F313233343536373839303132333435", "hex");
    expect(detectProtocol(imeiFrame)).toBe("teltonika");

    const res = decodeTeltonikaImei(imeiFrame);
    expect(res.kind).toBe("login");
    if (res.kind !== "login") return;
    expect(res.imei).toBe("123456789012345");
    expect(res.bytesConsumed).toBe(17);
    expect(res.ack.toString("hex")).toBe("01");
    expect(res.rejectAck.toString("hex")).toBe("00");
  });

  it("decodes a Codec 8 frame and verifies CRC-16-IBM", () => {
    const raw = Buffer.from(
      "000000000000003608010000016b40d8ea30010000000000000000000000000000000105021503010101425e0f01f10000601a014e0000000000000000010000c7cf",
      "hex",
    );
    const { frames, remainder } = extractTeltonikaFrames(raw);
    expect(frames).toHaveLength(1);
    expect(remainder.length).toBe(0);

    const decoded = decode(raw.toString("hex"));
    expect(decoded.kind).toBe("positions");
    if (decoded.kind !== "positions") return;
    expect(decoded.imei).toBeNull();
    expect(decoded.ack?.toString("hex")).toBe("00000001");
    expect(decoded.positions).toHaveLength(1);
    const p = decoded.positions[0]!;
    expect(p.deviceImei).toBe(IMEI);
    expect(p.fixTime).toBe(0x0000016b40d8ea30);
    expect(p.externalVoltageV).toBeCloseTo(24.079, 3);
  });

  it("decodes every record of a multi-record Codec 8 frame", () => {
    const decoded = decode(
      "00000000000000da08030000017fcedf499600280431be0eded45d0038012d100000fa100901000200b300b4004501500415034702fa00054232a1180000cd3b2fce281d43001f02c700000006f10000a029000000017fcedea99600280432070eded3dd00380046130009000f0801010200b300b400450150051502470205423276180009cd3b2fce281d43001f02c700000027f10000a0290000000179d50853180027f65d3f0ed67212001500f1110061000f0801010200b300b4004501500515034702054234f4180061cd53d1ce28c043003e02c700000147f1000000290003000052cb",
    );
    expect(decoded.kind).toBe("positions");
    if (decoded.kind !== "positions") return;
    expect(decoded.positions).toHaveLength(3);
    expect(decoded.ack?.readUInt32BE(0)).toBe(3);
    expect(decoded.positions[0]!.fixTime).toBe(Date.parse("2022-03-28T04:53:34.230Z"));
    expect(decoded.positions[0]!.lat).toBeCloseTo(24.9484381, 6);
    expect(decoded.positions[0]!.lon).toBeCloseTo(67.1363518, 6);
  });

  it("decodes a Codec 8 Extended frame", () => {
    const decoded = decode(
      "000000000000004b8e010000018368952793000f0e54fc209ab05800b300b40e00002a4f0001000000000000000000012a4f001e011c0001a40110eb47706aa38255aa96f21a154e2d00550d01000e020bd6010000823f",
    );
    expect(decoded.kind).toBe("positions");
    if (decoded.kind !== "positions") return;
    expect(decoded.positions).toHaveLength(1);
    const p = decoded.positions[0]!;
    expect(p.fixTime).toBe(Date.parse("2022-09-23T04:22:29.011Z"));
    expect(p.lat).toBeCloseTo(54.70086, 5);
    expect(p.lon).toBeCloseTo(25.25975, 5);
  });

  it("decodes a Codec 16 frame (Santiago, Chile)", () => {
    const decoded = decode(
      "000000000000009F100100000164D855401800D5E3B744EC11C762023B011A060000000007200A010000010500010600010D00010E00010F00011600011700011800011F001301010000010700000108000001090000010A0000010B0000010C000001100000011100000112000001130000011400000115000001190000011A0000011B0000011C0000011D0000011E000003010200000000010300000000010400000000000100000D3B",
    );
    expect(decoded.kind).toBe("positions");
    if (decoded.kind !== "positions") return;
    const p = decoded.positions[0]!;
    expect(p.fixTime).toBe(Date.parse("2018-07-26T20:43:43Z"));
    expect(p.lat).toBeCloseTo(-33.4379166, 6);
    expect(p.lon).toBeCloseTo(-70.64967, 5);
  });

  it("skips records without a fix but still acknowledges them", () => {
    const decoded = decode(
      "00000000000000d18e02000001a200a3f9a001000000007fffffff000000000f000000f00011000700ef0100f001001505004502000101000200007100000800423470001800000043100300440000000900830011003b0012ffb40013ffe50002001019c24d6601c10000000000000000000001a200a1bf5001179b99540e9108bf028000730e000100f00011000700ef0100f00100150500450100010100020000716400080042324b00180001004310340044001d000900830011fff40012ff8b0013ffdb0002001019c24b0d01c1000000000000000002000064f2",
    );
    expect(decoded.kind).toBe("positions");
    if (decoded.kind !== "positions") return;
    expect(decoded.positions).toHaveLength(1);
    expect(decoded.positions[0]!.lat).toBeCloseTo(24.4385983, 6);
    expect(decoded.ack?.readUInt32BE(0)).toBe(2);
  });

  it("surfaces Codec 12 command replies", () => {
    expect(
      decode(
        "000000000000002d0c01060000002523464d323d3236323033323736313732313339362c32363230332c30372e30322e30350d0a0100009a2e",
      ),
    ).toEqual({
      kind: "command_response",
      imei: null,
      commandId: null,
      text: "#FM2=262032761721396,26203,07.02.05",
      ack: null,
    });
  });

  it("returns an error instead of throwing when an IO count runs past the frame", () => {
    expect(
      decode(
        "0000000000000158080b0000015d4b4dc07a00d5dbd13eec04324e020e0000120000000000000000000000015d4b4cd5e800d5dbd13eec04324e020e0000120000000000000000000000015d4b4beb8800d5dbd13eec04324e020e0000130000000000000000000000015d4b4b012800d5dbd13eec04324e020e0000120000000000000000000000015d4b4a16c800d5dbd13eec04324e020f0000110000000000000000000000015d4b492c6800d5dbd13eec04324e020f0000110000000000000000000000015d4b48420800d5dbd13eec04324e020f0000120000000000000000000000015d4b4757a800d5dbd13eec04324e020f00000f0000000000000000000000015d4b466d4800d5dbd13eec04324e020f0000100000000000000000000000015d4b4582e800d5dbd13eec04324e020f0000110000000000000000000000015d4b44988800d5dbd13eec04324e020f0000110000000000000000000b0000ec10",
      ),
    ).toEqual({ kind: "error", reason: "record_truncated" });

    const frame = encodeTeltonikaAvl([{ fixTime: 0, lat: 1, lon: 1, headingDeg: 0, speedKph: 0 }]);
    const data = Buffer.from(frame.subarray(8, frame.length - 4));
    data[2 + 24 + 2] = 200;
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc16Ibm(data, 0, data.length));
    const corrupt = Buffer.concat([frame.subarray(0, 8), data, crc]);
    expect(decodeTeltonikaAvlFrame(corrupt, { imei: IMEI })).toEqual({ kind: "error", reason: "record_truncated" });
  });

  it("round-trips Codec 8 and Codec 8E with São Paulo coordinates and IO elements", () => {
    const fixTime = Date.UTC(2026, 11, 8, 16, 0, 0);
    for (const extended of [false, true]) {
      const frame = encodeTeltonikaAvl(
        [
          {
            fixTime,
            lat: -23.5505,
            lon: -46.6333,
            altitudeM: 760,
            headingDeg: 95,
            satellites: 12,
            speedKph: 54,
            ignition: true,
            externalVoltageV: 13.75,
            odometerM: 452_100,
          },
        ],
        extended,
      );
      const decoded = decodeTeltonikaAvlFrame(frame, { imei: "358492010000002", serverTime: fixTime + 100 });
      expect(decoded.kind).toBe("positions");
      if (decoded.kind !== "positions") return;
      expect(decoded.ack?.readUInt32BE(0)).toBe(1);
      const p = decoded.positions[0]!;
      expect(p.lat).toBeCloseTo(-23.5505, 5);
      expect(p.lon).toBeCloseTo(-46.6333, 5);
      expect(p.altitudeM).toBe(760);
      expect(p.speedKph).toBe(54);
      expect(p.headingDeg).toBe(95);
      expect(p.ignition).toBe(true);
      expect(p.externalVoltageV).toBeCloseTo(13.75, 2);
      expect(p.odometerM).toBe(452_100);
      expect(p.valid).toBe(true);
    }
  });

  it("rejects corrupted CRC packets", () => {
    const valid = encodeTeltonikaAvl([{ fixTime: Date.now(), lat: -23.55, lon: -46.63, headingDeg: 0, speedKph: 0 }]);
    valid[valid.length - 1] = valid[valid.length - 1]! ^ 0xff;
    expect(decodeTeltonikaAvlFrame(valid, { imei: "358492010000002" })).toEqual({
      kind: "error",
      reason: "crc_mismatch",
    });
  });

  it("encodes IMEI frame cleanly", () => {
    const buf = encodeTeltonikaImei("358492010000002");
    expect(buf.readUInt16BE(0)).toBe(15);
    expect(buf.subarray(2).toString("ascii")).toBe("358492010000002");
  });
});
