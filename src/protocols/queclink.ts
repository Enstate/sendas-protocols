// Ported from Traccar's Gl200TextProtocolDecoder (Apache-2.0, modified; see NOTICE).

import type { DecodeContext, DeviceMessage, PositionIn, ProtocolCodec } from "../types.js";

const LOCATION_REPORTS = new Set(["GTFRI", "GTERI", "GTGEO", "GTRTL", "GTDOG", "GTSOS"]);

const LOCATION_FIELDS = 7;
const LOCATION_WITH_NETWORK_FIELDS = 12;

export function extractQueclinkFrames(buffer: Buffer): { frames: Buffer[]; remainder: Buffer } {
  const frames: Buffer[] = [];
  let start = 0;
  for (let i = 0; i < buffer.length; i++) {
    if (buffer[i] === 0x24) {
      frames.push(buffer.subarray(start, i + 1));
      start = i + 1;
    }
  }
  return { frames, remainder: buffer.subarray(start) };
}

const isUtcStamp = (value: string | undefined) => value !== undefined && /^\d{14}$/.test(value);
const isCoordinate = (value: string | undefined) => value !== undefined && /^-?\d{1,3}\.\d{4,}$/.test(value);

function queclinkUtc(stamp: string): number {
  const year = Number.parseInt(stamp.slice(0, 4), 10);
  const month = Number.parseInt(stamp.slice(4, 6), 10);
  const day = Number.parseInt(stamp.slice(6, 8), 10);
  const hour = Number.parseInt(stamp.slice(8, 10), 10);
  const minute = Number.parseInt(stamp.slice(10, 12), 10);
  const second = Number.parseInt(stamp.slice(12, 14), 10);
  return Date.UTC(year, month - 1, day, hour, minute, second);
}

function locationCountIndex(parts: readonly string[]): number {
  for (let i = 4; i + LOCATION_FIELDS < parts.length; i++) {
    if (
      /^\d{1,2}$/.test(parts[i]!) &&
      isCoordinate(parts[i + 5]) &&
      isCoordinate(parts[i + 6]) &&
      isUtcStamp(parts[i + LOCATION_FIELDS])
    ) {
      return i;
    }
  }
  return -1;
}

function locationBlock(
  parts: readonly string[],
  at: number,
  imei: string,
  context: DecodeContext,
): PositionIn | null {
  const hdop = parts[at] ?? "";
  const speedKph = Number.parseFloat(parts[at + 1] ?? "");
  const headingDeg = Number.parseFloat(parts[at + 2] ?? "");
  const altitudeM = Number.parseFloat(parts[at + 3] ?? "");
  const lon = Number.parseFloat(parts[at + 4] ?? "");
  const lat = Number.parseFloat(parts[at + 5] ?? "");
  const stamp = parts[at + 6] ?? "";
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || !isUtcStamp(stamp)) return null;

  return {
    deviceImei: imei,
    fixTime: queclinkUtc(stamp),
    serverTime: context.serverTime ?? Date.now(),
    lat: Number(lat.toFixed(6)),
    lon: Number(lon.toFixed(6)),
    speedKph: Number.isFinite(speedKph) ? Number(speedKph.toFixed(1)) : 0,
    headingDeg: Number.isFinite(headingDeg) ? Math.round(headingDeg) : 0,
    ...(Number.isFinite(altitudeM) ? { altitudeM: Math.round(altitudeM) } : {}),
    valid: hdop === "" || Number.parseFloat(hdop) > 0,
    protocol: "queclink",
    ...(context.rawRef ? { rawRef: context.rawRef } : {}),
  };
}

export function decodeQueclinkFrame(frame: Buffer, context: DecodeContext = {}): DeviceMessage {
  const raw = frame.toString("ascii").trim().replace(/\$$/, "");
  if (!raw.startsWith("+")) return { kind: "error", reason: "invalid_prefix" };

  const parts = raw.split(",");
  if (parts.length < 4) return { kind: "error", reason: "too_few_fields" };

  const header = parts[0]!;
  const imei = parts[2] ?? "";
  if (!/^\d{14,17}$/.test(imei)) return { kind: "error", reason: "invalid_imei" };
  const count = parts[parts.length - 1] ?? "0000";

  if (header === "+ACK:GTHBD") {
    return {
      kind: "heartbeat",
      imei,
      ack: Buffer.from(`+SACK:GTHBD,${parts[1] ?? ""},${count}$`, "ascii"),
    };
  }

  if (header.startsWith("+ACK:")) {
    return {
      kind: "command_response",
      imei,
      commandId: parts.length >= 6 ? (parts[parts.length - 3] ?? null) : null,
      text: `${raw}$`,
      ack: null,
    };
  }

  const report = header.slice(header.indexOf(":") + 1);
  const isReport = header.startsWith("+RESP:") || header.startsWith("+BUFF:");
  if (!isReport) return { kind: "error", reason: `unsupported_header:${header}` };
  const ack = Buffer.from(`+SACK:${count}$`, "ascii");
  if (!LOCATION_REPORTS.has(report)) return { kind: "unknown", imei, ack };

  const countIdx = locationCountIndex(parts);
  if (countIdx < 0) return { kind: "unknown", imei, ack };
  const pointCount = Math.max(1, Number.parseInt(parts[countIdx]!, 10));

  const positions: PositionIn[] = [];
  let at = countIdx + 1;
  for (let n = 0; n < pointCount && at + LOCATION_FIELDS <= parts.length; n++) {
    const position = locationBlock(parts, at, imei, context);
    if (position) positions.push(position);
    at += isUtcStamp(parts[at + LOCATION_FIELDS + 6]) ? LOCATION_FIELDS : LOCATION_WITH_NETWORK_FIELDS;
  }

  return { kind: "positions", imei, positions, ack };
}

const pad2 = (n: number) => String(n).padStart(2, "0");

export function encodeQueclinkFri(input: {
  imei: string;
  fixTime: number;
  lat: number;
  lon: number;
  speedKph: number;
  headingDeg: number;
  altitudeM?: number;
  count?: string;
}): Buffer {
  const d = new Date(input.fixTime);
  const utc = `${d.getUTCFullYear()}${pad2(d.getUTCMonth() + 1)}${pad2(d.getUTCDate())}${pad2(d.getUTCHours())}${pad2(d.getUTCMinutes())}${pad2(d.getUTCSeconds())}`;
  const line = [
    "+RESP:GTFRI",
    "06010B",
    input.imei,
    "gv55",
    "",
    "10",
    "1",
    "1",
    input.speedKph.toFixed(1),
    String(Math.round(input.headingDeg)),
    String(Math.round(input.altitudeM ?? 500)),
    input.lon.toFixed(6),
    input.lat.toFixed(6),
    utc,
    "0730",
    "0001",
    "1A2B",
    "3C4D",
    "00",
    input.count ?? "0001",
  ].join(",");
  return Buffer.from(`${line}$`, "ascii");
}

export function encodeQueclinkCommand(password: string, command: string, serial = "0001"): Buffer {
  return Buffer.from(`AT+${command}=${password},,,,${serial}$`, "ascii");
}

export function isQueclinkChunk(chunk: Uint8Array): boolean {
  return chunk.length >= 2 && chunk[0] === 0x2b;
}

export const queclinkCodec: ProtocolCodec<"queclink"> = {
  name: "queclink",
  detect: isQueclinkChunk,
  extract: extractQueclinkFrames,
  decode: decodeQueclinkFrame,
};
