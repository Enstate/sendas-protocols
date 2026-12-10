# @sendas/protocols

Pure TypeScript GPS tracker protocol decoders, command encoders, first-byte protocol detection, a TCP device simulator, and an open archive reader for [Sendas](https://sendas.ai) history exports.

Zero runtime dependencies. Works in Node.js (>= 20) and Bun.

## Supported Protocols

- **GT06** (binary framing, login, GPS/LBS/status/4G reports, string/command replies, ACK & command encoding)
- **Teltonika** (IMEI handshake, Codec 8, Codec 8E, Codec 16, Codec 12 command encoding & reply decoding)
- **Suntech** (ST300 / ST500 / ST600 ASCII framing, reports & command encoding)
- **Queclink** (GL200 text reports including multi-point reports & command encoding)
- **H02** (ASCII/V1 reports & command encoding)
- **GPS103** (ASCII login, heartbeat, location reports)

## Quick Start

Decode any supported protocol through the registry with no protocol-specific branching:

```ts
import { decodeChunk } from "@sendas/protocols";

const chunk = Buffer.from("78780d01012345678901234500018cdd0d0a", "hex");
const decoded = decodeChunk(chunk, { serverTime: Date.now() });

console.log(decoded?.protocol, decoded?.messages);
```

### Extending with Custom Protocols

Each protocol is a self-contained `ProtocolCodec` plugin (detection, optional handshake, framing, decoding). Register custom or regional protocols without forking the library:

```ts
import { defaultRegistry, type ProtocolCodec } from "@sendas/protocols";

const myCodec: ProtocolCodec<"my-tracker"> = {
  name: "my-tracker",
  detect: (chunk) => chunk[0] === 0xaa && chunk[1] === 0x55,
  extract: (buffer) => ({ frames: [buffer], remainder: Buffer.alloc(0) }),
  decode: (frame) => ({ kind: "unknown", imei: null, ack: null }),
};

const registry = defaultRegistry.with(myCodec);
const decoded = registry.decodeChunk(rawBuffer);
```

## Reading Sendas Export Archives

Sendas exports archived GPS history as gzipped newline-delimited JSON (`.ndjson.gz`). You can read exported files offline without any Sendas account or credentials:

```ts
import { readFileSync } from "node:fs";
import { decodeArchiveBlob, decodeExportArchiveBlob } from "@sendas/protocols/archive";

const raw = readFileSync("2026-01-15.ndjson.gz");
const positions = decodeExportArchiveBlob(raw);
console.log(positions.length, positions[0]);
```

## Development

```bash
bun test
bun run check-types
bun run build
```

## License

Licensed under the [Apache License, Version 2.0](./LICENSE). See [NOTICE](./NOTICE) for third-party attributions (including protocol decoding details and test fixtures ported from Traccar).
