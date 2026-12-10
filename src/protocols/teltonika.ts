// Ported from Traccar's TeltonikaProtocolDecoder (Apache-2.0, modified; see NOTICE).

import { crc16Ibm } from "../crc.js";
import type { DecodeContext, DeviceMessage, PositionIn, ProtocolCodec } from "../types.js";

export const TELTONIKA_CODEC_8 = 0x08;
export const TELTONIKA_CODEC_8E = 0x8e;
export const TELTONIKA_CODEC_12 = 0x0c;
export const TELTONIKA_CODEC_16 = 0x10;

const COMMAND_REPLY_TYPE = 0x06;

export type TeltonikaHandshake =
  | {
      kind: "login";
      imei: string;
      bytesConsumed: number;
      ack: Buffer;
      rejectAck: Buffer;
    }
  | { kind: "incomplete" }
  | { kind: "error"; reason: string };

export function decodeTeltonikaImei(buffer: Buffer): TeltonikaHandshake {
  if (buffer.length < 2) return { kind: "incomplete" };
  const length = buffer.readUInt16BE(0);
  if (length < 14 || length > 17) return { kind: "error", reason: "invalid_imei_length" };
  if (buffer.length < 2 + length) return { kind: "incomplete" };

  const imei = buffer.subarray(2, 2 + length).toString("ascii");
  if (!/^\d{14,17}$/.test(imei)) return { kind: "error", reason: "invalid_imei_chars" };

  return {
    kind: "login",
    imei,
    bytesConsumed: 2 + length,
    ack: Buffer.from([0x01]),
    rejectAck: Buffer.from([0x00]),
  };
}

export function extractTeltonikaFrames(buffer: Buffer): { frames: Buffer[]; remainder: Buffer } {
  const frames: Buffer[] = [];
  let offset = 0;

  while (offset + 12 <= buffer.length) {
    if (buffer.readUInt32BE(offset) !== 0) {
      offset += 1;
      continue;
    }
    const dataLength = buffer.readUInt32BE(offset + 4);
    const totalLength = 8 + dataLength + 4;
    if (dataLength < 4 || dataLength > 1024 * 1024) {
      offset += 4;
      continue;
    }
    if (offset + totalLength > buffer.length) break;

    frames.push(buffer.subarray(offset, offset + totalLength));
    offset += totalLength;
  }

  return { frames, remainder: buffer.subarray(offset) };
}

export function encodeTeltonikaAck(recordCount: number): Buffer {
  const ack = Buffer.alloc(4);
  ack.writeUInt32BE(recordCount >>> 0, 0);
  return ack;
}

class Truncated extends Error {}

class AvlReader {
  constructor(
    private readonly frame: Buffer,
    public pos: number,
    private readonly end: number,
  ) {}

  private take(n: number): number {
    if (n < 0 || this.pos + n > this.end) throw new Truncated();
    const at = this.pos;
    this.pos += n;
    return at;
  }

  u8 = () => this.frame[this.take(1)]!;
  u16 = () => this.frame.readUInt16BE(this.take(2));
  i16 = () => this.frame.readInt16BE(this.take(2));
  u32 = () => this.frame.readUInt32BE(this.take(4));
  i32 = () => this.frame.readInt32BE(this.take(4));
  u64 = () => this.frame.readBigUInt64BE(this.take(8));
  bytes = (n: number) => {
    const at = this.take(n);
    return this.frame.subarray(at, at + n);
  };
}

export function decodeTeltonikaAvlFrame(frame: Buffer, context: DecodeContext = {}): DeviceMessage {
  if (frame.length < 16) return { kind: "error", reason: "frame_too_short" };
  if (frame.readUInt32BE(0) !== 0) return { kind: "error", reason: "invalid_preamble" };

  const dataLength = frame.readUInt32BE(4);
  if (8 + dataLength + 4 !== frame.length) return { kind: "error", reason: "length_mismatch" };

  const dataStart = 8;
  const dataEnd = 8 + dataLength;
  const expectedCrc = frame.readUInt32BE(dataEnd);
  const computedCrc = crc16Ibm(frame, dataStart, dataEnd);
  if (expectedCrc !== computedCrc) return { kind: "error", reason: "crc_mismatch" };

  const reader = new AvlReader(frame, dataStart, dataEnd);
  try {
    const codec = reader.u8();
    if (codec === TELTONIKA_CODEC_12) return decodeCommandReply(reader);
    if (codec !== TELTONIKA_CODEC_8 && codec !== TELTONIKA_CODEC_8E && codec !== TELTONIKA_CODEC_16) {
      return { kind: "error", reason: `unsupported_codec_0x${codec.toString(16)}` };
    }
    return decodeAvlRecords(reader, codec, context);
  } catch (error) {
    if (error instanceof Truncated) return { kind: "error", reason: "record_truncated" };
    throw error;
  }
}

function decodeCommandReply(reader: AvlReader): DeviceMessage {
  const quantity = reader.u8();
  const type = reader.u8();
  if (type !== COMMAND_REPLY_TYPE) return { kind: "error", reason: `unsupported_codec12_type_0x${type.toString(16)}` };
  const text = reader.bytes(reader.u32()).toString("ascii").trim();
  if (reader.u8() !== quantity) return { kind: "error", reason: "record_count_mismatch" };
  return { kind: "command_response", imei: null, commandId: null, text, ack: null };
}

function decodeAvlRecords(reader: AvlReader, codec: number, context: DecodeContext): DeviceMessage {
  const extended = codec === TELTONIKA_CODEC_8E;
  const wideIds = extended || codec === TELTONIKA_CODEC_16;
  const recordCount = reader.u8();
  const positions: PositionIn[] = [];
  const serverTime = context.serverTime ?? Date.now();

  const readCount = () => (extended ? reader.u16() : reader.u8());
  const readId = () => (wideIds ? reader.u16() : reader.u8());

  for (let r = 0; r < recordCount; r++) {
    const fixTime = Number(reader.u64());
    const priority = reader.u8();
    const lonRaw = reader.i32();
    const latRaw = reader.i32();
    const altitudeM = reader.i16();
    const headingDeg = reader.u16();
    const satellites = reader.u8();
    const speedKph = reader.u16();

    const eventIoId = readId();
    if (codec === TELTONIKA_CODEC_16) reader.u8();
    readCount();

    const attributes: Record<string, string | number | boolean> = {
      priority,
      eventIoId,
    };
    let ignition: boolean | undefined;
    let odometerM: number | undefined;
    let externalVoltageV: number | undefined;
    let batteryPct: number | undefined;

    const recordIo = (id: number, value: number | bigint) => {
      const num = typeof value === "bigint" ? Number(value) : value;
      attributes[`io${id}`] = num;
      if (id === 239) ignition = num !== 0;
      else if (id === 16) odometerM = num;
      else if (id === 66) externalVoltageV = Number((num / 1000).toFixed(3));
      else if (id === 113) batteryPct = Math.min(100, Math.max(0, num));
    };

    for (const readValue of [reader.u8, reader.u16, reader.u32, reader.u64]) {
      const count = readCount();
      for (let i = 0; i < count; i++) {
        const id = readId();
        recordIo(id, readValue());
      }
    }
    if (extended) {
      const countX = reader.u16();
      for (let i = 0; i < countX; i++) {
        const id = reader.u16();
        attributes[`io${id}`] = reader.bytes(reader.u16()).toString("hex");
      }
    }

    const lat = Number((latRaw / 10_000_000).toFixed(7));
    const lon = Number((lonRaw / 10_000_000).toFixed(7));
    if (Math.abs(lat) > 90 || Math.abs(lon) > 180) continue;
    const valid = satellites > 0 && !(lat === 0 && lon === 0);

    positions.push({
      deviceImei: context.imei ?? "",
      fixTime,
      serverTime,
      lat,
      lon,
      speedKph,
      headingDeg,
      altitudeM,
      valid,
      satellites,
      ...(ignition !== undefined ? { ignition } : {}),
      ...(odometerM !== undefined ? { odometerM } : {}),
      ...(externalVoltageV !== undefined ? { externalVoltageV } : {}),
      ...(batteryPct !== undefined ? { batteryPct } : {}),
      attributes,
      protocol: "teltonika",
      ...(context.rawRef ? { rawRef: context.rawRef } : {}),
    });
  }

  if (reader.u8() !== recordCount) return { kind: "error", reason: "record_count_mismatch" };

  return { kind: "positions", imei: null, positions, ack: encodeTeltonikaAck(recordCount) };
}

export function encodeTeltonikaImei(imei: string): Buffer {
  const ascii = Buffer.from(imei, "ascii");
  const out = Buffer.alloc(2 + ascii.length);
  out.writeUInt16BE(ascii.length, 0);
  ascii.copy(out, 2);
  return out;
}

export type TeltonikaRecordInput = {
  fixTime: number;
  lat: number;
  lon: number;
  altitudeM?: number;
  headingDeg: number;
  satellites?: number;
  speedKph: number;
  ignition?: boolean;
  externalVoltageV?: number;
  odometerM?: number;
};

export function encodeTeltonikaAvl(records: readonly TeltonikaRecordInput[], extended = false): Buffer {
  const chunks: Buffer[] = [];
  const codec = extended ? TELTONIKA_CODEC_8E : TELTONIKA_CODEC_8;
  chunks.push(Buffer.from([codec, records.length]));

  const writeIdOrCount = (val: number) => {
    if (extended) {
      const b = Buffer.alloc(2);
      b.writeUInt16BE(val, 0);
      return b;
    }
    return Buffer.from([val]);
  };

  for (const r of records) {
    const header = Buffer.alloc(24);
    header.writeBigUInt64BE(BigInt(Math.round(r.fixTime)), 0);
    header[8] = 0;
    header.writeInt32BE(Math.round(r.lon * 10_000_000), 9);
    header.writeInt32BE(Math.round(r.lat * 10_000_000), 13);
    header.writeInt16BE(Math.round(r.altitudeM ?? 500), 17);
    header.writeUInt16BE(Math.round(r.headingDeg), 19);
    header[21] = r.satellites ?? 9;
    header.writeUInt16BE(Math.round(r.speedKph), 22);
    chunks.push(header);

    const io1: [number, number][] = r.ignition !== undefined ? [[239, r.ignition ? 1 : 0]] : [];
    const io2: [number, number][] =
      r.externalVoltageV !== undefined ? [[66, Math.round(r.externalVoltageV * 1000)]] : [];
    const io4: [number, number][] = r.odometerM !== undefined ? [[16, Math.round(r.odometerM)]] : [];

    chunks.push(writeIdOrCount(0));
    chunks.push(writeIdOrCount(io1.length + io2.length + io4.length));

    chunks.push(writeIdOrCount(io1.length));
    for (const [id, v] of io1) {
      chunks.push(writeIdOrCount(id), Buffer.from([v]));
    }
    chunks.push(writeIdOrCount(io2.length));
    for (const [id, v] of io2) {
      const b = Buffer.alloc(2);
      b.writeUInt16BE(v, 0);
      chunks.push(writeIdOrCount(id), b);
    }
    chunks.push(writeIdOrCount(io4.length));
    for (const [id, v] of io4) {
      const b = Buffer.alloc(4);
      b.writeUInt32BE(v, 0);
      chunks.push(writeIdOrCount(id), b);
    }
    chunks.push(writeIdOrCount(0));
    if (extended) chunks.push(Buffer.from([0x00, 0x00]));
  }

  chunks.push(Buffer.from([records.length]));
  const data = Buffer.concat(chunks);
  const crc = crc16Ibm(data, 0, data.length);

  const packet = Buffer.alloc(8 + data.length + 4);
  packet.writeUInt32BE(0, 0);
  packet.writeUInt32BE(data.length, 4);
  data.copy(packet, 8);
  packet.writeUInt32BE(crc, 8 + data.length);
  return packet;
}

export function encodeTeltonikaCodec12Command(commandText: string): Buffer {
  const cmdBytes = Buffer.from(commandText, "ascii");
  const data = Buffer.alloc(1 + 1 + 1 + 4 + cmdBytes.length + 1);
  data[0] = TELTONIKA_CODEC_12;
  data[1] = 0x01;
  data[2] = 0x05;
  data.writeUInt32BE(cmdBytes.length, 3);
  cmdBytes.copy(data, 7);
  data[7 + cmdBytes.length] = 0x01;

  const crc = crc16Ibm(data, 0, data.length);
  const packet = Buffer.alloc(8 + data.length + 4);
  packet.writeUInt32BE(0, 0);
  packet.writeUInt32BE(data.length, 4);
  data.copy(packet, 8);
  packet.writeUInt32BE(crc, 8 + data.length);
  return packet;
}

export function isTeltonikaChunk(chunk: Uint8Array): boolean {
  if (chunk.length < 2) return false;
  const b0 = chunk[0]!;
  const b1 = chunk[1]!;
  if (b0 === 0x00 && b1 >= 0x0e && b1 <= 0x11) {
    if (chunk.length >= 2 + b1) {
      for (let i = 2; i < 2 + b1; i++) {
        const c = chunk[i]!;
        if (c < 0x30 || c > 0x39) return false;
      }
      return true;
    }
    if (chunk.length >= 3 && chunk[2]! >= 0x30 && chunk[2]! <= 0x39) {
      return true;
    }
  }
  return chunk.length >= 4 && b0 === 0x00 && b1 === 0x00 && chunk[2] === 0x00 && chunk[3] === 0x00;
}

export const teltonikaCodec: ProtocolCodec<"teltonika"> = {
  name: "teltonika",
  detect: isTeltonikaChunk,
  handshake: decodeTeltonikaImei,
  extract: extractTeltonikaFrames,
  decode: decodeTeltonikaAvlFrame,
};
