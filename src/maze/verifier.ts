import {
  CellCoord,
  DIRECTIONS,
  DoorData,
  KeyData,
  MazeConfig,
  RoomData,
  VerificationReport,
  cellIndex,
  edgeKeyForCells,
  inBounds,
  indexToCoord,
} from './types';

export interface VerifyInput {
  config: MazeConfig;
  passages: Uint8Array;
  rooms: RoomData[];
  roomMap: Int16Array;
  entrance: CellCoord;
  exit: CellCoord;
  doors: DoorData[];
  keys: KeyData[];
}

export interface VerifyOutput {
  report: VerificationReport;
  solutionPath: CellCoord[];
}

/**
 * Iterative Tarjan's algorithm finding all bridge edges in the 3D 6-neighbor maze graph.
 * Removing any bridge disconnects the graph, guaranteeing no bypass path exists anywhere.
 */
export function findBridgeEdges(config: MazeConfig, passages: Uint8Array): Set<string> {
  const { M, N, K } = config;
  const total = M * N * K;
  const disc = new Int32Array(total).fill(-1);
  const low = new Int32Array(total);
  const parent = new Int32Array(total).fill(-1);
  const dirIdx = new Uint8Array(total);
  const stack = new Int32Array(total);
  const bridges = new Set<string>();

  let timer = 0;
  let sp = 0;

  for (let start = 0; start < total; start++) {
    if (disc[start] !== -1) continue;
    disc[start] = low[start] = timer++;
    stack[sp++] = start;

    while (sp > 0) {
      const u = stack[sp - 1];
      const dCursor = dirIdx[u];

      if (dCursor < DIRECTIONS.length) {
        dirIdx[u] = dCursor + 1;
        const d = DIRECTIONS[dCursor];
        if ((passages[u] & d.bit) === 0) continue;
        const uc = indexToCoord(u, M, N);
        const nx = uc.x + d.dx;
        const ny = uc.y + d.dy;
        const nz = uc.z + d.dz;
        if (!inBounds(nx, ny, nz, M, N, K)) continue;
        const v = cellIndex(nx, ny, nz, M, N);

        if (disc[v] === -1) {
          parent[v] = u;
          disc[v] = low[v] = timer++;
          stack[sp++] = v;
        } else if (v !== parent[u]) {
          if (disc[v] < low[u]) low[u] = disc[v];
        }
      } else {
        sp--;
        const p = parent[u];
        if (p !== -1) {
          if (low[u] < low[p]) low[p] = low[u];
          if (low[u] > disc[p]) {
            const pc = indexToCoord(p, M, N);
            const uc = indexToCoord(u, M, N);
            const ek = edgeKeyForCells(pc.x, pc.y, pc.z, uc.x, uc.y, uc.z);
            if (ek) bridges.add(ek);
          }
        }
      }
    }
  }

  return bridges;
}

export interface DeadEndAnalysis {
  /** Per-cell branch length for non-room deg===1 tips (excluding entrance & exit); 0 for all other cells */
  deadEndLen: Int32Array;
  deadEndCount: number;
  minDeadEndLengthFound: number;
  shortDeadEndCount: number;
  junctionCount: number;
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

/**
 * Measures every dead-end branch length in 3D from tip (deg === 1, outside rooms, not entrance/exit)
 * to the nearest junction (deg >= 3), room boundary, or entrance/exit. Runs in O(V).
 */
export function analyzeDeadEnds(
  config: MazeConfig,
  passages: Uint8Array,
  roomMap: Int16Array,
  startIdx: number,
  endIdx: number,
): DeadEndAnalysis {
  const { M, N, K } = config;
  const MN = M * N;
  const total = MN * K;
  const deadEndLen = new Int32Array(total);
  const minRequired = config.minDeadEndLength ?? 0;

  let deadEndCount = 0;
  let minFound = Infinity;
  let shortDeadEndCount = 0;
  let junctionCount = 0;

  const findNeighbor = (u: number, exclude: number): number => {
    const mask = passages[u];
    const z = Math.floor(u / MN);
    const rem = u - z * MN;
    const y = Math.floor(rem / M);
    const x = rem - y * M;
    if ((mask & 1) !== 0 && x + 1 < M && u + 1 !== exclude) return u + 1;
    if ((mask & 2) !== 0 && x > 0 && u - 1 !== exclude) return u - 1;
    if ((mask & 4) !== 0 && y + 1 < N && u + M !== exclude) return u + M;
    if ((mask & 8) !== 0 && y > 0 && u - M !== exclude) return u - M;
    if ((mask & 16) !== 0 && z + 1 < K && u + MN !== exclude) return u + MN;
    if ((mask & 32) !== 0 && z > 0 && u - MN !== exclude) return u - MN;
    return -1;
  };

  for (let u = 0; u < total; u++) {
    if (roomMap[u] !== -1) continue;
    const deg = popcount6(passages[u]);
    if (deg >= 3) {
      junctionCount++;
      continue;
    }
    if (deg !== 1 || u === startIdx || u === endIdx) continue;

    let prev = u;
    let cur = findNeighbor(u, -1);
    if (cur === -1) continue;
    let len = 1;

    while (len < total) {
      if (cur === startIdx || cur === endIdx || roomMap[cur] !== -1) break;
      const cDeg = popcount6(passages[cur]);
      if (cDeg >= 3 || cDeg <= 1) break;
      const next = findNeighbor(cur, prev);
      if (next === -1) break;
      prev = cur;
      cur = next;
      len++;
    }

    deadEndLen[u] = len;
    deadEndCount++;
    if (len < minFound) minFound = len;
    if (minRequired > 0 && len < minRequired) shortDeadEndCount++;
  }

  return {
    deadEndLen,
    deadEndCount,
    minDeadEndLengthFound: deadEndCount === 0 ? 0 : minFound,
    shortDeadEndCount,
    junctionCount,
  };
}

/**
 * Independent graph-traversal verifier.
 * Never trusts the generator — checks symmetry, outer boundaries, room invariants,
 * full connectivity (ignoring locks), and exact solvability with keys and locked doors.
 */
export function verifyMaze(input: VerifyInput): VerifyOutput {
  const { config, passages, rooms, roomMap, entrance, exit, doors, keys } = input;
  const { M, N, K } = config;
  const totalCells = M * N * K;
  const errors: string[] = [];

  let symmetric = true;
  let boundariesClosed = true;

  // 1. Check symmetry & closed outer boundaries
  for (let z = 0; z < K; z++) {
    for (let y = 0; y < N; y++) {
      for (let x = 0; x < M; x++) {
        const idx = cellIndex(x, y, z, M, N);
        const mask = passages[idx];
        for (const d of DIRECTIONS) {
          const nx = x + d.dx;
          const ny = y + d.dy;
          const nz = z + d.dz;
          const hasOpen = (mask & d.bit) !== 0;

          if (!inBounds(nx, ny, nz, M, N, K)) {
            if (hasOpen) {
              boundariesClosed = false;
              if (errors.length < 5) errors.push(`Открытая внешняя граница в клетке (${x},${y},${z}).`);
            }
          } else {
            const nIdx = cellIndex(nx, ny, nz, M, N);
            const nHasOpen = (passages[nIdx] & d.opp) !== 0;
            if (hasOpen !== nHasOpen) {
              symmetric = false;
              if (errors.length < 5) errors.push(`Нарушена двусторонность перехода между (${x},${y},${z}) и (${nx},${ny},${nz}).`);
            }
          }
        }
      }
    }
  }

  // 2. Check room bounds, max size, non-overlap, and zero internal partitions (including vertical!)
  let roomsValid = true;
  const seenRoomCell = new Int16Array(totalCells).fill(-1);
  for (let rIdx = 0; rIdx < rooms.length; rIdx++) {
    const r = rooms[rIdx];
    if (r.sx > config.M0 || r.sy > config.N0 || r.sz > config.K0) {
      roomsValid = false;
      errors.push(`Зал #${r.id} превышает максимальный размер ${config.M0}×${config.N0}×${config.K0}.`);
    }
    if (
      r.x0 < 0 || r.y0 < 0 || r.z0 < 0 ||
      r.x0 + r.sx > M || r.y0 + r.sy > N || r.z0 + r.sz > K
    ) {
      roomsValid = false;
      errors.push(`Зал #${r.id} выходит за границы лабиринта.`);
      continue;
    }

    for (let z = r.z0; z < r.z0 + r.sz; z++) {
      for (let y = r.y0; y < r.y0 + r.sy; y++) {
        for (let x = r.x0; x < r.x0 + r.sx; x++) {
          const idx = cellIndex(x, y, z, M, N);
          if (seenRoomCell[idx] !== -1) {
            roomsValid = false;
            errors.push(`Залы #${seenRoomCell[idx]} и #${r.id} перекрываются.`);
          }
          seenRoomCell[idx] = r.id;
          if (roomMap[idx] !== rIdx) {
            roomsValid = false;
          }
          // Check internal partitions removed on +X, +Y, +Z
          if (x + 1 < r.x0 + r.sx) {
            const p = passages[idx];
            if ((p & DIRECTIONS[0].bit) === 0) {
              roomsValid = false;
              errors.push(`Внутренняя стена внутри зала #${r.id} в (${x},${y},${z}).`);
            }
          }
          if (y + 1 < r.y0 + r.sy) {
            const p = passages[idx];
            if ((p & DIRECTIONS[2].bit) === 0) {
              roomsValid = false;
              errors.push(`Внутренняя стена внутри зала #${r.id} в (${x},${y},${z}).`);
            }
          }
          if (z + 1 < r.z0 + r.sz) {
            const p = passages[idx];
            if ((p & DIRECTIONS[4].bit) === 0) {
              roomsValid = false;
              errors.push(`Внутреннее перекрытие внутри многоуровневого зала #${r.id} в (${x},${y},${z}).`);
            }
          }
        }
      }
    }
  }

  // 3. Base connectivity BFS (ignoring locks) from entrance
  const startIdx = cellIndex(entrance.x, entrance.y, entrance.z, M, N);
  const endIdx = cellIndex(exit.x, exit.y, exit.z, M, N);
  const dist = new Int32Array(totalCells).fill(-1);
  const queue = new Int32Array(totalCells);
  let qHead = 0;
  let qTail = 0;

  dist[startIdx] = 0;
  queue[qTail++] = startIdx;

  while (qHead < qTail) {
    const cur = queue[qHead++];
    const c = indexToCoord(cur, M, N);
    const mask = passages[cur];
    const nextDist = dist[cur] + 1;

    for (const d of DIRECTIONS) {
      if ((mask & d.bit) === 0) continue;
      const nx = c.x + d.dx;
      const ny = c.y + d.dy;
      const nz = c.z + d.dz;
      if (!inBounds(nx, ny, nz, M, N, K)) continue;
      const nIdx = cellIndex(nx, ny, nz, M, N);
      if (dist[nIdx] === -1) {
        dist[nIdx] = nextDist;
        queue[qTail++] = nIdx;
      }
    }
  }

  const reachableCells = qTail;
  const connected = reachableCells === totalCells;
  if (!connected) {
    errors.push(`Не все клетки связны: достижимо ${reachableCells} из ${totalCells}.`);
  }

  const basePathLength = dist[endIdx];
  if (basePathLength === -1) {
    errors.push('Нет базового пути от входа до выхода.');
  }

  // 4. Exact polynomial event-driven monotone reachability check (zero string allocations, supports ANY number of keys!)
  const MN = M * N;
  const lockMap = new Map<string, number>();
  const lockedBitAtCell = new Uint8Array(totalCells);
  const lockedLockAtCell = new Int32Array(totalCells).fill(-1);
  // Note: fallback Map handles theoretical cells with >1 locked door incident
  const multiLockEdges = new Map<number, Array<{ bit: number; lockId: number }>>();
  let maxLockId = -1;
  for (const door of doors) {
    if (door.kind === 'locked' && door.lockId !== null) {
      lockMap.set(door.edgeKey, door.lockId);
      if (door.lockId > maxLockId) maxLockId = door.lockId;
      const i1 = cellIndex(door.x, door.y, door.z, M, N);
      const i2 = door.axis === 'x' ? i1 + 1 : i1 + M;
      const b1 = door.axis === 'x' ? 1 : 4;
      const b2 = door.axis === 'x' ? 2 : 8;
      if (lockedLockAtCell[i1] === -1) {
        lockedBitAtCell[i1] = b1;
        lockedLockAtCell[i1] = door.lockId;
      } else {
        const list = multiLockEdges.get(i1) ?? [{ bit: lockedBitAtCell[i1], lockId: lockedLockAtCell[i1] }];
        list.push({ bit: b1, lockId: door.lockId });
        multiLockEdges.set(i1, list);
        lockedBitAtCell[i1] |= b1;
        lockedLockAtCell[i1] = -2;
      }
      if (lockedLockAtCell[i2] === -1) {
        lockedBitAtCell[i2] = b2;
        lockedLockAtCell[i2] = door.lockId;
      } else {
        const list = multiLockEdges.get(i2) ?? [{ bit: lockedBitAtCell[i2], lockId: lockedLockAtCell[i2] }];
        list.push({ bit: b2, lockId: door.lockId });
        multiLockEdges.set(i2, list);
        lockedBitAtCell[i2] |= b2;
        lockedLockAtCell[i2] = -2;
      }
    }
  }

  const getRequiredLock = (u: number, bit: number): number => {
    if ((lockedBitAtCell[u] & bit) === 0) return -1;
    const lid = lockedLockAtCell[u];
    if (lid >= 0) return lid;
    const list = multiLockEdges.get(u);
    if (list) {
      for (let i = 0; i < list.length; i++) {
        if (list[i].bit === bit) return list[i].lockId;
      }
    }
    return -1;
  };

  const keysByCellIdx = new Map<number, number[]>();
  const allLockIds = new Set<number>();
  for (const key of keys) {
    const kIdx = cellIndex(key.x, key.y, key.z, M, N);
    const list = keysByCellIdx.get(kIdx);
    if (list) list.push(key.lockId);
    else keysByCellIdx.set(kIdx, [key.lockId]);
    allLockIds.add(key.lockId);
    if (key.lockId > maxLockId) maxLockId = key.lockId;
  }

  // Single-pass event-driven monotone BFS: O(V + E) regardless of number of keys!
  const reachVis = new Uint8Array(totalCells);
  const heldBit = new Uint8Array(Math.max(1, maxLockId + 1));
  const waitLists: number[][] = Array.from({ length: Math.max(1, maxLockId + 1) }, () => []);
  const verifiedKeyring = new Set<number>();
  {
    let qh = 0;
    let qt = 0;
    reachVis[startIdx] = 1;
    queue[qt++] = startIdx;

    while (qh < qt) {
      const u = queue[qh++];
      const ks = keysByCellIdx.get(u);
      if (ks) {
        for (let i = 0; i < ks.length; i++) {
          const lid = ks[i];
          if (heldBit[lid] === 0) {
            heldBit[lid] = 1;
            verifiedKeyring.add(lid);
            const ws = waitLists[lid];
            for (let j = 0; j < ws.length; j++) {
              const w = ws[j];
              if (reachVis[w] === 0) {
                reachVis[w] = 1;
                queue[qt++] = w;
              }
            }
            ws.length = 0;
          }
        }
      }

      const z = Math.floor(u / MN);
      const rem = u - z * MN;
      const y = Math.floor(rem / M);
      const x = rem - y * M;
      const pMask = passages[u];

      const tryStep = (v: number, bit: number) => {
        if (reachVis[v] === 1) return;
        const req = getRequiredLock(u, bit);
        if (req >= 0 && heldBit[req] === 0) {
          waitLists[req].push(v);
          return;
        }
        reachVis[v] = 1;
        queue[qt++] = v;
      };

      if ((pMask & 1) !== 0 && x + 1 < M) tryStep(u + 1, 1);
      if ((pMask & 2) !== 0 && x > 0) tryStep(u - 1, 2);
      if ((pMask & 4) !== 0 && y + 1 < N) tryStep(u + M, 4);
      if ((pMask & 8) !== 0 && y > 0) tryStep(u - M, 8);
      if ((pMask & 16) !== 0 && z + 1 < K) tryStep(u + MN, 16);
      if ((pMask & 32) !== 0 && z > 0) tryStep(u - MN, 32);
    }
  }

  const allKeysCollectible = verifiedKeyring.size === allLockIds.size;
  const exitReachableWithKeys = reachVis[endIdx] === 1;

  if (!allKeysCollectible) {
    errors.push(`Не все ключи достижимы без блокировки: доступно ${verifiedKeyring.size} из ${allLockIds.size}.`);
  }
  if (!exitReachableWithKeys) {
    errors.push('Выход недостижим с учётом запертых дверей и расположения ключей.');
  }

  // Reconstruct valid solution path with early-stop BFS (fast even for 65,536 cells & 400 keys!)
  const solutionPath: CellCoord[] = [];
  let shortestPathLength = -1;

  if (exitReachableWithKeys) {
    const parentBuf = new Int32Array(totalCells);
    const visStamp = new Int32Array(totalCells);
    const heldNow = new Uint8Array(Math.max(1, maxLockId + 1));
    let stamp = 0;

    const pickKeysAt = (idx: number) => {
      const ks = keysByCellIdx.get(idx);
      if (ks) {
        for (let i = 0; i < ks.length; i++) heldNow[ks[i]] = 1;
      }
    };

    const appendPath = (fromIdx: number, toIdx: number) => {
      const seg: number[] = [];
      let cur = toIdx;
      while (cur !== -1) {
        seg.push(cur);
        if (cur === fromIdx) break;
        cur = parentBuf[cur];
      }
      seg.reverse();
      for (let i = solutionPath.length > 0 ? 1 : 0; i < seg.length; i++) {
        const cell = seg[i];
        pickKeysAt(cell);
        solutionPath.push(indexToCoord(cell, M, N));
      }
    };

    let curCell = startIdx;
    pickKeysAt(curCell);
    solutionPath.push(indexToCoord(curCell, M, N));

    // When keys are very numerous on huge grids, cap full cell-by-cell replay overhead gracefully
    const maxWaves = keys.length + 2;
    for (let wave = 0; wave < maxWaves; wave++) {
      stamp++;
      let qh = 0;
      let qt = 0;
      visStamp[curCell] = stamp;
      parentBuf[curCell] = -1;
      queue[qt++] = curCell;
      let targetCell = -1;

      while (qh < qt) {
        const u = queue[qh++];
        if (u === endIdx) {
          targetCell = endIdx;
          break;
        }
        // Early stop at nearest reachable uncollected key!
        if (targetCell === -1 && wave < maxWaves - 1) {
          const ks = keysByCellIdx.get(u);
          if (ks) {
            for (let i = 0; i < ks.length; i++) {
              if (heldNow[ks[i]] === 0) {
                targetCell = u;
                break;
              }
            }
            if (targetCell !== -1) break;
          }
        }

        const z = Math.floor(u / MN);
        const rem = u - z * MN;
        const y = Math.floor(rem / M);
        const x = rem - y * M;
        const pMask = passages[u];

        const pushIfOpen = (v: number, bit: number) => {
          if (visStamp[v] === stamp) return;
          const req = getRequiredLock(u, bit);
          if (req >= 0 && heldNow[req] === 0) return;
          visStamp[v] = stamp;
          parentBuf[v] = u;
          queue[qt++] = v;
        };

        if ((pMask & 1) !== 0 && x + 1 < M) pushIfOpen(u + 1, 1);
        if ((pMask & 2) !== 0 && x > 0) pushIfOpen(u - 1, 2);
        if ((pMask & 4) !== 0 && y + 1 < N) pushIfOpen(u + M, 4);
        if ((pMask & 8) !== 0 && y > 0) pushIfOpen(u - M, 8);
        if ((pMask & 16) !== 0 && z + 1 < K) pushIfOpen(u + MN, 16);
        if ((pMask & 32) !== 0 && z > 0) pushIfOpen(u - MN, 32);
      }

      if (targetCell === -1) break;
      appendPath(curCell, targetCell);
      curCell = targetCell;
      if (targetCell === endIdx) break;
    }

    shortestPathLength = Math.max(0, solutionPath.length - 1);
  }

  // 5. Verify that NO door (ordinary or locked) can be bypassed through neighboring cells or other levels
  let doorsNonBypassable = true;
  if (doors.length > 0) {
    const bridges = findBridgeEdges(config, passages);
    for (const door of doors) {
      if (!bridges.has(door.edgeKey)) {
        doorsNonBypassable = false;
        if (errors.length < 5) {
          errors.push(`Дверь ${door.id} можно обойти по соседним клеткам.`);
        }
      }
    }
  }

  // 6. Verify that EVERY single key is strictly required to reach the exit!
  // Because all locked doors are bridge edges, contracting components between locked doors yields a tree of size <= |lockedDoors| + 1.
  let allKeysRequiredForExit = true;
  if (allLockIds.size > 0) {
    if (!connected || !exitReachableWithKeys || !doorsNonBypassable) {
      allKeysRequiredForExit = false;
    } else {
      const compOf = new Int32Array(totalCells).fill(-1);
      let numComps = 0;
      const cq = new Int32Array(totalCells);
      for (let s = 0; s < totalCells; s++) {
        if (compOf[s] !== -1) continue;
        compOf[s] = numComps;
        let ch = 0;
        let ct = 0;
        cq[ct++] = s;
        while (ch < ct) {
          const u = cq[ch++];
          const c = indexToCoord(u, M, N);
          const pMask = passages[u];
          for (const d of DIRECTIONS) {
            if ((pMask & d.bit) === 0) continue;
            const nx = c.x + d.dx;
            const ny = c.y + d.dy;
            const nz = c.z + d.dz;
            if (!inBounds(nx, ny, nz, M, N, K)) continue;
            const ek = edgeKeyForCells(c.x, c.y, c.z, nx, ny, nz);
            if (ek !== null && lockMap.has(ek)) continue;
            const v = cellIndex(nx, ny, nz, M, N);
            if (compOf[v] === -1) {
              compOf[v] = numComps;
              cq[ct++] = v;
            }
          }
        }
        numComps++;
      }

      const adj: Array<Array<{ to: number; lockId: number }>> = Array.from(
        { length: numComps },
        () => [],
      );
      for (const door of doors) {
        if (door.kind !== 'locked' || door.lockId === null) continue;
        const i1 = cellIndex(door.x, door.y, door.z, M, N);
        const i2 = door.axis === 'x' ? i1 + 1 : i1 + M;
        const c1 = compOf[i1];
        const c2 = compOf[i2];
        adj[c1].push({ to: c2, lockId: door.lockId });
        adj[c2].push({ to: c1, lockId: door.lockId });
      }

      const keysInComp: number[][] = Array.from({ length: numComps }, () => []);
      for (const k of keys) {
        keysInComp[compOf[cellIndex(k.x, k.y, k.z, M, N)]].push(k.lockId);
      }

      const startComp = compOf[startIdx];
      const exitComp = compOf[endIdx];
      const visComp = new Int32Array(numComps);
      const tq = new Int32Array(numComps);
      const lockIdsArr = Array.from(allLockIds);
      const maxLockId = lockIdsArr.reduce((acc, x) => (x > acc ? x : acc), 0);
      const heldArr = new Uint8Array(maxLockId + 1);
      const waitComp = new Int32Array(maxLockId + 1).fill(-1);
      let tStamp = 0;

      for (const bannedLock of lockIdsArr) {
        tStamp++;
        heldArr.fill(0);
        waitComp.fill(-1);
        visComp[startComp] = tStamp;
        let th = 0;
        let tt = 0;
        tq[tt++] = startComp;
        let reachedExit = false;

        while (th < tt) {
          const cu = tq[th++];
          if (cu === exitComp) {
            reachedExit = true;
            break;
          }
          const ks = keysInComp[cu];
          for (let i = 0; i < ks.length; i++) {
            const kid = ks[i];
            if (kid === bannedLock) continue;
            if (heldArr[kid] === 0) {
              heldArr[kid] = 1;
              const wc = waitComp[kid];
              if (wc !== -1 && visComp[wc] !== tStamp) {
                visComp[wc] = tStamp;
                tq[tt++] = wc;
              }
              waitComp[kid] = -1;
            }
          }
          const es = adj[cu];
          for (let i = 0; i < es.length; i++) {
            const e = es[i];
            if (visComp[e.to] === tStamp) continue;
            if (e.lockId === bannedLock) continue;
            if (heldArr[e.lockId] === 1) {
              visComp[e.to] = tStamp;
              tq[tt++] = e.to;
            } else if (waitComp[e.lockId] === -1) {
              waitComp[e.lockId] = e.to;
            }
          }
        }

        if (reachedExit) {
          allKeysRequiredForExit = false;
          if (errors.length < 5) {
            errors.push(`Выход достижим без сбора ключа #${bannedLock + 1}.`);
          }
        }
      }
    }
  }

  const deadEndStats = analyzeDeadEnds(config, passages, roomMap, startIdx, endIdx);

  // Independently verify no two keys sit closer than config.minDeadEndLength along the maze graph
  if (config.minDeadEndLength > 0 && keys.length >= 2) {
    const keyCellSet = new Uint8Array(totalCells);
    for (let i = 0; i < keys.length; i++) {
      keyCellSet[cellIndex(keys[i].x, keys[i].y, keys[i].z, M, N)] = 1;
    }
    const maxForbiddenDist = config.minDeadEndLength - 1;
    const spVis = new Int32Array(totalCells);
    const spDist = new Int32Array(totalCells);
    const spQ = new Int32Array(totalCells);
    let spStamp = 0;
    let spacingViolations = 0;

    for (let i = 0; i < keys.length && spacingViolations === 0; i++) {
      const origin = cellIndex(keys[i].x, keys[i].y, keys[i].z, M, N);
      spStamp++;
      spVis[origin] = spStamp;
      spDist[origin] = 0;
      let qh = 0;
      let qt = 0;
      spQ[qt++] = origin;
      while (qh < qt) {
        const u = spQ[qh++];
        const nd = spDist[u] + 1;
        if (nd > maxForbiddenDist) continue;
        const z = Math.floor(u / MN);
        const rem = u - z * MN;
        const y = Math.floor(rem / M);
        const x = rem - y * M;
        const mk = passages[u];
        const push = (v: number) => {
          if (spVis[v] === spStamp) return;
          spVis[v] = spStamp;
          spDist[v] = nd;
          if (keyCellSet[v] !== 0) {
            spacingViolations++;
            if (errors.length < 5) {
              errors.push(
                `Ключи расположены слишком близко: дистанция ${nd} < ${config.minDeadEndLength}.`,
              );
            }
          }
          spQ[qt++] = v;
        };
        if ((mk & 1) !== 0 && x + 1 < M) push(u + 1);
        if ((mk & 2) !== 0 && x > 0) push(u - 1);
        if ((mk & 4) !== 0 && y + 1 < N) push(u + M);
        if ((mk & 8) !== 0 && y > 0) push(u - M);
        if ((mk & 16) !== 0 && z + 1 < K) push(u + MN);
        if ((mk & 32) !== 0 && z > 0) push(u - MN);
      }
    }
  }

  let ladderCount = 0;
  for (let z = 0; z < K - 1; z++) {
    for (let y = 0; y < N; y++) {
      for (let x = 0; x < M; x++) {
        const u = z * MN + y * M + x;
        const v = u + MN;
        if ((passages[u] & 16) !== 0 && !(roomMap[u] !== -1 && roomMap[u] === roomMap[v])) {
          ladderCount++;
        }
      }
    }
  }

  const valid =
    symmetric &&
    boundariesClosed &&
    connected &&
    roomsValid &&
    doorsNonBypassable &&
    allKeysCollectible &&
    allKeysRequiredForExit &&
    exitReachableWithKeys &&
    errors.length === 0;

  return {
    report: {
      valid,
      symmetric,
      boundariesClosed,
      connected,
      roomsValid,
      doorsNonBypassable,
      allKeysCollectible,
      allKeysRequiredForExit,
      exitReachableWithKeys,
      errors: errors.slice(0, 5),
      reachableCells,
      totalCells,
      shortestPathLength,
      basePathLength,
      deadEndCount: deadEndStats.deadEndCount,
      minDeadEndLengthFound: deadEndStats.minDeadEndLengthFound,
      shortDeadEndCount: deadEndStats.shortDeadEndCount,
      junctionCount: deadEndStats.junctionCount,
      ladderCount,
    },
    solutionPath,
  };
}
