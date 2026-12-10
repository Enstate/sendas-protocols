// Ported from Traccar's Gps103ProtocolDecoder (Apache-2.0, modified; see NOTICE).

import type { DecodeContext, DeviceMessage, PositionIn, ProtocolCodec } from "../types.js";

const KNOTS_TO_KPH = 1.852;
const MINUTE_MS = 60_000;

export function extractGps103Frames(buffer: Buffer): { frames: Buffer[]; remainder: Buffer } {
  const frames: Buffer[] = [];
  let start = 0;
  for (let i = 0; i < buffer.length; i++) {
    const b = buffer[i];
    if (b === 0x3b || b === 0x0a || b === 0x0d) {
      if (buffer.subarray(start, i).toString("ascii").trim().length > 0) {
        frames.push(buffer.subarray(start, i + 1));
      }
      start = i + 1;
    }
  }
  return { frames, remainder: buffer.subarray(start) };
}

function gps103Coordinate(raw: string, hemisphere: string): number | null {
  const match = raw.match(/^(\d+)(\d\d\.\d+)$/);
  if (!match) return null;
  const sign = hemisphere === "S" || hemisphere === "W" ? -1 : 1;
  return Number(((Number(match[1]) + Number(match[2]) / 60) * sign).toFixed(6));
}

function gps103FixTime(local: string, utc: string): number | null {
  const localMatch = local.match(/^(\d\d)\/?(\d\d)\/?(\d\d) ?(\d\d):?(\d\d)(?:\d\d)?$/);
  const utcMatch = utc.match(/^(\d\d)(\d\d)(\d\d)(?:\.\d+)?$/);
  if (!localMatch || !utcMatch) return null;
  const [, yy, mo, dd, lh, lm] = localMatch.map(Number);
  const [, uh, um, us] = utcMatch.map(Number);
  let offsetMinutes = (lh! - uh!) * 60 + (lm! - um!);
  if (offsetMinutes <= -12 * 60) offsetMinutes += 24 * 60;
  else if (offsetMinutes > 12 * 60) offsetMinutes -= 24 * 60;
  return Date.UTC(2000 + yy!, mo! - 1, dd!, lh!, lm!, us!) - offsetMinutes * MINUTE_MS;
}

export function decodeGps103Frame(frame: Buffer, context: DecodeContext = {}): DeviceMessage {
  let text = frame.toString("ascii").trim().replace(/;$/, "").trim();
  if (text.length === 0) return { kind: "error", reason: "empty_frame" };

  if (text.startsWith("##")) {
    const match = text.match(/imei:(\d{14,17})/i);
    if (!match) return { kind: "error", reason: "invalid_gps103_login" };
    return { kind: "login", imei: match[1]!, ack: Buffer.from("LOAD", "ascii") };
  }

  if (/^\d/.test(text)) {
    if (/^\d{14,17}$/.test(text)) {
      return { kind: "heartbeat", imei: text, ack: Buffer.from("ON", "ascii") };
    }
    const reportStart = text.indexOf("imei:");
    if (reportStart < 0) return { kind: "error", reason: "invalid_gps103_heartbeat" };
    text = text.slice(reportStart);
  }

  if (!text.startsWith("imei:")) return { kind: "error", reason: "invalid_gps103_prefix" };
  const parts = text.split(",");
  const imei = parts[0]!.slice("imei:".length);
  if (!/^\d{14,17}$/.test(imei)) return { kind: "error", reason: "invalid_imei" };

  const keyword = parts[1] ?? "";
  const ack = keyword === "help me" ? Buffer.from(`**,imei:${imei},E;`, "ascii") : null;

  if (parts[4] !== "F") return { kind: "unknown", imei, ack };

  const fixTime = gps103FixTime(parts[2] ?? "", parts[5] ?? "");
  const lat = gps103Coordinate(parts[7] ?? "", parts[8] ?? "N");
  const lon = gps103Coordinate(parts[9] ?? "", parts[10] ?? "E");
  if (fixTime === null || lat === null || lon === null) {
    return { kind: "error", reason: "invalid_coordinates_or_time" };
  }

  const knots = Number.parseFloat(parts[11] ?? "");
  const course = Number.parseFloat(parts[12] ?? "");
  const altitudeM = Number.parseFloat(parts[13] ?? "");
  const accField = parts[14] ?? "";
  const ignition =
    keyword === "acc on" ? true : keyword === "acc off" ? false : /^[01]$/.test(accField) ? accField === "1" : undefined;

  const position: PositionIn = {
    deviceImei: imei,
    fixTime,
    serverTime: context.serverTime ?? Date.now(),
    lat,
    lon,
    speedKph: Number.isFinite(knots) ? Number((knots * KNOTS_TO_KPH).toFixed(1)) : 0,
    headingDeg: Number.isFinite(course) ? Math.round(course) : 0,
    ...(Number.isFinite(altitudeM) ? { altitudeM: Math.round(altitudeM) } : {}),
    valid: parts[6] === "A",
    ...(ignition !== undefined ? { ignition } : {}),
    ...(keyword && keyword !== "tracker" ? { attributes: { event: keyword } } : {}),
    protocol: "gps103",
    ...(context.rawRef ? { rawRef: context.rawRef } : {}),
  };

  return { kind: "positions", imei, positions: [position], ack };
}

function isAsciiDigit(byte: number): boolean {
  return byte >= 0x30 && byte <= 0x39;
}

function startsWithAscii(chunk: Uint8Array, prefix: string): boolean {
  if (chunk.length < prefix.length) return false;
  for (let i = 0; i < prefix.length; i++) {
    if (chunk[i] !== prefix.charCodeAt(i)) return false;
  }
  return true;
}

export function isGps103Chunk(chunk: Uint8Array): boolean {
  if (chunk.length < 2) return false;
  const b0 = chunk[0]!;
  const b1 = chunk[1]!;
  if (b0 === 0x23 && b1 === 0x23) return true;
  if (startsWithAscii(chunk, "imei:")) return true;
  return isAsciiDigit(b0) && isAsciiDigit(b1);
}

export const gps103Codec: ProtocolCodec<"gps103"> = {
  name: "gps103",
  detect: isGps103Chunk,
  extract: extractGps103Frames,
  decode: decodeGps103Frame,
};
