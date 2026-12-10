import type { ProtocolName } from "./types.js";

export function detectProtocol(chunk: Uint8Array): ProtocolName | "unknown" {
  if (chunk.length < 2) return "unknown";
  const b0 = chunk[0]!;
  const b1 = chunk[1]!;

  if ((b0 === 0x78 && b1 === 0x78) || (b0 === 0x79 && b1 === 0x79)) {
    return "gt06";
  }

  if (b0 === 0x00 && b1 >= 0x0e && b1 <= 0x11) {
    if (chunk.length >= 2 + b1) {
      let allDigits = true;
      for (let i = 2; i < 2 + b1; i++) {
        const c = chunk[i]!;
        if (c < 0x30 || c > 0x39) {
          allDigits = false;
          break;
        }
      }
      if (allDigits) return "teltonika";
    } else if (chunk.length >= 3 && chunk[2]! >= 0x30 && chunk[2]! <= 0x39) {
      return "teltonika";
    }
  }
  if (chunk.length >= 4 && b0 === 0x00 && b1 === 0x00 && chunk[2] === 0x00 && chunk[3] === 0x00) {
    return "teltonika";
  }

  if (b0 === 0x53 && (b1 === 0x54 || b1 === 0x41)) return "suntech";
  if (b0 === 0x2a && isAsciiLetter(b1) && chunk.length >= 3 && isAsciiLetter(chunk[2]!)) return "h02";
  if (b0 === 0x23 && b1 === 0x23) return "gps103";
  if (startsWithAscii(chunk, "imei:")) return "gps103";
  if (isAsciiDigit(b0) && isAsciiDigit(b1)) return "gps103";
  if (b0 === 0x2b) return "queclink";

  return "unknown";
}

function isAsciiLetter(byte: number): boolean {
  return (byte >= 0x41 && byte <= 0x5a) || (byte >= 0x61 && byte <= 0x7a);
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
