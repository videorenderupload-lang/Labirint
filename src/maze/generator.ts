import {
  CellCoord,
  DIRECTIONS,
  DIR_PX,
  DIR_PY,
  DoorAxis,
  DoorData,
  KeyData,
  MazeConfig,
  MazeData,
  RoomData,
  cellIndex,
  deriveStageSeed,
  encodeMazeId,
  generateRandomSeed,
  indexToCoord,
} from './types';
import { analyzeDeadEnds, findBridgeEdges, verifyMaze } from './verifier';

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

function popcount6(mask: number): number {
  return (
    ((mask & 1) !== 0 ? 1 : 0) +
    ((mask & 2) !== 0 ? 1 : 0) +
    ((mask & 4) !== 0 ? 1 : 0) +
    ((mask & 8) !== 0 ? 1 : 0) +
    ((mask & 16) !== 0 ? 1 : 0) +
    ((mask & 32) !== 0 ? 1 : 0)
  );
}

function openDirEdge(passages: Uint8Array, u: number, v: number, bit: number, opp: number): void {
  passages[u] |= bit;
  passages[v] |= opp;
}

function closeDirEdge(passages: Uint8Array, u: number, v: number, bit: number, opp: number): void {
  passages[u] &= ~bit;
  passages[v] &= ~opp;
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

/**
 * Iterative O(V) Growing Tree carver restricted to horizontal moves within each floor.
 * Multi-level rooms are absorbed as unified nodes (each cell continues horizontally on
 * its own Z level), keeping vertical corridor transitions to the strict minimum placed
 * afterward by `connectLayersWithMinimalLadders`.
 */
function carveGrowingTreeWithRooms(
  config: MazeConfig,
  passages: Uint8Array,
  roomMap: Int16Array,
  rooms: RoomData[],
  rng: () => number,
): void {
  const { M, N, K } = config;
  const MN = M * N;
  const total = MN * K;
  const visited = new Uint8Array(total);
  const prevDir = new Int8Array(total).fill(-1);
  const active: number[] = [];

  const backtrackBias = config.minDeadEndLength > 0 ? 1.0 : 0.85;
  const momentumBoost = config.minDeadEndLength > 0 ? 1.55 : 1.1;
  const usePocketFill = config.minDeadEndLength > 0;

  const markCellOrRoom = (startCell: number) => {
    const rId = roomMap[startCell];
    if (rId === -1) {
      visited[startCell] = 1;
      active.push(startCell);
      return;
    }
    const r = rooms[rId];
    const roomCells: number[] = [];
    for (let z = r.z0; z < r.z0 + r.sz; z++) {
      for (let y = r.y0; y < r.y0 + r.sy; y++) {
        for (let x = r.x0; x < r.x0 + r.sx; x++) {
          const idx = cellIndex(x, y, z, M, N);
          if (visited[idx] === 0) {
            visited[idx] = 1;
            roomCells.push(idx);
          }
        }
      }
    }
    for (let i = roomCells.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      const tmp = roomCells[i];
      roomCells[i] = roomCells[j];
      roomCells[j] = tmp;
    }
    for (let i = 0; i < roomCells.length; i++) {
      active.push(roomCells[i]);
    }
  };

  // Preallocated horizontal neighbor candidate buffers (max 4 neighbors)
  const candV = new Int32Array(4);
  const candBit = new Uint8Array(4);
  const candOpp = new Uint8Array(4);
  const candDir = new Int8Array(4);
  const candW = new Float64Array(4);

  const expandFrom = (seedCell: number) => {
    markCellOrRoom(seedCell);
    while (active.length > 0) {
      const aLen = active.length;
      let aIdx = aLen - 1;
      if (aLen > 1 && rng() >= backtrackBias) {
        const span = Math.max(2, Math.min(aLen, Math.ceil(aLen * 0.35)));
        aIdx = aLen - 1 - Math.floor(rng() * span);
      }
      const u = active[aIdx];
      const z = Math.floor(u / MN);
      const rem = u - z * MN;
      const y = Math.floor(rem / M);
      const x = rem - y * M;
      const uPrev = prevDir[u];

      let count = 0;
      let totalW = 0;

      const countUnvisitedHoriz = (cell: number): number => {
        const cz = Math.floor(cell / MN);
        const crem = cell - cz * MN;
        const cy = Math.floor(crem / M);
        const cx = crem - cy * M;
        let c = 0;
        if (cx + 1 < M && visited[cell + 1] === 0) c++;
        if (cx > 0 && visited[cell - 1] === 0) c++;
        if (cy + 1 < N && visited[cell + M] === 0) c++;
        if (cy > 0 && visited[cell - M] === 0) c++;
        return c;
      };

      const tryAdd = (v: number, bit: number, opp: number, dirIdx: number) => {
        if (visited[v] !== 0) return;
        let w = 1.0;
        if (dirIdx === uPrev) w *= momentumBoost;
        if (usePocketFill && roomMap[v] === -1) {
          const openAhead = countUnvisitedHoriz(v);
          if (openAhead <= 1) w *= 3.8;
          else if (openAhead === 2) w *= 1.55;
        }
        w *= 0.78 + rng() * 0.44;
        candV[count] = v;
        candBit[count] = bit;
        candOpp[count] = opp;
        candDir[count] = dirIdx;
        candW[count] = w;
        totalW += w;
        count++;
      };

      if (x + 1 < M) tryAdd(u + 1, 1, 2, 0);
      if (x > 0) tryAdd(u - 1, 2, 1, 1);
      if (y + 1 < N) tryAdd(u + M, 4, 8, 2);
      if (y > 0) tryAdd(u - M, 8, 4, 3);

      if (count === 0) {
        active[aIdx] = active[aLen - 1];
        active.pop();
        continue;
      }

      let pick = 0;
      if (count > 1) {
        let r = rng() * totalW;
        for (let i = 0; i < count; i++) {
          r -= candW[i];
          if (r <= 0) {
            pick = i;
            break;
          }
        }
      }

      const v = candV[pick];
      openDirEdge(passages, u, v, candBit[pick], candOpp[pick]);
      prevDir[v] = candDir[pick];
      markCellOrRoom(v);
    }
  };

  // Carve each level horizontally; multi-level rooms already link spanned layers together
  for (let i = 0; i < total; i++) {
    if (visited[i] === 0) expandFrom(i);
  }
}

/**
 * Connects horizontally carved layers using configurable well-spaced vertical ladders:
 * first ensures full connectivity across every floor gap (z <-> z+1), then adds extra
 * farthest-point-sampled corridor ladders up to `config.laddersPerFloor` per gap.
 */
function connectLayersWithLadders(
  config: MazeConfig,
  passages: Uint8Array,
  roomMap: Int16Array,
  startIdx: number,
  endIdx: number,
  rng: () => number,
): Uint8Array | null {
  const { M, N, K } = config;
  if (K <= 1) return null;
  const MN = M * N;
  const total = MN * K;
  const targetPerGap = Math.max(1, Math.min(MN, config.laddersPerFloor || 1));

  const uf = new UnionFind(total);
  for (let u = 0; u < total; u++) {
    const mk = passages[u];
    const z = Math.floor(u / MN);
    const rem = u - z * MN;
    const y = Math.floor(rem / M);
    const x = rem - y * M;
    if ((mk & 1) !== 0 && x + 1 < M) uf.union(u, u + 1);
    if ((mk & 4) !== 0 && y + 1 < N) uf.union(u, u + M);
    if ((mk & 16) !== 0 && z + 1 < K) uf.union(u, u + MN);
  }

  const placedX: number[] = [];
  const placedY: number[] = [];
  const placedZ: number[] = [];
  const usedLadderCell = new Uint8Array(total);
  const startX = startIdx % M;
  const startY = Math.floor(startIdx / M) % N;
  const endX = endIdx % M;
  const endY = Math.floor(endIdx / M) % N;

  const scoreCandidate = (
    u: number,
    v: number,
    x: number,
    y: number,
    z: number,
    gapX: number[],
    gapY: number[],
  ): number => {
    const r1 = roomMap[u];
    const r2 = roomMap[v];
    const roomPenalty = (r1 !== -1 ? 45 : 0) + (r2 !== -1 ? 45 : 0);
    const stackPenalty = (usedLadderCell[u] ? 100 : 0) + (usedLadderCell[v] ? 100 : 0);
    const endPenalty = u === startIdx || v === startIdx || u === endIdx || v === endIdx ? 22 : 0;

    let minDist = Math.hypot(M, N);
    if (gapX.length > 0) {
      minDist = Infinity;
      for (let i = 0; i < gapX.length; i++) {
        const d = Math.hypot(x - gapX[i], y - gapY[i]);
        if (d < minDist) minDist = d;
      }
    } else if (placedX.length > 0) {
      minDist = Infinity;
      for (let i = 0; i < placedX.length; i++) {
        const dzWeight = Math.abs(placedZ[i] - z) === 1 ? 1.0 : 0.45;
        const d = Math.hypot(x - placedX[i], y - placedY[i]) / Math.max(0.45, dzWeight);
        if (d < minDist) minDist = d;
      }
    } else {
      minDist = Math.hypot(x - startX, y - startY);
    }

    const exitDistBonus = z === K - 2 && gapX.length === 0 ? Math.hypot(x - endX, y - endY) * 0.6 : 0;
    return minDist + exitDistBonus - roomPenalty - stackPenalty - endPenalty + rng() * 1.4;
  };

  // On multi-floor mazes with multiple ladders per gap, reserve a small bridge-gated
  // exit wing on the top floor (z = K - 1) so extra ladders never collapse every
  // entrance->exit bridge down to a tiny stem right next to spawn.
  const protectedExitWing = new Uint8Array(total);
  let hasProtectedWing = false;
  if (K > 1 && targetPerGap >= 2 && MN >= 16 && endIdx >= (K - 1) * MN) {
    const topBase = (K - 1) * MN;
    const maxWing = Math.max(4, Math.floor(MN * 0.48));
    const endLocal = endIdx - topBase;

    const getTopNeighbors = (lu: number): number[] => {
      const u = topBase + lu;
      const ly = Math.floor(lu / M);
      const lx = lu - ly * M;
      const mk = passages[u];
      const out: number[] = [];
      if ((mk & 1) !== 0 && lx + 1 < M) out.push(lu + 1);
      if ((mk & 2) !== 0 && lx > 0) out.push(lu - 1);
      if ((mk & 4) !== 0 && ly + 1 < N) out.push(lu + M);
      if ((mk & 8) !== 0 && ly > 0) out.push(lu - M);
      return out;
    };

    const canIncludeInTopWing = (lu: number): boolean => {
      const u = topBase + lu;
      // Reject cells that already connect vertically downward (ladders or multi-floor rooms)
      return (passages[u] & 32) === 0;
    };

    const collectExitWing = (): Uint8Array | null => {
      if (!canIncludeInTopWing(endLocal)) return null;
      const endNbrs = getTopNeighbors(endLocal);

      if (endNbrs.length === 1) {
        const wing = new Uint8Array(MN);
        wing[endLocal] = 1;
        let count = 1;
        let cur = endLocal;
        while (count < maxWing) {
          const nexts = getTopNeighbors(cur).filter((lv) => wing[lv] === 0);
          if (nexts.length !== 1) break;
          const nxt = nexts[0];
          if (!canIncludeInTopWing(nxt) || roomMap[topBase + nxt] !== -1) break;
          wing[nxt] = 1;
          count++;
          cur = nxt;
        }
        let exits = 0;
        for (let lu = 0; lu < MN; lu++) {
          if (wing[lu] === 0) continue;
          const nbrs = getTopNeighbors(lu);
          for (let i = 0; i < nbrs.length; i++) {
            if (wing[nbrs[i]] === 0) exits++;
          }
        }
        return exits === 1 && MN - count >= targetPerGap + 2 ? wing : null;
      }

      if (endNbrs.length >= 2 && roomMap[endIdx] === -1) {
        // Pick the smallest single-exit subtree attached to endIdx (leaving exactly 1 exit bridge edge)
        let bestWing: Uint8Array | null = null;
        let bestCount = Infinity;
        for (let side = 0; side < endNbrs.length; side++) {
          const seed = endNbrs[side];
          const wing = new Uint8Array(MN);
          wing[endLocal] = 1;
          wing[seed] = 1;
          const q = [seed];
          let count = 2;
          let ok = canIncludeInTopWing(seed);
          for (let h = 0; h < q.length && ok && count <= maxWing; h++) {
            const lu = q[h];
            const nbrs = getTopNeighbors(lu);
            for (let i = 0; i < nbrs.length; i++) {
              const lv = nbrs[i];
              if (wing[lv] !== 0) continue;
              if (!canIncludeInTopWing(lv)) {
                ok = false;
                break;
              }
              wing[lv] = 1;
              q.push(lv);
              count++;
              if (count > maxWing) {
                ok = false;
                break;
              }
            }
          }
          if (!ok || MN - count < targetPerGap + 2) continue;
          let exits = 0;
          let exitInsideRoom = false;
          for (let lu = 0; lu < MN; lu++) {
            if (wing[lu] === 0) continue;
            const r1 = roomMap[topBase + lu];
            const nbrs = getTopNeighbors(lu);
            for (let i = 0; i < nbrs.length; i++) {
              const lv = nbrs[i];
              if (wing[lv] === 0) {
                exits++;
                if (r1 !== -1 && r1 === roomMap[topBase + lv]) exitInsideRoom = true;
              }
            }
          }
          if (exits === 1 && !exitInsideRoom && count < bestCount) {
            bestCount = count;
            bestWing = wing;
          }
        }
        return bestWing;
      }

      return null;
    };

    const wingRoot = collectExitWing();
    if (wingRoot) {
      for (let lu = 0; lu < MN; lu++) {
        if (wingRoot[lu] !== 0) protectedExitWing[topBase + lu] = 1;
      }
      hasProtectedWing = true;
    }
  }

  for (let z = 0; z < K - 1; z++) {
    const gapX: number[] = [];
    const gapY: number[] = [];

    // Pass 1: Mandatory connectivity ladders for any disconnected components across z <-> z+1
    const connCands: Array<{ u: number; v: number; x: number; y: number; score: number }> = [];
    for (let y = 0; y < N; y++) {
      for (let x = 0; x < M; x++) {
        const u = z * MN + y * M + x;
        const v = u + MN;
        if (uf.find(u) === uf.find(v)) continue;
        const wingPen = protectedExitWing[v] !== 0 ? 500 : 0;
        connCands.push({ u, v, x, y, score: scoreCandidate(u, v, x, y, z, gapX, gapY) - wingPen });
      }
    }
    connCands.sort((a, b) => b.score - a.score);
    for (let i = 0; i < connCands.length; i++) {
      const c = connCands[i];
      if (uf.union(c.u, c.v)) {
        openDirEdge(passages, c.u, c.v, 16, 32);
        usedLadderCell[c.u] = 1;
        usedLadderCell[c.v] = 1;
        placedX.push(c.x);
        placedY.push(c.y);
        placedZ.push(z);
        gapX.push(c.x);
        gapY.push(c.y);
      }
    }

    // Pass 2: Extra farthest-point-sampled ladders up to targetPerGap
    while (gapX.length < targetPerGap) {
      let bestU = -1;
      let bestV = -1;
      let bestX = 0;
      let bestY = 0;
      let bestScore = -Infinity;

      for (let y = 0; y < N; y++) {
        for (let x = 0; x < M; x++) {
          const u = z * MN + y * M + x;
          const v = u + MN;
          if ((passages[u] & 16) !== 0) continue;
          if (roomMap[u] !== -1 && roomMap[u] === roomMap[v]) continue;
          if (usedLadderCell[u] !== 0 || usedLadderCell[v] !== 0) continue;
          if (protectedExitWing[v] !== 0) continue;
          if (u === startIdx || v === startIdx || u === endIdx || v === endIdx) continue;
          const sc = scoreCandidate(u, v, x, y, z, gapX, gapY);
          if (sc > bestScore) {
            bestScore = sc;
            bestU = u;
            bestV = v;
            bestX = x;
            bestY = y;
          }
        }
      }

      if (bestU === -1) break;
      openDirEdge(passages, bestU, bestV, 16, 32);
      usedLadderCell[bestU] = 1;
      usedLadderCell[bestV] = 1;
      placedX.push(bestX);
      placedY.push(bestY);
      placedZ.push(z);
      gapX.push(bestX);
      gapY.push(bestY);
    }
  }

  // Fallback guarantee for multi-floor mazes with multiple ladders per gap:
  // when multi-floor rooms blocked forming a ladder-free exit wing, close redundant
  // cycle edges touching `endIdx` (only if the remaining graph stays 100% connected)
  // so `endIdx` always sits behind a single non-bypassable bridge doorway.
  if (!hasProtectedWing && targetPerGap >= 2 && roomMap[endIdx] === -1 && (passages[endIdx] & 48) === 0) {
    const endX = endIdx % M;
    const endY = Math.floor(endIdx / M) % N;
    const endZ = Math.floor(endIdx / MN);
    const getOpenNbrs = (u: number): Array<{ v: number; bit: number; opp: number }> => {
      const mk = passages[u];
      const uz = Math.floor(u / MN);
      const urem = u - uz * MN;
      const uy = Math.floor(urem / M);
      const ux = urem - uy * M;
      const out: Array<{ v: number; bit: number; opp: number }> = [];
      if ((mk & 1) !== 0 && ux + 1 < M) out.push({ v: u + 1, bit: 1, opp: 2 });
      if ((mk & 2) !== 0 && ux > 0) out.push({ v: u - 1, bit: 2, opp: 1 });
      if ((mk & 4) !== 0 && uy + 1 < N) out.push({ v: u + M, bit: 4, opp: 8 });
      if ((mk & 8) !== 0 && uy > 0) out.push({ v: u - M, bit: 8, opp: 4 });
      return out;
    };

    const endEdges = getOpenNbrs(endIdx);
    if (endEdges.length >= 2) {
      // Quick connectivity check from `from` to `target` without stepping through `endIdx`
      const bfsVis = new Int32Array(total);
      const bfsQ = new Int32Array(total);
      let stamp = 0;
      const reachableWithoutEnd = (from: number, target: number): boolean => {
        stamp++;
        bfsVis[from] = stamp;
        bfsVis[endIdx] = stamp;
        let qh = 0;
        let qt = 0;
        bfsQ[qt++] = from;
        while (qh < qt) {
          const u = bfsQ[qh++];
          if (u === target) return true;
          const mk = passages[u];
          const uz = Math.floor(u / MN);
          const urem = u - uz * MN;
          const uy = Math.floor(urem / M);
          const ux = urem - uy * M;
          if ((mk & 1) !== 0 && ux + 1 < M && bfsVis[u + 1] !== stamp) { bfsVis[u + 1] = stamp; bfsQ[qt++] = u + 1; }
          if ((mk & 2) !== 0 && ux > 0 && bfsVis[u - 1] !== stamp) { bfsVis[u - 1] = stamp; bfsQ[qt++] = u - 1; }
          if ((mk & 4) !== 0 && uy + 1 < N && bfsVis[u + M] !== stamp) { bfsVis[u + M] = stamp; bfsQ[qt++] = u + M; }
          if ((mk & 8) !== 0 && uy > 0 && bfsVis[u - M] !== stamp) { bfsVis[u - M] = stamp; bfsQ[qt++] = u - M; }
          if ((mk & 16) !== 0 && uz + 1 < K && bfsVis[u + MN] !== stamp) { bfsVis[u + MN] = stamp; bfsQ[qt++] = u + MN; }
          if ((mk & 32) !== 0 && uz > 0 && bfsVis[u - MN] !== stamp) { bfsVis[u - MN] = stamp; bfsQ[qt++] = u - MN; }
        }
        return false;
      };

      // Keep the highest-degree neighbor as the exit doorway (reduces chance of creating a short dead end on the cut side)
      const ranked = endEdges.slice().sort((a, b) => popcount6(passages[a.v]) - popcount6(passages[b.v]));
      const keep = ranked[ranked.length - 1];
      let cutAny = false;
      for (let i = 0; i < ranked.length - 1; i++) {
        const edge = ranked[i];
        if (edge.v === startIdx) continue;
        if (roomMap[edge.v] !== -1 && roomMap[edge.v] === roomMap[endIdx]) continue;
        if (reachableWithoutEnd(edge.v, keep.v)) {
          closeDirEdge(passages, endIdx, edge.v, edge.bit, edge.opp);
          cutAny = true;
        }
      }
      if (cutAny && endX >= 0 && endY >= 0 && endZ >= 0) {
        protectedExitWing[endIdx] = 1;
        hasProtectedWing = true;
      }
    }
  }

  return hasProtectedWing ? protectedExitWing : null;
}

/**
 * Optimizes dead-end length via a fast O(V), bridge-preserving pipeline:
 *   1. Prune all short dead-end stubs (< minLen) into a `removed` pool (keeps core tree clean).
 *   2. Reabsorb `removed` cells via Tip-Extension & 2-cell parallel Detour Splices
 *      (a - b  ==>  a - v1 - v2 - b): 0 cycles, 0 new dead ends, 0 new junctions!
 *   3. Exact Long-Branch Splitter: find adjacent non-connected pairs (a, b) along long
 *      deg===2 corridors (distance >= minLen+1) and flip (a, a_next) -> (a, b), creating
 *      new dead-end branches of exact length >= minLen with 0 cycles & 0 short stubs!
 *   4. Re-absorb more `removed` cells onto newly created long tips & splices.
 *   5. Reconnect any residual isolated `removed` cells safely:
 *      tip-extension -> same-branch 2-edge corner (0 dead ends, preserves spine bridges)
 *      -> room attachment / minimal fallback (always guarantees 100% connectivity).
 */
function eliminateShortDeadEnds(
  config: MazeConfig,
  passages: Uint8Array,
  roomMap: Int16Array,
  startIdx: number,
  endIdx: number,
  minLen: number,
  rng: () => number,
  protectedCells?: Uint8Array | null,
): void {
  if (minLen <= 0) return;
  const { M, N, K } = config;
  const MN = M * N;
  const total = MN * K;

  const openE = (u: number, v: number): void => {
    const d = v - u;
    const b = d === 1 ? 1 : d === -1 ? 2 : d === M ? 4 : d === -M ? 8 : d === MN ? 16 : 32;
    const o = d === 1 ? 2 : d === -1 ? 1 : d === M ? 8 : d === -M ? 4 : d === MN ? 32 : 16;
    passages[u] |= b;
    passages[v] |= o;
  };

  const closeE = (u: number, v: number): void => {
    const d = v - u;
    const b = d === 1 ? 1 : d === -1 ? 2 : d === M ? 4 : d === -M ? 8 : d === MN ? 16 : 32;
    const o = d === 1 ? 2 : d === -1 ? 1 : d === M ? 8 : d === -M ? 4 : d === MN ? 32 : 16;
    passages[u] &= ~b;
    passages[v] &= ~o;
  };

  const hasE = (u: number, v: number): boolean => {
    const d = v - u;
    const b = d === 1 ? 1 : d === -1 ? 2 : d === M ? 4 : d === -M ? 8 : d === MN ? 16 : 32;
    return (passages[u] & b) !== 0;
  };

  const findOpen = (u: number, excl: number): number => {
    const mk = passages[u];
    const z = Math.floor(u / MN);
    const rem = u - z * MN;
    const y = Math.floor(rem / M);
    const x = rem - y * M;
    if ((mk & 1) !== 0 && x + 1 < M && u + 1 !== excl) return u + 1;
    if ((mk & 2) !== 0 && x > 0 && u - 1 !== excl) return u - 1;
    if ((mk & 4) !== 0 && y + 1 < N && u + M !== excl) return u + M;
    if ((mk & 8) !== 0 && y > 0 && u - M !== excl) return u - M;
    if ((mk & 16) !== 0 && z + 1 < K && u + MN !== excl) return u + MN;
    if ((mk & 32) !== 0 && z > 0 && u - MN !== excl) return u - MN;
    return -1;
  };

  const getNeighbors = (u: number, out: number[]): number => {
    out.length = 0;
    const z = Math.floor(u / MN);
    const rem = u - z * MN;
    const y = Math.floor(rem / M);
    const x = rem - y * M;
    // Strictly horizontal neighbors so dead-end optimization never adds extra vertical ladders
    if (x + 1 < M) out.push(u + 1);
    if (x > 0) out.push(u - 1);
    if (y + 1 < N) out.push(u + M);
    if (y > 0) out.push(u - M);
    return out.length;
  };

  // Protect entrance, exit, room cells, vertical ladders, and any reserved exit wing
  const isProtected = (u: number): boolean =>
    u === startIdx ||
    u === endIdx ||
    roomMap[u] !== -1 ||
    (passages[u] & 48) !== 0 ||
    (protectedCells !== undefined && protectedCells !== null && protectedCells[u] !== 0);

  const nbrBuf: number[] = [];

  // 1. Iteratively prune ALL short dead-end stubs (< minLen) into `removed`
  const removed = new Uint8Array(total);
  const pruneQueue: number[] = [];
  const tryEnqueueTip = (u: number) => {
    if (removed[u] !== 0 || isProtected(u)) return;
    if (popcount6(passages[u]) === 1) pruneQueue.push(u);
  };
  for (let u = 0; u < total; u++) tryEnqueueTip(u);

  const branchBuf: number[] = [];
  while (pruneQueue.length > 0) {
    const tip = pruneQueue.pop()!;
    if (removed[tip] !== 0 || isProtected(tip)) continue;
    if (popcount6(passages[tip]) !== 1) continue;

    branchBuf.length = 0;
    branchBuf.push(tip);
    let prev = tip;
    let cur = findOpen(tip, -1);

    while (cur !== -1 && branchBuf.length < minLen) {
      if (isProtected(cur)) break;
      const cd = popcount6(passages[cur]);
      if (cd >= 3 || cd <= 1) break;
      branchBuf.push(cur);
      const nxt = findOpen(cur, prev);
      prev = cur;
      cur = nxt;
    }

    if (branchBuf.length >= minLen) continue;
    for (let i = 0; i < branchBuf.length - 1; i++) {
      closeE(branchBuf[i], branchBuf[i + 1]);
    }
    if (cur !== -1) closeE(branchBuf[branchBuf.length - 1], cur);
    for (let i = 0; i < branchBuf.length; i++) {
      removed[branchBuf[i]] = 1;
    }
    if (cur !== -1) tryEnqueueTip(cur);
  }

  // Helper: 0-cycle, 0-short-dead-end horizontal absorption via Tip-Extension & 2-Cell Detour Splice
  const orthos = [1, -1, M, -M];
  const absorbPairsAndTips = (maxPasses: number) => {
    let changed = true;
    for (let pass = 0; pass < maxPasses && changed; pass++) {
      changed = false;

      // Tip-Extension: lengthens existing dead-end tips without adding junctions, ladders, or cycles
      for (let u = 0; u < total; u++) {
        if (removed[u] === 0) continue;
        getNeighbors(u, nbrBuf);
        for (let i = 0; i < nbrBuf.length; i++) {
          const a = nbrBuf[i];
          if (
            removed[a] === 0 &&
            !isProtected(a) &&
            popcount6(passages[a]) === 1
          ) {
            openE(a, u);
            removed[u] = 0;
            changed = true;
            break;
          }
        }
      }

      // 2-Cell Parallel Horizontal Detour Splice: (a - b) => (a - v1 - v2 - b)
      for (let v1 = 0; v1 < total; v1++) {
        if (removed[v1] === 0) continue;
        const z1 = Math.floor(v1 / MN);
        const r1 = v1 - z1 * MN;
        const y1 = Math.floor(r1 / M);
        const x1 = r1 - y1 * M;
        let done = false;

        for (let dvi = 0; dvi < 2; dvi++) {
          const dv = dvi === 0 ? 1 : M;
          if (dv === 1 && x1 + 1 >= M) continue;
          if (dv === M && y1 + 1 >= N) continue;
          const v2 = v1 + dv;
          if (removed[v2] === 0) continue;

          for (let dai = 0; dai < 4; dai++) {
            const da = orthos[dai];
            if (da === dv || da === -dv) continue;
            if (da === 1 && x1 + 1 >= M) continue;
            if (da === -1 && x1 === 0) continue;
            if (da === M && y1 + 1 >= N) continue;
            if (da === -M && y1 === 0) continue;
            const a = v1 + da;
            const b = v2 + da;
            if (removed[a] !== 0 || removed[b] !== 0) continue;
            if (roomMap[a] !== -1 && roomMap[a] === roomMap[b]) continue;
            if (!hasE(a, b)) continue;

            closeE(a, b);
            openE(a, v1);
            openE(v1, v2);
            openE(v2, b);
            removed[v1] = 0;
            removed[v2] = 0;
            changed = true;
            done = true;
            break;
          }
          if (done) break;
        }
      }
    }
  };

  absorbPairsAndTips(40);

  // 2. Compute target junction count so the maze stays genuinely branched and interesting
  let corridorCells = 0;
  let curJunc = 0;
  for (let u = 0; u < total; u++) {
    if (roomMap[u] === -1) corridorCells++;
    if (removed[u] === 0 && roomMap[u] === -1 && popcount6(passages[u]) >= 3) curJunc++;
  }
  const minSpine = (M - 1) + (N - 1) + (K - 1);
  const baseMinJunc = Math.max(2, Math.round(Math.sqrt(corridorCells) / 2));
  const targetJunc = Math.max(
    baseMinJunc,
    Math.min(
      Math.round(baseMinJunc * 1.45),
      Math.max(baseMinJunc, Math.floor((corridorCells - minSpine) / Math.max(1, minLen + 1))),
      500,
    ),
  );

  // 3. Exact Long-Branch Splitter: create new dead-end branches of length >= minLen
  //    with ZERO cycles and ZERO short dead ends!
  const maxSpan = Math.max(minLen + 6, Math.min(minLen * 3, Math.floor(minLen * 2.5) + 4));
  const maxSplitRounds = total > 8000 ? 6 : 8;
  const segId = new Int32Array(total);
  const segPos = new Int32Array(total);

  for (let round = 0; round < maxSplitRounds && curJunc < targetJunc; round++) {
    segId.fill(-1);
    segPos.fill(-1);
    const segCells: number[][] = [];
    const segTipStart: boolean[] = [];
    const segTipEnd: boolean[] = [];

    for (let u = 0; u < total; u++) {
      if (removed[u] !== 0 || roomMap[u] !== -1 || u === startIdx || u === endIdx) continue;
      if (popcount6(passages[u]) !== 2 || segId[u] !== -1) continue;

      const s = segCells.length;
      const forward: number[] = [];
      const backward: number[] = [];
      const n1 = findOpen(u, -1);
      const n2 = findOpen(u, n1);

      let prev = u;
      let cur = n1;
      while (
        cur !== -1 &&
        removed[cur] === 0 &&
        roomMap[cur] === -1 &&
        cur !== startIdx &&
        cur !== endIdx &&
        popcount6(passages[cur]) === 2 &&
        segId[cur] === -1
      ) {
        forward.push(cur);
        const nxt = findOpen(cur, prev);
        prev = cur;
        cur = nxt;
      }
      const endIsTip = cur !== -1 && roomMap[cur] === -1 && cur !== startIdx && cur !== endIdx && popcount6(passages[cur]) === 1;

      prev = u;
      cur = n2;
      while (
        cur !== -1 &&
        removed[cur] === 0 &&
        roomMap[cur] === -1 &&
        cur !== startIdx &&
        cur !== endIdx &&
        popcount6(passages[cur]) === 2 &&
        segId[cur] === -1
      ) {
        backward.push(cur);
        const nxt = findOpen(cur, prev);
        prev = cur;
        cur = nxt;
      }
      const startIsTip = cur !== -1 && roomMap[cur] === -1 && cur !== startIdx && cur !== endIdx && popcount6(passages[cur]) === 1;

      backward.reverse();
      const arr = backward.concat(u, forward);
      if (arr.length < minLen + 2) continue;

      segCells.push(arr);
      segTipStart.push(startIsTip);
      segTipEnd.push(endIsTip);
      for (let i = 0; i < arr.length; i++) {
        segId[arr[i]] = s;
        segPos[arr[i]] = i;
      }
    }

    if (segCells.length === 0) break;
    const order = segCells.map((_, i) => i);
    order.sort((a, b) => segCells[b].length - segCells[a].length);

    let splitsThisRound = 0;
    const usedSegCell = new Uint8Array(total);
    // Gradually relax maxSpan in later rounds so remaining long segments can also split
    const roundMaxSpan = round < 2 ? maxSpan : Math.max(maxSpan, minLen * (round + 3));

    for (let oi = 0; oi < order.length && curJunc < targetJunc; oi++) {
      const s = order[oi];
      const arr = segCells[s];
      const lo = segTipStart[s] ? minLen : 0;
      const hi = segTipEnd[s] ? arr.length - 1 - minLen : arr.length - 1;
      if (hi - lo < minLen + 1) continue;

      const stepStart = lo + (round === 0 ? Math.floor(rng() * Math.min(3, Math.max(1, hi - lo - minLen))) : 0);
      let i = stepStart;
      while (i <= hi - minLen - 1 && curJunc < targetJunc) {
        const a = arr[i];
        if (usedSegCell[a] !== 0 || popcount6(passages[a]) !== 2) {
          i++;
          continue;
        }
        getNeighbors(a, nbrBuf);
        // Find best (shortest >= minLen + 1) forward partner `b` in the same segment
        let bestJ = -1;
        let bestB = -1;
        for (let ni = 0; ni < nbrBuf.length; ni++) {
          const b = nbrBuf[ni];
          if (segId[b] !== s || usedSegCell[b] !== 0 || hasE(a, b) || popcount6(passages[b]) !== 2) continue;
          const j = segPos[b];
          const span = j - i;
          if (span < minLen + 1 || j > hi || span > roundMaxSpan) continue;
          if (bestJ === -1 || j < bestJ) {
            bestJ = j;
            bestB = b;
          }
        }

        if (bestB !== -1) {
          let intact = true;
          for (let k = i + 1; k < bestJ; k++) {
            const c = arr[k];
            if (usedSegCell[c] !== 0 || popcount6(passages[c]) !== 2) {
              intact = false;
              break;
            }
          }
          if (intact) {
            const aNext = arr[i + 1];
            openE(a, bestB);
            closeE(a, aNext);
            for (let k = i; k <= bestJ; k++) usedSegCell[arr[k]] = 1;
            curJunc++;
            splitsThisRound++;
            i = bestJ + 2;
            continue;
          }
        }
        i++;
      }
    }

    if (splitsThisRound === 0) break;
    // Newly created tips let even more pruned cells absorb cleanly with 0 cycles!
    absorbPairsAndTips(12);
  }

  // Final tip/pair absorption pass
  absorbPairsAndTips(20);

  // 4. Reconnect any residual isolated `removed` cells so 100% connectivity is guaranteed!
  let hasRemoved = false;
  for (let u = 0; u < total; u++) {
    if (removed[u] !== 0) {
      hasRemoved = true;
      break;
    }
  }
  if (!hasRemoved) return;

  // Build spine & branchRoot map on the connected core so corner merges never bypass path bridges
  const { parent: spineParent } = computeDistancesAndParent(startIdx, config, passages);
  const onSpine = new Uint8Array(total);
  const branchRoot = new Int32Array(total).fill(-1);
  if (spineParent[endIdx] !== -1) {
    let cur = endIdx;
    while (cur !== -1) {
      onSpine[cur] = 1;
      branchRoot[cur] = cur;
      if (cur === startIdx) break;
      cur = spineParent[cur];
    }
    const q = new Int32Array(total);
    let qh = 0;
    let qt = 0;
    for (let i = 0; i < total; i++) {
      if (onSpine[i] === 1) q[qt++] = i;
    }
    while (qh < qt) {
      const u = q[qh++];
      const br = branchRoot[u];
      const mk = passages[u];
      const z = Math.floor(u / MN);
      const rem = u - z * MN;
      const y = Math.floor(rem / M);
      const x = rem - y * M;
      const tryPush = (v: number) => {
        if (branchRoot[v] !== -1 || removed[v] !== 0) return;
        branchRoot[v] = br;
        q[qt++] = v;
      };
      if ((mk & 1) !== 0 && x + 1 < M) tryPush(u + 1);
      if ((mk & 2) !== 0 && x > 0) tryPush(u - 1);
      if ((mk & 4) !== 0 && y + 1 < N) tryPush(u + M);
      if ((mk & 8) !== 0 && y > 0) tryPush(u - M);
      if ((mk & 16) !== 0 && z + 1 < K) tryPush(u + MN);
      if ((mk & 32) !== 0 && z > 0) tryPush(u - MN);
    }
  }

  // Helper: check if raising deg(w) from 2->3 would split a nearby dead-end arm below minLen
  const armTooShortFrom = (w: number): boolean => {
    if (popcount6(passages[w]) !== 2) return false;
    const n1 = findOpen(w, -1);
    const n2 = findOpen(w, n1);
    const check = (firstV: number): boolean => {
      let prev = w;
      let cur = firstV;
      for (let step = 1; step < minLen; step++) {
        if (cur === -1 || cur === startIdx || cur === endIdx || roomMap[cur] !== -1) return false;
        const d = popcount6(passages[cur]);
        if (d === 1) return true;
        if (d >= 3) return false;
        const nxt = findOpen(cur, prev);
        prev = cur;
        cur = nxt;
      }
      return false;
    };
    return check(n1) || check(n2);
  };

  let progress = true;
  while (progress) {
    progress = false;

    for (let u = 0; u < total; u++) {
      if (removed[u] === 0) continue;
      getNeighbors(u, nbrBuf);

      // Priority 4a: Tip-extension
      let attached = false;
      for (let i = 0; i < nbrBuf.length; i++) {
        const a = nbrBuf[i];
        if (
          removed[a] === 0 &&
          a !== startIdx &&
          a !== endIdx &&
          roomMap[a] === -1 &&
          popcount6(passages[a]) === 1
        ) {
          openE(a, u);
          removed[u] = 0;
          if (branchRoot[a] !== -1) branchRoot[u] = branchRoot[a];
          attached = true;
          progress = true;
          break;
        }
      }
      if (attached) continue;

      // Priority 4b: Same-branch or same-room 2-edge corner (creates 0 dead ends, keeps all spine bridges intact!)
      let cornerA = -1;
      let cornerB = -1;
      for (let i = 0; i < nbrBuf.length && cornerA === -1; i++) {
        const a = nbrBuf[i];
        if (removed[a] !== 0) continue;
        const aRoom = roomMap[a];
        if (aRoom === -1 && (onSpine[a] !== 0 || branchRoot[a] === -1 || armTooShortFrom(a))) continue;
        for (let j = i + 1; j < nbrBuf.length; j++) {
          const b = nbrBuf[j];
          if (removed[b] !== 0) continue;
          const bRoom = roomMap[b];
          const sameRoom = aRoom !== -1 && aRoom === bRoom;
          const sameSideBranch =
            aRoom === -1 &&
            bRoom === -1 &&
            onSpine[b] === 0 &&
            branchRoot[b] === branchRoot[a] &&
            !armTooShortFrom(b);
          if (sameRoom || sameSideBranch) {
            cornerA = a;
            cornerB = b;
            break;
          }
        }
      }
      if (cornerA !== -1 && cornerB !== -1) {
        openE(u, cornerA);
        openE(u, cornerB);
        removed[u] = 0;
        if (branchRoot[cornerA] !== -1) branchRoot[u] = branchRoot[cornerA];
        progress = true;
        continue;
      }

      // Helper: immediately extend a newly created tip into adjacent removed cells
      // so a small pocket forms ONE longer stub rather than multiple 1-cell stubs.
      const extendChainFrom = (startTip: number) => {
        let curTip = startTip;
        const localNbr: number[] = [];
        for (let steps = 0; steps < minLen * 2; steps++) {
          getNeighbors(curTip, localNbr);
          let nextCell = -1;
          for (let li = 0; li < localNbr.length; li++) {
            const cand = localNbr[li];
            if (removed[cand] !== 0) {
              nextCell = cand;
              break;
            }
          }
          if (nextCell === -1) break;
          openE(curTip, nextCell);
          removed[nextCell] = 0;
          if (branchRoot[curTip] !== -1) branchRoot[nextCell] = branchRoot[curTip];
          curTip = nextCell;
        }
      };

      // Priority 4c: Attach to a room cell (then extend chain if neighbors are removed)
      for (let i = 0; i < nbrBuf.length; i++) {
        const a = nbrBuf[i];
        if (removed[a] === 0 && roomMap[a] !== -1) {
          openE(a, u);
          removed[u] = 0;
          if (branchRoot[a] !== -1) branchRoot[u] = branchRoot[a];
          extendChainFrom(u);
          attached = true;
          progress = true;
          break;
        }
      }
      if (attached) continue;

      // Priority 4d: Last-resort single-edge reconnect + immediate chain extension
      for (let i = 0; i < nbrBuf.length; i++) {
        const a = nbrBuf[i];
        if (removed[a] === 0) {
          if (armTooShortFrom(a) && i + 1 < nbrBuf.length) continue;
          openE(a, u);
          removed[u] = 0;
          if (branchRoot[a] !== -1) branchRoot[u] = branchRoot[a];
          extendChainFrom(u);
          progress = true;
          break;
        }
      }
    }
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
  doorsRng: () => number,
  keysRng: () => number,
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

  // Analyze 3D dead-end lengths up front so keys strongly prefer far ends of long dead ends
  const deadEndInfo = analyzeDeadEnds(config, passages, roomMap, startIdx, endIdx);
  const deadEndLen = deadEndInfo.deadEndLen;
  const minDeadTarget = config.minDeadEndLength;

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
      const j = Math.floor(doorsRng() * (i + 1));
      const tmp = bucket[i];
      bucket[i] = bucket[j];
      bucket[j] = tmp;
    }
  }
  const rng = keysRng;

  // Full unlocked distance field + parent tree from entrance
  const { dist: distFromStart, parent: parentFromStart, maxDist } = computeDistancesAndParent(
    startIdx,
    config,
    passages,
  );

  // Collect bridge edges along the entrance -> exit path (ordered shallowest -> deepest)
  const pathBridgeCandidates: string[] = [];
  const pathStartAdjacentFallback: string[] = [];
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
        if (bridgeSet.has(ek) && !(r1 !== -1 && r1 === r2)) {
          if (prev !== startIdx && cur !== startIdx) {
            pathBridgeCandidates.push(ek);
          } else {
            pathStartAdjacentFallback.push(ek);
          }
        }
      }
      cur = prev;
    }
    pathBridgeCandidates.reverse();
    pathStartAdjacentFallback.reverse();
  }
  if (config.keyPercent > 0 && pathBridgeCandidates.length === 0 && pathStartAdjacentFallback.length > 0) {
    pathBridgeCandidates.push(...pathStartAdjacentFallback);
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

  // Pass 0: prioritize spaced bridge doors along the entrance -> exit path,
  // skipping near-entrance bridges when farther path bridges exist so early keys
  // can be placed in genuinely distant spots / dead ends instead of right next to spawn.
  const minPreferredDist = Math.min(
    Math.max(4, Math.floor(maxDist * 0.35)),
    Math.max(1, maxDist - 1),
  );
  const minFirstPathDoorDist = Math.min(
    Math.max(4, Math.floor(maxDist * 0.30)),
    Math.max(1, maxDist - 2),
  );
  const earlyPathEdges = new Set<string>();

  let deepestPathBridgeEdge: string | null = null;
  if (pathBridgeCandidates.length > 0) {
    const farPathBridges: string[] = [];
    for (let i = 0; i < pathBridgeCandidates.length; i++) {
      const ek = pathBridgeCandidates[i];
      const { x, y, z, axis } = getEdgeDoorInfo(ek);
      const i1 = cellIndex(x, y, z, M, N);
      const i2 = axis === 'x' ? i1 + 1 : i1 + M;
      if (Math.min(distFromStart[i1], distFromStart[i2]) >= minFirstPathDoorDist) {
        farPathBridges.push(ek);
      } else {
        earlyPathEdges.add(ek);
      }
    }
    const pathPool = farPathBridges.length > 0 ? farPathBridges : pathBridgeCandidates;
    if (farPathBridges.length === 0) earlyPathEdges.clear();
    deepestPathBridgeEdge = pathPool[pathPool.length - 1];

    const desiredPathDoors = config.keyPercent > 0
      ? Math.min(pathPool.length, Math.max(1, Math.min(targetDoors, Math.ceil(targetDoors * 0.5))))
      : Math.min(pathPool.length, Math.max(1, Math.ceil(targetDoors * 0.25)));
    if (config.keyPercent > 0) {
      // Always secure the deepest bridge along entrance -> exit first so the maximum
      // possible portion of the maze lies on the lockable entrance side of the exit gate.
      tryAddDoor(deepestPathBridgeEdge, false);
    }
    for (let k = 0; k < desiredPathDoors && doors.length < targetDoors; k++) {
      const idx = Math.min(
        pathPool.length - 1,
        Math.floor(((k + 0.5) / desiredPathDoors) * pathPool.length),
      );
      tryAddDoor(pathPool[idx], false);
    }
    // Ensure at least 1 path bridge door if spacing hit an adjacent-cell conflict
    if (config.keyPercent > 0 && doors.length === 0) {
      for (let i = pathPool.length - 1; i >= 0; i--) {
        if (tryAddDoor(pathPool[i], false)) break;
      }
      if (doors.length === 0 && pathPool !== pathBridgeCandidates) {
        earlyPathEdges.clear();
        for (let i = pathBridgeCandidates.length - 1; i >= 0; i--) {
          if (tryAddDoor(pathBridgeCandidates[i], false)) {
            deepestPathBridgeEdge = pathBridgeCandidates[i];
            break;
          }
        }
      }
    }
  }

  // When keyPercent > 0, compute which cells lie on the entrance side of the deepest path
  // bridge door. Side doors behind that gate (on the exit side) can never hold mandatory keys.
  let entranceSideMask: Uint8Array | null = null;
  if (config.keyPercent > 0 && deepestPathBridgeEdge !== null && doorByEdge[deepestPathBridgeEdge]) {
    const info = getEdgeDoorInfo(deepestPathBridgeEdge);
    const bi1 = cellIndex(info.x, info.y, info.z, M, N);
    const bi2 = info.axis === 'x' ? bi1 + 1 : bi1 + M;
    const bBit1 = info.axis === 'x' ? 1 : 4;
    const bBit2 = info.axis === 'x' ? 2 : 8;
    const mask = new Uint8Array(total);
    const bfsQ = new Int32Array(total);
    let qh = 0;
    let qt = 0;
    mask[startIdx] = 1;
    bfsQ[qt++] = startIdx;
    while (qh < qt) {
      const u = bfsQ[qh++];
      const z = Math.floor(u / MN);
      const rem = u - z * MN;
      const y = Math.floor(rem / M);
      const x = rem - y * M;
      const mk = passages[u];
      const tryPush = (v: number, bit: number) => {
        if (mask[v] !== 0) return;
        if ((u === bi1 && v === bi2 && bit === bBit1) || (u === bi2 && v === bi1 && bit === bBit2)) return;
        mask[v] = 1;
        bfsQ[qt++] = v;
      };
      if ((mk & 1) !== 0 && x + 1 < M) tryPush(u + 1, 1);
      if ((mk & 2) !== 0 && x > 0) tryPush(u - 1, 2);
      if ((mk & 4) !== 0 && y + 1 < N) tryPush(u + M, 4);
      if ((mk & 8) !== 0 && y > 0) tryPush(u - M, 8);
      if ((mk & 16) !== 0 && z + 1 < K) tryPush(u + MN, 16);
      if ((mk & 32) !== 0 && z > 0) tryPush(u - MN, 32);
    }
    if (mask[endIdx] === 0) {
      entranceSideMask = mask;
    }
  }

  // Round-robin across Z levels so every level receives its fair share of doors
  const addRoundRobinDoors = (
    requireRoomBoundary: boolean,
    maxAttempts: number,
    restrictToEntranceSide: boolean,
  ) => {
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
          if (earlyPathEdges.has(ek)) continue;
          if (restrictToEntranceSide && entranceSideMask !== null) {
            const info = getEdgeDoorInfo(ek);
            const i1 = cellIndex(info.x, info.y, info.z, M, N);
            if (entranceSideMask[i1] === 0) continue;
          }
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

  // Pass 1: room-boundary bridge doorways balanced across all levels (entrance side first when keys enabled)
  addRoundRobinDoors(true, maxScan, true);

  // Pass 2: remaining corridor bridge doors balanced across all levels (entrance side first when keys enabled)
  addRoundRobinDoors(false, maxScan * 2, true);

  // Pass 3: only when no keys are requested, allow exit-side decorative doors
  if (config.keyPercent <= 0) {
    addRoundRobinDoors(true, maxScan, false);
    addRoundRobinDoors(false, maxScan * 2, false);
  }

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
  const compMaxDeadEndLen = new Int32Array(numComps);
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
    const dl = deadEndLen[u];
    if (deg === 1) compHasDeadEnd[c] = 1;
    if (dl > compMaxDeadEndLen[c]) compMaxDeadEndLen[c] = dl;
    const doorAdjPenalty = doorIdxAtCell[u] !== -1 ? -4 : 0;
    const deadPref =
      dl > 0 && minDeadTarget > 0 && dl >= minDeadTarget
        ? 22 + Math.min(dl, 40) * 0.4
        : deg === 1
          ? 8
          : deg === 2
            ? 2
            : 0;
    const score = deadPref + d * 0.4 + doorAdjPenalty + rng() * 1.5;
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
  // Index ALL dead-end tip cells per component so large components never miss a long dead end during sampling
  const compTipCells: number[][] = Array.from({ length: numComps }, () => []);
  for (let u = 0; u < total; u++) {
    if (u === startIdx || u === endIdx) continue;
    const c = compOf[u];
    compCells[compWrite[c]++] = u;
    const mk = passages[u];
    const deg =
      ((mk & 1) !== 0 ? 1 : 0) +
      ((mk & 2) !== 0 ? 1 : 0) +
      ((mk & 4) !== 0 ? 1 : 0) +
      ((mk & 8) !== 0 ? 1 : 0) +
      ((mk & 16) !== 0 ? 1 : 0) +
      ((mk & 32) !== 0 ? 1 : 0);
    if (deg === 1) compTipCells[c].push(u);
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

  // Reference-counted maze-BFS radius around every placed key so no two keys
  // are ever placed closer than minDeadTarget steps along the maze graph.
  const keyBlockCount = new Int16Array(total);
  const radiusVis = new Int32Array(total);
  const radiusDist = new Int32Array(total);
  const radiusQueue = new Int32Array(total);
  const placedKeyCell = new Int32Array(targetLocks).fill(-1);
  const placedKeyX = new Int32Array(targetLocks);
  const placedKeyY = new Int32Array(targetLocks);
  const placedKeyZ = new Int32Array(targetLocks);
  let radiusStamp = 0;

  const updateKeyRadius = (center: number, delta: number): void => {
    if (center < 0) return;
    keyBlockCount[center] += delta;
    const maxDepth = minDeadTarget - 1;
    if (maxDepth <= 0) return;
    radiusStamp++;
    radiusVis[center] = radiusStamp;
    radiusDist[center] = 0;
    let qh = 0;
    let qt = 0;
    radiusQueue[qt++] = center;
    while (qh < qt) {
      const u = radiusQueue[qh++];
      const nd = radiusDist[u] + 1;
      if (nd > maxDepth) continue;
      const z = Math.floor(u / MN);
      const rem = u - z * MN;
      const y = Math.floor(rem / M);
      const x = rem - y * M;
      const mk = passages[u];
      const push = (v: number) => {
        if (radiusVis[v] === radiusStamp) return;
        radiusVis[v] = radiusStamp;
        radiusDist[v] = nd;
        keyBlockCount[v] += delta;
        radiusQueue[qt++] = v;
      };
      if ((mk & 1) !== 0 && x + 1 < M) push(u + 1);
      if ((mk & 2) !== 0 && x > 0) push(u - 1);
      if ((mk & 4) !== 0 && y + 1 < N) push(u + M);
      if ((mk & 8) !== 0 && y > 0) push(u - M);
      if ((mk & 16) !== 0 && z + 1 < K) push(u + MN);
      if ((mk & 32) !== 0 && z > 0) push(u - MN);
    }
  };

  const assignKeyCell = (lid: number, c: number, cell: number): void => {
    const z = Math.floor(cell / MN);
    const rem = cell - z * MN;
    const y = Math.floor(rem / M);
    const x = rem - y * M;
    keyCompOfLock[lid] = c;
    keyZOfLock[lid] = z;
    placedKeyCell[lid] = cell;
    placedKeyX[lid] = x;
    placedKeyY[lid] = y;
    placedKeyZ[lid] = z;
    compFreeCount[c]--;
    compZFree[c * K + z]--;
    usedPerZ[z]++;
    updateKeyRadius(cell, 1);
  };

  const releaseKeyCell = (lid: number): void => {
    const c = keyCompOfLock[lid];
    const z = keyZOfLock[lid];
    const cell = placedKeyCell[lid];
    if (cell >= 0) updateKeyRadius(cell, -1);
    if (c >= 0) compFreeCount[c]++;
    if (c >= 0 && z >= 0) {
      compZFree[c * K + z]++;
      usedPerZ[z]--;
    }
    keyCompOfLock[lid] = -1;
    keyZOfLock[lid] = -1;
    placedKeyCell[lid] = -1;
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

  const scoreComponentForKey = (
    c: number,
    activeLockCount: number,
    preferSideDepth: boolean,
    segmentBoostComp: number,
  ): number => {
    const dMax = compMaxDist[c];
    const farBonus = dMax >= minPreferredDist ? 28 : -42;
    const distScore = (dMax / maxDistDenom) * 26;
    const maxDL = compMaxDeadEndLen[c];
    const deadBonus =
      minDeadTarget > 0 && maxDL >= minDeadTarget
        ? 24 + Math.min(maxDL, 40) * 0.4
        : compHasDeadEnd[c]
          ? 12 + Math.min(maxDL, 20) * 0.25
          : 0;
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

    // Z-level balancing when K > 1: spread keys evenly across levels without pulling them into near-entrance pockets
    let zBalanceScore = 0;
    if (K > 1) {
      const bestZ = pickBestZInComp(c);
      if (bestZ >= 0) {
        let minUsed = Infinity;
        for (let z = 0; z < K; z++) {
          if (usedPerZ[z] < minUsed) minUsed = usedPerZ[z];
        }
        const excess = usedPerZ[bestZ] - minUsed;
        zBalanceScore = -excess * 18;
      }
    }

    return zBalanceScore + farBonus + distScore + minKeyDist * 1.15 + deadBonus + sideBonus + segBonus + rng() * 3.0;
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

  // Picks the highest-scoring cell inside component `c` that strictly respects
  // the minimum maze-BFS spacing (keyBlockCount[u] === 0).
  const pickKeyCellInComp = (
    c: number,
    dIdx: number,
    activeCount: number,
    excludeLid: number,
  ): number => {
    const startOff = compOffset[c];
    const len = compOffset[c + 1] - startOff;
    if (len <= 0) return -1;
    const door = doors[dIdx];
    const sampleLen = Math.min(len, 1000);
    const tips = compTipCells[c];

    let minPlacedZ = 0;
    if (K > 1) {
      minPlacedZ = Infinity;
      for (let z = 0; z < K; z++) {
        if (usedPerZ[z] < minPlacedZ) minPlacedZ = usedPerZ[z];
      }
    }

    let bestIdx = -1;
    let bestScore = -Infinity;

    const evalKeyCell = (u: number): void => {
      if (u === startIdx || u === endIdx || keyBlockCount[u] !== 0) return;

      const z = Math.floor(u / MN);
      const rem = u - z * MN;
      const y = Math.floor(rem / M);
      const x = rem - y * M;

      let minKeyDist = 0;
      let hasOtherKey = false;
      let minSq = Infinity;
      const kStep = activeCount > 70 ? Math.ceil(activeCount / 70) : 1;
      for (let k = 0; k < activeCount; k += kStep) {
        if (k === excludeLid || placedKeyCell[k] < 0) continue;
        hasOtherKey = true;
        const dx = x - placedKeyX[k];
        const dy = y - placedKeyY[k];
        const dz = (z - placedKeyZ[k]) * 2.0;
        const sq = dx * dx + dy * dy + dz * dz;
        if (sq < minSq) minSq = sq;
      }
      if (hasOtherKey) {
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

      const dStart = distFromStart[u];
      const farBonus = dStart >= minPreferredDist ? 32 : -40;
      const distBonus = (dStart / maxDistDenom) * 28;
      const dl = deadEndLen[u];
      const deadBonus =
        dl > 0 && minDeadTarget > 0 && dl >= minDeadTarget
          ? 34 + Math.min(dl, 40) * 0.5
          : deg === 1
            ? 16 + Math.min(dl, 20) * 0.25
            : deg === 2
              ? 0
              : -4;

      const cellDoorIdx = doorIdxAtCell[u];
      const doorPenalty = cellDoorIdx === dIdx ? -80 : cellDoorIdx !== -1 ? -14 : 0;
      const ownDoorDist = Math.hypot(x - door.x, y - door.y, (z - door.z) * 2.0);
      const ownDoorBonus = Math.min(ownDoorDist, 12) * 0.8;
      const zBalancePenalty = K > 1 ? -(usedPerZ[z] - minPlacedZ) * 20 : 0;

      const score = zBalancePenalty + farBonus + distBonus + deadBonus + ownDoorBonus + minKeyDist * 1.1 + doorPenalty + rng() * 2;
      if (score > bestScore) {
        bestScore = score;
        bestIdx = u;
      }
    };

    // Always evaluate EVERY dead-end tip cell in the component first so none are ever skipped
    for (let ti = 0; ti < tips.length; ti++) {
      evalKeyCell(tips[ti]);
    }
    for (let s = 0; s < sampleLen; s++) {
      const u = len <= sampleLen
        ? compCells[startOff + s]
        : compCells[startOff + Math.floor(rng() * len)];
      evalKeyCell(u);
    }

    // If sampling missed every unblocked cell in a large component, do a full scan
    if (bestIdx === -1 && len > sampleLen) {
      let found = 0;
      for (let s = 0; s < len; s++) {
        const u = compCells[startOff + s];
        if (u === startIdx || u === endIdx || keyBlockCount[u] !== 0) continue;
        evalKeyCell(u);
        found++;
        if (found >= 64) break;
      }
    }

    return bestIdx;
  };

  const lockPathDoor = (dIdx: number, segmentBoostComp: number): boolean => {
    if (doorLockId[dIdx] !== -1 || lockedCount >= targetLocks) return false;
    const ranked = getRankedReachableComps(dIdx, lockedCount, true, segmentBoostComp);
    if (ranked.length === 0) return false;

    const newLockId = lockedCount;
    doorLockId[dIdx] = newLockId;
    doorOfLock[newLockId] = dIdx;
    for (let i = 0; i < ranked.length; i++) {
      const c = ranked[i];
      const cell = pickKeyCellInComp(c, dIdx, lockedCount, -1);
      if (cell === -1) continue;
      keyCompOfLock[newLockId] = c;
      if (checkTreeValid(newLockId + 1, false)) {
        assignKeyCell(newLockId, c, cell);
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

    for (let wi = 0; wi < wrapCandidates.length; wi++) {
      const sDoor = wrapCandidates[wi].dIdx;
      const ranked = getRankedReachableComps(sDoor, lockedCount, true, -1);
      if (ranked.length === 0) continue;

      const newLockId = lockedCount;
      doorLockId[sDoor] = newLockId;
      doorOfLock[newLockId] = sDoor;
      for (let ci = 0; ci < ranked.length; ci++) {
        const c = ranked[ci];
        const cell = pickKeyCellInComp(c, sDoor, lockedCount, -1);
        if (cell === -1) continue;
        keyCompOfLock[newLockId] = c;
        if (checkTreeValid(newLockId + 1, true)) {
          assignKeyCell(newLockId, c, cell);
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
    // Precompute regions that actually contain at least one mandatory key so we never waste
    // attempts on side branches hanging behind the final locked door (e.g. inside goalComp).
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

    const sideCandidates: Array<{ dIdx: number; score: number }> = [];
    for (let dIdx = 0; dIdx < numDoors; dIdx++) {
      if (doorLockId[dIdx] !== -1 || isPathDoor[dIdx] === 1) continue;
      const ch = childCompOfDoor[dIdx];
      const sReg = lowestLockedAncestor(treeParent[ch]);
      const candidateLocks = lockByRegion.get(sReg);
      if (!candidateLocks || candidateLocks.length === 0) continue;

      let hasFreeInSubtree = compFreeCount[ch] > 0;
      if (!hasFreeInSubtree) {
        for (let c = 0; c < numComps; c++) {
          if (compFreeCount[c] > 0 && isInSubtree(ch, c)) {
            hasFreeInSubtree = true;
            break;
          }
        }
      }
      if (!hasFreeInSubtree) continue;

      const doorZLoad = K > 1 ? usedPerZ[doors[dIdx].z] : 0;
      sideCandidates.push({ dIdx, score: compMaxDist[ch] - doorZLoad * 10 + rng() * 12 });
    }
    sideCandidates.sort((a, b) => b.score - a.score);

    for (let si = 0; si < sideCandidates.length && !added; si++) {
      const sDoor = sideCandidates[si].dIdx;
      const ch = childCompOfDoor[sDoor];
      const sReg = lowestLockedAncestor(treeParent[ch]);
      const candidateLocks = lockByRegion.get(sReg);
      if (!candidateLocks || candidateLocks.length === 0) continue;

      // Rank ALL free components inside subtree(ch), preferring distant dead ends and balanced Z levels
      const targetComps: Array<{ c: number; s: number }> = [];
      for (let c = 0; c < numComps; c++) {
        if (compFreeCount[c] > 0 && isInSubtree(ch, c)) {
          let zBoost = 0;
          if (K > 1) {
            const bz = pickBestZInComp(c);
            if (bz >= 0) {
              let minUsed = Infinity;
              for (let z = 0; z < K; z++) {
                if (usedPerZ[z] < minUsed) minUsed = usedPerZ[z];
              }
              zBoost = -(usedPerZ[bz] - minUsed) * 16;
            }
          }
          const maxDL = compMaxDeadEndLen[c];
          const deadBoost =
            minDeadTarget > 0 && maxDL >= minDeadTarget
              ? 22 + Math.min(maxDL, 40) * 0.4
              : compHasDeadEnd[c]
                ? 10 + Math.min(maxDL, 20) * 0.2
                : 0;
          const farBoost = compMaxDist[c] >= minPreferredDist ? 24 : -36;
          const distBoost = (compMaxDist[c] / maxDistDenom) * 24;
          targetComps.push({ c, s: zBoost + farBoost + distBoost + deadBoost + rng() * 3 });
        }
      }
      if (targetComps.length === 0) continue;
      targetComps.sort((a, b) => b.s - a.s);

      // Shuffle a small slice of candidate locks (starting with a random lock for diversity)
      const startLockPos = Math.floor(rng() * candidateLocks.length);
      const lockAttempts = Math.min(candidateLocks.length, 4);

      for (let la = 0; la < lockAttempts && !added; la++) {
        const mLock = candidateLocks[(startLockPos + la) % candidateLocks.length];
        // Guard: do not tuck m's key behind a door that sits inside m's own protected subtree
        if (isInSubtree(childCompOfDoor[doorOfLock[mLock]], ch)) continue;

        const oldC = keyCompOfLock[mLock];
        const oldCell = placedKeyCell[mLock];

        // Temporarily release k_m so we can pick a valid spaced cell inside targetComps
        releaseKeyCell(mLock);
        let relocatedC = -1;
        let relocatedCell = -1;
        for (let ti = 0; ti < targetComps.length; ti++) {
          const tc = targetComps[ti].c;
          const cell = pickKeyCellInComp(tc, doorOfLock[mLock], lockedCount, mLock);
          if (cell !== -1) {
            relocatedC = tc;
            relocatedCell = cell;
            break;
          }
        }
        if (relocatedCell === -1) {
          assignKeyCell(mLock, oldC, oldCell);
          continue;
        }
        assignKeyCell(mLock, relocatedC, relocatedCell);

        const ranked = getRankedReachableComps(sDoor, lockedCount, true, -1);
        const newLockId = lockedCount;
        doorLockId[sDoor] = newLockId;
        doorOfLock[newLockId] = sDoor;
        for (let ci = 0; ci < ranked.length; ci++) {
          const keyC = ranked[ci];
          const newCell = pickKeyCellInComp(keyC, sDoor, lockedCount, -1);
          if (newCell === -1) continue;
          keyCompOfLock[newLockId] = keyC;
          if (checkTreeValid(newLockId + 1, true)) {
            assignKeyCell(newLockId, keyC, newCell);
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
          releaseKeyCell(mLock);
          assignKeyCell(mLock, oldC, oldCell);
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

  // 5. Materialize exact door lockIds & already-validated spaced key cells
  for (let lid = 0; lid < lockedCount; lid++) {
    const dIdx = doorOfLock[lid];
    const door = doors[dIdx];
    const bestIdx = placedKeyCell[lid];
    if (bestIdx < 0) continue;

    const newDoorId = `door-lock-${lid}-${dIdx}`;
    delete doorByEdge[door.edgeKey];
    door.id = newDoorId;
    door.kind = 'locked';
    door.lockId = lid;
    door.initialLocked = true;
    doorByEdge[door.edgeKey] = newDoorId;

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
  }

  if (targetLocks > 0 && keys.length < targetLocks) {
    warnings.push(
      minDeadTarget > 0
        ? `Удалось разместить ${keys.length} из ${targetLocks} ключей (дистанция между ключами ≥ ${minDeadTarget}).`
        : `Удалось запереть ${keys.length} из ${targetLocks} дверей с обязательными ключами.`,
    );
  }

  return { doors, doorByEdge, keys, keyByCell };
}

export function generateMaze(config: MazeConfig, seed?: number): MazeData {
  const actualSeed = seed !== undefined && Number.isFinite(seed) ? (seed >>> 0) : generateRandomSeed();
  const actualId = encodeMazeId(config, actualSeed);
  const roomsRng = mulberry32(deriveStageSeed(actualSeed, 1));
  const corridorsRng = mulberry32(deriveStageSeed(actualSeed, 2));
  const laddersRng = mulberry32(deriveStageSeed(actualSeed, 3));
  const deadEndsRng = mulberry32(deriveStageSeed(actualSeed, 4));
  const doorsRng = mulberry32(deriveStageSeed(actualSeed, 5));
  const keysRng = mulberry32(deriveStageSeed(actualSeed, 6));
  const { M, N, K } = config;
  const total = M * N * K;

  const passages = new Uint8Array(total);
  const roomMap = new Int16Array(total).fill(-1);
  const warnings: string[] = [];

  // 1. Place non-overlapping rectangular rooms (with multi-level internal ceilings removed)
  const { rooms, targetRoomCount } = placeRooms(config, passages, roomMap, roomsRng);

  if (targetRoomCount > 0 && rooms.length < targetRoomCount) {
    warnings.push(`Удалось разместить ${rooms.length} из ${targetRoomCount} залов без перекрытий.`);
  }

  // 2. Build each floor horizontally (O(V), absorbs multi-level rooms without extra ladders)
  carveGrowingTreeWithRooms(config, passages, roomMap, rooms, corridorsRng);

  const entrance: CellCoord = { x: 0, y: 0, z: 0 };
  const exit: CellCoord = { x: M - 1, y: N - 1, z: K - 1 };
  const startIdx = cellIndex(entrance.x, entrance.y, entrance.z, M, N);
  const endIdx = cellIndex(exit.x, exit.y, exit.z, M, N);

  // 2b. Connect floors with configurable well-spaced vertical ladders
  const protectedExitWing = connectLayersWithLadders(config, passages, roomMap, startIdx, endIdx, laddersRng);

  // 3. Eliminate short dead ends (< minDeadEndLength) via tree-preserving fusion/flips,
  //    then safe same-branch loop merge fallback (never bypassing entrance -> exit spine).
  if (config.minDeadEndLength > 0) {
    eliminateShortDeadEnds(
      config,
      passages,
      roomMap,
      startIdx,
      endIdx,
      config.minDeadEndLength,
      deadEndsRng,
      protectedExitWing,
    );
    const postDead = analyzeDeadEnds(config, passages, roomMap, startIdx, endIdx);
    if (postDead.shortDeadEndCount > 0) {
      warnings.push(
        `Геометрия оставила ${postDead.shortDeadEndCount} кор. тупиков (мин. ${postDead.minDeadEndLengthFound} вместо ${config.minDeadEndLength}).`,
      );
    }
  }

  // 4. Place non-bypassable bridge doors + percentage-based locked doors with scattered collectible keys
  const { doors, doorByEdge, keys, keyByCell } = placeDoorsAndKeys(
    config,
    passages,
    roomMap,
    entrance,
    exit,
    doorsRng,
    keysRng,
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
    id: actualId,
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
