import net from "node:net";

import { encodeGt06Location, encodeGt06Login } from "./protocols/gt06.js";
import { encodeTeltonikaAvl, encodeTeltonikaImei } from "./protocols/teltonika.js";

export type SimulationOptions = {
  host: string;
  port: number;
  deviceCount?: number;
  durationMs?: number;
  intervalMs?: number;
  unknownImeiCheck?: boolean;
};

export type SimulationReport = {
  devices: number;
  gt06Devices: number;
  teltonikaDevices: number;
  framesSent: number;
  acksReceived: number;
  unknownRejected: boolean;
  elapsedMs: number;
};

export function simulatorImeis(count: number): string[] {
  return Array.from({ length: count }, (_, idx) => `35849201${String(idx + 1).padStart(7, "0")}`);
}

function sendAndWaitBytes(socket: net.Socket, payload: Buffer, expectedBytes: number, timeoutMs = 5000): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    let acc: Buffer<ArrayBufferLike> = Buffer.alloc(0);
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error(`Timed out waiting for ${expectedBytes} ACK bytes`));
    }, timeoutMs);

    const onData = (chunk: Buffer) => {
      acc = Buffer.concat([acc, chunk]);
      if (acc.length >= expectedBytes) {
        cleanup();
        resolve(acc.subarray(0, expectedBytes));
      }
    };
    const onError = (err: Error) => {
      cleanup();
      reject(err);
    };
    const onClose = () => {
      cleanup();
      reject(new Error("Socket closed before ACK"));
    };
    const cleanup = () => {
      clearTimeout(timer);
      socket.off("data", onData);
      socket.off("error", onError);
      socket.off("close", onClose);
    };

    socket.on("data", onData);
    socket.on("error", onError);
    socket.on("close", onClose);
    socket.write(payload);
  });
}

async function runGt06Device(
  host: string,
  port: number,
  imei: string,
  index: number,
  ticks: number,
  intervalMs: number,
): Promise<{ sent: number; acked: number }> {
  const socket = net.createConnection({ host, port });
  await new Promise<void>((resolve, reject) => {
    socket.once("connect", resolve);
    socket.once("error", reject);
  });

  let sent = 0;
  let acked = 0;
  try {
    const loginAck = await sendAndWaitBytes(socket, encodeGt06Login(imei, 1), 10);
    if (loginAck[0] !== 0x78 || loginAck[1] !== 0x78 || loginAck[3] !== 0x01) {
      throw new Error(`Invalid GT06 login ACK for ${imei}`);
    }
    sent++;
    acked++;

    const baseTime = Date.now();
    const stepMs = Math.max(1000, intervalMs);
    for (let t = 0; t < ticks; t++) {
      const serial = t + 2;
      const frame = encodeGt06Location(
        {
          fixTime: baseTime + t * stepMs,
          lat: -33.4489 + (index * 0.002) + (t * 0.0005),
          lon: -70.6693 - (index * 0.002) + (t * 0.0004),
          speedKph: 35 + ((index + t) % 45),
          headingDeg: (index * 36 + t * 15) % 360,
          satellites: 9,
          ignition: true,
        },
        serial,
      );
      const ack = await sendAndWaitBytes(socket, frame, 10);
      if (ack.readUInt16BE(4) !== serial) {
        throw new Error(`GT06 serial mismatch for ${imei}: expected ${serial}, got ${ack.readUInt16BE(4)}`);
      }
      sent++;
      acked++;
      if (t + 1 < ticks && intervalMs > 0) {
        await new Promise((r) => setTimeout(r, intervalMs));
      }
    }
  } finally {
    socket.end();
  }
  return { sent, acked };
}

async function runTeltonikaDevice(
  host: string,
  port: number,
  imei: string,
  index: number,
  ticks: number,
  intervalMs: number,
): Promise<{ sent: number; acked: number }> {
  const socket = net.createConnection({ host, port });
  await new Promise<void>((resolve, reject) => {
    socket.once("connect", resolve);
    socket.once("error", reject);
  });

  let sent = 0;
  let acked = 0;
  try {
    const imeiAck = await sendAndWaitBytes(socket, encodeTeltonikaImei(imei), 1);
    if (imeiAck[0] !== 0x01) throw new Error(`Teltonika IMEI rejected for ${imei}`);
    sent++;
    acked++;

    const baseTime = Date.now();
    const stepMs = Math.max(1000, intervalMs);
    for (let t = 0; t < ticks; t++) {
      const frame = encodeTeltonikaAvl(
        [
          {
            fixTime: baseTime + t * stepMs,
            lat: -23.5505 + (index * 0.002) + (t * 0.0005),
            lon: -46.6333 + (index * 0.002) - (t * 0.0004),
            speedKph: 42 + ((index + t) % 40),
            headingDeg: (index * 30 + t * 20) % 360,
            satellites: 11,
            ignition: true,
            externalVoltageV: 13.8,
            odometerM: 120_000 + t * 250,
          },
        ],
        index % 4 === 0,
      );
      const ack = await sendAndWaitBytes(socket, frame, 4);
      if (ack.readUInt32BE(0) !== 1) {
        throw new Error(`Teltonika record ACK mismatch for ${imei}`);
      }
      sent++;
      acked++;
      if (t + 1 < ticks && intervalMs > 0) {
        await new Promise((r) => setTimeout(r, intervalMs));
      }
    }
  } finally {
    socket.end();
  }
  return { sent, acked };
}

async function verifyUnknownImeiRejected(host: string, port: number): Promise<boolean> {
  const socket = net.createConnection({ host, port });
  await new Promise<void>((resolve, reject) => {
    socket.once("connect", resolve);
    socket.once("error", reject);
  });
  try {
    const ack = await sendAndWaitBytes(socket, encodeTeltonikaImei("999999999999999"), 1, 2000);
    return ack[0] === 0x00;
  } finally {
    socket.destroy();
  }
}

export async function runDeviceSimulation(options: SimulationOptions): Promise<SimulationReport> {
  const deviceCount = options.deviceCount ?? 10;
  const durationMs = options.durationMs ?? 60_000;
  const intervalMs = options.intervalMs ?? 5_000;
  const ticks = Math.max(1, Math.floor(durationMs / Math.max(1, intervalMs)));
  const imeis = simulatorImeis(deviceCount);
  const start = Date.now();

  let gt06Devices = 0;
  let teltonikaDevices = 0;

  const jobs = imeis.map((imei, idx) => {
    if (idx % 2 === 0) {
      gt06Devices++;
      return runGt06Device(options.host, options.port, imei, idx, ticks, intervalMs);
    }
    teltonikaDevices++;
    return runTeltonikaDevice(options.host, options.port, imei, idx, ticks, intervalMs);
  });

  const results = await Promise.all(jobs);
  const unknownRejected = options.unknownImeiCheck === false ? true : await verifyUnknownImeiRejected(options.host, options.port);

  return {
    devices: deviceCount,
    gt06Devices,
    teltonikaDevices,
    framesSent: results.reduce((sum, r) => sum + r.sent, 0),
    acksReceived: results.reduce((sum, r) => sum + r.acked, 0),
    unknownRejected,
    elapsedMs: Date.now() - start,
  };
}
