import {
  CellCoord,
  DIRECTIONS,
  DIR_PX,
  DIR_PY,
  DIR_PZ,
  DoorAxis,
  DoorData,
  KeyData,
  MazeConfig,
  MazeData,
  RoomData,
  cellIndex,
  indexToCoord,
} from './types';
import { findBridgeEdges, verifyMaze } from './verifier';

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function carvePassage(
  passages: Uint8Array,
  x1: number,
  y1: number,
  z1: number,
  x2: number,
  y2: number,
  z2: number,
  M: number,
  N: number,
): void {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const dz = z2 - z1;
  for (const d of DIRECTIONS) {
    if (d.dx === dx && d.dy === dy && d.dz === dz) {
      const i1 = cellIndex(x1, y1, z1, M, N);
      const i2 = cellIndex(x2, y2, z2, M, N);
      passages[i1] |= d.bit;
      passages[i2] |= d.opp;
      return;
    }
  }
}

function computeTargetRoomCount(config: MazeConfig): number {
  const { M, N, K, M0, N0, K0 } = config;
  if (M0 <= 1 && N0 <= 1 && K0 <= 1) return 0;
  const total = M * N * K;
  const avgVol = Math.max(2, ((M0 + 1) * 0.5) * ((N0 + 1) * 0.5) * ((K0 + 1) * 0.5));
  const raw = Math.round((total * 0.28) / avgVol);
  return Math.max(1, Math.min(250, raw));
}

function placeRooms(
  config: MazeConfig,
  passages: Uint8Array,
  roomMap: Int16Array,
  rng: () => number,
): { rooms: RoomData[]; targetRoomCount: number } {
  const { M, N, K, M0, N0, K0 } = config;
  const targetRoomCount = computeTargetRoomCount(config);
  const rooms: RoomData[] = [];
  if (targetRoomCount === 0) return { rooms, targetRoomCount };

  const maxAttempts = Math.min(8000, targetRoomCount * 35 + 60);
  for (let attempt = 0; attempt < maxAttempts && rooms.length < targetRoomCount; attempt++) {
    const sx = 1 + Math.floor(rng() * M0);
    const sy = 1 + Math.floor(rng() * N0);
    const sz = 1 + Math.floor(rng() * K0);

    // Ensure at least one dimension >= 2 so it is an actual multi-cell room
    if (sx === 1 && sy === 1 && sz === 1) continue;
    if (sx > M || sy > N || sz > K) continue;

    const x0 = Math.floor(rng() * (M - sx + 1));
    const y0 = Math.floor(rng() * (N - sy + 1));
    const z0 = Math.floor(rng() * (K - sz + 1));

    // Check overlap with existing rooms
    let overlaps = false;
    for (let z = z0; z < z0 + sz && !overlaps; z++) {
      for (let y = y0; y < y0 + sy && !overlaps; y++) {
        for (let x = x0; x < x0 + sx; x++) {
          if (roomMap[cellIndex(x, y, z, M, N)] !== -1) {
            overlaps = true;
            break;
          }
        }
      }
    }
    if (overlaps) continue;

    const roomId = rooms.length;
    rooms.push({ id: roomId, x0, y0, z0, sx, sy, sz });

    for (let z = z0; z < z0 + sz; z++) {
      for (let y = y0; y < y0 + sy; y++) {
        for (let x = x0; x < x0 + sx; x++) {
          roomMap[cellIndex(x, y, z, M, N)] = roomId;
          // Open all internal horizontal AND vertical partitions
          if (x + 1 < x0 + sx) carvePassage(passages, x, y, z, x + 1, y, z, M, N);
          if (y + 1 < y0 + sy) carvePassage(passages, x, y, z, x, y + 1, z, M, N);
          if (z + 1 < z0 + sz) carvePassage(passages, x, y, z, x, y, z + 1, M, N);
        }
      }
    }
  }

  return { rooms, targetRoomCount };
}

class UnionFind {
  parent: Int32Array;
  rank: Uint8Array;
  constructor(n: number) {
    this.parent = new Int32Array(n);
    this.rank = new Uint8Array(n);
    for (let i = 0; i < n; i++) this.parent[i] = i;
  }
  find(x: number): number {
    let r = x;
    while (this.parent[r] !== r) r = this.parent[r];
    let c = x;
    while (c !== r) {
      const p = this.parent[c];
      this.parent[c] = r;
      c = p;
    }
    return r;
  }
  union(a: number, b: number): boolean {
    const ra = this.find(a);
    const rb = this.find(b);
    if (ra === rb) return false;
    if (this.rank[ra] < this.rank[rb]) this.parent[ra] = rb;
    else if (this.rank[ra] > this.rank[rb]) this.parent[rb] = ra;
    else {
      this.parent[rb] = ra;
      this.rank[ra]++;
    }
    return true;
  }
}


function computeDistancesAndParent(
  startIdx: number,
  config: MazeConfig,
  passages: Uint8Array,
): { dist: Int32Array; parent: Int32Array; maxDist: number } {
  const { M, N, K } = config;
  const MN = M * N;
  const total = MN * K;
  const dist = new Int32Array(total).fill(-1);
  const parent = new Int32Array(total).fill(-1);
  const queue = new Int32Array(total);
  dist[startIdx] = 0;
  let head = 0;
  let tail = 0;
  let maxDist = 0;
  queue[tail++] = startIdx;

  while (head < tail) {
    const u = queue[head++];
    const nextD = dist[u] + 1;
    const z = Math.floor(u / MN);
    const rem = u - z * MN;
    const y = Math.floor(rem / M);
    const x = rem - y * M;
    const mask = passages[u];

    if ((mask & 1) !== 0 && x + 1 < M) {
      const v = u + 1;
      if (dist[v] === -1) { dist[v] = nextD; parent[v] = u; if (nextD > maxDist) maxDist = nextD; queue[tail++] = v; }
    }
    if ((mask & 2) !== 0 && x > 0) {
      const v = u - 1;
      if (dist[v] === -1) { dist[v] = nextD; parent[v] = u; if (nextD > maxDist) maxDist = nextD; queue[tail++] = v; }
    }
    if ((mask & 4) !== 0 && y + 1 < N) {
      const v = u + M;
      if (dist[v] === -1) { dist[v] = nextD; parent[v] = u; if (nextD > maxDist) maxDist = nextD; queue[tail++] = v; }
    }
    if ((mask & 8) !== 0 && y > 0) {
      const v = u - M;
      if (dist[v] === -1) { dist[v] = nextD; parent[v] = u; if (nextD > maxDist) maxDist = nextD; queue[tail++] = v; }
    }
    if ((mask & 16) !== 0 && z + 1 < K) {
      const v = u + MN;
      if (dist[v] === -1) { dist[v] = nextD; parent[v] = u; if (nextD > maxDist) maxDist = nextD; queue[tail++] = v; }
    }
    if ((mask & 32) !== 0 && z > 0) {
      const v = u - MN;
      if (dist[v] === -1) { dist[v] = nextD; parent[v] = u; if (nextD > maxDist) maxDist = nextD; queue[tail++] = v; }
    }
  }

  return { dist, parent, maxDist };
}

function getEdgeDoorInfo(ek: string): { x: number; y: number; z: number; axis: DoorAxis } {
  const [xs, ys, zs, axis] = ek.split(',');
  return {
    x: Number(xs),
    y: Number(ys),
    z: Number(zs),
    axis: axis as DoorAxis,
  };
}

function placeDoorsAndKeys(
  config: MazeConfig,
  passages: Uint8Array,
  roomMap: Int16Array,
  entrance: CellCoord,
  exit: CellCoord,
  rng: () => number,
  warnings: string[],
): { doors: DoorData[]; doorByEdge: Record<string, string>; keys: KeyData[]; keyByCell: Record<number, string> } {
  const { M, N, K } = config;
  const MN = M * N;
  const total = MN * K;
  const startIdx = cellIndex(entrance.x, entrance.y, entrance.z, M, N);
  const endIdx = cellIndex(exit.x, exit.y, exit.z, M, N);

  const doors: DoorData[] = [];
  const doorByEdge: Record<string, string> = {};
  const keys: KeyData[] = [];
  const keyByCell: Record<number, string> = {};

  if (total < 4) {
    return { doors, doorByEdge, keys, keyByCell };
  }

  // 1. Strictly restrict ALL doors (ordinary & locked) to 3D graph bridge edges
  const bridgeSet = findBridgeEdges(config, passages);
  const bridgesByZ: string[][] = Array.from({ length: K }, () => []);
  let totalBridgeCandidates = 0;

  for (let z = 0; z < K; z++) {
    const bucket = bridgesByZ[z];
    for (let y = 0; y < N; y++) {
      for (let x = 0; x < M; x++) {
        const i1 = cellIndex(x, y, z, M, N);
        const mask = passages[i1];
        const r1 = roomMap[i1];

        if ((mask & DIR_PX) !== 0 && x + 1 < M) {
          const i2 = i1 + 1;
          const r2 = roomMap[i2];
          if (!(r1 !== -1 && r1 === r2) && i1 !== startIdx && i2 !== startIdx) {
            const ek = `${x},${y},${z},x`;
            if (bridgeSet.has(ek)) {
              bucket.push(ek);
              totalBridgeCandidates++;
            }
          }
        }
        if ((mask & DIR_PY) !== 0 && y + 1 < N) {
          const i2 = i1 + M;
          const r2 = roomMap[i2];
          if (!(r1 !== -1 && r1 === r2) && i1 !== startIdx && i2 !== startIdx) {
            const ek = `${x},${y},${z},y`;
            if (bridgeSet.has(ek)) {
              bucket.push(ek);
              totalBridgeCandidates++;
            }
          }
        }
      }
    }
  }

  if (totalBridgeCandidates === 0) {
    return { doors, doorByEdge, keys, keyByCell };
  }

  // Shuffle each Z-level bucket so door placement never favors Z = 0 or top-left corners
  for (let z = 0; z < K; z++) {
    const bucket = bridgesByZ[z];
    for (let i = bucket.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      const tmp = bucket[i];
      bucket[i] = bucket[j];
      bucket[j] = tmp;
    }
  }

  // Full unlocked distance field + parent tree from entrance
  const { dist: distFromStart, parent: parentFromStart, maxDist } = computeDistancesAndParent(
    startIdx,
    config,
    passages,
  );

  // Collect bridge edges along the entrance -> exit path (ordered shallowest -> deepest)
  const pathBridgeCandidates: string[] = [];
  if (distFromStart[endIdx] !== -1) {
    let cur = endIdx;
    while (cur !== startIdx && cur !== -1) {
      const prev = parentFromStart[cur];
      if (prev === -1) break;
      const diff = cur - prev;
      if (diff === 1 || diff === -1 || diff === M || diff === -M) {
        const lo = Math.min(cur, prev);
        const lz = Math.floor(lo / MN);
        const lrem = lo - lz * MN;
        const ly = Math.floor(lrem / M);
        const lx = lrem - ly * M;
        const axis: DoorAxis = Math.abs(diff) === 1 ? 'x' : 'y';
        const ek = `${lx},${ly},${lz},${axis}`;
        const r1 = roomMap[prev];
        const r2 = roomMap[cur];
        if (bridgeSet.has(ek) && !(r1 !== -1 && r1 === r2) && prev !== startIdx && cur !== startIdx) {
          pathBridgeCandidates.push(ek);
        }
      }
      cur = prev;
    }
    pathBridgeCandidates.reverse();
  }

  // Place non-bypassable bridge doors
  const targetDoors = Math.max(
    1,
    Math.min(400, Math.floor(total * 0.14), Math.ceil(totalBridgeCandidates * 0.18)),
  );
  const cellDoorCount = new Uint8Array(total);
  const tryAddDoor = (ek: string, requireRoomBoundary: boolean): boolean => {
    if (doorByEdge[ek]) return false;
    const { x, y, z, axis } = getEdgeDoorInfo(ek);
    const i1 = cellIndex(x, y, z, M, N);
    const i2 = axis === 'x' ? i1 + 1 : i1 + M;
    if (cellDoorCount[i1] >= 1 || cellDoorCount[i2] >= 1) return false;
    if (requireRoomBoundary && (roomMap[i1] !== -1) === (roomMap[i2] !== -1)) return false;

    const doorId = `door-norm-${doors.length}`;
    doors.push({ id: doorId, edgeKey: ek, x, y, z, axis, kind: 'normal', lockId: null, initialLocked: false });
    doorByEdge[ek] = doorId;
    cellDoorCount[i1]++;
    cellDoorCount[i2]++;
    return true;
  };

  // Pass 0: prioritize spaced bridge doors along the entrance -> exit path
  // so exit can be strictly gated by locked doors for any keyPercent > 0
  if (pathBridgeCandidates.length > 0) {
    const desiredPathDoors = config.keyPercent > 0
      ? Math.min(pathBridgeCandidates.length, Math.max(1, Math.min(targetDoors, Math.ceil(targetDoors * 0.5))))
      : Math.min(pathBridgeCandidates.length, Math.max(1, Math.ceil(targetDoors * 0.25)));
    for (let k = 0; k < desiredPathDoors && doors.length < targetDoors; k++) {
      const idx = Math.min(
        pathBridgeCandidates.length - 1,
        Math.floor(((k + 0.5) / desiredPathDoors) * pathBridgeCandidates.length),
      );
      tryAddDoor(pathBridgeCandidates[idx], false);
    }
    // Ensure at least 1 path bridge door if spacing hit an adjacent-cell conflict
    if (config.keyPercent > 0 && doors.length === 0) {
      for (let i = pathBridgeCandidates.length - 1; i >= 0; i--) {
        if (tryAddDoor(pathBridgeCandidates[i], false)) break;
      }
    }
  }

  // Round-robin across Z levels so every level receives its fair share of doors
  const addRoundRobinDoors = (requireRoomBoundary: boolean, maxAttempts: number) => {
    const cursors = new Int32Array(K);
    const activeZ: number[] = [];
    for (let z = 0; z < K; z++) {
      if (bridgesByZ[z].length > 0) activeZ.push(z);
    }
    let attempts = 0;
    let madeProgress = true;
    while (doors.length < targetDoors && attempts < maxAttempts && madeProgress) {
      madeProgress = false;
      for (let zi = 0; zi < activeZ.length && doors.length < targetDoors && attempts < maxAttempts; zi++) {
        const z = activeZ[zi];
        const bucket = bridgesByZ[z];
        let cur = cursors[z];
        while (cur < bucket.length && attempts < maxAttempts) {
          const ek = bucket[cur++];
          attempts++;
          if (tryAddDoor(ek, requireRoomBoundary)) {
            madeProgress = true;
            break;
          }
        }
        cursors[z] = cur;
        if (cur < bucket.length) madeProgress = true;
      }
    }
  };

  const maxScan = Math.min(totalBridgeCandidates, targetDoors * 18 + 120);

  // Pass 1: room-boundary bridge doorways balanced across all levels
  addRoundRobinDoors(true, maxScan);

  // Pass 2: remaining corridor bridge doors balanced across all levels
  addRoundRobinDoors(false, maxScan * 2);

  // 2. Compute exact target number of locked doors from user-configured percentage
  const targetLocks = config.keyPercent <= 0
    ? 0
    : Math.min(doors.length, Math.max(1, Math.round((doors.length * config.keyPercent) / 100)));

  if (targetLocks === 0) {
    return { doors, doorByEdge, keys, keyByCell };
  }

  // 3. Contract the maze along ALL placed bridge doors into a Super-Tree T (size <= 401 nodes!)
  const numDoors = doors.length;
  const doorBitAtCell = new Uint8Array(total);
  const doorIdxAtCell = new Int16Array(total).fill(-1);
  for (let dIdx = 0; dIdx < numDoors; dIdx++) {
    const d = doors[dIdx];
    const i1 = cellIndex(d.x, d.y, d.z, M, N);
    const i2 = d.axis === 'x' ? i1 + 1 : i1 + M;
    doorBitAtCell[i1] = d.axis === 'x' ? 1 : 4;
    doorBitAtCell[i2] = d.axis === 'x' ? 2 : 8;
    doorIdxAtCell[i1] = dIdx;
    doorIdxAtCell[i2] = dIdx;
  }

  const compOf = new Int32Array(total).fill(-1);
  let numComps = 0;
  const queue = new Int32Array(total);
  for (let s = 0; s < total; s++) {
    if (compOf[s] !== -1) continue;
    compOf[s] = numComps;
    let qh = 0;
    let qt = 0;
    queue[qt++] = s;
    while (qh < qt) {
      const u = queue[qh++];
      const z = Math.floor(u / MN);
      const rem = u - z * MN;
      const y = Math.floor(rem / M);
      const x = rem - y * M;
      const mask = passages[u];
      const dBit = doorBitAtCell[u];

      if ((mask & 1) !== 0 && x + 1 < M && (dBit & 1) === 0) {
        const v = u + 1;
        if (compOf[v] === -1) { compOf[v] = numComps; queue[qt++] = v; }
      }
      if ((mask & 2) !== 0 && x > 0 && (dBit & 2) === 0) {
        const v = u - 1;
        if (compOf[v] === -1) { compOf[v] = numComps; queue[qt++] = v; }
      }
      if ((mask & 4) !== 0 && y + 1 < N && (dBit & 4) === 0) {
        const v = u + M;
        if (compOf[v] === -1) { compOf[v] = numComps; queue[qt++] = v; }
      }
      if ((mask & 8) !== 0 && y > 0 && (dBit & 8) === 0) {
        const v = u - M;
        if (compOf[v] === -1) { compOf[v] = numComps; queue[qt++] = v; }
      }
      if ((mask & 16) !== 0 && z + 1 < K) {
        const v = u + MN;
        if (compOf[v] === -1) { compOf[v] = numComps; queue[qt++] = v; }
      }
      if ((mask & 32) !== 0 && z > 0) {
        const v = u - MN;
        if (compOf[v] === -1) { compOf[v] = numComps; queue[qt++] = v; }
      }
    }
    numComps++;
  }

  const rootComp = compOf[startIdx];
  const goalComp = compOf[endIdx];
  if (rootComp === goalComp) {
    warnings.push('На пути от входа до выхода нет подходящих дверей для замков с ключами.');
    return { doors, doorByEdge, keys, keyByCell };
  }

  // Build Super-Tree adjacency list
  const treeAdj: Array<Array<{ to: number; doorIdx: number }>> = Array.from(
    { length: numComps },
    () => [],
  );
  for (let dIdx = 0; dIdx < numDoors; dIdx++) {
    const d = doors[dIdx];
    const i1 = cellIndex(d.x, d.y, d.z, M, N);
    const i2 = d.axis === 'x' ? i1 + 1 : i1 + M;
    const c1 = compOf[i1];
    const c2 = compOf[i2];
    treeAdj[c1].push({ to: c2, doorIdx: dIdx });
    treeAdj[c2].push({ to: c1, doorIdx: dIdx });
  }

  // Root T at rootComp with iterative DFS for parent pointers & Euler tour (O(1) subtree queries)
  const treeParent = new Int32Array(numComps).fill(-1);
  const treeParentDoor = new Int32Array(numComps).fill(-1);
  const treeDepth = new Int32Array(numComps);
  const tin = new Int32Array(numComps);
  const tout = new Int32Array(numComps);
  const childCompOfDoor = new Int32Array(numDoors).fill(-1);
  const dfsStack = new Int32Array(numComps);
  const dfsCursor = new Int32Array(numComps);
  let timer = 0;
  let sp = 0;
  dfsStack[sp++] = rootComp;
  tin[rootComp] = timer++;

  while (sp > 0) {
    const u = dfsStack[sp - 1];
    const cur = dfsCursor[u];
    const es = treeAdj[u];
    if (cur < es.length) {
      dfsCursor[u] = cur + 1;
      const e = es[cur];
      if (e.to === treeParent[u]) continue;
      treeParent[e.to] = u;
      treeParentDoor[e.to] = e.doorIdx;
      treeDepth[e.to] = treeDepth[u] + 1;
      childCompOfDoor[e.doorIdx] = e.to;
      tin[e.to] = timer++;
      dfsStack[sp++] = e.to;
    } else {
      tout[u] = timer - 1;
      sp--;
    }
  }

  const isInSubtree = (anc: number, node: number): boolean =>
    tin[anc] <= tin[node] && tin[node] <= tout[anc];

  // Identify path doors vs side doors
  const isPathDoor = new Uint8Array(numDoors);
  const pathDoorIndices: number[] = [];
  {
    let c = goalComp;
    while (c !== rootComp && c !== -1) {
      const dIdx = treeParentDoor[c];
      if (dIdx !== -1) {
        isPathDoor[dIdx] = 1;
        pathDoorIndices.push(dIdx);
      }
      c = treeParent[c];
    }
    pathDoorIndices.reverse(); // shallowest -> deepest along entrance -> exit
  }

  // Group eligible maze cells per super-node (CSR format) + summary stats for fast scoring
  const compCounts = new Int32Array(numComps);
  const compMaxDist = new Int32Array(numComps).fill(-1);
  const compBestCell = new Int32Array(numComps).fill(-1);
  const compBestScore = new Float64Array(numComps).fill(-Infinity);
  const compHasDeadEnd = new Uint8Array(numComps);
  const compRepX = new Float32Array(numComps);
  const compRepY = new Float32Array(numComps);
  const compRepZ = new Float32Array(numComps);

  for (let u = 0; u < total; u++) {
    if (u === startIdx || u === endIdx) continue;
    const c = compOf[u];
    compCounts[c]++;
    const d = distFromStart[u];
    if (d > compMaxDist[c]) compMaxDist[c] = d;
    const mask = passages[u];
    const deg =
      ((mask & 1) !== 0 ? 1 : 0) +
      ((mask & 2) !== 0 ? 1 : 0) +
      ((mask & 4) !== 0 ? 1 : 0) +
      ((mask & 8) !== 0 ? 1 : 0) +
      ((mask & 16) !== 0 ? 1 : 0) +
      ((mask & 32) !== 0 ? 1 : 0);
    if (deg === 1) compHasDeadEnd[c] = 1;
    const doorAdjPenalty = doorIdxAtCell[u] !== -1 ? -4 : 0;
    const score = (deg === 1 ? 8 : deg === 2 ? 2 : 0) + d * 0.4 + doorAdjPenalty + rng() * 1.5;
    if (score > compBestScore[c]) {
      compBestScore[c] = score;
      compBestCell[c] = u;
    }
  }

  const compOffset = new Int32Array(numComps + 1);
  for (let c = 0; c < numComps; c++) {
    compOffset[c + 1] = compOffset[c] + compCounts[c];
  }
  const compCells = new Int32Array(compOffset[numComps]);
  const compWrite = new Int32Array(compOffset.subarray(0, numComps));
  for (let u = 0; u < total; u++) {
    if (u === startIdx || u === endIdx) continue;
    const c = compOf[u];
    compCells[compWrite[c]++] = u;
  }

  const compFreeCount = new Int32Array(compCounts);
  // Track free eligible cells per (component, Z level) so multi-level balancing is exact & O(K)
  const compZFree = new Int32Array(numComps * K);
  for (let u = 0; u < total; u++) {
    if (u === startIdx || u === endIdx) continue;
    const c = compOf[u];
    const z = Math.floor(u / MN);
    compZFree[c * K + z]++;
  }
  for (let c = 0; c < numComps; c++) {
    const rep = compBestCell[c];
    if (rep !== -1) {
      const z = Math.floor(rep / MN);
      const rem = rep - z * MN;
      compRepY[c] = Math.floor(rem / M);
      compRepX[c] = rem - compRepY[c] * M;
      compRepZ[c] = z;
    }
  }

  // Count how many side doors sit on the path from root to each component (encourages nested wrapping)
  const sideDoorCountFromRoot = new Int32Array(numComps);
  for (let c = 0; c < numComps; c++) {
    let sc = 0;
    let cur = c;
    while (cur !== rootComp && cur !== -1) {
      const pd = treeParentDoor[cur];
      if (pd !== -1 && isPathDoor[pd] === 0) sc++;
      cur = treeParent[cur];
    }
    sideDoorCountFromRoot[c] = sc;
  }

  // 4. Super-Tree lock state & tiny exact verifier (runs in ~0.05-0.2ms!)
  const doorLockId = new Int32Array(numDoors).fill(-1);
  const keyCompOfLock = new Int32Array(targetLocks).fill(-1);
  const keyZOfLock = new Int32Array(targetLocks).fill(-1);
  const doorOfLock = new Int32Array(targetLocks).fill(-1);
  const usedPerZ = new Int32Array(K);
  let lockedCount = 0;

  const pickBestZInComp = (c: number): number => {
    const base = c * K;
    let bestZ = -1;
    let bestLoad = Infinity;
    for (let z = 0; z < K; z++) {
      if (compZFree[base + z] <= 0) continue;
      const load = usedPerZ[z];
      if (load < bestLoad || (load === bestLoad && z > bestZ && rng() > 0.35)) {
        bestLoad = load;
        bestZ = z;
      }
    }
    return bestZ;
  };

  const assignKeyCompAndZ = (lid: number, c: number): number => {
    const z = pickBestZInComp(c);
    keyCompOfLock[lid] = c;
    keyZOfLock[lid] = z;
    compFreeCount[c]--;
    if (z >= 0) {
      compZFree[c * K + z]--;
      usedPerZ[z]++;
    }
    return z;
  };

  const releaseKeyCompAndZ = (lid: number): void => {
    const c = keyCompOfLock[lid];
    const z = keyZOfLock[lid];
    if (c >= 0) compFreeCount[c]++;
    if (c >= 0 && z >= 0) {
      compZFree[c * K + z]++;
      usedPerZ[z]--;
    }
    keyCompOfLock[lid] = -1;
    keyZOfLock[lid] = -1;
  };

  const visComp = new Int32Array(numComps);
  const tq = new Int32Array(numComps);
  const heldArr = new Uint8Array(targetLocks);
  const waitComp = new Int32Array(targetLocks);
  let tStamp = 0;

  const collectTreeKeysInComp = (count: number): number[][] => {
    const list: number[][] = Array.from({ length: numComps }, () => []);
    for (let lid = 0; lid < count; lid++) {
      const kc = keyCompOfLock[lid];
      if (kc !== -1) list[kc].push(lid);
    }
    return list;
  };

  // Exact monotone BFS on Super-Tree T. Returns number of reachable components.
  const runTreeBfs = (
    keysInComp: number[][],
    count: number,
    sealedDoorIdx: number,
    bannedLockId: number,
    stopAtGoal: boolean,
  ): { reachedLen: number; reachedGoal: boolean; keysFound: number } => {
    tStamp++;
    for (let i = 0; i < count; i++) {
      heldArr[i] = 0;
      waitComp[i] = -1;
    }
    visComp[rootComp] = tStamp;
    let qh = 0;
    let qt = 0;
    let reachedGoal = false;
    let keysFound = 0;
    tq[qt++] = rootComp;

    while (qh < qt) {
      const cu = tq[qh++];
      if (cu === goalComp) {
        reachedGoal = true;
        if (stopAtGoal) return { reachedLen: qt, reachedGoal: true, keysFound };
      }

      const ks = keysInComp[cu];
      for (let i = 0; i < ks.length; i++) {
        const kid = ks[i];
        if (kid === bannedLockId) continue;
        if (heldArr[kid] === 0) {
          heldArr[kid] = 1;
          keysFound++;
          const wc = waitComp[kid];
          if (wc !== -1 && visComp[wc] !== tStamp) {
            visComp[wc] = tStamp;
            tq[qt++] = wc;
          }
          waitComp[kid] = -1;
        }
      }

      const es = treeAdj[cu];
      for (let i = 0; i < es.length; i++) {
        const e = es[i];
        if (visComp[e.to] === tStamp) continue;
        if (e.doorIdx === sealedDoorIdx) continue;
        const req = doorLockId[e.doorIdx];
        if (req !== -1) {
          if (req === bannedLockId) continue;
          if (heldArr[req] === 0) {
            if (waitComp[req] === -1) waitComp[req] = e.to;
            continue;
          }
        }
        visComp[e.to] = tStamp;
        tq[qt++] = e.to;
      }
    }

    return { reachedLen: qt, reachedGoal, keysFound };
  };

  const checkTreeValid = (count: number, checkAllMandatory: boolean): boolean => {
    const keysInComp = collectTreeKeysInComp(count);
    const full = runTreeBfs(keysInComp, count, -1, -1, false);
    if (!full.reachedGoal || full.keysFound < count) return false;
    if (checkAllMandatory) {
      for (let banned = 0; banned < count; banned++) {
        const res = runTreeBfs(keysInComp, count, -1, banned, true);
        if (res.reachedGoal) return false;
      }
    }
    return true;
  };

  const maxDistDenom = Math.max(1, maxDist);
  const minPreferredDist = Math.min(
    Math.max(4, Math.floor(maxDist * 0.35)),
    Math.max(1, maxDist - 1),
  );

  const scoreComponentForKey = (
    c: number,
    activeLockCount: number,
    preferSideDepth: boolean,
    segmentBoostComp: number,
  ): number => {
    const dMax = compMaxDist[c];
    const farBonus = dMax >= minPreferredDist ? 10 : 0;
    const distScore = (dMax / maxDistDenom) * 14;
    const deadBonus = compHasDeadEnd[c] ? 6 : 0;
    const sideBonus = preferSideDepth ? Math.min(4, sideDoorCountFromRoot[c]) * 3.5 : 0;
    const segBonus =
      segmentBoostComp !== -1 &&
      isInSubtree(segmentBoostComp, c)
        ? 9
        : 0;

    let minKeyDist = 0;
    if (activeLockCount > 0) {
      let minSq = Infinity;
      const step = activeLockCount > 70 ? Math.ceil(activeLockCount / 70) : 1;
      for (let k = 0; k < activeLockCount; k += step) {
        const kc = keyCompOfLock[k];
        if (kc === -1) continue;
        const dx = compRepX[c] - compRepX[kc];
        const dy = compRepY[c] - compRepY[kc];
        const dz = (compRepZ[c] - compRepZ[kc]) * 2.0;
        const sq = dx * dx + dy * dy + dz * dz;
        if (sq < minSq) minSq = sq;
      }
      if (minSq < Infinity) minKeyDist = Math.sqrt(minSq);
    } else {
      const dx = compRepX[c] - entrance.x;
      const dy = compRepY[c] - entrance.y;
      const dz = (compRepZ[c] - entrance.z) * 2.0;
      minKeyDist = Math.sqrt(dx * dx + dy * dy + dz * dz);
    }

    // Strong Z-level balancing when K > 1: strongly favor components containing the least-populated Z levels
    let zBalanceScore = 0;
    if (K > 1) {
      const bestZ = pickBestZInComp(c);
      if (bestZ >= 0) {
        let minUsed = Infinity;
        for (let z = 0; z < K; z++) {
          if (usedPerZ[z] < minUsed) minUsed = usedPerZ[z];
        }
        const excess = usedPerZ[bestZ] - minUsed;
        zBalanceScore = -excess * 26;
      }
    }

    return zBalanceScore + farBonus + distScore + minKeyDist * 1.15 + deadBonus + sideBonus + segBonus + rng() * 3.5;
  };

  const getRankedReachableComps = (
    sealedDoorIdx: number,
    activeCount: number,
    preferSideDepth: boolean,
    segmentBoostComp: number,
  ): number[] => {
    const keysInComp = collectTreeKeysInComp(activeCount);
    const { reachedLen } = runTreeBfs(keysInComp, activeCount, sealedDoorIdx, -1, false);
    const list: Array<{ c: number; s: number }> = [];
    for (let i = 0; i < reachedLen; i++) {
      const c = tq[i];
      if (compFreeCount[c] <= 0) continue;
      list.push({
        c,
        s: scoreComponentForKey(c, activeCount, preferSideDepth, segmentBoostComp),
      });
    }
    list.sort((a, b) => b.s - a.s);
    return list.map((x) => x.c);
  };

  const lockPathDoor = (dIdx: number, segmentBoostComp: number): boolean => {
    if (doorLockId[dIdx] !== -1 || lockedCount >= targetLocks) return false;
    const ranked = getRankedReachableComps(dIdx, lockedCount, true, segmentBoostComp);
    if (ranked.length === 0) return false;

    const newLockId = lockedCount;
    doorLockId[dIdx] = newLockId;
    doorOfLock[newLockId] = dIdx;
    const tryLimit = Math.min(ranked.length, 6);
    for (let i = 0; i < tryLimit; i++) {
      const c = ranked[i];
      keyCompOfLock[newLockId] = c;
      if (checkTreeValid(newLockId + 1, false)) {
        assignKeyCompAndZ(newLockId, c);
        lockedCount++;
        return true;
      }
    }
    doorLockId[dIdx] = -1;
    doorOfLock[newLockId] = -1;
    keyCompOfLock[newLockId] = -1;
    return false;
  };

  // Phase 1: Lock spaced-out path bridge doors along entrance -> exit
  const initialPathQuota = Math.min(
    pathDoorIndices.length,
    Math.max(1, Math.floor(targetLocks * 0.55)),
  );
  let prevPathChildComp = rootComp;
  for (let j = 0; j < initialPathQuota && lockedCount < targetLocks; j++) {
    const pos = Math.min(
      pathDoorIndices.length - 1,
      Math.floor(((j + 0.5) / initialPathQuota) * pathDoorIndices.length),
    );
    const dIdx = pathDoorIndices[pos];
    if (lockPathDoor(dIdx, prevPathChildComp)) {
      prevPathChildComp = childCompOfDoor[dIdx];
    }
  }
  // Ensure at least 1 path door is locked if available
  if (lockedCount === 0) {
    for (let i = pathDoorIndices.length - 1; i >= 0; i--) {
      if (lockPathDoor(pathDoorIndices[i], rootComp)) break;
    }
  }

  // Phase 2: Matryoshka Side-Branch Wrapping + Tucking + Phase 3 extra path doors
  // Every single added lock is proven strictly mandatory to reach exit!
  let safetyIters = 0;
  const maxSafetyIters = numDoors * 3 + 20;
  while (lockedCount < targetLocks && safetyIters++ < maxSafetyIters) {
    let added = false;

    // 2a. Find unlocked side doors that ALREADY lie on the path to a placed mandatory key
    const wrapCandidates: Array<{ dIdx: number; score: number }> = [];
    for (let dIdx = 0; dIdx < numDoors; dIdx++) {
      if (doorLockId[dIdx] !== -1 || isPathDoor[dIdx] === 1) continue;
      const ch = childCompOfDoor[dIdx];
      let hasMandatoryKey = false;
      for (let lid = 0; lid < lockedCount; lid++) {
        const kc = keyCompOfLock[lid];
        if (kc !== -1 && isInSubtree(ch, kc)) {
          hasMandatoryKey = true;
          break;
        }
      }
      if (hasMandatoryKey) {
        const doorZLoad = K > 1 ? usedPerZ[doors[dIdx].z] : 0;
        wrapCandidates.push({ dIdx, score: compMaxDist[ch] - doorZLoad * 8 + rng() * 10 });
      }
    }
    wrapCandidates.sort((a, b) => b.score - a.score);

    for (let wi = 0; wi < Math.min(wrapCandidates.length, 10); wi++) {
      const sDoor = wrapCandidates[wi].dIdx;
      const ranked = getRankedReachableComps(sDoor, lockedCount, true, -1);
      if (ranked.length === 0) continue;

      const newLockId = lockedCount;
      doorLockId[sDoor] = newLockId;
      doorOfLock[newLockId] = sDoor;
      const tryLimit = Math.min(ranked.length, 5);
      for (let ci = 0; ci < tryLimit; ci++) {
        const c = ranked[ci];
        keyCompOfLock[newLockId] = c;
        if (checkTreeValid(newLockId + 1, true)) {
          assignKeyCompAndZ(newLockId, c);
          lockedCount++;
          added = true;
          break;
        }
      }
      if (added) break;
      doorLockId[sDoor] = -1;
      doorOfLock[newLockId] = -1;
      keyCompOfLock[newLockId] = -1;
    }
    if (added) continue;

    // 2b. Tuck an existing mandatory key inside an unlocked side branch, then lock that side door!
    // Keeps the invariant: old key's ancestor locked region matches, and verifier checks allKeysMandatory.
    const sideCandidates: Array<{ dIdx: number; score: number }> = [];
    for (let dIdx = 0; dIdx < numDoors; dIdx++) {
      if (doorLockId[dIdx] !== -1 || isPathDoor[dIdx] === 1) continue;
      const ch = childCompOfDoor[dIdx];
      if (compFreeCount[ch] <= 0) {
        // Quick check if any descendant has a free cell
        let foundFree = false;
        for (let c = 0; c < numComps; c++) {
          if (compFreeCount[c] > 0 && isInSubtree(ch, c)) {
            foundFree = true;
            break;
          }
        }
        if (!foundFree) continue;
      }
      const doorZLoad = K > 1 ? usedPerZ[doors[dIdx].z] : 0;
      sideCandidates.push({ dIdx, score: compMaxDist[ch] - doorZLoad * 10 + rng() * 12 });
    }
    sideCandidates.sort((a, b) => b.score - a.score);

    const lowestLockedAncestor = (node: number): number => {
      let cur = node;
      while (cur !== rootComp && cur !== -1) {
        const pd = treeParentDoor[cur];
        if (pd !== -1 && doorLockId[pd] !== -1) return pd;
        cur = treeParent[cur];
      }
      return -1;
    };

    const lockByRegion = new Map<number, number[]>();
    for (let lid = 0; lid < lockedCount; lid++) {
      const reg = lowestLockedAncestor(keyCompOfLock[lid]);
      const arr = lockByRegion.get(reg);
      if (arr) arr.push(lid);
      else lockByRegion.set(reg, [lid]);
    }

    for (let si = 0; si < Math.min(sideCandidates.length, 16) && !added; si++) {
      const sDoor = sideCandidates[si].dIdx;
      const ch = childCompOfDoor[sDoor];
      const sReg = lowestLockedAncestor(treeParent[ch]);
      const candidateLocks = lockByRegion.get(sReg);
      if (!candidateLocks || candidateLocks.length === 0) continue;

      // Pick deepest free target component inside subtree(ch), preferring under-populated Z levels
      let targetC = -1;
      let bestTargetScore = -Infinity;
      for (let c = 0; c < numComps; c++) {
        if (compFreeCount[c] > 0 && isInSubtree(ch, c)) {
          let zBoost = 0;
          if (K > 1) {
            const bz = pickBestZInComp(c);
            if (bz >= 0) zBoost = -usedPerZ[bz] * 22;
          }
          const ts = zBoost + compMaxDist[c] + (compHasDeadEnd[c] ? 5 : 0) + rng() * 3;
          if (ts > bestTargetScore) {
            bestTargetScore = ts;
            targetC = c;
          }
        }
      }
      if (targetC === -1) continue;

      const mLock = candidateLocks[Math.floor(rng() * candidateLocks.length)];
      const oldC = keyCompOfLock[mLock];
      const oldZ = keyZOfLock[mLock];
      // Guard: do not tuck m's key behind a door that sits inside m's own protected subtree
      if (isInSubtree(childCompOfDoor[doorOfLock[mLock]], ch)) continue;

      // Tentatively relocate k_m into targetC inside subtree(ch)
      releaseKeyCompAndZ(mLock);
      assignKeyCompAndZ(mLock, targetC);

      const ranked = getRankedReachableComps(sDoor, lockedCount, true, -1);
      const newLockId = lockedCount;
      doorLockId[sDoor] = newLockId;
      doorOfLock[newLockId] = sDoor;
      const tryLimit = Math.min(ranked.length, 5);
      for (let ci = 0; ci < tryLimit; ci++) {
        const keyC = ranked[ci];
        keyCompOfLock[newLockId] = keyC;
        if (checkTreeValid(newLockId + 1, true)) {
          assignKeyCompAndZ(newLockId, keyC);
          lockedCount++;
          added = true;
          break;
        }
      }

      if (!added) {
        // Revert tentative tuck
        doorLockId[sDoor] = -1;
        doorOfLock[newLockId] = -1;
        keyCompOfLock[newLockId] = -1;
        releaseKeyCompAndZ(mLock);
        keyCompOfLock[mLock] = oldC;
        keyZOfLock[mLock] = oldZ;
        compFreeCount[oldC]--;
        if (oldZ >= 0) {
          compZFree[oldC * K + oldZ]--;
          usedPerZ[oldZ]++;
        }
      }
    }
    if (added) continue;

    // 3. Otherwise lock another unlocked path bridge door (creates new segments & side branches!)
    for (let pi = pathDoorIndices.length - 1; pi >= 0; pi--) {
      const pDoor = pathDoorIndices[pi];
      if (doorLockId[pDoor] !== -1) continue;
      if (lockPathDoor(pDoor, rootComp)) {
        added = true;
        break;
      }
    }

    if (!added) break;
  }

  // 5. Materialize exact door lockIds & Z-balanced scattered unused cell indices for every key
  const usedKeyCells = new Uint8Array(total);
  usedKeyCells[startIdx] = 1;
  usedKeyCells[endIdx] = 1;
  const placedKeyX = new Int32Array(lockedCount);
  const placedKeyY = new Int32Array(lockedCount);
  const placedKeyZ = new Int32Array(lockedCount);
  const placedPerZ = new Int32Array(K);

  for (let lid = 0; lid < lockedCount; lid++) {
    const dIdx = doorOfLock[lid];
    const door = doors[dIdx];
    const newDoorId = `door-lock-${lid}-${dIdx}`;
    delete doorByEdge[door.edgeKey];
    door.id = newDoorId;
    door.kind = 'locked';
    door.lockId = lid;
    door.initialLocked = true;
    doorByEdge[door.edgeKey] = newDoorId;

    const c = keyCompOfLock[lid];
    const startOff = compOffset[c];
    const len = compOffset[c + 1] - startOff;
    const sampleLen = Math.min(len, 600);
    let minPlacedZ = 0;
    if (K > 1) {
      minPlacedZ = Infinity;
      for (let z = 0; z < K; z++) {
        if (placedPerZ[z] < minPlacedZ) minPlacedZ = placedPerZ[z];
      }
    }
    let bestIdx = -1;
    let bestScore = -Infinity;

    for (let s = 0; s < sampleLen; s++) {
      const u = len <= sampleLen
        ? compCells[startOff + s]
        : compCells[startOff + Math.floor(rng() * len)];
      if (usedKeyCells[u] === 1) continue;

      const z = Math.floor(u / MN);
      const rem = u - z * MN;
      const y = Math.floor(rem / M);
      const x = rem - y * M;

      let minKeyDist = 0;
      if (lid > 0) {
        let minSq = Infinity;
        const kStep = lid > 70 ? Math.ceil(lid / 70) : 1;
        for (let k = 0; k < lid; k += kStep) {
          const dx = x - placedKeyX[k];
          const dy = y - placedKeyY[k];
          const dz = (z - placedKeyZ[k]) * 2.0;
          const sq = dx * dx + dy * dy + dz * dz;
          if (sq < minSq) minSq = sq;
        }
        minKeyDist = Math.sqrt(minSq);
      } else {
        const dx = x - entrance.x;
        const dy = y - entrance.y;
        const dz = (z - entrance.z) * 2.0;
        minKeyDist = Math.sqrt(dx * dx + dy * dy + dz * dz);
      }

      const mask = passages[u];
      const deg =
        ((mask & 1) !== 0 ? 1 : 0) +
        ((mask & 2) !== 0 ? 1 : 0) +
        ((mask & 4) !== 0 ? 1 : 0) +
        ((mask & 8) !== 0 ? 1 : 0) +
        ((mask & 16) !== 0 ? 1 : 0) +
        ((mask & 32) !== 0 ? 1 : 0);
      const zBalancePenalty = K > 1 ? -(placedPerZ[z] - minPlacedZ) * 45 : 0;
      const deadBonus = deg === 1 ? 7 : deg === 2 ? 2 : 0;
      const doorPenalty = doorIdxAtCell[u] !== -1 ? -6 : 0;
      const distBonus = (distFromStart[u] / maxDistDenom) * 10;
      const score = zBalancePenalty + minKeyDist * 1.1 + deadBonus + doorPenalty + distBonus + rng() * 2;
      if (score > bestScore) {
        bestScore = score;
        bestIdx = u;
      }
    }

    if (bestIdx === -1) {
      for (let s = 0; s < len; s++) {
        const u = compCells[startOff + s];
        if (usedKeyCells[u] === 0) { bestIdx = u; break; }
      }
    }
    if (bestIdx === -1) continue;

    const kc = indexToCoord(bestIdx, M, N);
    const keyId = `key-${lid}-${keys.length}`;
    keys.push({
      id: keyId,
      lockId: lid,
      x: kc.x,
      y: kc.y,
      z: kc.z,
    });
    keyByCell[bestIdx] = keyId;
    usedKeyCells[bestIdx] = 1;
    placedKeyX[lid] = kc.x;
    placedKeyY[lid] = kc.y;
    placedKeyZ[lid] = kc.z;
    placedPerZ[kc.z]++;
  }

  if (targetLocks > 0 && keys.length < targetLocks) {
    warnings.push(
      `Удалось запереть ${keys.length} из ${targetLocks} дверей с обязательными ключами.`,
    );
  }

  return { doors, doorByEdge, keys, keyByCell };
}

export function generateMaze(config: MazeConfig, seed?: number): MazeData {
  const actualSeed = seed ?? ((Date.now() ^ Math.floor(Math.random() * 0xffffffff)) >>> 0);
  const rng = mulberry32(actualSeed);
  const { M, N, K } = config;
  const total = M * N * K;

  const passages = new Uint8Array(total);
  const roomMap = new Int16Array(total).fill(-1);
  const warnings: string[] = [];

  // 1. Place non-overlapping rectangular rooms (with multi-level internal ceilings removed)
  const { rooms, targetRoomCount } = placeRooms(config, passages, roomMap, rng);

  if (targetRoomCount > 0 && rooms.length < targetRoomCount) {
    warnings.push(`Удалось разместить ${rooms.length} из ${targetRoomCount} залов без перекрытий.`);
  }

  // 2. Build Union-Find pre-seeded with room internal connections
  const uf = new UnionFind(total);
  for (let z = 0; z < K; z++) {
    for (let y = 0; y < N; y++) {
      for (let x = 0; x < M; x++) {
        const i1 = cellIndex(x, y, z, M, N);
        const mask = passages[i1];
        if ((mask & DIR_PX) !== 0 && x + 1 < M) uf.union(i1, cellIndex(x + 1, y, z, M, N));
        if ((mask & DIR_PY) !== 0 && y + 1 < N) uf.union(i1, cellIndex(x, y + 1, z, M, N));
        if ((mask & DIR_PZ) !== 0 && z + 1 < K) uf.union(i1, cellIndex(x, y, z + 1, M, N));
      }
    }
  }

  // 3. Collect all candidate edges for randomized Kruskal spanning tree
  // Slightly weight horizontal edges over vertical ones so floors feel navigable & intentional
  interface EdgeItem {
    x1: number; y1: number; z1: number;
    x2: number; y2: number; z2: number;
    i1: number; i2: number;
    weight: number;
  }

  const edges: EdgeItem[] = [];
  for (let z = 0; z < K; z++) {
    for (let y = 0; y < N; y++) {
      for (let x = 0; x < M; x++) {
        const i1 = cellIndex(x, y, z, M, N);
        if (x + 1 < M) {
          edges.push({ x1: x, y1: y, z1: z, x2: x + 1, y2: y, z2: z, i1, i2: cellIndex(x + 1, y, z, M, N), weight: rng() * 0.72 });
        }
        if (y + 1 < N) {
          edges.push({ x1: x, y1: y, z1: z, x2: x, y2: y + 1, z2: z, i1, i2: cellIndex(x, y + 1, z, M, N), weight: rng() * 0.72 });
        }
        if (z + 1 < K) {
          // Slight preference for vertical transitions to sit outside crowded rooms
          const inRoomPenalty = roomMap[i1] !== -1 ? 0.35 : 0;
          edges.push({ x1: x, y1: y, z1: z, x2: x, y2: y, z2: z + 1, i1, i2: cellIndex(x, y, z + 1, M, N), weight: 0.45 + inRoomPenalty + rng() * 0.9 });
        }
      }
    }
  }

  edges.sort((a, b) => a.weight - b.weight);

  const extraLoopCandidates: EdgeItem[] = [];
  for (const e of edges) {
    if (uf.union(e.i1, e.i2)) {
      carvePassage(passages, e.x1, e.y1, e.z1, e.x2, e.y2, e.z2, M, N);
    } else if (e.z1 === e.z2 && !(roomMap[e.i1] !== -1 && roomMap[e.i1] === roomMap[e.i2])) {
      extraLoopCandidates.push(e);
    }
  }

  // Add a small controlled number of horizontal loops (~4%) with O(1) swap-pop!
  const loopCount = Math.min(Math.floor(extraLoopCandidates.length * 0.05), Math.max(0, Math.floor(total * 0.025)));
  for (let i = 0; i < loopCount && extraLoopCandidates.length > 0; i++) {
    const idx = Math.floor(rng() * extraLoopCandidates.length);
    const e = extraLoopCandidates[idx];
    const last = extraLoopCandidates.pop()!;
    if (idx < extraLoopCandidates.length) extraLoopCandidates[idx] = last;
    carvePassage(passages, e.x1, e.y1, e.z1, e.x2, e.y2, e.z2, M, N);
  }

  const entrance: CellCoord = { x: 0, y: 0, z: 0 };
  const exit: CellCoord = { x: M - 1, y: N - 1, z: K - 1 };

  // 4. Place non-bypassable bridge doors + percentage-based locked doors with scattered collectible keys
  const { doors, doorByEdge, keys, keyByCell } = placeDoorsAndKeys(
    config,
    passages,
    roomMap,
    entrance,
    exit,
    rng,
    warnings,
  );

  // 5. Independent graph verification before displaying!
  let verified = verifyMaze({
    config,
    passages,
    rooms,
    roomMap,
    entrance,
    exit,
    doors,
    keys,
  });

  // Safety fallback: if a rare edge case fails key collectibility or exit reachability, strip locked doors and re-verify
  let finalDoors = doors;
  let finalDoorByEdge = doorByEdge;
  let finalKeys = keys;
  let finalKeyByCell = keyByCell;
  if (
    (!verified.report.exitReachableWithKeys ||
      !verified.report.allKeysCollectible ||
      !verified.report.allKeysRequiredForExit) &&
    keys.length > 0
  ) {
    finalDoors = doors.map((d) =>
      d.kind === 'locked'
        ? { ...d, kind: 'normal' as const, lockId: null, initialLocked: false }
        : d,
    );
    finalDoorByEdge = {};
    for (const d of finalDoors) finalDoorByEdge[d.edgeKey] = d.id;
    finalKeys = [];
    finalKeyByCell = {};
    warnings.push('Запертые двери сброшены резервной проверкой связности.');
    verified = verifyMaze({
      config,
      passages,
      rooms,
      roomMap,
      entrance,
      exit,
      doors: finalDoors,
      keys: finalKeys,
    });
  }

  return {
    config,
    seed: actualSeed,
    passages,
    roomMap,
    rooms,
    entrance,
    exit,
    doors: finalDoors,
    doorByEdge: finalDoorByEdge,
    keys: finalKeys,
    keyByCell: finalKeyByCell,
    solutionPath: verified.solutionPath,
    verification: verified.report,
    warnings,
    targetRoomCount,
  };
}

/**
 * Returns an initial yaw angle (radians, 0 = North/-Z) facing into an open passage from entrance.
 */
export function getInitialYaw(maze: MazeData): number {
  const { M, N } = maze.config;
  const idx = cellIndex(maze.entrance.x, maze.entrance.y, maze.entrance.z, M, N);
  const mask = maze.passages[idx];
  // Prefer East (+X -> yaw = -PI/2), then South (+Y -> yaw = PI), then West (-X -> PI/2), then North (-Y -> 0)
  if (mask & DIR_PX) return -Math.PI / 2;
  if (mask & DIR_PY) return Math.PI;
  if (mask & 1 << 1) return Math.PI / 2;
  if (mask & 1 << 3) return 0;
  return -Math.PI * 0.75;
}
