// Ported from Traccar's SuntechProtocolDecoderTest (Apache-2.0, modified; see NOTICE).

import { describe, expect, it } from "bun:test";

import { detectProtocol } from "../detect.js";
import type { DeviceMessage } from "../types.js";
import { decodeSuntechFrame, encodeSuntechCommand, encodeSuntechStt, extractSuntechFrames } from "./suntech.js";

const decode = (text: string) => decodeSuntechFrame(Buffer.from(text, "ascii"), { serverTime: 1_700_000_000_000 });

function onlyPosition(message: DeviceMessage) {
  if (message.kind !== "positions") throw new Error(`expected positions, got ${JSON.stringify(message)}`);
  expect(message.positions).toHaveLength(1);
  return message.positions[0]!;
}

describe("Suntech decoder", () => {
  it("detects ST and SA (SA200) streams", () => {
    expect(detectProtocol(Buffer.from("ST300STT;205000001;02;", "ascii"))).toBe("suntech");
    expect(detectProtocol(Buffer.from("SA200STT;317652;042;", "ascii"))).toBe("suntech");
    expect(detectProtocol(Buffer.from("SA200ALV;317652", "ascii"))).toBe("suntech");
  });

  it("decodes an ST300STT report that carries model;swVer before the date", () => {
    const raw = Buffer.from(
      "ST300STT;007238270;40;313;20190220;12:05:04;c99e48;+04.644623;-074.076922;010.390;202.77;20;1;997100;14.10;100000;2;8384;003634;4.1;1\r",
      "ascii",
    );
    const { frames, remainder } = extractSuntechFrames(raw);
    expect(frames).toHaveLength(1);
    expect(remainder.length).toBe(0);

    const decoded = decodeSuntechFrame(frames[0]!, { serverTime: 1_700_000_000_000 });
    expect(decoded.kind).toBe("positions");
    if (decoded.kind !== "positions") return;
    expect(decoded.imei).toBe("007238270");
    expect(decoded.ack?.toString("ascii")).toBe("ST300ACK;007238270\r");
    const p = decoded.positions[0]!;
    expect(p.fixTime).toBe(Date.parse("2019-02-20T12:05:04Z"));
    expect(p.lat).toBeCloseTo(4.644623, 6);
    expect(p.lon).toBeCloseTo(-74.076922, 6);
    expect(p.speedKph).toBeCloseTo(10.39, 2);
    expect(p.headingDeg).toBeCloseTo(202.77, 2);
    expect(p.satellites).toBe(20);
    expect(p.valid).toBe(true);
    expect(p.odometerM).toBe(997100);
    expect(p.externalVoltageV).toBeCloseTo(14.1, 2);
    expect(p.ignition).toBe(true);
    expect(p.protocol).toBe("suntech");
  });

  it("decodes São Paulo and Curitiba ST300 reports", () => {
    const saoPaulo = onlyPosition(
      decode("ST300STT;205027329;03;374;20150108;17:54:42;177b38;-23.566052;-046.477588;000.000;000.00;0;0;0;12.11;000000;1;0312"),
    );
    expect(saoPaulo.fixTime).toBe(Date.parse("2015-01-08T17:54:42Z"));
    expect(saoPaulo.lat).toBeCloseTo(-23.566052, 6);
    expect(saoPaulo.lon).toBeCloseTo(-46.477588, 6);
    expect(saoPaulo.valid).toBe(false);

    const curitiba = onlyPosition(
      decode(
        "ST300STT;205589913;05;527;20170304;02:21:33;be139;-25.398868;-049.325636;000.476;000.00;6;1;427;12.57;100000010;1;0172;017.159;0;002.327;12;4.0",
      ),
    );
    expect(curitiba.lat).toBeCloseTo(-25.398868, 6);
    expect(curitiba.lon).toBeCloseTo(-49.325636, 6);
  });

  it("decodes SA200 reports, which omit the model field", () => {
    const stt = onlyPosition(
      decode("SA200STT;317652;042;20120718;15:37:12;16d41;-15.618755;-056.083241;000.024;000.00;8;1;41548;12.17;100000;2;1979"),
    );
    expect(stt.deviceImei).toBe("317652");
    expect(stt.fixTime).toBe(Date.parse("2012-07-18T15:37:12Z"));
    expect(stt.lat).toBeCloseTo(-15.61876, 5);
    expect(stt.lon).toBeCloseTo(-56.08324, 5);
    expect(stt.valid).toBe(true);

    const emergency = onlyPosition(
      decode("SA200EMG;317652;042;20120718;15:35:41;16d41;-15.618740;-056.083252;000.034;000.00;8;1;41548;12.17;110000;1"),
    );
    expect(emergency.fixTime).toBe(Date.parse("2012-07-18T15:35:41Z"));
  });

  it("decodes ST600 (cell block) and ST500 (no cell) layouts", () => {
    const bolivia = onlyPosition(
      decode(
        "ST600STT;008084783;20;419;20180308;18:00:36;0032cc3e;736;3;445c;41;-16.530023;-068.084267;018.640;267.99;10;1;11655;13.33;100000;2;0336;000061;4.5;0;0.00",
      ),
    );
    expect(bolivia.lat).toBeCloseTo(-16.530023, 6);
    expect(bolivia.lon).toBeCloseTo(-68.084267, 6);
    expect(bolivia.speedKph).toBeCloseTo(18.64, 2);

    const st500 = onlyPosition(
      decode("ST500STT;205450135;07;843;20170816;23:24:45;+19.338432;-099.179817;000.283;000.00;6;1;141121;12.89;0;0;1;4659;002.795;0;001.891;611;4.0"),
    );
    expect(st500.fixTime).toBe(Date.parse("2017-08-16T23:24:45Z"));
    expect(st500.lat).toBeCloseTo(19.338432, 6);
    expect(st500.lon).toBeCloseTo(-99.179817, 6);
  });

  it("decodes the SA200 keepalive as a heartbeat", () => {
    expect(decode("SA200ALV;317652")).toEqual({
      kind: "heartbeat",
      imei: "317652",
      ack: Buffer.from("SA200ALV;317652;ACK\r", "ascii"),
    });
  });

  it("surfaces command replies", () => {
    expect(decode("ST300CMD;Res;511848119;319H;Disable1")).toEqual({
      kind: "command_response",
      imei: "511848119",
      commandId: null,
      text: "319H;Disable1",
      ack: null,
    });
  });

  it("round-trips STT encoding and command encoding", () => {
    const fixTime = Date.UTC(2026, 11, 8, 18, 0, 0);
    const frame = encodeSuntechStt({
      imei: "358492010000003",
      fixTime,
      lat: -33.4489,
      lon: -70.6693,
      speedKph: 52,
      headingDeg: 90,
      ignition: true,
    });
    const p = onlyPosition(decodeSuntechFrame(frame));
    expect(p.fixTime).toBe(fixTime);
    expect(p.lat).toBeCloseTo(-33.4489, 5);
    expect(p.lon).toBeCloseTo(-70.6693, 5);
    expect(encodeSuntechCommand("358492010000003", "Enable1").toString("ascii")).toBe(
      "ST300CMD;358492010000003;02;Enable1\r",
    );
  });
});
