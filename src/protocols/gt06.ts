// Ported from Traccar's Gt06ProtocolDecoder (Apache-2.0, modified; see NOTICE).

import { crc16Itu } from "../crc.js";
import type { DecodeContext, DeviceMessage, PositionIn, ProtocolCodec } from "../types.js";

export const GT06_MSG_LOGIN = 0x01;
export const GT06_MSG_GPS = 0x10;
export const GT06_MSG_GPS_LBS_1 = 0x12;
export const GT06_MSG_STATUS = 0x13;
export const GT06_MSG_GPS_LBS_STATUS_1 = 0x16;
export const GT06_MSG_GPS_LBS_2 = 0x22;
export const GT06_MSG_STATUS_2 = 0x23;
export const GT06_MSG_GPS_LBS_STATUS_2 = 0x26;
export const GT06_MSG_GPS_LBS_4G = 0xa0;

export const GT06_MSG_STRING = 0x15;
export const GT06_MSG_STRING_INFO = 0x21;

export function extractGt06Frames(buffer: Buffer): { frames: Buffer[]; remainder: Buffer } {
  const frames: Buffer[] = [];
  let offset = 0;

  while (offset + 5 <= buffer.length) {
    const b0 = buffer[offset]!;
    const b1 = buffer[offset + 1]!;
    const isShort = b0 === 0x78 && b1 === 0x78;
    const isExtended = b0 === 0x79 && b1 === 0x79;

    if (!isShort && !isExtended) {
      offset += 1;
      continue;
    }

    const lenBytes = isShort ? 1 : 2;
    if (offset + 2 + lenBytes > buffer.length) break;

    const length = isShort ? buffer[offset + 2]! : buffer.readUInt16BE(offset + 2);
    const totalLength = 2 + lenBytes + length + 2;
    if (length < 5) {
      offset += 2;
      continue;
    }
    if (offset + totalLength > buffer.length) break;

    const stop0 = buffer[offset + totalLength - 2];
    const stop1 = buffer[offset + totalLength - 1];
    if (stop0 !== 0x0d || stop1 !== 0x0a) {
      offset += 2;
      continue;
    }

    frames.push(buffer.subarray(offset, offset + totalLength));
    offset += totalLength;
  }

  return { frames, remainder: buffer.subarray(offset) };
}

export function encodeGt06Ack(protocolNumber: number, serial: number, extended = false): Buffer {
  const lenBytes = extended ? 2 : 1;
  const frame = Buffer.alloc(2 + lenBytes + 5 + 2);
  frame[0] = extended ? 0x79 : 0x78;
  frame[1] = extended ? 0x79 : 0x78;
  if (extended) frame.writeUInt16BE(0x05, 2);
  else frame[2] = 0x05;
  const protoOffset = 2 + lenBytes;
  frame[protoOffset] = protocolNumber & 0xff;
  frame.writeUInt16BE(serial & 0xffff, protoOffset + 1);
  const crc = crc16Itu(frame, 2, protoOffset + 3);
  frame.writeUInt16BE(crc, protoOffset + 3);
  frame[protoOffset + 5] = 0x0d;
  frame[protoOffset + 6] = 0x0a;
  return frame;
}

function decodeBcdImei(bytes: Uint8Array): string {
  let digits = "";
  for (const byte of bytes) {
    digits += ((byte >> 4) & 0x0f).toString(10);
    digits += (byte & 0x0f).toString(10);
  }
  return digits.length === 16 && digits.startsWith("0") ? digits.slice(1) : digits;
}

function encodeBcdImei(imei: string): Buffer {
  const padded = imei.length === 15 ? `0${imei}` : imei.padStart(16, "0").slice(-16);
  const out = Buffer.alloc(8);
  for (let i = 0; i < 8; i++) {
    const hi = Number.parseInt(padded[i * 2]!, 10);
    const lo = Number.parseInt(padded[i * 2 + 1]!, 10);
    out[i] = ((hi & 0x0f) << 4) | (lo & 0x0f);
  }
  return out;
}

export function decodeGt06Frame(frame: Buffer, context: DecodeContext = {}): DeviceMessage {
  if (frame.length < 10) return { kind: "error", reason: "frame_too_short" };
  const isShort = frame[0] === 0x78 && frame[1] === 0x78;
  const isExtended = frame[0] === 0x79 && frame[1] === 0x79;
  if (!isShort && !isExtended) return { kind: "error", reason: "invalid_header" };
  if (frame[frame.length - 2] !== 0x0d || frame[frame.length - 1] !== 0x0a) {
    return { kind: "error", reason: "invalid_trailer" };
  }

  const lenBytes = isShort ? 1 : 2;
  const declaredLen = isShort ? frame[2]! : frame.readUInt16BE(2);
  if (2 + lenBytes + declaredLen + 2 !== frame.length) {
    return { kind: "error", reason: "length_mismatch" };
  }

  const crcOffset = frame.length - 4;
  const expectedCrc = frame.readUInt16BE(crcOffset);
  const computedCrc = crc16Itu(frame, 2, crcOffset);
  if (expectedCrc !== computedCrc) {
    return { kind: "error", reason: "crc_mismatch" };
  }

  const protoOffset = 2 + lenBytes;
  const protocolNumber = frame[protoOffset]!;
  const serial = frame.readUInt16BE(crcOffset - 2);
  const payload = frame.subarray(protoOffset + 1, crcOffset - 2);
  const ack = encodeGt06Ack(protocolNumber, serial, isExtended);

  if (protocolNumber === GT06_MSG_LOGIN) {
    if (payload.length < 8) return { kind: "error", reason: "login_payload_too_short" };
    const imei = decodeBcdImei(payload.subarray(0, 8));
    if (!/^\d{14,16}$/.test(imei)) return { kind: "error", reason: "invalid_imei" };
    return { kind: "login", imei, ack };
  }

  if (protocolNumber === GT06_MSG_STATUS || protocolNumber === GT06_MSG_STATUS_2) {
    const terminalInfo = payload[0];
    const voltageLevel = payload[1];
    const ignition = terminalInfo !== undefined ? (terminalInfo & 0x02) !== 0 : undefined;
    const batteryPct = voltageLevel !== undefined ? Math.min(100, Math.round((voltageLevel / 6) * 100)) : undefined;
    return {
      kind: "heartbeat",
      imei: null,
      ...(ignition !== undefined ? { ignition } : {}),
      ...(batteryPct !== undefined ? { batteryPct } : {}),
      ack,
    };
  }

  if (protocolNumber === GT06_MSG_STRING) {
    const contentLength = payload[0] ?? 0;
    if (contentLength < 4) return { kind: "unknown", imei: null, ack };
    if (payload.length < 1 + contentLength) return { kind: "error", reason: "string_payload_too_short" };
    const serverFlag = payload.readUInt32BE(1);
    const text = payload.subarray(5, 1 + contentLength).toString("ascii").replace(/\0+$/, "");
    return { kind: "command_response", imei: null, commandId: String(serverFlag), text, ack };
  }

  if (protocolNumber === GT06_MSG_STRING_INFO) {
    if (payload.length < 5) return { kind: "error", reason: "string_payload_too_short" };
    const serverFlag = payload.readUInt32BE(0);
    const body = payload.subarray(5);
    const text = payload[4] === 1 ? body.toString("ascii") : decodeUtf16Be(body);
    return { kind: "command_response", imei: null, commandId: String(serverFlag), text, ack: null };
  }

  if (
    protocolNumber === GT06_MSG_GPS ||
    protocolNumber === GT06_MSG_GPS_LBS_1 ||
    protocolNumber === GT06_MSG_GPS_LBS_2 ||
    protocolNumber === GT06_MSG_GPS_LBS_STATUS_1 ||
    protocolNumber === GT06_MSG_GPS_LBS_STATUS_2 ||
    protocolNumber === GT06_MSG_GPS_LBS_4G
  ) {
    if (payload.length < 18) return { kind: "error", reason: "gps_payload_too_short" };
    const year = 2000 + payload[0]!;
    const month = payload[1]!;
    const day = payload[2]!;
    const hour = payload[3]!;
    const minute = payload[4]!;
    const second = payload[5]!;
    const fixTime = Date.UTC(year, month - 1, day, hour, minute, second);

    const sats = payload[6]! & 0x0f;
    const rawLat = payload.readUInt32BE(7);
    const rawLon = payload.readUInt32BE(11);
    const speedKph = payload[15]!;
    const courseStatus = payload.readUInt16BE(16);

    const valid = (courseStatus & 0x1000) !== 0;
    const north = (courseStatus & 0x0400) !== 0;
    const west = (courseStatus & 0x0800) !== 0;
    const headingDeg = courseStatus & 0x03ff;

    const lat = Number(((rawLat / 1_800_000) * (north ? 1 : -1)).toFixed(6));
    const lon = Number(((rawLon / 1_800_000) * (west ? -1 : 1)).toFixed(6));
    if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return { kind: "error", reason: "invalid_coordinates" };

    let ignition: boolean | undefined;
    if (protocolNumber === GT06_MSG_GPS_LBS_2 && payload.length >= 27) {
      ignition = payload[26] !== 0;
    } else if (
      (protocolNumber === GT06_MSG_GPS_LBS_STATUS_1 || protocolNumber === GT06_MSG_GPS_LBS_STATUS_2) &&
      payload.length >= 28
    ) {
      ignition = (payload[27]! & 0x02) !== 0;
    }

    const position: PositionIn = {
      deviceImei: context.imei ?? "",
      fixTime,
      serverTime: context.serverTime ?? Date.now(),
      lat,
      lon,
      speedKph,
      headingDeg,
      valid,
      satellites: sats,
      ...(ignition !== undefined ? { ignition } : {}),
      protocol: "gt06",
      ...(context.rawRef ? { rawRef: context.rawRef } : {}),
    };
    return { kind: "positions", imei: null, positions: [position], ack };
  }

  return { kind: "unknown", imei: null, ack };
}

function decodeUtf16Be(bytes: Buffer): string {
  const swapped = Buffer.from(bytes.subarray(0, bytes.length - (bytes.length % 2)));
  swapped.swap16();
  return swapped.toString("utf16le");
}

export function encodeGt06Login(imei: string, serial = 1): Buffer {
  const bcd = encodeBcdImei(imei);
  const length = 1 + bcd.length + 2 + 2;
  const frame = Buffer.alloc(2 + 1 + length + 2);
  frame[0] = 0x78;
  frame[1] = 0x78;
  frame[2] = length;
  frame[3] = GT06_MSG_LOGIN;
  bcd.copy(frame, 4);
  frame.writeUInt16BE(serial & 0xffff, 12);
  const crc = crc16Itu(frame, 2, 14);
  frame.writeUInt16BE(crc, 14);
  frame[16] = 0x0d;
  frame[17] = 0x0a;
  return frame;
}

export function encodeGt06Location(
  pos: {
    fixTime: number;
    lat: number;
    lon: number;
    speedKph: number;
    headingDeg: number;
    valid?: boolean;
    satellites?: number;
    ignition?: boolean;
  },
  serial = 2,
): Buffer {
  const d = new Date(pos.fixTime);
  const payload = Buffer.alloc(27);
  payload[0] = d.getUTCFullYear() - 2000;
  payload[1] = d.getUTCMonth() + 1;
  payload[2] = d.getUTCDate();
  payload[3] = d.getUTCHours();
  payload[4] = d.getUTCMinutes();
  payload[5] = d.getUTCSeconds();
  const sats = Math.min(15, pos.satellites ?? 8);
  payload[6] = 0xc0 | (sats & 0x0f);
  payload.writeUInt32BE(Math.round(Math.abs(pos.lat) * 1_800_000), 7);
  payload.writeUInt32BE(Math.round(Math.abs(pos.lon) * 1_800_000), 11);
  payload[15] = Math.min(255, Math.max(0, Math.round(pos.speedKph)));

  let courseStatus = Math.round(pos.headingDeg) & 0x03ff;
  if (pos.valid !== false) courseStatus |= 0x1000;
  if (pos.lat >= 0) courseStatus |= 0x0400;
  if (pos.lon < 0) courseStatus |= 0x0800;
  payload.writeUInt16BE(courseStatus, 16);
  payload[26] = pos.ignition ? 0x01 : 0x00;

  const length = 1 + payload.length + 2 + 2;
  const frame = Buffer.alloc(2 + 1 + length + 2);
  frame[0] = 0x78;
  frame[1] = 0x78;
  frame[2] = length;
  frame[3] = GT06_MSG_GPS_LBS_2;
  payload.copy(frame, 4);
  const serialOffset = 4 + payload.length;
  frame.writeUInt16BE(serial & 0xffff, serialOffset);
  const crc = crc16Itu(frame, 2, serialOffset + 2);
  frame.writeUInt16BE(crc, serialOffset + 2);
  frame[serialOffset + 4] = 0x0d;
  frame[serialOffset + 5] = 0x0a;
  return frame;
}

export const GT06_MSG_COMMAND = 0x80;

export function encodeGt06Command(commandText: string, serverFlag = 0x00000001, serial = 1): Buffer {
  const cmdBytes = Buffer.from(commandText, "ascii");
  const contentLength = 4 + cmdBytes.length;
  const packetLength = 1 + 1 + contentLength + 2 + 2;
  const frame = Buffer.alloc(2 + 1 + packetLength + 2);
  frame[0] = 0x78;
  frame[1] = 0x78;
  frame[2] = packetLength;
  frame[3] = GT06_MSG_COMMAND;
  frame[4] = contentLength;
  frame.writeUInt32BE(serverFlag >>> 0, 5);
  cmdBytes.copy(frame, 9);
  const serialOffset = 9 + cmdBytes.length;
  frame.writeUInt16BE(serial & 0xffff, serialOffset);
  const crc = crc16Itu(frame, 2, serialOffset + 2);
  frame.writeUInt16BE(crc, serialOffset + 2);
  frame[serialOffset + 4] = 0x0d;
  frame[serialOffset + 5] = 0x0a;
  return frame;
}

export function isGt06Chunk(chunk: Uint8Array): boolean {
  if (chunk.length < 2) return false;
  const b0 = chunk[0]!;
  const b1 = chunk[1]!;
  return (b0 === 0x78 && b1 === 0x78) || (b0 === 0x79 && b1 === 0x79);
}

export const gt06Codec: ProtocolCodec<"gt06"> = {
  name: "gt06",
  detect: isGt06Chunk,
  extract: extractGt06Frames,
  decode: decodeGt06Frame,
};
