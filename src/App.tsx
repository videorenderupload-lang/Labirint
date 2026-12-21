import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Eye,
  EyeOff,
  KeyRound,
  RefreshCw,
  RotateCcw,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { Maze2DCanvas } from './components/Maze2DCanvas';
import { InteractionPrompt, Maze3DViewport } from './components/Maze3DViewport';
import { mazeAudio } from './maze/audio';
import { generateMaze, getInitialYaw } from './maze/generator';
import {
  DoorRuntimeState,
  MAZE_ID_LENGTH,
  MazeConfig,
  MazeData,
  MazeTheme,
  PlayerState,
  computeDeadEndLimits,
  computeDefaultLaddersPerFloor,
  coordToWorldCenter,
  decodeMazeId,
  getLockSpec,
  normalizeMazeIdInput,
  validateMazeConfig,
} from './maze/types';

type ViewMode = '3d' | '2d';

const DEFAULT_CONFIG: MazeConfig = {
  M: 8,
  N: 8,
  K: 1,
  M0: 1,
  N0: 1,
  K0: 1,
  keyPercent: 30,
  minDeadEndLength: 8,
  laddersPerFloor: computeDefaultLaddersPerFloor(8, 8),
};

function makeInitialPlayer(maze: MazeData): PlayerState {
  const c = coordToWorldCenter(maze.entrance.x, maze.entrance.y, maze.entrance.z);
  return {
    worldX: c.wx,
    worldY: c.wy,
    worldZ: c.wz,
    yaw: getInitialYaw(maze),
    pitch: -0.02,
    cellX: maze.entrance.x,
    cellY: maze.entrance.y,
    cellZ: maze.entrance.z,
  };
}

function makeInitialDoorStates(maze: MazeData): Record<string, DoorRuntimeState> {
  const states: Record<string, DoorRuntimeState> = {};
  for (const d of maze.doors) {
    states[d.id] = { isOpen: false, isLocked: d.initialLocked };
  }
  return states;
}

export default function App() {
  // Initial maze generated & independently graph-verified on boot
  const [maze, setMaze] = useState<MazeData>(() => generateMaze(DEFAULT_CONFIG));
  const [viewMode, setViewMode] = useState<ViewMode>('3d');
  const [theme, setTheme] = useState<MazeTheme>('tunnel');
  const [showSolution, setShowSolution] = useState(false);
  const [dockOpen, setDockOpen] = useState(true);
  const [keysPanelOpen, setKeysPanelOpen] = useState(false);
  const [soundEnabled, setSoundEnabled] = useState(true);

  // Dimension form inputs (strings so users can edit freely before generating)
  const [inputM, setInputM] = useState(String(DEFAULT_CONFIG.M));
  const [inputN, setInputN] = useState(String(DEFAULT_CONFIG.N));
  const [inputK, setInputK] = useState(String(DEFAULT_CONFIG.K));
  const [inputM0, setInputM0] = useState(String(DEFAULT_CONFIG.M0));
  const [inputN0, setInputN0] = useState(String(DEFAULT_CONFIG.N0));
  const [inputK0, setInputK0] = useState(String(DEFAULT_CONFIG.K0));
  const [inputKeyPercent, setInputKeyPercent] = useState(String(DEFAULT_CONFIG.keyPercent));
  const [inputMinDeadEnd, setInputMinDeadEnd] = useState(String(DEFAULT_CONFIG.minDeadEndLength));
  const [autoMinDeadEnd, setAutoMinDeadEnd] = useState(true);
  const [inputLadders, setInputLadders] = useState(String(DEFAULT_CONFIG.laddersPerFloor));
  const [autoLadders, setAutoLadders] = useState(true);
  const [inputId, setInputId] = useState(() => maze.id);
  const [lockId, setLockId] = useState(false);
  const [copiedId, setCopiedId] = useState(false);
  const copiedTimerRef = useRef<number | null>(null);
  const [formError, setFormError] = useState<string | null>(null);

  const liveLimits = useMemo(() => {
    const parsePos = (s: string, fallback: number) => {
      const n = Number.parseInt(s.trim(), 10);
      return Number.isSafeInteger(n) && n >= 1 ? n : fallback;
    };
    const M = Math.min(256, parsePos(inputM, DEFAULT_CONFIG.M));
    const N = Math.min(256, parsePos(inputN, DEFAULT_CONFIG.N));
    const K = Math.min(64, parsePos(inputK, DEFAULT_CONFIG.K));
    const M0 = Math.min(M, parsePos(inputM0, DEFAULT_CONFIG.M0));
    const N0 = Math.min(N, parsePos(inputN0, DEFAULT_CONFIG.N0));
    const K0 = Math.min(K, parsePos(inputK0, DEFAULT_CONFIG.K0));
    return {
      deadEnd: computeDeadEndLimits({ M, N, K, M0, N0, K0 }),
      ladders: {
        show: K > 1,
        max: Math.max(1, Math.min(64, M * N)),
        defaultVal: computeDefaultLaddersPerFloor(M, N),
      },
    };
  }, [inputM, inputN, inputK, inputM0, inputN0, inputK0]);

  const liveDeadEndLimits = liveLimits.deadEnd;
  const liveLadderLimits = liveLimits.ladders;

  const prevDefaultDeadEndRef = useRef(liveDeadEndLimits.defaultDeadEndLength);
  useEffect(() => {
    if (prevDefaultDeadEndRef.current !== liveDeadEndLimits.defaultDeadEndLength) {
      prevDefaultDeadEndRef.current = liveDeadEndLimits.defaultDeadEndLength;
      if (autoMinDeadEnd) {
        setInputMinDeadEnd(String(liveDeadEndLimits.defaultDeadEndLength));
      }
    }
  }, [autoMinDeadEnd, liveDeadEndLimits.defaultDeadEndLength]);

  const prevDefaultLaddersRef = useRef(liveLadderLimits.defaultVal);
  useEffect(() => {
    if (prevDefaultLaddersRef.current !== liveLadderLimits.defaultVal) {
      prevDefaultLaddersRef.current = liveLadderLimits.defaultVal;
      if (autoLadders) {
        setInputLadders(String(liveLadderLimits.defaultVal));
      }
    }
  }, [autoLadders, liveLadderLimits.defaultVal]);

  // Synchronized player state across 2D & 3D
  const playerRef = useRef<PlayerState>(makeInitialPlayer(maze));
  const [playerHud, setPlayerHud] = useState<PlayerState>(() => ({ ...playerRef.current }));
  const [layer2D, setLayer2D] = useState<number>(maze.entrance.z);

  // Door & key runtime state
  const [doorStates, setDoorStates] = useState<Record<string, DoorRuntimeState>>(() =>
    makeInitialDoorStates(maze),
  );
  const [collectedKeys, setCollectedKeys] = useState<Set<number>>(() => new Set());
  const [isVictory, setIsVictory] = useState(false);
  const [stepCount, setStepCount] = useState(0);

  // UI feedback
  const [prompt, setPrompt] = useState<InteractionPrompt | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const prevCellRef = useRef<string>(`${maze.entrance.x},${maze.entrance.y},${maze.entrance.z}`);

  const notify = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => {
      setToast(null);
      toastTimerRef.current = null;
    }, 3200);
  }, []);

  useEffect(() => {
    mazeAudio.enabled = soundEnabled;
  }, [soundEnabled]);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
      if (copiedTimerRef.current !== null) window.clearTimeout(copiedTimerRef.current);
    };
  }, []);

  const handleCopyId = useCallback(async () => {
    const idToCopy = maze.id;
    let ok = false;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(idToCopy);
        ok = true;
      }
    } catch {
      ok = false;
    }
    if (!ok) {
      try {
        const ta = document.createElement('textarea');
        ta.value = idToCopy;
        ta.setAttribute('readonly', '');
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        ta.style.pointerEvents = 'none';
        document.body.appendChild(ta);
        ta.select();
        ok = document.execCommand('copy');
        document.body.removeChild(ta);
      } catch {
        ok = false;
      }
    }
    if (ok) {
      setCopiedId(true);
      if (copiedTimerRef.current !== null) window.clearTimeout(copiedTimerRef.current);
      copiedTimerRef.current = window.setTimeout(() => {
        setCopiedId(false);
        copiedTimerRef.current = null;
      }, 1500);
      notify(`ID скопирован: ${idToCopy}`);
    } else {
      notify(`Не удалось скопировать ID: ${idToCopy}`);
    }
  }, [maze.id, notify]);

  // Keyboard shortcuts: H toggles bottom control dock, K toggles collected keys panel
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;
      if (e.code === 'KeyH') {
        setDockOpen((prev) => !prev);
      } else if (e.code === 'KeyK') {
        setKeysPanelOpen((prev) => !prev);
      } else if (e.code === 'Escape') {
        setKeysPanelOpen(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const handlePlayerSync = useCallback((next: PlayerState) => {
    setPlayerHud(next);
    const key = `${next.cellX},${next.cellY},${next.cellZ}`;
    if (key !== prevCellRef.current) {
      prevCellRef.current = key;
      setStepCount((c) => c + 1);
      // 2D layer always follows player vertically when moving across levels
      setLayer2D((prevLayer) => (prevLayer !== next.cellZ ? next.cellZ : prevLayer));
    }
  }, []);

  const handlePickupKey = useCallback(
    (lockId: number) => {
      setCollectedKeys((prev) => {
        if (prev.has(lockId)) return prev;
        const next = new Set(prev);
        next.add(lockId);
        mazeAudio.playKeyPickup();
        const spec = getLockSpec(lockId, maze.keys.length);
        notify(`Найден ${spec.label.toLowerCase()} ключ (${spec.code})`);
        return next;
      });
    },
    [maze.keys.length, notify],
  );

  const handleToggleDoor = useCallback(
    (doorId: string) => {
      const door = maze.doors.find((d) => d.id === doorId);
      if (!door) return;
      setDoorStates((prev) => {
        const cur = prev[doorId] ?? { isOpen: false, isLocked: door.initialLocked };
        if (cur.isLocked && door.lockId !== null) {
          const spec = getLockSpec(door.lockId, maze.keys.length);
          if (!collectedKeys.has(door.lockId)) {
            mazeAudio.playLocked();
            notify(`Дверь заперта. Нужен ${spec.label.toLowerCase()} ключ (${spec.code}).`);
            return prev;
          }
          mazeAudio.playUnlock();
          notify(`Дверь отперта ключом ${spec.code}`);
          return {
            ...prev,
            [doorId]: { isLocked: false, isOpen: true },
          };
        }
        const nextOpen = !cur.isOpen;
        mazeAudio.playDoor(nextOpen, theme === 'tunnel');
        return {
          ...prev,
          [doorId]: { ...cur, isOpen: nextOpen },
        };
      });
    },
    [maze, collectedKeys, theme, notify],
  );

  const handleReachExit = useCallback(() => {
    setIsVictory((prev) => {
      if (prev) return prev;
      mazeAudio.playVictory();
      return true;
    });
  }, []);

  const handleMoveCell2D = useCallback(
    (nx: number, ny: number, nz: number, yaw?: number) => {
      const wc = coordToWorldCenter(nx, ny, nz);
      const next: PlayerState = {
        worldX: wc.wx,
        worldY: wc.wy,
        worldZ: wc.wz,
        yaw: yaw ?? playerRef.current.yaw,
        pitch: playerRef.current.pitch,
        cellX: nx,
        cellY: ny,
        cellZ: nz,
      };
      playerRef.current = next;
      handlePlayerSync({ ...next });
      setLayer2D(nz);

      // Check key pickup on stepped cell
      for (const k of maze.keys) {
        if (k.x === nx && k.y === ny && k.z === nz && !collectedKeys.has(k.lockId)) {
          handlePickupKey(k.lockId);
        }
      }

      // Check exit reached in 2D
      if (nx === maze.exit.x && ny === maze.exit.y && nz === maze.exit.z) {
        handleReachExit();
      }
    },
    [maze, collectedKeys, handlePlayerSync, handlePickupKey, handleReachExit],
  );

  const handleResetToEntrance = useCallback(() => {
    const p = makeInitialPlayer(maze);
    playerRef.current = p;
    setPlayerHud({ ...p });
    setLayer2D(maze.entrance.z);
    prevCellRef.current = `${maze.entrance.x},${maze.entrance.y},${maze.entrance.z}`;
    setIsVictory(false);
    setStepCount(0);
    setPrompt(null);
    notify('Вы вернулись ко входу');
  }, [maze, notify]);

  const applyDecodedId = useCallback(
    (id: string, cfg: MazeConfig, seed: number) => {
      const deadLimits = computeDeadEndLimits({
        M: cfg.M,
        N: cfg.N,
        K: cfg.K,
        M0: cfg.M0,
        N0: cfg.N0,
        K0: cfg.K0,
      });
      prevDefaultDeadEndRef.current = deadLimits.defaultDeadEndLength;
      prevDefaultLaddersRef.current = computeDefaultLaddersPerFloor(cfg.M, cfg.N);

      setAutoMinDeadEnd(false);
      setAutoLadders(false);
      setInputM(String(cfg.M));
      setInputN(String(cfg.N));
      setInputK(String(cfg.K));
      setInputM0(String(cfg.M0));
      setInputN0(String(cfg.N0));
      setInputK0(String(cfg.K0));
      setInputKeyPercent(String(cfg.keyPercent));
      setInputMinDeadEnd(String(cfg.minDeadEndLength));
      setInputLadders(String(cfg.laddersPerFloor));
      setInputId(id);
      setLockId(true);
      setFormError(null);

      let themeSwitched = false;
      if (cfg.K > 1 && theme === 'hedge') {
        setTheme('brick');
        themeSwitched = true;
      }

      const nextMaze = generateMaze(cfg, seed);
      const nextPlayer = makeInitialPlayer(nextMaze);
      playerRef.current = nextPlayer;

      setInputId(nextMaze.id);
      setMaze(nextMaze);
      setPlayerHud({ ...nextPlayer });
      setLayer2D(nextMaze.entrance.z);
      prevCellRef.current = `${nextMaze.entrance.x},${nextMaze.entrance.y},${nextMaze.entrance.z}`;
      setDoorStates(makeInitialDoorStates(nextMaze));
      setCollectedKeys(new Set());
      setIsVictory(false);
      setStepCount(0);
      setPrompt(null);

      if (themeSwitched) {
        notify('Лабиринт восстановлен по ID (стиль переключён на «Кирпич»).');
      } else if (nextMaze.warnings.length > 0) {
        notify(nextMaze.warnings[0]);
      } else if (!nextMaze.verification.valid) {
        notify(nextMaze.verification.errors[0] ?? 'Ошибка проверки графа лабиринта.');
      } else {
        notify(`Лабиринт восстановлен по ID (${cfg.M}×${cfg.N}×${cfg.K})`);
      }
    },
    [theme, notify],
  );

  const handleGenerate = useCallback(
    (e?: React.FormEvent) => {
      if (e) e.preventDefault();

      let lockedSeed: number | undefined;
      if (lockId && inputId.trim() !== '') {
        const decoded = decodeMazeId(inputId);
        if (!decoded.ok || decoded.seed === undefined) {
          setFormError(decoded.error ?? 'Неверный формат ID.');
          return;
        }
        lockedSeed = decoded.seed;
      }

      const validation = validateMazeConfig(
        inputM,
        inputN,
        inputK,
        inputM0,
        inputN0,
        inputK0,
        inputKeyPercent,
        autoMinDeadEnd ? undefined : inputMinDeadEnd,
        autoLadders ? undefined : inputLadders,
      );
      if (!validation.ok || !validation.config) {
        setFormError(validation.error ?? 'Проверьте введённые размеры.');
        return;
      }
      setFormError(null);

      const cfg = validation.config;
      // Sync clamped values into inputs for clarity
      setInputM0(String(cfg.M0));
      setInputN0(String(cfg.N0));
      setInputK0(String(cfg.K0));
      setInputKeyPercent(String(cfg.keyPercent));
      setInputMinDeadEnd(String(cfg.minDeadEndLength));
      setInputLadders(String(cfg.laddersPerFloor));

      // Trimmed hedge style only allowed for single-level K = 1
      if (cfg.K > 1 && theme === 'hedge') {
        setTheme('brick');
        notify('Для многоуровневого лабиринта (K > 1) стиль «Кустарник» переключён на «Кирпич».');
      }

      const nextMaze = generateMaze(cfg, lockedSeed);
      const nextPlayer = makeInitialPlayer(nextMaze);
      playerRef.current = nextPlayer;

      setInputId(nextMaze.id);
      setMaze(nextMaze);
      setPlayerHud({ ...nextPlayer });
      setLayer2D(nextMaze.entrance.z);
      prevCellRef.current = `${nextMaze.entrance.x},${nextMaze.entrance.y},${nextMaze.entrance.z}`;
      setDoorStates(makeInitialDoorStates(nextMaze));
      setCollectedKeys(new Set());
      setIsVictory(false);
      setStepCount(0);
      setPrompt(null);

      const msgs = [...validation.warnings, ...nextMaze.warnings];
      if (msgs.length > 0) {
        notify(msgs[0]);
      } else if (!nextMaze.verification.valid) {
        notify(nextMaze.verification.errors[0] ?? 'Ошибка проверки графа лабиринта.');
      }
    },
    [inputM, inputN, inputK, inputM0, inputN0, inputK0, inputKeyPercent, inputMinDeadEnd, autoMinDeadEnd, inputLadders, autoLadders, inputId, lockId, theme, notify],
  );

  const handleSwitchTheme = (nextTheme: MazeTheme) => {
    if (nextTheme === 'hedge' && maze.config.K > 1) {
      notify('Стиль «Стриженный кустарник» доступен только для K = 1.');
      return;
    }
    setTheme(nextTheme);
  };

  const totalKeys = maze.keys.length;
  const totalCells = maze.config.M * maze.config.N * maze.config.K;
  const normalDoorsCount = useMemo(() => maze.doors.filter((d) => d.kind === 'normal').length, [maze]);
  const lockedDoorsCount = useMemo(() => maze.doors.filter((d) => d.kind === 'locked').length, [maze]);
  const hedgeDisabled = maze.config.K > 1;

  // Deduplicated unique lock colors present in this maze
  const mazeLockIds = useMemo(() => {
    const ids = new Set<number>();
    for (const k of maze.keys) ids.add(k.lockId);
    return Array.from(ids).sort((a, b) => a - b);
  }, [maze]);

  const collectedKeyList = useMemo(() => {
    const doorByLock = new Map<number, string>();
    for (const d of maze.doors) {
      if (d.kind === 'locked' && d.lockId !== null) {
        doorByLock.set(d.lockId, d.id);
      }
    }
    return Array.from(collectedKeys)
      .sort((a, b) => a - b)
      .map((lockId) => {
        const doorId = doorByLock.get(lockId);
        const used = doorId ? !(doorStates[doorId]?.isLocked ?? true) : false;
        return {
          lockId,
          spec: getLockSpec(lockId, maze.keys.length),
          used,
        };
      });
  }, [collectedKeys, doorStates, maze.doors, maze.keys.length]);

  return (
    <div className="relative w-full h-full overflow-hidden bg-[#0E1116] text-[#F3F5F8]">
      {/* Isolated full-viewport rendering surface */}
      <div className="w-full h-full">
        {viewMode === '3d' ? (
          <Maze3DViewport
            maze={maze}
            theme={theme}
            playerRef={playerRef}
            doorStates={doorStates}
            collectedKeys={collectedKeys}
            showSolution={showSolution}
            isVictory={isVictory}
            onPlayerSync={handlePlayerSync}
            onPickupKey={handlePickupKey}
            onToggleDoor={handleToggleDoor}
            onPromptChange={setPrompt}
            onReachExit={handleReachExit}
          />
        ) : (
          <Maze2DCanvas
            maze={maze}
            theme={theme}
            layer={layer2D}
            player={playerHud}
            doorStates={doorStates}
            collectedKeys={collectedKeys}
            showSolution={showSolution}
            onMoveCell={handleMoveCell2D}
            onToggleDoor={handleToggleDoor}
            onNotify={notify}
          />
        )}
      </div>

      {/* Minimal Top Bar: solid dark surface (no backdrop-blur over WebGL) */}
      <header className="fixed top-0 left-0 right-0 z-20 flex items-center justify-between gap-6 px-4 sm:px-6 h-13 bg-[#10141B]/92 border-b border-white/10">
        {/* Zone 1: Brand wordmark */}
        <h1 className="text-base font-semibold tracking-tight text-[#F3F5F8] whitespace-nowrap shrink-0">
          3D Лабиринт
        </h1>

        {/* Zone 2: Clean unboxed live position & keys readout */}
        <div className="hidden md:flex items-center gap-3 text-xs text-[#98A2B3] whitespace-nowrap overflow-hidden">
          <span className="tabular-nums">
            Слой <strong className="text-[#F3F5F8] font-medium">{playerHud.cellZ + 1}/{maze.config.K}</strong>
          </span>
          <span aria-hidden="true" className="text-white/20">·</span>
          <span className="font-mono-nums">
            ({playerHud.cellX + 1}, {playerHud.cellY + 1}, {playerHud.cellZ + 1})
          </span>
          <span aria-hidden="true" className="text-white/20">·</span>
          <button
            type="button"
            onClick={handleCopyId}
            className="flex items-center gap-1 text-[#98A2B3] hover:text-[#F3F5F8] transition-colors cursor-pointer"
            title="Скопировать полный ID лабиринта (с параметрами генерации)"
            aria-label={`Скопировать ID ${maze.id}`}
          >
            <span>ID:</span>
            <strong className="font-mono-nums font-medium text-[11px] text-[#E4E7EC] tracking-normal">{maze.id}</strong>
            {copiedId ? (
              <Check className="w-3 h-3 text-emerald-400 shrink-0" aria-hidden="true" />
            ) : (
              <Copy className="w-3 h-3 opacity-70 shrink-0" aria-hidden="true" />
            )}
          </button>
          {totalKeys > 0 && mazeLockIds.length <= 8 && (
            <>
              <span aria-hidden="true" className="text-white/20">·</span>
              <button
                type="button"
                onClick={() => setKeysPanelOpen((v) => !v)}
                className="flex items-center gap-1.5 hover:opacity-90 transition-opacity cursor-pointer"
                title="Открыть список собранных ключей (K)"
              >
                {mazeLockIds.map((id) => {
                  const spec = getLockSpec(id, maze.keys.length);
                  const has = collectedKeys.has(id);
                  return (
                    <span
                      key={id}
                      className="font-mono-nums font-semibold"
                      style={{
                        color: has ? spec.hex : 'rgba(255,255,255,0.28)',
                      }}
                      title={`${spec.label} ключ (${has ? 'найден' : 'не найден'})`}
                    >
                      {spec.code}
                    </span>
                  );
                })}
              </button>
            </>
          )}
        </div>

        {/* Zone 3: Keys inventory button + 2D/3D switcher + sound toggle */}
        <div className="flex items-center gap-2 shrink-0">
          {totalKeys > 0 && (
            <button
              type="button"
              onClick={() => setKeysPanelOpen((v) => !v)}
              aria-expanded={keysPanelOpen}
              className={`flex items-center gap-1.5 px-2.5 py-1 rounded-md border text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                keysPanelOpen
                  ? 'bg-[#E5A93C]/20 border-[#E5A93C]/50 text-[#F6D07C]'
                  : 'bg-white/[0.06] border-white/10 text-[#C6CEDB] hover:text-white hover:bg-white/10'
              }`}
              title="Список собранных ключей (K)"
              aria-label={`Собранные ключи: ${collectedKeys.size} из ${mazeLockIds.length}`}
            >
              <KeyRound className="w-3.5 h-3.5 text-[#E5A93C]" aria-hidden="true" />
              <span className="font-mono-nums">
                {collectedKeys.size}/{mazeLockIds.length}
              </span>
            </button>
          )}

          <div className="flex items-center p-0.5 bg-white/[0.06] rounded-md border border-white/10" role="group" aria-label="Режим отображения">
            <button
              type="button"
              onClick={() => {
                setViewMode('2d');
                setPrompt(null);
                setLayer2D(playerRef.current.cellZ);
              }}
              className={`px-3 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                viewMode === '2d'
                  ? 'bg-[#E5A93C] text-[#0E1116]'
                  : 'text-[#C6CEDB] hover:text-white'
              }`}
            >
              2D
            </button>
            <button
              type="button"
              onClick={() => setViewMode('3d')}
              className={`px-3 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                viewMode === '3d'
                  ? 'bg-[#E5A93C] text-[#0E1116]'
                  : 'text-[#C6CEDB] hover:text-white'
              }`}
            >
              3D
            </button>
          </div>

          <button
            type="button"
            onClick={() => setSoundEnabled((s) => !s)}
            className="p-1.5 rounded-md text-[#98A2B3] hover:text-white hover:bg-white/[0.08] transition-colors cursor-pointer"
            title={soundEnabled ? 'Выключить звук' : 'Включить звук'}
            aria-label={soundEnabled ? 'Выключить звук' : 'Включить звук'}
          >
            {soundEnabled ? <Volume2 className="w-4 h-4" /> : <VolumeX className="w-4 h-4" />}
          </button>
        </div>
      </header>

      {/* Collapsible Collected Keys List Panel */}
      {keysPanelOpen && totalKeys > 0 && (
        <aside
          aria-label="Собранные ключи"
          className="fixed top-15 right-4 sm:right-6 z-20 w-68 rounded-xl bg-[#12161E]/95 border border-white/12 shadow-2xl overflow-hidden flex flex-col max-h-[min(360px,55vh)]"
        >
          <div className="flex items-center justify-between gap-2 px-3.5 py-2.5 border-b border-white/10">
            <div className="flex items-center gap-2 text-xs font-medium text-[#F3F5F8]">
              <KeyRound className="w-3.5 h-3.5 text-[#E5A93C]" aria-hidden="true" />
              <span>Собранные ключи</span>
            </div>
            <div className="flex items-center gap-2">
              <span className="text-[11px] font-mono-nums text-[#98A2B3]">
                {collectedKeyList.length}/{mazeLockIds.length}
              </span>
              <button
                type="button"
                onClick={() => setKeysPanelOpen(false)}
                className="p-0.5 rounded text-[#98A2B3] hover:text-white hover:bg-white/10 transition-colors cursor-pointer"
                aria-label="Закрыть список ключей"
              >
                <X className="w-3.5 h-3.5" aria-hidden="true" />
              </button>
            </div>
          </div>

          <div className="overflow-y-auto px-2 py-2">
            {collectedKeyList.length === 0 ? (
              <p className="px-2 py-4 text-center text-xs text-[#8B95A7]">
                Пока нет собранных ключей
              </p>
            ) : (
              <ul className="divide-y divide-white/[0.06]">
                {collectedKeyList.map(({ lockId, spec, used }) => (
                  <li
                    key={lockId}
                    className="flex items-center justify-between gap-2 px-2 py-1.5 text-xs"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <span
                        className="inline-flex items-center justify-center min-w-[1.9rem] h-5 px-1.5 rounded font-mono-nums text-[10px] font-semibold border shrink-0"
                        style={{
                          color: spec.hex,
                          borderColor: `${spec.hex}66`,
                          backgroundColor: `${spec.hex}18`,
                        }}
                      >
                        {spec.code}
                      </span>
                      <span className="text-[#E4E7EC] truncate">{spec.label}</span>
                    </div>
                    <span
                      className={`text-[10px] whitespace-nowrap shrink-0 ${
                        used ? 'text-emerald-400/90' : 'text-[#8B95A7]'
                      }`}
                    >
                      {used ? 'Использован' : 'В наличии'}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>

          {collectedKeyList.length < mazeLockIds.length && (
            <div className="px-3.5 py-2 border-t border-white/[0.08] text-[11px] text-[#8B95A7] tabular-nums">
              Осталось найти: {mazeLockIds.length - collectedKeyList.length}
            </div>
          )}
        </aside>
      )}

      {/* Center subtle crosshair & contextual interaction hint in 3D mode */}
      {viewMode === '3d' && !isVictory && (
        <>
          <div className="pointer-events-none fixed inset-0 z-10 flex items-center justify-center">
            <div className="w-1.5 h-1.5 rounded-full bg-white/60 ring-1 ring-black/40" />
          </div>
          {prompt && (
            <div className="fixed left-1/2 top-[56%] -translate-x-1/2 z-20 flex flex-col items-center gap-0.5 pointer-events-auto">
              <button
                type="button"
                onClick={() => {
                  if (prompt.doorId) handleToggleDoor(prompt.doorId);
                }}
                className={`px-3.5 py-1.5 rounded-md text-xs font-medium bg-[#12161E]/92 border border-white/15 text-[#F3F5F8] transition-colors ${
                  prompt.doorId ? 'hover:bg-[#1D2430] cursor-pointer' : 'pointer-events-none'
                }`}
                style={prompt.accentHex ? { borderColor: prompt.accentHex } : undefined}
              >
                {prompt.label}
              </button>
              {prompt.sublabel && (
                <span className="text-[11px] text-white/75 drop-shadow">
                  {prompt.sublabel}
                </span>
              )}
            </div>
          )}
        </>
      )}

      {/* Quiet transient notification toast */}
      {toast && (
        <div
          role="status"
          className="pointer-events-none fixed top-16 left-1/2 -translate-x-1/2 z-30 px-4 py-1.5 rounded-md bg-[#161C26]/95 border border-white/15 text-xs text-[#F3F5F8]"
        >
          {toast}
        </div>
      )}

      {/* Victory Overlay */}
      {isVictory && (
        <div className="fixed inset-0 z-30 flex items-center justify-center bg-black/55 p-4">
          <div className="w-full max-w-md rounded-xl bg-[#161B22] border border-white/15 p-6 text-center shadow-2xl">
            <h2 className="text-xl font-semibold text-[#F3F5F8] tracking-tight">
              Выход найден
            </h2>
            <p className="mt-2 text-sm text-[#98A2B3]">
              Вы успешно прошли лабиринт {maze.config.M}×{maze.config.N}×{maze.config.K}.
            </p>
            <div className="mt-5 flex items-center justify-center gap-4 text-xs text-[#98A2B3] border-y border-white/10 py-3">
              <span className="tabular-nums">
                Переходов: <strong className="text-[#F3F5F8]">{stepCount}</strong>
              </span>
              <span aria-hidden="true">·</span>
              <span className="tabular-nums">
                Оптимум: <strong className="text-[#E5A93C]">{maze.verification.shortestPathLength}</strong>
              </span>
              {totalKeys > 0 && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="tabular-nums">
                    Ключи: <strong className="text-[#F3F5F8]">{collectedKeys.size}/{mazeLockIds.length}</strong>
                  </span>
                </>
              )}
            </div>
            <div className="mt-3 flex items-center justify-center gap-2 text-xs text-[#98A2B3]">
              <span className="whitespace-nowrap">ID:</span>
              <strong className="font-mono-nums text-[11px] text-[#F3F5F8] tracking-wide select-all">{maze.id}</strong>
              <button
                type="button"
                onClick={handleCopyId}
                className="p-1 rounded hover:bg-white/10 text-[#C6CEDB] hover:text-white transition-colors cursor-pointer shrink-0"
                title="Скопировать полный ID"
                aria-label="Скопировать ID лабиринта"
              >
                {copiedId ? (
                  <Check className="w-3.5 h-3.5 text-emerald-400" aria-hidden="true" />
                ) : (
                  <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                )}
              </button>
            </div>
            <div className="mt-5 flex items-center justify-center gap-2.5">
              <button
                type="button"
                onClick={handleResetToEntrance}
                className="px-4 py-2 text-xs font-medium rounded-md border border-white/15 text-[#E4E7EC] hover:bg-white/[0.06] transition-colors cursor-pointer whitespace-nowrap"
              >
                Вернуться ко входу
              </button>
              <button
                type="button"
                onClick={() => handleGenerate()}
                className="px-4 py-2 text-xs font-semibold rounded-md bg-[#E5A93C] text-[#0E1116] hover:bg-[#F0B84F] transition-colors cursor-pointer whitespace-nowrap"
              >
                Новый лабиринт
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Collapsible Bottom Control Dock (zero mid-viewport occlusion) */}
      <div className="fixed bottom-3 left-1/2 -translate-x-1/2 z-20 w-[min(1160px,96vw)] flex flex-col items-center">
        <button
          type="button"
          onClick={() => setDockOpen((v) => !v)}
          className="mb-1 flex items-center gap-1.5 px-3 py-1 rounded-t-md bg-[#12161E]/95 border border-b-0 border-white/12 text-[11px] font-medium text-[#C6CEDB] hover:text-white transition-colors cursor-pointer whitespace-nowrap"
          aria-expanded={dockOpen}
        >
          {dockOpen ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronUp className="w-3.5 h-3.5" />}
          {dockOpen ? 'Скрыть панель (H)' : 'Показать панель (H)'}
        </button>

        {dockOpen && (
          <form
            onSubmit={handleGenerate}
            className="w-full rounded-xl bg-[#12161E]/95 border border-white/12 px-4 py-3 flex flex-col gap-2.5"
          >
            {/* Row 1: Dimensions, Style, 2D Layer, Actions */}
            <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2.5">
              {/* Dimensions group */}
              <div className="flex flex-wrap items-center gap-3 text-xs">
                <div className="flex items-center gap-1.5">
                  <span className="text-[#98A2B3] whitespace-nowrap">Размер</span>
                  <label className="flex items-center gap-1">
                    <span className="sr-only">M (X)</span>
                    <input
                      type="number"
                      min={1}
                      max={256}
                      value={inputM}
                      onChange={(e) => setInputM(e.target.value)}
                      className="w-14 px-1.5 py-1 text-center rounded bg-white/[0.06] border border-white/12 text-xs font-mono-nums text-white"
                      title="M — клетки по оси X (1–256)"
                    />
                  </label>
                  <span className="text-white/30">×</span>
                  <label className="flex items-center gap-1">
                    <span className="sr-only">N (Y)</span>
                    <input
                      type="number"
                      min={1}
                      max={256}
                      value={inputN}
                      onChange={(e) => setInputN(e.target.value)}
                      className="w-14 px-1.5 py-1 text-center rounded bg-white/[0.06] border border-white/12 text-xs font-mono-nums text-white"
                      title="N — клетки по оси Y (1–256)"
                    />
                  </label>
                  <span className="text-white/30">×</span>
                  <label className="flex items-center gap-1">
                    <span className="sr-only">K (Z)</span>
                    <input
                      type="number"
                      min={1}
                      max={64}
                      value={inputK}
                      onChange={(e) => setInputK(e.target.value)}
                      className="w-12 px-1.5 py-1 text-center rounded bg-white/[0.06] border border-white/12 text-xs font-mono-nums text-white"
                      title="K — уровни по оси Z (1–64)"
                    />
                  </label>
                </div>

                <div className="flex items-center gap-1.5">
                  <span className="text-[#98A2B3] whitespace-nowrap">Зал макс.</span>
                  <input
                    type="number"
                    min={1}
                    max={256}
                    value={inputM0}
                    onChange={(e) => setInputM0(e.target.value)}
                    className="w-12 px-1.5 py-1 text-center rounded bg-white/[0.06] border border-white/12 text-xs font-mono-nums text-white"
                    title="M0 — макс. размер зала по X (1–256)"
                  />
                  <span className="text-white/30">×</span>
                  <input
                    type="number"
                    min={1}
                    max={256}
                    value={inputN0}
                    onChange={(e) => setInputN0(e.target.value)}
                    className="w-12 px-1.5 py-1 text-center rounded bg-white/[0.06] border border-white/12 text-xs font-mono-nums text-white"
                    title="N0 — макс. размер зала по Y (1–256)"
                  />
                  <span className="text-white/30">×</span>
                  <input
                    type="number"
                    min={1}
                    max={64}
                    value={inputK0}
                    onChange={(e) => setInputK0(e.target.value)}
                    className="w-11 px-1.5 py-1 text-center rounded bg-white/[0.06] border border-white/12 text-xs font-mono-nums text-white"
                    title="K0 — макс. размер зала по Z (1–64)"
                  />
                </div>

                <label className="flex items-center gap-1.5">
                  <span className="text-[#98A2B3] whitespace-nowrap">Ключи %</span>
                  <input
                    type="number"
                    min={0}
                    max={100}
                    value={inputKeyPercent}
                    onChange={(e) => setInputKeyPercent(e.target.value)}
                    className="w-13 px-1.5 py-1 text-center rounded bg-white/[0.06] border border-white/12 text-xs font-mono-nums text-white"
                    title="Процент запертых дверей с ключами от общего числа дверей (0–100%)"
                  />
                </label>

                <label className="flex items-center gap-1.5">
                  <span className="text-[#98A2B3] whitespace-nowrap">Тупик мин.</span>
                  <input
                    type="number"
                    min={0}
                    max={liveDeadEndLimits.maxDeadEndLength}
                    value={inputMinDeadEnd}
                    placeholder={String(liveDeadEndLimits.defaultDeadEndLength)}
                    onChange={(e) => {
                      const v = e.target.value;
                      if (v.trim() === '') {
                        setAutoMinDeadEnd(true);
                        setInputMinDeadEnd('');
                      } else {
                        setAutoMinDeadEnd(false);
                        setInputMinDeadEnd(v);
                      }
                    }}
                    className="w-13 px-1.5 py-1 text-center rounded bg-white/[0.06] border border-white/12 text-xs font-mono-nums text-white"
                    title={`Минимальная длина тупика в клетках от развилки (0 — отключить, макс. ${liveDeadEndLimits.maxDeadEndLength} для сохранения ≥ ${liveDeadEndLimits.minJunctions} развилок). Авто: min(M, N) с ограничением по максимуму.`}
                  />
                  <span className="text-[11px] font-mono-nums text-[#7C8698] whitespace-nowrap">
                    /{liveDeadEndLimits.maxDeadEndLength}
                  </span>
                </label>

                {liveLadderLimits.show && (
                  <label className="flex items-center gap-1.5">
                    <span className="text-[#98A2B3] whitespace-nowrap">Лестниц/эт.</span>
                    <input
                      type="number"
                      min={1}
                      max={liveLadderLimits.max}
                      value={inputLadders}
                      placeholder={String(liveLadderLimits.defaultVal)}
                      onChange={(e) => {
                        const v = e.target.value;
                        if (v.trim() === '') {
                          setAutoLadders(true);
                          setInputLadders('');
                        } else {
                          setAutoLadders(false);
                          setInputLadders(v);
                        }
                      }}
                      className="w-12 px-1.5 py-1 text-center rounded bg-white/[0.06] border border-white/12 text-xs font-mono-nums text-white"
                      title={`Целевое число переходов (лестниц) между соседними этажами (1–${liveLadderLimits.max}, авто: ${liveLadderLimits.defaultVal}).`}
                    />
                    <span className="text-[11px] font-mono-nums text-[#7C8698] whitespace-nowrap">
                      /{liveLadderLimits.max}
                    </span>
                  </label>
                )}

                {/* Reproducible full maze ID input + lock + copy */}
                <div className="flex items-center gap-1.5">
                  <label className="flex items-center gap-1.5">
                    <span className="text-[#98A2B3] whitespace-nowrap">ID</span>
                    <input
                      type="text"
                      maxLength={36}
                      value={inputId}
                      onChange={(e) => {
                        const v = e.target.value;
                        setInputId(v);
                        const cleaned = normalizeMazeIdInput(v);
                        setLockId(cleaned !== '');
                        if (cleaned.length === MAZE_ID_LENGTH) {
                          const decoded = decodeMazeId(v);
                          if (decoded.ok && decoded.id && decoded.config && decoded.seed !== undefined) {
                            applyDecodedId(decoded.id, decoded.config, decoded.seed);
                          } else {
                            setFormError(decoded.error ?? 'Неверный формат ID.');
                          }
                        } else {
                          setFormError(null);
                        }
                      }}
                      onPaste={(e) => {
                        const pasted = e.clipboardData.getData('text');
                        if (!pasted.trim()) return;
                        const decoded = decodeMazeId(pasted);
                        if (decoded.ok && decoded.id && decoded.config && decoded.seed !== undefined) {
                          e.preventDefault();
                          applyDecodedId(decoded.id, decoded.config, decoded.seed);
                        } else {
                          e.preventDefault();
                          setInputId(pasted.trim());
                          setLockId(true);
                          setFormError(decoded.error ?? 'Неверный формат ID.');
                        }
                      }}
                      placeholder="Авто"
                      spellCheck={false}
                      className="w-56 px-2 py-1 text-center rounded bg-white/[0.06] border border-white/12 text-[11px] font-mono-nums uppercase text-white tracking-wide"
                      title={`Полный ID лабиринта (${MAZE_ID_LENGTH} символов): включает все параметры генерации и seed. При вставке поля восстанавливаются и лабиринт перестраивается автоматически.`}
                    />
                  </label>
                  <label
                    className="flex items-center gap-1 text-[11px] text-[#98A2B3] hover:text-[#E4E7EC] cursor-pointer select-none whitespace-nowrap"
                    title="Если включено, повторная генерация сохраняет seed из указанного ID"
                  >
                    <input
                      type="checkbox"
                      checked={lockId}
                      onChange={(e) => setLockId(e.target.checked)}
                      className="accent-[#E5A93C] cursor-pointer"
                    />
                    Фикс.
                  </label>
                  <button
                    type="button"
                    onClick={handleCopyId}
                    className="p-1 rounded bg-white/[0.05] border border-white/10 text-[#C6CEDB] hover:text-white hover:bg-white/10 transition-colors cursor-pointer"
                    title="Скопировать полный ID лабиринта"
                    aria-label="Скопировать ID лабиринта"
                  >
                    {copiedId ? (
                      <Check className="w-3.5 h-3.5 text-emerald-400" aria-hidden="true" />
                    ) : (
                      <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                    )}
                  </button>
                </div>

                {/* Style selector */}
                <div className="flex items-center p-0.5 bg-white/[0.05] rounded-md border border-white/10" role="group" aria-label="Стиль оформления">
                  <button
                    type="button"
                    onClick={() => handleSwitchTheme('tunnel')}
                    className={`px-2.5 py-1 text-xs rounded transition-colors whitespace-nowrap cursor-pointer ${
                      theme === 'tunnel' ? 'bg-white/15 text-white font-medium' : 'text-[#98A2B3] hover:text-white'
                    }`}
                  >
                    Туннель
                  </button>
                  <button
                    type="button"
                    onClick={() => handleSwitchTheme('brick')}
                    className={`px-2.5 py-1 text-xs rounded transition-colors whitespace-nowrap cursor-pointer ${
                      theme === 'brick' ? 'bg-white/15 text-white font-medium' : 'text-[#98A2B3] hover:text-white'
                    }`}
                  >
                    Кирпич
                  </button>
                  <button
                    type="button"
                    onClick={() => handleSwitchTheme('hedge')}
                    disabled={hedgeDisabled}
                    title={hedgeDisabled ? 'Доступно только для K = 1' : 'Стриженный кустарник (открытое небо)'}
                    className={`px-2.5 py-1 text-xs rounded transition-colors whitespace-nowrap ${
                      hedgeDisabled
                        ? 'text-white/25 cursor-not-allowed'
                        : theme === 'hedge'
                          ? 'bg-white/15 text-white font-medium cursor-pointer'
                          : 'text-[#98A2B3] hover:text-white cursor-pointer'
                    }`}
                  >
                    Кустарник
                  </button>
                </div>

                {/* Layer selector for 2D mode */}
                {viewMode === '2d' && maze.config.K > 1 && (
                  <div className="flex items-center gap-1 border border-white/10 rounded-md px-1.5 py-0.5 bg-white/[0.04]">
                    <span className="text-[11px] text-[#98A2B3] mr-1">Слой</span>
                    <button
                      type="button"
                      onClick={() => setLayer2D((l) => Math.max(0, l - 1))}
                      disabled={layer2D === 0}
                      className="px-1.5 py-0.5 text-xs rounded hover:bg-white/10 disabled:opacity-30 cursor-pointer"
                      aria-label="Слой ниже"
                    >
                      −
                    </button>
                    <span className="font-mono-nums text-xs text-white min-w-[2.4rem] text-center">
                      {layer2D + 1}/{maze.config.K}
                    </span>
                    <button
                      type="button"
                      onClick={() => setLayer2D((l) => Math.min(maze.config.K - 1, l + 1))}
                      disabled={layer2D === maze.config.K - 1}
                      className="px-1.5 py-0.5 text-xs rounded hover:bg-white/10 disabled:opacity-30 cursor-pointer"
                      aria-label="Слой выше"
                    >
                      +
                    </button>
                  </div>
                )}
              </div>

              {/* Action Buttons */}
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="submit"
                  className="flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold rounded-md bg-[#E5A93C] text-[#0E1116] hover:bg-[#F0B84F] transition-colors whitespace-nowrap cursor-pointer"
                >
                  <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
                  Сгенерировать
                </button>
                <button
                  type="button"
                  onClick={handleResetToEntrance}
                  className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md border border-white/12 text-[#E4E7EC] hover:bg-white/[0.06] transition-colors whitespace-nowrap cursor-pointer"
                >
                  <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
                  Ко входу
                </button>
                <button
                  type="button"
                  onClick={() => setShowSolution((s) => !s)}
                  className={`flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md border transition-colors whitespace-nowrap cursor-pointer ${
                    showSolution
                      ? 'border-sky-400/60 bg-sky-400/15 text-sky-200'
                      : 'border-white/12 text-[#E4E7EC] hover:bg-white/[0.06]'
                  }`}
                >
                  {showSolution ? (
                    <EyeOff className="w-3.5 h-3.5" aria-hidden="true" />
                  ) : (
                    <Eye className="w-3.5 h-3.5" aria-hidden="true" />
                  )}
                  {showSolution ? 'Скрыть решение' : 'Показать решение'}
                </button>
              </div>
            </div>

            {/* Validation error */}
            {formError && (
              <div role="alert" className="text-xs text-rose-400 bg-rose-500/10 border border-rose-500/25 rounded-md px-3 py-1.5">
                {formError}
              </div>
            )}

            {/* Row 2: Unboxed Stats & Controls Hint */}
            <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 pt-2 border-t border-white/[0.08] text-[11px] text-[#98A2B3]">
              <div className="flex flex-wrap items-center gap-2 tabular-nums">
                <span>
                  Клеток: <strong className="text-[#E4E7EC] font-medium">{totalCells}</strong>
                </span>
                <span aria-hidden="true" className="text-white/20">·</span>
                <span>
                  Залов: <strong className="text-[#E4E7EC] font-medium">{maze.rooms.length}</strong>
                  {maze.targetRoomCount > 0 && maze.rooms.length < maze.targetRoomCount
                    ? ` (из ${maze.targetRoomCount})`
                    : ''}
                </span>
                <span aria-hidden="true" className="text-white/20">·</span>
                <span>
                  Дверей: <strong className="text-[#E4E7EC] font-medium">{normalDoorsCount}</strong>
                  {lockedDoorsCount > 0 ? ` + ${lockedDoorsCount} зап. (${maze.config.keyPercent}%)` : ` (${maze.config.keyPercent}%)`}
                </span>
                {maze.config.K > 1 && (
                  <>
                    <span aria-hidden="true" className="text-white/20">·</span>
                    <span>
                      Лестниц: <strong className="text-[#E4E7EC] font-medium">{maze.verification.ladderCount}</strong>
                    </span>
                  </>
                )}
                <span aria-hidden="true" className="text-white/20">·</span>
                <span>
                  Путь: <strong className="text-[#E5A93C] font-medium">{maze.verification.shortestPathLength}</strong>
                </span>
                <span aria-hidden="true" className="text-white/20">·</span>
                <span
                  title={`Тупиков: ${maze.verification.deadEndCount}, развилок (степень ≥ 3): ${maze.verification.junctionCount}`}
                >
                  Тупики:{' '}
                  <strong className={maze.verification.shortDeadEndCount > 0 ? 'text-amber-300 font-medium' : 'text-[#E4E7EC] font-medium'}>
                    {maze.verification.deadEndCount === 0
                      ? 'нет'
                      : maze.config.minDeadEndLength > 0
                        ? `≥${maze.verification.minDeadEndLengthFound}/${maze.config.minDeadEndLength}`
                        : `≥${maze.verification.minDeadEndLengthFound}`}
                  </strong>
                  {' · '}
                  разв. <strong className="text-[#E4E7EC] font-medium">{maze.verification.junctionCount}</strong>
                </span>
                <span aria-hidden="true" className="text-white/20">·</span>
                <span
                  className={maze.verification.valid ? 'text-emerald-400' : 'text-rose-400'}
                  title={
                    maze.verification.valid && totalKeys > 0
                      ? 'Все двери не обходятся, все ключи собираемы и строго нужны для выхода'
                      : undefined
                  }
                >
                  {maze.verification.valid
                    ? totalKeys > 0
                      ? 'Граф проверен · все ключи нужны'
                      : 'Граф проверен'
                    : 'Ошибка графа'}
                </span>
              </div>

              <div className="text-[#8B95A7] whitespace-nowrap overflow-hidden text-ellipsis max-w-full">
                {viewMode === '3d'
                  ? 'WASD — движение · Мышь / ←→ — обзор · Space — дверь · E / Q — лестница'
                  : 'WASD / стрелки / клик — шаг · Space — дверь · E / Q — этажи'}
              </div>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
