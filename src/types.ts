export type ProtocolName = "gt06" | "teltonika" | "suntech" | "queclink" | "h02" | "gps103";

export type PositionIn = {
  deviceImei: string;
  fixTime: number;
  serverTime: number;
  lat: number;
  lon: number;
  speedKph: number;
  headingDeg: number;
  altitudeM?: number;
  valid: boolean;
  satellites?: number;
  hdop?: number;
  ignition?: boolean;
  odometerM?: number;
  batteryPct?: number;
  externalVoltageV?: number;
  attributes?: Record<string, string | number | boolean>;
  protocol: ProtocolName;
  rawRef?: string;
};

export type ArchivePosition = {
  key: string;
  deviceId: string;
  resellerId: string;
  customerId: string | null;
  fixTime: number;
  lat: number;
  lon: number;
  speedKph: number;
  headingDeg: number;
  attrsJson: string;
};

export type DeviceMessage =
  | { kind: "login"; imei: string; ack: Buffer | null }
  | {
      kind: "heartbeat";
      imei: string | null;
      ack: Buffer | null;
      ignition?: boolean;
      batteryPct?: number;
    }
  | { kind: "positions"; imei: string | null; positions: PositionIn[]; ack: Buffer | null }
  | {
      kind: "command_response";
      imei: string | null;
      commandId: string | null;
      text: string;
      ack: Buffer | null;
    }
  | { kind: "unknown"; imei: string | null; ack: Buffer | null }
  | { kind: "error"; reason: string };

export type DecodeContext = { imei?: string; serverTime?: number; rawRef?: string };

export type ProtocolHandshake =
  | {
      kind: "login";
      imei: string;
      bytesConsumed: number;
      ack: Buffer | null;
      rejectAck: Buffer | null;
    }
  | { kind: "incomplete" }
  | { kind: "error"; reason: string };

export type ProtocolCodec<Name extends string = string> = {
  readonly name: Name;
  detect(chunk: Uint8Array): boolean;
  handshake?(buffer: Buffer): ProtocolHandshake;
  extract(buffer: Buffer): { frames: Buffer[]; remainder: Buffer };
  decode(frame: Buffer, context?: DecodeContext): DeviceMessage;
};

export type DecodedChunk = {
  protocol: string;
  messages: DeviceMessage[];
  remainder: Buffer;
};
