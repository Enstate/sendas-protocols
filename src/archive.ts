import { gunzipSync, gzipSync } from "node:zlib";

import type { ArchivePosition, PositionIn } from "./types.js";

export function encodeArchiveBlob(positions: readonly PositionIn[]): Uint8Array {
  const sorted = [...positions].toSorted((a, b) => a.fixTime - b.fixTime);
  const ndjson = sorted.map((point) => JSON.stringify(point)).join("\n");
  return gzipSync(Buffer.from(ndjson, "utf8"));
}

export function decodeArchiveBlob(blob: Uint8Array): PositionIn[] {
  const text = gunzipSync(blob).toString("utf8").trim();
  if (!text) return [];
  return text.split("\n").map((line) => JSON.parse(line) as PositionIn);
}

export function encodeExportArchiveBlob(positions: readonly ArchivePosition[]): Uint8Array {
  const sorted = [...positions].toSorted((a, b) => a.fixTime - b.fixTime);
  const ndjson = sorted.map((point) => JSON.stringify(point)).join("\n") + (sorted.length > 0 ? "\n" : "");
  return gzipSync(Buffer.from(ndjson, "utf8"));
}

export function decodeExportArchiveBlob(blob: Uint8Array): ArchivePosition[] {
  const text = gunzipSync(blob).toString("utf8").trim();
  if (!text) return [];
  return text.split("\n").map((line) => JSON.parse(line) as ArchivePosition);
}
