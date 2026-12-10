import { describe, expect, it } from "bun:test";

import {
  decodeArchiveBlob,
  decodeExportArchiveBlob,
  encodeArchiveBlob,
  encodeExportArchiveBlob,
} from "./archive.js";
import type { ArchivePosition, PositionIn } from "./types.js";

describe("archive codec", () => {
  it("round-trips PositionIn blobs sorted by fixTime", () => {
    const older: PositionIn = {
      deviceImei: "358492010000001",
      fixTime: 1_700_000_000_000,
      serverTime: 1_700_000_000_500,
      lat: -33.4489,
      lon: -70.6693,
      speedKph: 42,
      headingDeg: 180,
      valid: true,
      protocol: "gt06",
    };
    const newer: PositionIn = { ...older, fixTime: 1_700_000_060_000, speedKph: 55 };

    const blob = encodeArchiveBlob([newer, older]);
    expect(decodeArchiveBlob(blob)).toEqual([older, newer]);
  });

  it("handles empty PositionIn blobs", () => {
    expect(decodeArchiveBlob(encodeArchiveBlob([]))).toEqual([]);
  });

  it("round-trips daily R2 export archive blobs sorted by fixTime", () => {
    const first: ArchivePosition = {
      key: "dev-1:1700000000000",
      deviceId: "dev-1",
      resellerId: "res-1",
      customerId: "cus-1",
      fixTime: 1_700_000_000_000,
      lat: -23.5505,
      lon: -46.6333,
      speedKph: 30,
      headingDeg: 90,
      attrsJson: "{\"ignition\":true}",
    };
    const second: ArchivePosition = {
      ...first,
      key: "dev-1:1700000030000",
      fixTime: 1_700_000_030_000,
      customerId: null,
    };

    const blob = encodeExportArchiveBlob([second, first]);
    expect(decodeExportArchiveBlob(blob)).toEqual([first, second]);
  });

  it("handles empty export archive blobs", () => {
    expect(decodeExportArchiveBlob(encodeExportArchiveBlob([]))).toEqual([]);
  });
});
