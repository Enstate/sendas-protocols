import { gps103Codec } from "./protocols/gps103.js";
import { gt06Codec } from "./protocols/gt06.js";
import { h02Codec } from "./protocols/h02.js";
import { queclinkCodec } from "./protocols/queclink.js";
import { suntechCodec } from "./protocols/suntech.js";
import { teltonikaCodec } from "./protocols/teltonika.js";
import type { DecodeContext, DecodedChunk, DeviceMessage, ProtocolCodec } from "./types.js";

export const BUILTIN_CODECS = [
  gt06Codec,
  teltonikaCodec,
  suntechCodec,
  h02Codec,
  gps103Codec,
  queclinkCodec,
] as const;

export interface ProtocolRegistry {
  readonly codecs: readonly ProtocolCodec[];
  get(name: string): ProtocolCodec | undefined;
  detect(chunk: Uint8Array): ProtocolCodec | undefined;
  decodeChunk(chunk: Buffer, context?: DecodeContext): DecodedChunk | null;
  with(codec: ProtocolCodec): ProtocolRegistry;
}

export function createProtocolRegistry(codecs: readonly ProtocolCodec[] = BUILTIN_CODECS): ProtocolRegistry {
  const list = [...codecs];
  const byName = new Map<string, ProtocolCodec>();
  for (const codec of list) {
    byName.set(codec.name, codec);
  }

  return {
    codecs: list,
    get(name) {
      return byName.get(name);
    },
    detect(chunk) {
      for (const codec of list) {
        if (codec.detect(chunk)) return codec;
      }
      return undefined;
    },
    decodeChunk(chunk, context) {
      const codec = this.detect(chunk);
      if (!codec) return null;

      let working = chunk;
      let imei = context?.imei;
      const messages: DeviceMessage[] = [];

      if (codec.handshake && !imei) {
        const handshake = codec.handshake(working);
        if (handshake.kind === "incomplete") {
          return { protocol: codec.name, messages, remainder: working };
        }
        if (handshake.kind === "error") {
          return {
            protocol: codec.name,
            messages: [{ kind: "error", reason: handshake.reason }],
            remainder: Buffer.alloc(0),
          };
        }
        imei = handshake.imei;
        working = working.subarray(handshake.bytesConsumed);
        messages.push({ kind: "login", imei: handshake.imei, ack: handshake.ack });
      }

      const { frames, remainder } = codec.extract(working);
      for (const frame of frames) {
        const decoded = codec.decode(frame, { ...context, ...(imei ? { imei } : {}) });
        if (decoded.kind === "login") imei = decoded.imei;
        messages.push(decoded);
      }

      return { protocol: codec.name, messages, remainder };
    },
    with(codec) {
      const filtered = list.filter((existing) => existing.name !== codec.name);
      return createProtocolRegistry([...filtered, codec]);
    },
  };
}

export const defaultRegistry: ProtocolRegistry = createProtocolRegistry(BUILTIN_CODECS);

export function decodeChunk(chunk: Buffer, context?: DecodeContext): DecodedChunk | null {
  return defaultRegistry.decodeChunk(chunk, context);
}
