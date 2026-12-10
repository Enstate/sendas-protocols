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

```ts
import {
  decodeGt06Frame,
  detectProtocol,
  extractGt06Frames,
} from "@sendas/protocols";

const chunk = Buffer.from("78780d01012345678901234500018cdd0d0a", "hex");
const protocol = detectProtocol(chunk);

if (protocol === "gt06") {
  const { frames } = extractGt06Frames(chunk);
  for (const frame of frames) {
    const message = decodeGt06Frame(frame, { serverTime: Date.now() });
    console.log(message);
  }
}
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
