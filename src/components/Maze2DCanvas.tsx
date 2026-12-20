import React, { useEffect, useRef, useState } from 'react';
import {
  DIR_NX,
  DIR_NY,
  DIR_NZ,
  DIR_PX,
  DIR_PY,
  DIR_PZ,
  DoorRuntimeState,
  MazeData,
  MazeTheme,
  PlayerState,
  cellIndex,
  edgeKeyForCells,
  getLockSpec,
} from '../maze/types';

interface Maze2DCanvasProps {
  maze: MazeData;
  theme: MazeTheme;
  layer: number;
  player: PlayerState;
  doorStates: Record<string, DoorRuntimeState>;
  collectedKeys: Set<number>;
  showSolution: boolean;
  onMoveCell: (nx: number, ny: number, nz: number, yaw?: number) => void;
  onToggleDoor: (doorId: string) => void;
  onNotify: (msg: string) => void;
}

const THEME_2D = {
  tunnel: {
    bg: '#0C1118',
    corridor: '#151E2A',
    room: '#1A2A3B',
    wall: '#6E8BA8',
    grid: 'rgba(130, 175, 215, 0.08)',
    path: '#38BDF8',
    player: '#F8FAFC',
  },
  brick: {
    bg: '#14100D',
    corridor: '#231C16',
    room: '#2E241C',
    wall: '#B87A56',
    grid: 'rgba(210, 165, 130, 0.08)',
    path: '#F59E0B',
    player: '#FFF8EB',
  },
  hedge: {
    bg: '#101B12',
    corridor: '#283626',
    room: '#344830',
    wall: '#5EA34B',
    grid: 'rgba(160, 220, 140, 0.1)',
    path: '#FDE047',
    player: '#FFFFFF',
  },
} as const;

export const Maze2DCanvas: React.FC<Maze2DCanvasProps> = ({
  maze,
  theme,
  layer,
  player,
  doorStates,
  collectedKeys,
  showSolution,
  onMoveCell,
  onToggleDoor,
  onNotify,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const layoutRef = useRef({ ox: 0, oy: 0, cellPx: 40 });
  const zoomOverrideRef = useRef<number | null>(null);
  const [zoomTick, setZoomTick] = useState(0);

  const { M, N } = maze.config;
  const palette = THEME_2D[theme];

  // Reset manual zoom when maze dimensions change
  useEffect(() => {
    zoomOverrideRef.current = null;
  }, [maze.seed, M, N]);

  // Draw the selected Z layer
  useEffect(() => {
    const canvas = canvasRef.current;
    const container = containerRef.current;
    if (!canvas || !container) return;

    const render = () => {
      const rect = container.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.max(1, Math.floor(rect.width * dpr));
      canvas.height = Math.max(1, Math.floor(rect.height * dpr));

      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const w = rect.width;
      const h = rect.height;

      // Background
      ctx.fillStyle = palette.bg;
      ctx.fillRect(0, 0, w, h);

      // Compute cell size with generous padding (account for top bar & bottom dock safe zone)
      const padX = 28;
      const padTop = 70;
      const padBottom = 158;
      const availW = Math.max(120, w - padX * 2);
      const availH = Math.max(120, h - padTop - padBottom);
      const fitCellPx = Math.min(availW / M, availH / N);
      const defaultCellPx = fitCellPx < 9 ? 16 : Math.floor(fitCellPx);
      const cellPx = Math.max(2, Math.min(96, zoomOverrideRef.current ?? defaultCellPx));
      const mapW = cellPx * M;
      const mapH = cellPx * N;

      // Center full map if it fits; otherwise follow player smoothly inside viewport
      const ox = mapW <= availW
        ? Math.floor((w - mapW) / 2)
        : Math.floor(w / 2 - (player.worldX / 3.2) * cellPx);
      const oy = mapH <= availH
        ? Math.floor(padTop + (availH - mapH) / 2)
        : Math.floor(padTop + availH / 2 - (player.worldZ / 3.2) * cellPx);

      layoutRef.current = { ox, oy, cellPx };

      // Visible cell range culling for silky-fast 256×256 rendering
      const vx0 = Math.max(0, Math.floor((-ox) / cellPx) - 1);
      const vx1 = Math.min(M - 1, Math.ceil((w - ox) / cellPx) + 1);
      const vy0 = Math.max(0, Math.floor((-oy) / cellPx) - 1);
      const vy1 = Math.min(N - 1, Math.ceil((h - oy) / cellPx) + 1);

      // Map floor backdrop
      ctx.fillStyle = palette.corridor;
      ctx.fillRect(ox, oy, mapW, mapH);

      // Rooms on this layer
      for (const r of maze.rooms) {
        if (layer >= r.z0 && layer < r.z0 + r.sz) {
          if (r.x0 + r.sx - 1 < vx0 || r.x0 > vx1 || r.y0 + r.sy - 1 < vy0 || r.y0 > vy1) continue;
          ctx.fillStyle = palette.room;
          ctx.fillRect(ox + r.x0 * cellPx, oy + r.y0 * cellPx, r.sx * cellPx, r.sy * cellPx);
          if (cellPx >= 26) {
            ctx.save();
            ctx.strokeStyle = 'rgba(255,255,255,0.12)';
            ctx.setLineDash([4, 4]);
            ctx.lineWidth = 1;
            ctx.strokeRect(
              ox + r.x0 * cellPx + 2,
              oy + r.y0 * cellPx + 2,
              r.sx * cellPx - 4,
              r.sy * cellPx - 4,
            );
            ctx.restore();
          }
        }
      }

      // Subtle inner cell grid (only when legible)
      if (cellPx >= 8) {
        ctx.strokeStyle = palette.grid;
        ctx.lineWidth = 1;
        ctx.beginPath();
        for (let x = Math.max(1, vx0); x <= vx1; x++) {
          ctx.moveTo(ox + x * cellPx, Math.max(oy, 0));
          ctx.lineTo(ox + x * cellPx, Math.min(oy + mapH, h));
        }
        for (let y = Math.max(1, vy0); y <= vy1; y++) {
          ctx.moveTo(Math.max(ox, 0), oy + y * cellPx);
          ctx.lineTo(Math.min(ox + mapW, w), oy + y * cellPx);
        }
        ctx.stroke();
      }

      // Entrance & exit highlights on this layer
      const drawPortalTile = (cx: number, cy: number, color: string, label: string) => {
        const px = ox + cx * cellPx;
        const py = oy + cy * cellPx;
        ctx.fillStyle = color;
        ctx.fillRect(px + 2, py + 2, cellPx - 4, cellPx - 4);
        if (cellPx >= 24) {
          ctx.fillStyle = '#FFFFFF';
          ctx.font = `600 ${Math.max(9, Math.floor(cellPx * 0.25))}px ui-sans-serif, system-ui, sans-serif`;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'top';
          ctx.fillText(label, px + cellPx / 2, py + 4);
        }
      };

      if (maze.entrance.z === layer) {
        drawPortalTile(maze.entrance.x, maze.entrance.y, 'rgba(56, 189, 248, 0.24)', 'ВХ');
      }
      if (maze.exit.z === layer) {
        drawPortalTile(maze.exit.x, maze.exit.y, 'rgba(229, 169, 60, 0.30)', 'ВЫХ');
      }

      // Vertical transition symbols (↑ up, ↓ down, ↕ both) — culled to viewport
      if (cellPx >= 6) {
        for (let y = vy0; y <= vy1; y++) {
          for (let x = vx0; x <= vx1; x++) {
            const idx = cellIndex(x, y, layer, M, N);
            const mask = maze.passages[idx];
            const up = (mask & DIR_PZ) !== 0;
            const down = (mask & DIR_NZ) !== 0;
            if (!up && !down) continue;

          const cx = ox + (x + 0.5) * cellPx;
          const cy = oy + (y + 0.5) * cellPx;
          const r = Math.max(6, cellPx * 0.24);

          // Tiny ladder icon in bottom-right of cell so it doesn't collide with player/key
          const lx = ox + (x + 0.78) * cellPx;
          const ly = oy + (y + 0.78) * cellPx;

          // Subtle stair hatch box in center if large enough
          if (cellPx >= 28) {
            ctx.strokeStyle = 'rgba(255,255,255,0.22)';
            ctx.lineWidth = 1.25;
            ctx.strokeRect(cx - r, cy - r, r * 2, r * 2);
            // Tiny ladder rungs inside box
            for (let k = -0.6; k <= 0.61; k += 0.6) {
              ctx.beginPath();
              ctx.moveTo(cx - r * 0.55, cy + r * k);
              ctx.lineTo(cx + r * 0.55, cy + r * k);
              ctx.stroke();
            }
          }

          ctx.fillStyle = up && down ? '#A78BFA' : up ? '#38BDF8' : '#FB923C';
          ctx.font = `700 ${Math.max(10, Math.floor(cellPx * 0.28))}px ui-sans-serif, system-ui, sans-serif`;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          const symbol = up && down ? '↕' : up ? '↑' : '↓';
          ctx.fillText(symbol, cellPx >= 28 ? lx : cx, cellPx >= 28 ? ly : cy);
          }
        }
      }

      // Solution path on this layer
      if (showSolution && maze.solutionPath.length > 1) {
        ctx.save();
        ctx.strokeStyle = palette.path;
        ctx.lineWidth = Math.max(2, Math.min(5, cellPx * 0.1));
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.globalAlpha = 0.85;

        let drawing = false;
        ctx.beginPath();
        for (let i = 0; i < maze.solutionPath.length; i++) {
          const p = maze.solutionPath[i];
          const px = ox + (p.x + 0.5) * cellPx;
          const py = oy + (p.y + 0.5) * cellPx;
          if (p.z === layer) {
            if (!drawing) {
              ctx.moveTo(px, py);
              drawing = true;
            } else {
              ctx.lineTo(px, py);
            }
          } else {
            if (drawing) {
              ctx.stroke();
              ctx.beginPath();
              drawing = false;
            }
          }
        }
        if (drawing) ctx.stroke();

        // Small markers where solution transitions between layers
        for (let i = 0; i < maze.solutionPath.length; i++) {
          const cur = maze.solutionPath[i];
          if (cur.z !== layer) continue;
          const prev = i > 0 ? maze.solutionPath[i - 1] : null;
          const next = i + 1 < maze.solutionPath.length ? maze.solutionPath[i + 1] : null;
          if ((prev && prev.z !== layer) || (next && next.z !== layer)) {
            ctx.fillStyle = palette.path;
            ctx.beginPath();
            ctx.arc(
              ox + (cur.x + 0.5) * cellPx,
              oy + (cur.y + 0.5) * cellPx,
              Math.max(3.5, cellPx * 0.11),
              0,
              Math.PI * 2,
            );
            ctx.fill();
          }
        }
        ctx.restore();
      }

      // Keys on this layer (if not yet collected)
      const totalKeysCount = maze.keys.length;
      for (const key of maze.keys) {
        if (key.z !== layer || collectedKeys.has(key.lockId)) continue;
        const spec = getLockSpec(key.lockId, totalKeysCount);
        const kx = ox + (key.x + 0.28) * cellPx;
        const ky = oy + (key.y + 0.72) * cellPx;
        const isMultiChar = spec.code.length > 1;
        const rad = Math.max(isMultiChar ? 7 : 5.5, cellPx * (isMultiChar ? 0.2 : 0.16));

        ctx.fillStyle = spec.hex;
        ctx.strokeStyle = '#0E1116';
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(kx, ky - rad);
        ctx.lineTo(kx + rad, ky);
        ctx.lineTo(kx, ky + rad);
        ctx.lineTo(kx - rad, ky);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();

        if (cellPx >= 26) {
          ctx.fillStyle = '#0E1116';
          const fontScale = spec.code.length >= 3 ? 0.14 : isMultiChar ? 0.17 : 0.21;
          ctx.font = `800 ${Math.max(7, Math.floor(cellPx * fontScale))}px ui-monospace, monospace`;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(spec.code, kx, ky + 0.5);
        }
      }

      // Walls (culled to visible viewport for crisp 256×256 rendering)
      const wallThick = cellPx <= 4 ? 1 : Math.max(1.5, Math.min(4.5, cellPx * 0.085));
      ctx.strokeStyle = palette.wall;
      ctx.lineWidth = wallThick;
      ctx.lineCap = 'square';

      ctx.beginPath();
      for (let y = vy0; y <= vy1; y++) {
        for (let x = vx0; x <= vx1; x++) {
          const idx = cellIndex(x, y, layer, M, N);
          const mask = maze.passages[idx];
          const x0 = ox + x * cellPx;
          const y0 = oy + y * cellPx;
          const x1 = x0 + cellPx;
          const y1 = y0 + cellPx;

          if ((mask & DIR_NY) === 0) {
            ctx.moveTo(x0, y0);
            ctx.lineTo(x1, y0);
          }
          if ((mask & DIR_NX) === 0) {
            ctx.moveTo(x0, y0);
            ctx.lineTo(x0, y1);
          }
          if (y === N - 1 && (mask & DIR_PY) === 0) {
            ctx.moveTo(x0, y1);
            ctx.lineTo(x1, y1);
          }
          if (x === M - 1 && (mask & DIR_PX) === 0) {
            ctx.moveTo(x1, y0);
            ctx.lineTo(x1, y1);
          }
        }
      }
      ctx.stroke();

      // Doors on this layer
      for (const door of maze.doors) {
        if (door.z !== layer) continue;
        const st = doorStates[door.id] ?? { isOpen: false, isLocked: door.initialLocked };
        const spec = door.lockId !== null ? getLockSpec(door.lockId, totalKeysCount) : null;
        const doorColor = st.isLocked && spec ? spec.hex : st.isOpen ? 'rgba(255,255,255,0.28)' : '#CBD5E1';

        const mx = door.axis === 'x' ? ox + (door.x + 1) * cellPx : ox + (door.x + 0.5) * cellPx;
        const my = door.axis === 'x' ? oy + (door.y + 0.5) * cellPx : oy + (door.y + 1) * cellPx;
        const halfLen = cellPx * 0.34;
        const thick = Math.max(4, cellPx * 0.14);

        ctx.save();
        ctx.translate(mx, my);
        if (door.axis === 'y') ctx.rotate(Math.PI / 2);

        if (st.isOpen) {
          // Open doorway jambs
          ctx.fillStyle = spec ? spec.hex : '#94A3B8';
          ctx.fillRect(-thick * 0.5, -halfLen, thick, halfLen * 0.38);
          ctx.fillRect(-thick * 0.5, halfLen * 0.62, thick, halfLen * 0.38);
        } else {
          ctx.fillStyle = doorColor;
          ctx.fillRect(-thick * 0.5, -halfLen, thick, halfLen * 2);
          ctx.strokeStyle = '#0E1116';
          ctx.lineWidth = 1.25;
          ctx.strokeRect(-thick * 0.5, -halfLen, thick, halfLen * 2);
          if (st.isLocked && spec && cellPx >= 24) {
            const isMultiChar = spec.code.length > 1;
            const badgeR = Math.max(isMultiChar ? 6.5 : 5, cellPx * (isMultiChar ? 0.17 : 0.14));
            ctx.fillStyle = '#0E1116';
            ctx.beginPath();
            ctx.arc(0, 0, badgeR, 0, Math.PI * 2);
            ctx.fill();
            ctx.fillStyle = spec.hex;
            const fontScale = spec.code.length >= 3 ? 0.13 : isMultiChar ? 0.155 : 0.19;
            ctx.font = `700 ${Math.max(7, Math.floor(cellPx * fontScale))}px ui-monospace, monospace`;
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText(spec.code, 0, 0.5);
          }
        }
        ctx.restore();
      }

      // Player marker (continuous position mapped to 2D)
      const pwx = ox + (player.worldX / 3.2) * cellPx;
      const pwy = oy + (player.worldZ / 3.2) * cellPx;
      const pRadius = Math.max(5, cellPx * 0.17);

      if (player.cellZ === layer) {
        // Direction cone (yaw 0 => North = -Y screen)
        const dirX = -Math.sin(player.yaw);
        const dirY = -Math.cos(player.yaw);
        const angle = Math.atan2(dirY, dirX);

        ctx.save();
        ctx.fillStyle = 'rgba(229, 169, 60, 0.22)';
        ctx.beginPath();
        ctx.moveTo(pwx, pwy);
        ctx.arc(pwx, pwy, cellPx * 0.65, angle - 0.48, angle + 0.48);
        ctx.closePath();
        ctx.fill();
        ctx.restore();

        // Player arrow disc
        ctx.save();
        ctx.translate(pwx, pwy);
        ctx.rotate(angle);
        ctx.fillStyle = '#E5A93C';
        ctx.strokeStyle = '#0E1116';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(pRadius * 1.25, 0);
        ctx.lineTo(-pRadius * 0.85, -pRadius * 0.78);
        ctx.lineTo(-pRadius * 0.42, 0);
        ctx.lineTo(-pRadius * 0.85, pRadius * 0.78);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
        ctx.restore();
      } else {
        // Ghost ring when viewing a different layer than player
        ctx.save();
        ctx.strokeStyle = 'rgba(229, 169, 60, 0.55)';
        ctx.setLineDash([3, 3]);
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(pwx, pwy, pRadius, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      }

      // Layer title watermark inside top margin of canvas frame
      ctx.fillStyle = 'rgba(255,255,255,0.45)';
      ctx.font = '500 12px ui-monospace, monospace';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'bottom';
      ctx.fillText(`Слой Z = ${layer + 1} / ${maze.config.K}  ·  X: ${M}  Y: ${N}`, ox, oy - 8);
    };

    render();
    const ro = new ResizeObserver(render);
    ro.observe(container);
    return () => ro.disconnect();
  }, [maze, theme, layer, player, doorStates, collectedKeys, showSolution, M, N, palette, zoomTick]);

  // Step-by-step keyboard navigation in 2D mode
  useEffect(() => {
    const tryStep = (dx: number, dy: number, dz: number, newYaw?: number) => {
      const cx = player.cellX;
      const cy = player.cellY;
      const cz = player.cellZ;
      const nx = cx + dx;
      const ny = cy + dy;
      const nz = cz + dz;
      const idx = cellIndex(cx, cy, cz, maze.config.M, maze.config.N);
      const mask = maze.passages[idx];

      if (dx === 1 && !(mask & DIR_PX)) return;
      if (dx === -1 && !(mask & DIR_NX)) return;
      if (dy === 1 && !(mask & DIR_PY)) return;
      if (dy === -1 && !(mask & DIR_NY)) return;
      if (dz === 1 && !(mask & DIR_PZ)) {
        onNotify('Нет прохода на верхний уровень из этой клетки.');
        return;
      }
      if (dz === -1 && !(mask & DIR_NZ)) {
        onNotify('Нет прохода на нижний уровень из этой клетки.');
        return;
      }

      const ek = edgeKeyForCells(cx, cy, cz, nx, ny, nz);
      if (ek && maze.doorByEdge[ek]) {
        const doorId = maze.doorByEdge[ek];
        const st = doorStates[doorId];
        if (st && !st.isOpen) {
          // Allow seamless interaction: if unlocked or player holds matching key, open it; otherwise inform!
          onToggleDoor(doorId);
          return;
        }
      }

      onMoveCell(nx, ny, nz, newYaw);
    };

    const handleKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;

      switch (e.code) {
        case 'ArrowRight':
        case 'KeyD':
          e.preventDefault();
          tryStep(1, 0, 0, -Math.PI / 2);
          break;
        case 'ArrowLeft':
        case 'KeyA':
          e.preventDefault();
          tryStep(-1, 0, 0, Math.PI / 2);
          break;
        case 'ArrowDown':
        case 'KeyS':
          e.preventDefault();
          tryStep(0, 1, 0, Math.PI);
          break;
        case 'ArrowUp':
        case 'KeyW':
          e.preventDefault();
          tryStep(0, -1, 0, 0);
          break;
        case 'KeyE':
        case 'PageUp':
          e.preventDefault();
          tryStep(0, 0, 1);
          break;
        case 'KeyQ':
        case 'PageDown':
          e.preventDefault();
          tryStep(0, 0, -1);
          break;
        case 'Space':
          e.preventDefault();
          {
            const idx = cellIndex(player.cellX, player.cellY, player.cellZ, maze.config.M, maze.config.N);
            const mask = maze.passages[idx];
            const adj = [
              { dx: 1, dy: 0, bit: DIR_PX },
              { dx: -1, dy: 0, bit: DIR_NX },
              { dx: 0, dy: 1, bit: DIR_PY },
              { dx: 0, dy: -1, bit: DIR_NY },
            ];
            let foundDoor: string | null = null;
            for (const a of adj) {
              if (!(mask & a.bit)) continue;
              const ek = edgeKeyForCells(player.cellX, player.cellY, player.cellZ, player.cellX + a.dx, player.cellY + a.dy, player.cellZ);
              if (ek && maze.doorByEdge[ek]) {
                foundDoor = maze.doorByEdge[ek];
                break;
              }
            }
            if (foundDoor) onToggleDoor(foundDoor);
            else onNotify('Рядом нет двери.');
          }
          break;
      }
    };

    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [maze, player, doorStates, onMoveCell, onToggleDoor, onNotify]);

  // Click an adjacent cell to step or toggle door
  const handleClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;
    const { ox, oy, cellPx } = layoutRef.current;

    const tx = Math.floor((mx - ox) / cellPx);
    const ty = Math.floor((my - oy) / cellPx);
    if (tx < 0 || tx >= M || ty < 0 || ty >= N) return;

    if (layer !== player.cellZ) {
      onNotify(`Игрок находится на слое Z = ${player.cellZ + 1}. Вернитесь на него для движения.`);
      return;
    }

    const dx = tx - player.cellX;
    const dy = ty - player.cellY;
    if (Math.abs(dx) + Math.abs(dy) !== 1) return;

    const idx = cellIndex(player.cellX, player.cellY, layer, M, N);
    const mask = maze.passages[idx];
    if (dx === 1 && !(mask & DIR_PX)) return;
    if (dx === -1 && !(mask & DIR_NX)) return;
    if (dy === 1 && !(mask & DIR_PY)) return;
    if (dy === -1 && !(mask & DIR_NY)) return;

    const ek = edgeKeyForCells(player.cellX, player.cellY, layer, tx, ty, layer);
    if (ek && maze.doorByEdge[ek]) {
      const doorId = maze.doorByEdge[ek];
      const st = doorStates[doorId];
      if (st && !st.isOpen) {
        onToggleDoor(doorId);
        return;
      }
    }

    const yaw = dx === 1 ? -Math.PI / 2 : dx === -1 ? Math.PI / 2 : dy === 1 ? Math.PI : 0;
    onMoveCell(tx, ty, layer, yaw);
  };

  const handleWheel = (e: React.WheelEvent<HTMLCanvasElement>) => {
    const cur = layoutRef.current.cellPx;
    const factor = e.deltaY < 0 ? 1.18 : 0.85;
    const next = Math.max(2, Math.min(96, Math.round(cur * factor)));
    if (next === cur && e.deltaY < 0) zoomOverrideRef.current = Math.min(96, cur + 1);
    else if (next === cur && e.deltaY > 0) zoomOverrideRef.current = Math.max(2, cur - 1);
    else zoomOverrideRef.current = next;
    setZoomTick((t) => t + 1);
  };

  return (
    <div ref={containerRef} className="relative w-full h-full select-none">
      <canvas
        ref={canvasRef}
        onClick={handleClick}
        onWheel={handleWheel}
        className="w-full h-full block cursor-pointer"
        aria-label="2D карта выбранного слоя лабиринта"
      />
      {/* Quiet compact legend in top-right */}
      <div className="pointer-events-none fixed top-16 right-4 z-10 flex flex-col gap-1 text-[11px] text-slate-300 bg-[#12161D]/90 border border-white/10 rounded-lg px-3 py-2">
        <div className="flex items-center gap-3">
          <span className="flex items-center gap-1.5"><span className="inline-block w-2.5 h-2.5 bg-sky-400/50 border border-sky-400/70" />Вход</span>
          <span className="flex items-center gap-1.5"><span className="inline-block w-2.5 h-2.5 bg-amber-400/50 border border-amber-400/80" />Выход</span>
        </div>
        <div className="flex items-center gap-3 text-slate-400">
          <span><strong className="text-sky-400">↑</strong> вверх</span>
          <span><strong className="text-orange-400">↓</strong> вниз</span>
          <span><strong className="text-violet-400">↕</strong> оба</span>
        </div>
        <div className="flex items-center gap-3 text-slate-400">
          <span>◆ ключ</span>
          <span>▮ дверь</span>
        </div>
      </div>
    </div>
  );
};
