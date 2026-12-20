export const CELL_SIZE = 3.2;
export const LEVEL_HEIGHT = 3.6;
export const WALL_HEIGHT_INDOOR = 3.32;
export const WALL_HEIGHT_HEDGE = 2.35;
export const WALL_THICKNESS = 0.28;
export const EYE_HEIGHT = 1.62;
export const PLAYER_RADIUS = 0.27;
export const DOOR_WIDTH = 1.48;
export const DOOR_HEIGHT = 2.48;

export const MAX_AXIS_XY = 256;
export const MAX_AXIS_Z = 64;
export const MAX_TOTAL_CELLS = 65536;

export const DIR_PX = 1 << 0; // +X (East)
export const DIR_NX = 1 << 1; // -X (West)
export const DIR_PY = 1 << 2; // +Y (South, Three +Z)
export const DIR_NY = 1 << 3; // -Y (North, Three -Z)
export const DIR_PZ = 1 << 4; // +Z (Up)
export const DIR_NZ = 1 << 5; // -Z (Down)

export interface DirMeta {
  bit: number;
  opp: number;
  dx: number;
  dy: number;
  dz: number;
}

export const DIRECTIONS: readonly DirMeta[] = [
  { bit: DIR_PX, opp: DIR_NX, dx: 1, dy: 0, dz: 0 },
  { bit: DIR_NX, opp: DIR_PX, dx: -1, dy: 0, dz: 0 },
  { bit: DIR_PY, opp: DIR_NY, dx: 0, dy: 1, dz: 0 },
  { bit: DIR_NY, opp: DIR_PY, dx: 0, dy: -1, dz: 0 },
  { bit: DIR_PZ, opp: DIR_NZ, dx: 0, dy: 0, dz: 1 },
  { bit: DIR_NZ, opp: DIR_PZ, dx: 0, dy: 0, dz: -1 },
];

export type MazeTheme = 'tunnel' | 'brick' | 'hedge';

export interface LockColorSpec {
  id: number;
  code: string;
  label: string;
  hex: string;
  emissive: string;
  darkHex: string;
}

export const LOCK_COLORS: readonly LockColorSpec[] = [
  { id: 0, code: 'A', label: 'Янтарный', hex: '#E5A93C', emissive: '#D9911A', darkHex: '#6E4B0F' },
  { id: 1, code: 'B', label: 'Бирюзовый', hex: '#2DD4BF', emissive: '#14B8A6', darkHex: '#0F5C53' },
  { id: 2, code: 'C', label: 'Рубиновый', hex: '#F43F5E', emissive: '#E11D48', darkHex: '#6E1426' },
  { id: 3, code: 'D', label: 'Изумрудный', hex: '#34D399', emissive: '#10B981', darkHex: '#115940' },
];

export function getLockSpec(lockId: number, totalLocks = 4): LockColorSpec {
  const base = LOCK_COLORS[((lockId % LOCK_COLORS.length) + LOCK_COLORS.length) % LOCK_COLORS.length];
  if (totalLocks <= LOCK_COLORS.length && lockId < LOCK_COLORS.length) {
    return { ...base, id: lockId };
  }
  const tier = Math.floor(lockId / LOCK_COLORS.length) + 1;
  return {
    ...base,
    id: lockId,
    code: `${base.code}${tier}`,
    label: `${base.label} ${tier}`,
  };
}

export interface CellCoord {
  x: number;
  y: number;
  z: number;
}

export interface RoomData {
  id: number;
  x0: number;
  y0: number;
  z0: number;
  sx: number;
  sy: number;
  sz: number;
}

export type DoorAxis = 'x' | 'y'; // 'x' connects (x,y,z)<->(x+1,y,z); 'y' connects (x,y,z)<->(x,y+1,z)

export interface DoorData {
  id: string;
  edgeKey: string;
  x: number;
  y: number;
  z: number;
  axis: DoorAxis;
  kind: 'normal' | 'locked';
  lockId: number | null; // 0..3 when kind === 'locked'
  initialLocked: boolean;
}

export interface KeyData {
  id: string;
  lockId: number;
  x: number;
  y: number;
  z: number;
}

export interface MazeConfig {
  M: number;
  N: number;
  K: number;
  M0: number;
  N0: number;
  K0: number;
  /** Percentage of placed doors that are locked with a matching key (0..100) */
  keyPercent: number;
}

export interface VerificationReport {
  valid: boolean;
  symmetric: boolean;
  boundariesClosed: boolean;
  connected: boolean;
  roomsValid: boolean;
  doorsNonBypassable: boolean;
  allKeysCollectible: boolean;
  allKeysRequiredForExit: boolean;
  exitReachableWithKeys: boolean;
  errors: string[];
  reachableCells: number;
  totalCells: number;
  shortestPathLength: number; // number of transitions
  basePathLength: number; // ignoring keys/locks
}

export interface MazeData {
  config: MazeConfig;
  seed: number;
  /** Bitmask per cell indexed by z * M * N + y * M + x */
  passages: Uint8Array;
  /** Room index per cell, or -1 if corridor */
  roomMap: Int16Array;
  rooms: RoomData[];
  entrance: CellCoord;
  exit: CellCoord;
  doors: DoorData[];
  doorByEdge: Record<string, string>;
  keys: KeyData[];
  keyByCell: Record<number, string>;
  /** Shortest solution path (sequence of cells, may revisit when fetching keys) */
  solutionPath: CellCoord[];
  verification: VerificationReport;
  warnings: string[];
  targetRoomCount: number;
}

export interface DoorRuntimeState {
  isOpen: boolean;
  isLocked: boolean;
}

export interface PlayerState {
  worldX: number; // Three.js X
  worldY: number; // Three.js Y (floor height + climb offset)
  worldZ: number; // Three.js Z (maps to maze Y)
  yaw: number;    // radians, 0 faces North (-Z)
  pitch: number;  // radians
  cellX: number;
  cellY: number;
  cellZ: number;
}

export function cellIndex(x: number, y: number, z: number, M: number, N: number): number {
  return z * M * N + y * M + x;
}

export function indexToCoord(idx: number, M: number, N: number): CellCoord {
  const layerSize = M * N;
  const z = Math.floor(idx / layerSize);
  const rem = idx - z * layerSize;
  const y = Math.floor(rem / M);
  const x = rem - y * M;
  return { x, y, z };
}

export function inBounds(x: number, y: number, z: number, M: number, N: number, K: number): boolean {
  return x >= 0 && x < M && y >= 0 && y < N && z >= 0 && z < K;
}

export function edgeKeyForCells(
  x1: number,
  y1: number,
  z1: number,
  x2: number,
  y2: number,
  z2: number,
): string | null {
  if (z1 !== z2) return null;
  if (y1 === y2 && Math.abs(x1 - x2) === 1) {
    return `${Math.min(x1, x2)},${y1},${z1},x`;
  }
  if (x1 === x2 && Math.abs(y1 - y2) === 1) {
    return `${x1},${Math.min(y1, y2)},${z1},y`;
  }
  return null;
}

export function coordToWorldCenter(x: number, y: number, z: number): { wx: number; wy: number; wz: number } {
  return {
    wx: (x + 0.5) * CELL_SIZE,
    wy: z * LEVEL_HEIGHT,
    wz: (y + 0.5) * CELL_SIZE,
  };
}

export function worldToCell(wx: number, wy: number, wz: number, M: number, N: number, K: number): CellCoord {
  const x = Math.max(0, Math.min(M - 1, Math.floor(wx / CELL_SIZE)));
  const y = Math.max(0, Math.min(N - 1, Math.floor(wz / CELL_SIZE)));
  const z = Math.max(0, Math.min(K - 1, Math.floor((wy + 0.35) / LEVEL_HEIGHT)));
  return { x, y, z };
}

export interface ValidationResult {
  ok: boolean;
  error?: string;
  config?: MazeConfig;
  warnings: string[];
}

export function validateMazeConfig(
  rawM: string,
  rawN: string,
  rawK: string,
  rawM0: string,
  rawN0: string,
  rawK0: string,
  rawKeyPercent = '30',
): ValidationResult {
  const warnings: string[] = [];

  const parseIntStrict = (raw: string, label: string, minVal = 1): number | string => {
    const trimmed = raw.trim();
    if (!/^\d+$/.test(trimmed)) {
      return `Поле «${label}» должно быть целым числом.`;
    }
    const n = Number.parseInt(trimmed, 10);
    if (!Number.isSafeInteger(n) || n < minVal) {
      return `Поле «${label}» должно быть целым числом не меньше ${minVal}.`;
    }
    return n;
  };

  const M = parseIntStrict(rawM, 'M (X)');
  if (typeof M === 'string') return { ok: false, error: M, warnings };
  const N = parseIntStrict(rawN, 'N (Y)');
  if (typeof N === 'string') return { ok: false, error: N, warnings };
  const K = parseIntStrict(rawK, 'K (Z)');
  if (typeof K === 'string') return { ok: false, error: K, warnings };

  const M0raw = parseIntStrict(rawM0, 'M0');
  if (typeof M0raw === 'string') return { ok: false, error: M0raw, warnings };
  const N0raw = parseIntStrict(rawN0, 'N0');
  if (typeof N0raw === 'string') return { ok: false, error: N0raw, warnings };
  const K0raw = parseIntStrict(rawK0, 'K0');
  if (typeof K0raw === 'string') return { ok: false, error: K0raw, warnings };

  const keyPercent = parseIntStrict(rawKeyPercent, 'Ключи (%)', 0);
  if (typeof keyPercent === 'string') return { ok: false, error: keyPercent, warnings };
  if (keyPercent > 100) {
    return { ok: false, error: 'Процент ключей должен быть от 0 до 100.', warnings };
  }

  if (M > MAX_AXIS_XY || N > MAX_AXIS_XY) {
    return {
      ok: false,
      error: `Размеры M и N не должны превышать ${MAX_AXIS_XY} (указано ${M}×${N}).`,
      warnings,
    };
  }

  if (K > MAX_AXIS_Z) {
    return {
      ok: false,
      error: `Количество уровней K не должно превышать ${MAX_AXIS_Z} (указано ${K}).`,
      warnings,
    };
  }

  if (M === 1 && N === 1 && K === 1) {
    return {
      ok: false,
      error: 'Размер 1×1×1 запрещён: у единственной клетки не должно быть всех закрытых сторон. Укажите хотя бы 2 клетки.',
      warnings,
    };
  }

  const total = M * N * K;
  if (total > MAX_TOTAL_CELLS) {
    return {
      ok: false,
      error: `Слишком большой лабиринт: ${total} клеток (максимум ${MAX_TOTAL_CELLS} для плавной работы 3D).`,
      warnings,
    };
  }

  let M0 = M0raw;
  let N0 = N0raw;
  let K0 = K0raw;

  if (M0 > M) {
    warnings.push(`M0 уменьшено с ${M0} до ${M} (размер лабиринта по X).`);
    M0 = M;
  }
  if (N0 > N) {
    warnings.push(`N0 уменьшено с ${N0} до ${N} (размер лабиринта по Y).`);
    N0 = N;
  }
  if (K0 > K) {
    warnings.push(`K0 уменьшено с ${K0} до ${K} (размер лабиринта по Z).`);
    K0 = K;
  }

  return {
    ok: true,
    config: { M, N, K, M0, N0, K0, keyPercent },
    warnings,
  };
}
