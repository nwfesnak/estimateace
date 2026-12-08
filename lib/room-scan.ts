/**
 * LiDAR room scan (iPhone Pro / iPad Pro with LiDAR, iOS 16+), via the small native
 * Capacitor plugin in ios/App/App/RoomScanPlugin.swift (Apple RoomPlan).
 *
 * Everywhere else (web, Android, iPhones without LiDAR, older app builds without the
 * plugin) isRoomScanAvailable() is false and the UI shows manual measurements instead.
 */
import { Capacitor, registerPlugin } from '@capacitor/core';
import type { RoomMeasurements } from '@/lib/photo-estimate';

/** Raw result from the native plugin (feet / square feet, already converted). */
export type RoomScanResult = {
  floorSqft: number;
  wallSqft: number;
  grossWallSqft: number;
  perimeterLf: number;
  ceilingFt: number;
  walls: Array<{ widthFt: number; heightFt: number }>;
  doors: number;
  windows: number;
  openings: number;
  openingSqft: number;
  floorAreaSource: 'floor' | 'walls';
};

export type RoomScanPlugin = {
  isSupported(): Promise<{ supported: boolean }>;
  scanRoom(): Promise<RoomScanResult>;
  /** Closes an open scanner (added with the timeout fix; older app builds don't have it). */
  cancelScan?(): Promise<unknown>;
};

/** Longest a whole scan may take (walking the room + the native 20 s finish step). */
export const ROOM_SCAN_MAX_MS = 10 * 60_000;

const RoomScan = registerPlugin<RoomScanPlugin>('RoomScan');

/** True only inside the iOS app on a LiDAR device with the plugin compiled in. */
export async function isRoomScanAvailable(): Promise<boolean> {
  try {
    if (!Capacitor.isNativePlatform() || Capacitor.getPlatform() !== 'ios') return false;
    if (!Capacitor.isPluginAvailable('RoomScan')) return false;
    const { supported } = await RoomScan.isSupported();
    return supported === true;
  } catch {
    return false;
  }
}

/** Error from the room scan with a machine-readable code ("CANCELED", "TIMEOUT", "SCAN_FAILED", ...). */
export class RoomScanError extends Error {
  code: string;
  constructor(message: string, code: string) {
    super(message);
    this.name = 'RoomScanError';
    this.code = code;
  }
}

/**
 * Runs scanRoom() on the given plugin with a safety timeout, so the UI can never wait forever.
 * Settles exactly once: a late native result after a timeout is ignored. On timeout the scanner is
 * asked to close (best effort; older builds without cancelScan just ignore it).
 * Rejects with code "CANCELED" (user closed it), "TIMEOUT", or the native code/message.
 */
export function scanRoomWith(plugin: RoomScanPlugin, opts: { timeoutMs?: number } = {}): Promise<RoomScanResult> {
  const timeoutMs = opts.timeoutMs ?? ROOM_SCAN_MAX_MS;
  return new Promise<RoomScanResult>((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try {
        void Promise.resolve(plugin.cancelScan?.()).catch(() => undefined);
      } catch {
        /* older build: no cancelScan */
      }
      reject(new RoomScanError('The room scan took too long. Try again, or type the measurements.', 'TIMEOUT'));
    }, timeoutMs);
    let call: Promise<RoomScanResult>;
    try {
      call = Promise.resolve(plugin.scanRoom());
    } catch (e) {
      call = Promise.reject(e);
    }
    call.then(
      (result) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(result);
      },
      (e: unknown) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        const code = String((e as { code?: unknown })?.code || 'SCAN_FAILED');
        const message = e instanceof Error && e.message ? e.message : 'Room scan failed.';
        reject(new RoomScanError(message, code));
      }
    );
  });
}

/** Opens the native scanner (with the safety timeout). */
export function scanRoom(opts: { timeoutMs?: number } = {}): Promise<RoomScanResult> {
  return scanRoomWith(RoomScan, opts);
}

/**
 * What the UI should do with a failed scan: "canceled" = say nothing, keep the current
 * measurements; "timeout" / "error" = show `message`, keep the current measurements.
 */
export function describeScanFailure(e: unknown): { kind: 'canceled' | 'timeout' | 'error'; message: string } {
  const code = String((e as { code?: unknown })?.code || '');
  if (code === 'CANCELED') return { kind: 'canceled', message: '' };
  if (code === 'TIMEOUT') {
    return { kind: 'timeout', message: 'The room scan took too long. Try again, or type the measurements.' };
  }
  const msg = e instanceof Error && e.message ? e.message : '';
  return { kind: 'error', message: msg || 'Room scan failed. Try again, or type the measurements.' };
}

const r1 = (n: unknown) => {
  const v = Number(n);
  return Number.isFinite(v) && v > 0 ? Math.round(v * 10) / 10 : undefined;
};

/** Scan → the measurement shape the photo estimate uses. */
export function scanToMeasurements(scan: Partial<RoomScanResult>): RoomMeasurements {
  return {
    floorSqft: r1(scan.floorSqft),
    wallSqft: r1(scan.wallSqft),
    perimeterLf: r1(scan.perimeterLf),
    ceilingFt: r1(scan.ceilingFt),
    doors: Number(scan.doors) > 0 ? Math.round(Number(scan.doors)) : undefined,
    windows: Number(scan.windows) > 0 ? Math.round(Number(scan.windows)) : undefined,
    source: 'lidar',
  };
}

/**
 * Manual fallback: length × width × ceiling height (feet) → floor, walls, perimeter.
 * Doors (~21 sq ft) and windows (~15 sq ft) are taken off the wall area.
 */
export function manualMeasurements(input: {
  lengthFt?: number;
  widthFt?: number;
  ceilingFt?: number;
  doors?: number;
  windows?: number;
}): RoomMeasurements | null {
  const L = Number(input.lengthFt) || 0;
  const W = Number(input.widthFt) || 0;
  if (L <= 0 || W <= 0) return null;
  const H = Number(input.ceilingFt) > 0 ? Number(input.ceilingFt) : 8;
  const doors = Math.max(0, Math.round(Number(input.doors) || 0));
  const windows = Math.max(0, Math.round(Number(input.windows) || 0));
  const perimeter = 2 * (L + W);
  const walls = Math.max(0, perimeter * H - doors * 21 - windows * 15);
  return {
    floorSqft: r1(L * W),
    wallSqft: r1(walls),
    perimeterLf: r1(perimeter),
    ceilingFt: r1(H),
    doors: doors || undefined,
    windows: windows || undefined,
    source: 'manual',
  };
}
