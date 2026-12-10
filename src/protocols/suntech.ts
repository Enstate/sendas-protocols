// Ported from Traccar's SuntechProtocolDecoder (Apache-2.0, modified; see NOTICE).

import type { DecodeContext, DeviceMessage, PositionIn, ProtocolCodec } from "../types.js";

const POSITION_REPORTS = new Set(["STT", "EMG", "EVT", "ALT", "UEX"]);

export function extractSuntechFrames(buffer: Buffer): { frames: Buffer[]; remainder: Buffer } {
  const frames: Buffer[] = [];
  let start = 0;
  for (let i = 0; i < buffer.length; i++) {
    if (buffer[i] === 0x0d || buffer[i] === 0x0a) {
      if (i > start) {
        frames.push(buffer.subarray(start, i));
      }
      start = i + 1;
    }
  }
  return { frames, remainder: buffer.subarray(start) };
}

function suntechFixTime(dateStr: string, timeStr: string): number {
  const year = Number.parseInt(dateStr.slice(0, 4), 10);
  const month = Number.parseInt(dateStr.slice(4, 6), 10);
  const day = Number.parseInt(dateStr.slice(6, 8), 10);
  const [hour, minute, second] = timeStr.split(":").map((part) => Number.parseInt(part, 10));
  return Date.UTC(year, month - 1, day, hour!, minute!, second!);
}

function reportDateIndex(parts: readonly string[]): number {
  for (let i = 2; i + 1 < parts.length; i++) {
    if (/^\d{8}$/.test(parts[i]!) && /^\d{2}:\d{2}:\d{2}$/.test(parts[i + 1]!)) return i;
  }
  return -1;
}

function cellFieldCount(model: string): number {
  if (model === "ST500") return 0;
  if (model === "ST600") return 5;
  return 1;
}

export function decodeSuntechFrame(frame: Buffer, context: DecodeContext = {}): DeviceMessage {
  const text = frame.toString("ascii").trim();
  if (!text.startsWith("ST") && !text.startsWith("SA")) {
    return { kind: "error", reason: "invalid_header" };
  }
  const parts = text.split(";");
  if (parts.length < 2) return { kind: "error", reason: "too_few_fields" };

  const header = parts[0]!;
  const model = header.slice(0, 5);
  const report = header.slice(5);

  if (report === "CMD" && parts[1] === "Res") {
    const imei = parts[2] ?? "";
    if (!/^\d{6,17}$/.test(imei)) return { kind: "error", reason: "invalid_device_id" };
    return {
      kind: "command_response",
      imei,
      commandId: null,
      text: parts.slice(3).join(";"),
      ack: null,
    };
  }

  const imei = parts[1]!;
  if (!/^\d{6,17}$/.test(imei)) return { kind: "error", reason: "invalid_device_id" };

  if (report === "ALV") {
    return { kind: "heartbeat", imei, ack: Buffer.from(`${header};${imei};ACK\r`, "ascii") };
  }

  if (!POSITION_REPORTS.has(report)) return { kind: "unknown", imei, ack: null };

  const dateIdx = reportDateIndex(parts);
  if (dateIdx < 0) return { kind: "error", reason: "invalid_datetime" };
  const fixTime = suntechFixTime(parts[dateIdx]!, parts[dateIdx + 1]!);

  const idx = dateIdx + 2 + cellFieldCount(model);
  if (parts.length < idx + 9) return { kind: "error", reason: "report_too_few_fields" };

  const lat = Number.parseFloat(parts[idx] ?? "");
  const lon = Number.parseFloat(parts[idx + 1] ?? "");
  const speedKph = Number.parseFloat(parts[idx + 2] ?? "0");
  const headingDeg = Number.parseFloat(parts[idx + 3] ?? "0");
  const satellites = Number.parseInt(parts[idx + 4] ?? "0", 10);
  const valid = parts[idx + 5] === "1";
  const odometerM = Number.parseInt(parts[idx + 6] ?? "0", 10);
  const externalVoltageV = Number.parseFloat(parts[idx + 7] ?? "0");
  const ioBits = parts[idx + 8] ?? "";
  const ignition = ioBits.length > 0 ? ioBits[0] === "1" : undefined;

  if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
    return { kind: "error", reason: "invalid_coordinates" };
  }

  const position: PositionIn = {
    deviceImei: imei,
    fixTime,
    serverTime: context.serverTime ?? Date.now(),
    lat,
    lon,
    speedKph: Number.isFinite(speedKph) ? speedKph : 0,
    headingDeg: Number.isFinite(headingDeg) ? headingDeg : 0,
    valid,
    ...(Number.isFinite(satellites) ? { satellites } : {}),
    ...(ignition !== undefined ? { ignition } : {}),
    ...(Number.isFinite(odometerM) ? { odometerM } : {}),
    ...(Number.isFinite(externalVoltageV) ? { externalVoltageV } : {}),
    protocol: "suntech",
    ...(context.rawRef ? { rawRef: context.rawRef } : {}),
  };

  return {
    kind: "positions",
    imei,
    positions: [position],
    ack: Buffer.from(`ST300ACK;${imei}\r`, "ascii"),
  };
}

const pad2 = (n: number) => String(n).padStart(2, "0");

export function encodeSuntechStt(input: {
  imei: string;
  fixTime: number;
  lat: number;
  lon: number;
  speedKph: number;
  headingDeg: number;
  satellites?: number;
  valid?: boolean;
  odometerM?: number;
  externalVoltageV?: number;
  ignition?: boolean;
}): Buffer {
  const d = new Date(input.fixTime);
  const date = `${d.getUTCFullYear()}${pad2(d.getUTCMonth() + 1)}${pad2(d.getUTCDate())}`;
  const time = `${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}:${pad2(d.getUTCSeconds())}`;
  const latStr = (input.lat >= 0 ? "+" : "") + input.lat.toFixed(6);
  const lonStr = (input.lon >= 0 ? "+" : "") + input.lon.toFixed(6);
  const io = `${input.ignition ? "1" : "0"}00000`;
  const line = [
    "ST300STT",
    input.imei,
    "40",
    "313",
    date,
    time,
    "00000",
    latStr,
    lonStr,
    input.speedKph.toFixed(3),
    input.headingDeg.toFixed(2),
    String(input.satellites ?? 9),
    input.valid === false ? "0" : "1",
    String(input.odometerM ?? 1000),
    (input.externalVoltageV ?? 13.4).toFixed(2),
    io,
    "1",
    "0001",
    "0.0",
    "0",
  ].join(";");
  return Buffer.from(`${line}\r`, "ascii");
}

export function encodeSuntechCommand(imei: string, command: string): Buffer {
  return Buffer.from(`ST300CMD;${imei};02;${command}\r`, "ascii");
}

export function isSuntechChunk(chunk: Uint8Array): boolean {
  return chunk.length >= 2 && chunk[0] === 0x53 && (chunk[1] === 0x54 || chunk[1] === 0x41);
}

export const suntechCodec: ProtocolCodec<"suntech"> = {
  name: "suntech",
  detect: isSuntechChunk,
  extract: extractSuntechFrames,
  decode: decodeSuntechFrame,
};
