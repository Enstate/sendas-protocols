// Ported from Traccar's H02ProtocolDecoder (Apache-2.0, modified; see NOTICE).

import type { DecodeContext, DeviceMessage, PositionIn, ProtocolCodec } from "../types.js";

const KNOTS_TO_KPH = 1.852;
const pad2 = (n: number) => String(n).padStart(2, "0");

export function extractH02Frames(buffer: Buffer): { frames: Buffer[]; remainder: Buffer } {
  const frames: Buffer[] = [];
  let start = 0;
  for (let i = 0; i < buffer.length; i++) {
    if (buffer[i] === 0x23) {
      frames.push(buffer.subarray(start, i + 1));
      start = i + 1;
    }
  }
  return { frames, remainder: buffer.subarray(start) };
}

function h02Coordinate(raw: string, hemisphere: string): number | null {
  const value = raw.trim();
  let degrees: number;
  let minutes: number;
  const dashed = value.match(/^-(\d+)-(\d+\.\d+)$/);
  const dotted = value.match(/^(\d*?)(\d?\d\.\d+)$/);
  const packed = value.match(/^(\d+)(\d\d)(\d{4})$/);
  if (dashed) {
    degrees = Number(dashed[1]);
    minutes = Number(dashed[2]);
  } else if (dotted) {
    degrees = dotted[1] ? Number(dotted[1]) : 0;
    minutes = Number(dotted[2]);
  } else if (packed) {
    degrees = Number(packed[1]);
    minutes = Number(`${packed[2]}.${packed[3]}`);
  } else {
    return null;
  }
  const sign = hemisphere === "S" || hemisphere === "W" ? -1 : 1;
  return Number(((degrees + minutes / 60) * sign).toFixed(6));
}

function h02FixTime(hhmmss: string, ddmmyy: string): number | null {
  if (!/^\d{6}$/.test(hhmmss) || !/^\d{6}$/.test(ddmmyy)) return null;
  const hour = Number.parseInt(hhmmss.slice(0, 2), 10);
  const minute = Number.parseInt(hhmmss.slice(2, 4), 10);
  const second = Number.parseInt(hhmmss.slice(4, 6), 10);
  const day = Number.parseInt(ddmmyy.slice(0, 2), 10);
  const month = Number.parseInt(ddmmyy.slice(2, 4), 10);
  const year = 2000 + Number.parseInt(ddmmyy.slice(4, 6), 10);
  if (day < 1 || day > 31 || month < 1 || month > 12) return null;
  return Date.UTC(year, month - 1, day, hour, minute, second);
}

function h02Stamp(time: number): string {
  const now = new Date(time);
  return `${now.getUTCFullYear()}${pad2(now.getUTCMonth() + 1)}${pad2(now.getUTCDate())}${pad2(now.getUTCHours())}${pad2(now.getUTCMinutes())}${pad2(now.getUTCSeconds())}`;
}

function h02Position(parts: readonly string[], at: number, imei: string, context: DecodeContext): PositionIn | null {
  const lat = h02Coordinate(parts[at + 2] ?? "", parts[at + 3] ?? "N");
  const lon = h02Coordinate(parts[at + 4] ?? "", parts[at + 5] ?? "E");
  const knots = Number.parseFloat(parts[at + 6] ?? "");
  const course = Number.parseFloat(parts[at + 7] ?? "");
  const dateField = /^\d{6}$/.test(parts[at + 8] ?? "") ? parts[at + 8]! : (parts[at + 9] ?? "");
  const fixTime = h02FixTime(parts[at] ?? "", dateField);
  if (lat === null || lon === null || fixTime === null) return null;

  return {
    deviceImei: imei,
    fixTime,
    serverTime: context.serverTime ?? Date.now(),
    lat,
    lon,
    speedKph: Number.isFinite(knots) ? Number((knots * KNOTS_TO_KPH).toFixed(1)) : 0,
    headingDeg: Number.isFinite(course) ? Math.round(course) : 0,
    valid: parts[at + 1] === "A",
    protocol: "h02",
    ...(context.rawRef ? { rawRef: context.rawRef } : {}),
  };
}

function replyEndIndex(parts: readonly string[]): number {
  for (let i = parts.length - 2; i > 3; i--) {
    if (/^\d{6}$/.test(parts[i]!) && /^[ABV]$/.test(parts[i + 1]!)) return i;
  }
  return -1;
}

export function decodeH02Frame(frame: Buffer, context: DecodeContext = {}): DeviceMessage {
  const text = frame.toString("ascii").trim();
  if (!/^\*[A-Za-z]{2},/.test(text) || !text.endsWith("#")) {
    return { kind: "error", reason: "invalid_h02_framing" };
  }

  const parts = text.slice(0, -1).split(",");
  const imei = parts[1] ?? "";
  if (!/^\d{10,17}$/.test(imei)) return { kind: "error", reason: "invalid_imei" };
  const type = parts[2] ?? "";
  const serverTime = context.serverTime ?? Date.now();

  if (type === "HTBT" || type === "V0") {
    const batteryPct = Number.parseInt(parts[3] ?? "", 10);
    return {
      kind: "heartbeat",
      imei,
      ack: Buffer.from(`${parts.slice(0, 3).join(",")}#`, "ascii"),
      ...(Number.isFinite(batteryPct) ? { batteryPct: Math.min(100, Math.max(0, batteryPct)) } : {}),
    };
  }

  if (type === "V4") {
    const end = replyEndIndex(parts);
    if (end < 0) return { kind: "error", reason: "invalid_v4_reply" };
    const reply = parts.slice(3, end);
    const sentAt = reply.length > 1 && /^\d{6}$/.test(reply.at(-1)!) ? reply.at(-1)! : null;
    return {
      kind: "command_response",
      imei,
      commandId: sentAt ? `${reply[0]}:${sentAt}` : null,
      text: reply.join(","),
      ack: null,
    };
  }

  if (type === "NBR") {
    return { kind: "unknown", imei, ack: Buffer.from(`*HQ,${imei},V4,NBR,${h02Stamp(serverTime)}#`, "ascii") };
  }

  if (!/^V[A-Z]?\d+$/.test(type) || type === "V3") return { kind: "unknown", imei, ack: null };

  const position = h02Position(parts, 3, imei, context);
  if (!position) return { kind: "unknown", imei, ack: null };

  return {
    kind: "positions",
    imei,
    positions: [position],
    ack: type === "V1" ? Buffer.from(`*HQ,${imei},V4,V1,${h02Stamp(serverTime)}#`, "ascii") : null,
  };
}

function toNmea(decimal: number, padDeg: number): string {
  const abs = Math.abs(decimal);
  const deg = Math.floor(abs);
  const min = (abs - deg) * 60;
  return `${String(deg).padStart(padDeg, "0")}${min.toFixed(4).padStart(7, "0")}`;
}

export function encodeH02V1(input: {
  imei: string;
  fixTime: number;
  lat: number;
  lon: number;
  speedKph: number;
  headingDeg: number;
  valid?: boolean;
}): Buffer {
  const d = new Date(input.fixTime);
  const hhmmss = `${pad2(d.getUTCHours())}${pad2(d.getUTCMinutes())}${pad2(d.getUTCSeconds())}`;
  const ddmmyy = `${pad2(d.getUTCDate())}${pad2(d.getUTCMonth() + 1)}${pad2(d.getUTCFullYear() % 100)}`;
  const knots = (input.speedKph / KNOTS_TO_KPH).toFixed(2);
  const line = [
    "*HQ",
    input.imei,
    "V1",
    hhmmss,
    input.valid === false ? "V" : "A",
    toNmea(input.lat, 2),
    input.lat < 0 ? "S" : "N",
    toNmea(input.lon, 3),
    input.lon < 0 ? "W" : "E",
    knots,
    String(Math.round(input.headingDeg)),
    ddmmyy,
    "FFFFFBFF",
  ].join(",");
  return Buffer.from(`${line}#`, "ascii");
}

export function encodeH02Command(imei: string, command: string, hhmmss = "120000"): Buffer {
  const [code, ...params] = command.split(",");
  return Buffer.from(`*HQ,${[imei, code, hhmmss, ...params].join(",")}#`, "ascii");
}

function isAsciiLetter(byte: number): boolean {
  return (byte >= 0x41 && byte <= 0x5a) || (byte >= 0x61 && byte <= 0x7a);
}

export function isH02Chunk(chunk: Uint8Array): boolean {
  return chunk.length >= 3 && chunk[0] === 0x2a && isAsciiLetter(chunk[1]!) && isAsciiLetter(chunk[2]!);
}

export const h02Codec: ProtocolCodec<"h02"> = {
  name: "h02",
  detect: isH02Chunk,
  extract: extractH02Frames,
  decode: decodeH02Frame,
};
