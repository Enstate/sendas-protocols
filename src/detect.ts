import { defaultRegistry } from "./registry.js";
import type { ProtocolName } from "./types.js";

export function detectProtocol(chunk: Uint8Array): ProtocolName | "unknown" {
  const codec = defaultRegistry.detect(chunk);
  return (codec?.name as ProtocolName | undefined) ?? "unknown";
}
