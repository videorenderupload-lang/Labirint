import React, { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { createThemeTextures } from '../maze/textures';
import {
  CELL_SIZE,
  DIR_NX,
  DIR_NY,
  DIR_NZ,
  DIR_PX,
  DIR_PY,
  DIR_PZ,
  DOOR_HEIGHT,
  DOOR_WIDTH,
  DoorAxis,
  DoorData,
  DoorRuntimeState,
  EYE_HEIGHT,
  LEVEL_HEIGHT,
  MazeData,
  MazeTheme,
  PLAYER_RADIUS,
  PlayerState,
  WALL_HEIGHT_HEDGE,
  WALL_HEIGHT_INDOOR,
  WALL_THICKNESS,
  cellIndex,
  coordToWorldCenter,
  getLockSpec,
  worldToCell,
} from '../maze/types';

export interface InteractionPrompt {
  label: string;
  sublabel?: string;
  accentHex?: string;
  doorId?: string;
}

interface Maze3DViewportProps {
  maze: MazeData;
  theme: MazeTheme;
  playerRef: React.MutableRefObject<PlayerState>;
  doorStates: Record<string, DoorRuntimeState>;
  collectedKeys: Set<number>;
  showSolution: boolean;
  isVictory: boolean;
  onPlayerSync: (state: PlayerState) => void;
  onPickupKey: (lockId: number) => void;
  onToggleDoor: (doorId: string) => void;
  onPromptChange: (prompt: InteractionPrompt | null) => void;
  onReachExit: () => void;
}

interface LadderAnchor {
  x: number;
  y: number;
  z: number;
  wx: number;
  wz: number;
  up: boolean;
  down: boolean;
}

interface DoorMeshBundle {
  data: DoorData;
  openProgress: number; // 0 = closed, 1 = open
  isSliding: boolean;
  leftPanel?: THREE.Mesh;
  rightPanel?: THREE.Mesh;
  hingeGroup?: THREE.Group;
  indicatorMat?: THREE.MeshStandardMaterial;
  worldX: number;
  worldY: number;
  worldZ: number;
}

interface KeyMeshBundle {
  lockId: number;
  group: THREE.Group;
  baseY: number;
  wx: number;
  wz: number;
  z: number;
}

// Reusable scratch objects (zero GC inside animation loop)
const _vecForward = new THREE.Vector3();
const _vecRight = new THREE.Vector3();
const _vecMove = new THREE.Vector3();

function detectSoftwareWebGL(): boolean {
  try {
    const gl = document.createElement('canvas').getContext('webgl2');
    if (!gl) return true;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
    const gpu = String(gl.getParameter(param));
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
  } catch {
    return true;
  }
}

function disposeGroup(group: THREE.Object3D): void {
  const geometries = new Set<THREE.BufferGeometry>();
  const materials = new Set<THREE.Material>();

  group.traverse((obj) => {
    if ((obj as THREE.Mesh).isMesh || (obj as THREE.Line).isLine) {
      const m = obj as THREE.Mesh;
      if (m.geometry) geometries.add(m.geometry);
      if (Array.isArray(m.material)) m.material.forEach((mat) => materials.add(mat));
      else if (m.material) materials.add(m.material);
    }
  });

  geometries.forEach((g) => g.dispose());
  materials.forEach((m) => m.dispose());
}

/**
 * Helper to create a composite key mesh (bow ring + shaft + collar + teeth)
 */
function createCompositeKey(lockId: number, totalLocks: number): THREE.Group {
  const spec = getLockSpec(lockId, totalLocks);
  const group = new THREE.Group();

  const metalMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color(spec.hex),
    emissive: new THREE.Color(spec.emissive),
    emissiveIntensity: 0.45,
    metalness: 0.85,
    roughness: 0.2,
  });

  const trimMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    emissive: new THREE.Color(spec.emissive),
    emissiveIntensity: 0.2,
    metalness: 0.9,
    roughness: 0.12,
  });

  // Bow (ring handle)
  const bow = new THREE.Mesh(new THREE.TorusGeometry(0.16, 0.04, 12, 24), metalMat);
  bow.position.set(0, 0.22, 0);
  group.add(bow);

  // Decorative inner jewel
  const gem = new THREE.Mesh(new THREE.OctahedronGeometry(0.065, 0), trimMat);
  gem.position.set(0, 0.22, 0);
  group.add(gem);

  // Collar
  const collar = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.055, 0.06, 12), trimMat);
  collar.position.set(0, 0.04, 0);
  group.add(collar);

  // Shaft
  const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.032, 0.032, 0.44, 10), metalMat);
  shaft.position.set(0, -0.18, 0);
  group.add(shaft);

  // Teeth
  const tooth1 = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.045, 0.04), metalMat);
  tooth1.position.set(0.075, -0.28, 0);
  group.add(tooth1);

  const tooth2 = new THREE.Mesh(new THREE.BoxGeometry(0.15, 0.045, 0.04), metalMat);
  tooth2.position.set(0.09, -0.37, 0);
  group.add(tooth2);

  // Ground halo ring
  const halo = new THREE.Mesh(
    new THREE.RingGeometry(0.28, 0.36, 24),
    new THREE.MeshBasicMaterial({
      color: new THREE.Color(spec.hex),
      transparent: true,
      opacity: 0.55,
      side: THREE.DoubleSide,
    }),
  );
  halo.rotation.x = -Math.PI / 2;
  halo.position.set(0, -0.98, 0);
  group.add(halo);

  return group;
}

/**
 * Create a composite wooden/steel ladder rising from y=0 to y=LEVEL_HEIGHT
 */
function createLadderGroup(theme: MazeTheme): THREE.Group {
  const group = new THREE.Group();
  const railMat = new THREE.MeshStandardMaterial({
    color: theme === 'tunnel' ? 0x64748b : 0x5d3d26,
    metalness: theme === 'tunnel' ? 0.72 : 0.15,
    roughness: theme === 'tunnel' ? 0.32 : 0.72,
  });
  const rungMat = new THREE.MeshStandardMaterial({
    color: theme === 'tunnel' ? 0x38bdf8 : 0x8b6240,
    emissive: theme === 'tunnel' ? 0x0c4a6e : 0x000000,
    emissiveIntensity: theme === 'tunnel' ? 0.55 : 0,
    metalness: theme === 'tunnel' ? 0.8 : 0.1,
    roughness: theme === 'tunnel' ? 0.25 : 0.65,
  });

  const width = 0.68;
  const railGeo = new THREE.CylinderGeometry(0.036, 0.036, LEVEL_HEIGHT + 0.05, 8);
  const leftRail = new THREE.Mesh(railGeo, railMat);
  leftRail.position.set(-width / 2, LEVEL_HEIGHT / 2, 0);
  group.add(leftRail);

  const rightRail = new THREE.Mesh(railGeo, railMat);
  rightRail.position.set(width / 2, LEVEL_HEIGHT / 2, 0);
  group.add(rightRail);

  const rungGeo = new THREE.CylinderGeometry(0.022, 0.022, width, 8);
  rungGeo.rotateZ(Math.PI / 2);
  const rungCount = 11;
  for (let i = 0; i < rungCount; i++) {
    const ry = 0.28 + (i / (rungCount - 1)) * (LEVEL_HEIGHT - 0.52);
    const rung = new THREE.Mesh(rungGeo, rungMat);
    rung.position.set(0, ry, 0);
    group.add(rung);
  }

  return group;
}

/**
 * Create a floor or ceiling slab with an open central shaft hole for ladders
 */
function createHoledSlabMesh(
  size: number,
  thickness: number,
  holeHalf: number,
  material: THREE.Material,
  yPos: number,
  wx: number,
  wz: number,
): THREE.Group {
  const g = new THREE.Group();
  const stripW = (size - holeHalf * 2) / 2;

  const frontBackGeo = new THREE.BoxGeometry(size, thickness, stripW);
  const leftRightGeo = new THREE.BoxGeometry(stripW, thickness, holeHalf * 2);

  const mNorth = new THREE.Mesh(frontBackGeo, material);
  mNorth.position.set(wx, yPos, wz - holeHalf - stripW / 2);
  g.add(mNorth);

  const mSouth = new THREE.Mesh(frontBackGeo, material);
  mSouth.position.set(wx, yPos, wz + holeHalf + stripW / 2);
  g.add(mSouth);

  const mWest = new THREE.Mesh(leftRightGeo, material);
  mWest.position.set(wx - holeHalf - stripW / 2, yPos, wz);
  g.add(mWest);

  const mEast = new THREE.Mesh(leftRightGeo, material);
  mEast.position.set(wx + holeHalf + stripW / 2, yPos, wz);
  g.add(mEast);

  return g;
}

export const Maze3DViewport: React.FC<Maze3DViewportProps> = ({
  maze,
  theme,
  playerRef,
  doorStates,
  collectedKeys,
  showSolution,
  isVictory,
  onPlayerSync,
  onPickupKey,
  onToggleDoor,
  onPromptChange,
  onReachExit,
}) => {
  const mountRef = useRef<HTMLDivElement>(null);

  // Store latest props in refs so WebGL scene never tears down on HUD updates
  const doorStatesRef = useRef(doorStates);
  doorStatesRef.current = doorStates;
  const collectedKeysRef = useRef(collectedKeys);
  collectedKeysRef.current = collectedKeys;
  const showSolutionRef = useRef(showSolution);
  showSolutionRef.current = showSolution;
  const isVictoryRef = useRef(isVictory);
  isVictoryRef.current = isVictory;

  const onPlayerSyncRef = useRef(onPlayerSync);
  onPlayerSyncRef.current = onPlayerSync;
  const onPickupKeyRef = useRef(onPickupKey);
  onPickupKeyRef.current = onPickupKey;
  const onToggleDoorRef = useRef(onToggleDoor);
  onToggleDoorRef.current = onToggleDoor;
  const onPromptChangeRef = useRef(onPromptChange);
  onPromptChangeRef.current = onPromptChange;
  const onReachExitRef = useRef(onReachExit);
  onReachExitRef.current = onReachExit;

  // Refs to scene objects updated when maze/theme/solution changes
  const [sceneVersion, setSceneVersion] = useState(0);
  const [windowCenter, setWindowCenter] = useState<{ x: number; y: number; z: number }>(() => ({
    x: playerRef.current.cellX,
    y: playerRef.current.cellY,
    z: playerRef.current.cellZ,
  }));
  const windowCenterRef = useRef(windowCenter);
  windowCenterRef.current = windowCenter;
  useEffect(() => {
    const nextWc = {
      x: playerRef.current.cellX,
      y: playerRef.current.cellY,
      z: playerRef.current.cellZ,
    };
    windowCenterRef.current = nextWc;
    setWindowCenter(nextWc);
  }, [maze, playerRef]);
  const sceneRef = useRef<THREE.Scene | null>(null);
  const rendererRef = useRef<THREE.WebGLRenderer | null>(null);
  const cameraRef = useRef<THREE.PerspectiveCamera | null>(null);
  const mazeGroupRef = useRef<THREE.Group | null>(null);
  const solutionGroupRef = useRef<THREE.Group | null>(null);
  const texCleanupRef = useRef<(() => void) | null>(null);
  const doorBundlesRef = useRef<DoorMeshBundle[]>([]);
  const keyBundlesRef = useRef<KeyMeshBundle[]>([]);
  const laddersRef = useRef<LadderAnchor[]>([]);
  const exitRingRef = useRef<THREE.Mesh | null>(null);
  const flashlightRef = useRef<THREE.PointLight | null>(null);
  const activePromptRef = useRef<InteractionPrompt | null>(null);
  const mazeRef = useRef(maze);
  mazeRef.current = maze;
  const themeRef = useRef(theme);
  themeRef.current = theme;

  // Toggle solution group visibility reactively
  useEffect(() => {
    if (solutionGroupRef.current) {
      solutionGroupRef.current.visible = showSolution;
    }
  }, [showSolution]);

  // Rebuild maze geometry & theme whenever maze or theme changes (without destroying WebGL context!)
  useEffect(() => {
    const scene = sceneRef.current;
    const renderer = rendererRef.current;
    if (!scene || !renderer) return;

    // Dispose old maze group & textures
    if (mazeGroupRef.current) {
      scene.remove(mazeGroupRef.current);
      disposeGroup(mazeGroupRef.current);
      mazeGroupRef.current = null;
    }
    if (texCleanupRef.current) {
      texCleanupRef.current();
      texCleanupRef.current = null;
    }
    doorBundlesRef.current = [];
    keyBundlesRef.current = [];
    laddersRef.current = [];
    exitRingRef.current = null;

    const anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
    const tex = createThemeTextures(theme, anisotropy);
    texCleanupRef.current = tex.dispose;

    const isHedge = theme === 'hedge';
    const isTunnel = theme === 'tunnel';
    const isBrick = theme === 'brick';
    const wallH = isHedge ? WALL_HEIGHT_HEDGE : WALL_HEIGHT_INDOOR;
    const { M, N, K } = maze.config;

    // Configure sky/background, fog, and lighting per theme
    if (isHedge) {
      scene.background = new THREE.Color(0x9ec5e6);
      scene.fog = new THREE.FogExp2(0xb6d3ea, 0.032);
    } else if (isBrick) {
      scene.background = new THREE.Color(0x16100c);
      scene.fog = new THREE.FogExp2(0x16100c, 0.055);
    } else {
      scene.background = new THREE.Color(0x0d1520);
      scene.fog = new THREE.FogExp2(0x0d1520, 0.048);
    }

    // Update theme lights inside group
    const group = new THREE.Group();
    mazeGroupRef.current = group;

    // Theme-matched balanced lighting rig
    const hemi = isHedge
      ? new THREE.HemisphereLight(0xdff0ff, 0x475e38, 1.35)
      : isBrick
        ? new THREE.HemisphereLight(0x8899aa, 0x442d1c, 0.72)
        : new THREE.HemisphereLight(0x98c5ee, 0x1c2838, 0.85);
    group.add(hemi);

    const keyLight = new THREE.DirectionalLight(
      isHedge ? 0xfff3d4 : isBrick ? 0xffcb8c : 0xd0eaff,
      isHedge ? 1.55 : isBrick ? 0.65 : 0.75,
    );
    keyLight.position.set(M * CELL_SIZE * 0.7, K * LEVEL_HEIGHT + 18, N * CELL_SIZE * 0.4);
    group.add(keyLight);

    if (flashlightRef.current) {
      flashlightRef.current.color.setHex(isHedge ? 0xffffff : isBrick ? 0xffcc88 : 0xbae6fd);
      flashlightRef.current.intensity = isHedge ? 0.25 : isBrick ? 7.5 : 6.0;
      flashlightRef.current.distance = isBrick ? 13 : 15;
    }

    // Materials
    const wallMat = new THREE.MeshStandardMaterial({
      map: tex.wallMap,
      bumpMap: tex.wallBump,
      bumpScale: isHedge ? 0.08 : isBrick ? 0.06 : 0.035,
      roughness: isHedge ? 0.92 : isBrick ? 0.86 : 0.36,
      metalness: isTunnel ? 0.62 : 0.05,
    });

    const floorMat = new THREE.MeshStandardMaterial({
      map: tex.floorMap,
      bumpMap: tex.floorBump,
      bumpScale: isHedge ? 0.03 : 0.025,
      roughness: isTunnel ? 0.42 : isBrick ? 0.88 : 0.9,
      metalness: isTunnel ? 0.45 : 0.05,
    });

    const ceilingMat = new THREE.MeshStandardMaterial({
      map: tex.ceilingMap,
      roughness: isTunnel ? 0.45 : 0.85,
      metalness: isTunnel ? 0.52 : 0.05,
    });

    const doorPanelMat = new THREE.MeshStandardMaterial({
      map: tex.doorMap,
      bumpMap: tex.doorBump,
      bumpScale: 0.03,
      roughness: isTunnel ? 0.3 : 0.76,
      metalness: isTunnel ? 0.68 : 0.22,
    });

    const trimMat = new THREE.MeshStandardMaterial({
      color: isTunnel ? 0x1e2a38 : isBrick ? 0x3b3026 : 0x265224,
      roughness: isTunnel ? 0.28 : 0.8,
      metalness: isTunnel ? 0.75 : 0.1,
    });

    const glowStripMat = new THREE.MeshStandardMaterial({
      color: isTunnel ? 0x7dd3fc : 0xffd08a,
      emissive: isTunnel ? 0x38bdf8 : 0xf59e0b,
      emissiveIntensity: isTunnel ? 1.15 : 1.0,
      roughness: 0.2,
    });

    // Outdoor surrounding lawn for Hedge maze (never floating in a void!)
    if (isHedge) {
      const lawn = new THREE.Mesh(
        new THREE.PlaneGeometry(M * CELL_SIZE + 90, N * CELL_SIZE + 90),
        new THREE.MeshStandardMaterial({
          color: 0x3d6630,
          roughness: 0.96,
          metalness: 0.0,
        }),
      );
      lawn.rotation.x = -Math.PI / 2;
      lawn.position.set((M * CELL_SIZE) / 2, -0.06, (N * CELL_SIZE) / 2);
      group.add(lawn);
    }

    // Instanced wall/trim helpers for crisp fast rendering
    const wallMatrices: THREE.Matrix4[] = [];
    const hedgeCapMatrices: THREE.Matrix4[] = [];
    const ribMatrices: THREE.Matrix4[] = [];
    const lightStripMatrices: THREE.Matrix4[] = [];
    const pillarSet = new Set<string>();
    const tmpObj = new THREE.Object3D();

    const addWallSegment = (
      cx: number,
      cz: number,
      yBase: number,
      axis: DoorAxis,
    ) => {
      // axis === 'x' means wall sits on X boundary (runs along Z)
      const len = CELL_SIZE + WALL_THICKNESS * 0.6;
      tmpObj.position.set(cx, yBase + wallH / 2, cz);
      tmpObj.rotation.set(0, axis === 'x' ? Math.PI / 2 : 0, 0);
      tmpObj.scale.set(len, wallH, WALL_THICKNESS);
      tmpObj.updateMatrix();
      wallMatrices.push(tmpObj.matrix.clone());

      if (isHedge) {
        // Rounded trimmed topiary cap along top of hedge wall
        tmpObj.position.set(cx, yBase + wallH, cz);
        tmpObj.rotation.set(0, axis === 'x' ? Math.PI / 2 : 0, Math.PI / 2);
        tmpObj.scale.set(1, 1, 1);
        tmpObj.updateMatrix();
        hedgeCapMatrices.push(tmpObj.matrix.clone());
      } else if (isTunnel) {
        // Curved interior rib arch accent along wall center
        tmpObj.position.set(cx, yBase + wallH - 0.16, cz);
        tmpObj.rotation.set(0, axis === 'x' ? Math.PI / 2 : 0, 0);
        tmpObj.scale.set(CELL_SIZE * 0.82, 0.08, WALL_THICKNESS + 0.12);
        tmpObj.updateMatrix();
        lightStripMatrices.push(tmpObj.matrix.clone());
      }
    };

    const addDoorwayWall = (door: DoorData) => {
      const yBase = door.z * LEVEL_HEIGHT;
      const isX = door.axis === 'x';
      const cx = isX ? (door.x + 1) * CELL_SIZE : (door.x + 0.5) * CELL_SIZE;
      const cz = isX ? (door.y + 0.5) * CELL_SIZE : (door.y + 1) * CELL_SIZE;
      const pierW = (CELL_SIZE - DOOR_WIDTH) / 2;
      const headerH = Math.max(0.2, wallH - DOOR_HEIGHT);
      const spec = door.lockId !== null ? getLockSpec(door.lockId, maze.keys.length) : null;

      const doorwayGroup = new THREE.Group();
      doorwayGroup.position.set(cx, yBase, cz);
      if (isX) doorwayGroup.rotation.y = Math.PI / 2;

      // Left & right piers
      const pierGeo = new THREE.BoxGeometry(pierW + WALL_THICKNESS * 0.25, wallH, WALL_THICKNESS);
      const leftPier = new THREE.Mesh(pierGeo, wallMat);
      leftPier.position.set(-(DOOR_WIDTH / 2 + pierW / 2), wallH / 2, 0);
      doorwayGroup.add(leftPier);

      const rightPier = new THREE.Mesh(pierGeo, wallMat);
      rightPier.position.set(DOOR_WIDTH / 2 + pierW / 2, wallH / 2, 0);
      doorwayGroup.add(rightPier);

      // Header lintel above doorway (skip tall lintel for hedge if low)
      if (!isHedge || headerH > 0.1) {
        const hdrGeo = new THREE.BoxGeometry(DOOR_WIDTH + 0.1, headerH, WALL_THICKNESS);
        const hdr = new THREE.Mesh(hdrGeo, isHedge ? wallMat : trimMat);
        hdr.position.set(0, DOOR_HEIGHT + headerH / 2, 0);
        doorwayGroup.add(hdr);
      }

      // Door jamb frame
      const frameMat = spec
        ? new THREE.MeshStandardMaterial({
            color: new THREE.Color(spec.darkHex),
            roughness: 0.35,
            metalness: 0.65,
          })
        : trimMat;

      const jambGeo = new THREE.BoxGeometry(0.11, DOOR_HEIGHT + 0.08, WALL_THICKNESS + 0.1);
      const leftJamb = new THREE.Mesh(jambGeo, frameMat);
      leftJamb.position.set(-DOOR_WIDTH / 2, DOOR_HEIGHT / 2, 0);
      doorwayGroup.add(leftJamb);
      const rightJamb = new THREE.Mesh(jambGeo, frameMat);
      rightJamb.position.set(DOOR_WIDTH / 2, DOOR_HEIGHT / 2, 0);
      doorwayGroup.add(rightJamb);

      const topJamb = new THREE.Mesh(
        new THREE.BoxGeometry(DOOR_WIDTH + 0.2, 0.11, WALL_THICKNESS + 0.1),
        frameMat,
      );
      topJamb.position.set(0, DOOR_HEIGHT, 0);
      doorwayGroup.add(topJamb);

      // Lock indicator strip / emblem on both sides of door header
      let indicatorMat: THREE.MeshStandardMaterial | undefined;
      if (spec) {
        indicatorMat = new THREE.MeshStandardMaterial({
          color: new THREE.Color(spec.hex),
          emissive: new THREE.Color(spec.emissive),
          emissiveIntensity: 1.0,
          roughness: 0.2,
          metalness: 0.5,
        });
        const badgeGeo = new THREE.BoxGeometry(0.68, 0.14, WALL_THICKNESS + 0.15);
        const badge = new THREE.Mesh(badgeGeo, indicatorMat);
        badge.position.set(0, DOOR_HEIGHT + 0.18, 0);
        doorwayGroup.add(badge);
      }

      const rt = doorStatesRef.current[door.id];
      const initialOpen = rt ? rt.isOpen : false;

      if (isTunnel) {
        // Twin sliding alien airlock doors
        const leafGeo = new THREE.BoxGeometry(DOOR_WIDTH / 2 + 0.01, DOOR_HEIGHT - 0.04, 0.11);
        const leftPanel = new THREE.Mesh(leafGeo, doorPanelMat);
        const rightPanel = new THREE.Mesh(leafGeo, doorPanelMat);
        const slideOffset = initialOpen ? DOOR_WIDTH * 0.44 : 0;
        leftPanel.position.set(-DOOR_WIDTH / 4 - slideOffset, DOOR_HEIGHT / 2, 0);
        rightPanel.position.set(DOOR_WIDTH / 4 + slideOffset, DOOR_HEIGHT / 2, 0);
        doorwayGroup.add(leftPanel);
        doorwayGroup.add(rightPanel);

        doorBundlesRef.current.push({
          data: door,
          openProgress: initialOpen ? 1 : 0,
          isSliding: true,
          leftPanel,
          rightPanel,
          indicatorMat,
          worldX: cx,
          worldY: yBase + DOOR_HEIGHT * 0.5,
          worldZ: cz,
        });
      } else {
        // Single hinged wooden/garden door pivoting cleanly around left jamb
        const hingeGroup = new THREE.Group();
        hingeGroup.position.set(-DOOR_WIDTH / 2 + 0.04, 0, 0);
        const panel = new THREE.Mesh(
          new THREE.BoxGeometry(DOOR_WIDTH - 0.08, DOOR_HEIGHT - 0.04, 0.1),
          doorPanelMat,
        );
        panel.position.set((DOOR_WIDTH - 0.08) / 2, DOOR_HEIGHT / 2, 0);
        hingeGroup.add(panel);

        // Door handle knob on both sides
        const knobGeo = new THREE.SphereGeometry(0.055, 10, 10);
        const knobMat = new THREE.MeshStandardMaterial({
          color: spec ? new THREE.Color(spec.hex) : 0xd4a45c,
          metalness: 0.85,
          roughness: 0.25,
        });
        const knob1 = new THREE.Mesh(knobGeo, knobMat);
        knob1.position.set(DOOR_WIDTH - 0.24, 1.05, 0.08);
        hingeGroup.add(knob1);
        const knob2 = knob1.clone();
        knob2.position.z = -0.08;
        hingeGroup.add(knob2);

        hingeGroup.rotation.y = initialOpen ? -Math.PI * 0.48 : 0;
        doorwayGroup.add(hingeGroup);

        doorBundlesRef.current.push({
          data: door,
          openProgress: initialOpen ? 1 : 0,
          isSliding: false,
          hingeGroup,
          indicatorMat,
          worldX: cx,
          worldY: yBase + DOOR_HEIGHT * 0.5,
          worldZ: cz,
        });
      }

      group.add(doorwayGroup);
    };

    const slabGeo = new THREE.PlaneGeometry(CELL_SIZE, CELL_SIZE);
    slabGeo.rotateX(-Math.PI / 2);

    const ceilGeo = new THREE.PlaneGeometry(CELL_SIZE, CELL_SIZE);
    ceilGeo.rotateX(Math.PI / 2);

    // Build cells: floors, ceilings, ladders, walls, doors, alien tunnel arches, brick sconces
    const archGeo = isTunnel
      ? new THREE.TorusGeometry(CELL_SIZE * 0.46, 0.14, 8, 22, Math.PI)
      : null;

    const floorMatrices: THREE.Matrix4[] = [];
    const ceilMatrices: THREE.Matrix4[] = [];
    const sconceMatrices: THREE.Matrix4[] = [];
    const sconcePositions: THREE.Vector3[] = [];
    const ladderAnchors: LadderAnchor[] = [];

    const totalCells = M * N * K;
    const useStreaming = totalCells > 2500;
    const R_XY = 14;
    const R_Z = 2;
    const xMin = useStreaming ? Math.max(0, windowCenter.x - R_XY) : 0;
    const xMax = useStreaming ? Math.min(M - 1, windowCenter.x + R_XY) : M - 1;
    const yMin = useStreaming ? Math.max(0, windowCenter.y - R_XY) : 0;
    const yMax = useStreaming ? Math.min(N - 1, windowCenter.y + R_XY) : N - 1;
    const zMin = useStreaming ? Math.max(0, windowCenter.z - R_Z) : 0;
    const zMax = useStreaming ? Math.min(K - 1, windowCenter.z + R_Z) : K - 1;

    for (let z = zMin; z <= zMax; z++) {
      const yBase = z * LEVEL_HEIGHT;
      for (let y = yMin; y <= yMax; y++) {
        for (let x = xMin; x <= xMax; x++) {
          const idx = cellIndex(x, y, z, M, N);
          const mask = maze.passages[idx];
          const roomId = maze.roomMap[idx];
          const { wx, wz } = coordToWorldCenter(x, y, z);

          const openUp = (mask & DIR_PZ) !== 0;
          const openDown = (mask & DIR_NZ) !== 0;
          const sameRoomUp = z + 1 < K && roomId !== -1 && maze.roomMap[cellIndex(x, y, z + 1, M, N)] === roomId;
          const sameRoomDown = z - 1 >= 0 && roomId !== -1 && maze.roomMap[cellIndex(x, y, z - 1, M, N)] === roomId;

          // Floor
          if (sameRoomDown) {
            // Open atrium space inside multi-level room — no floor slab!
          } else if (openDown) {
            // Vertical ladder shaft opening in floor
            group.add(createHoledSlabMesh(CELL_SIZE, 0.08, 0.62, floorMat, yBase - 0.04, wx, wz));
          } else {
            tmpObj.position.set(wx, yBase, wz);
            tmpObj.rotation.set(0, 0, 0);
            tmpObj.scale.set(1, 1, 1);
            tmpObj.updateMatrix();
            floorMatrices.push(tmpObj.matrix.clone());
          }

          // Ceiling (indoors only)
          if (!isHedge) {
            if (sameRoomUp) {
              // Multi-level room open upwards
            } else if (openUp) {
              group.add(createHoledSlabMesh(CELL_SIZE, 0.14, 0.62, ceilingMat, yBase + wallH + 0.05, wx, wz));
            } else {
              tmpObj.position.set(wx, yBase + wallH, wz);
              tmpObj.rotation.set(0, 0, 0);
              tmpObj.scale.set(1, 1, 1);
              tmpObj.updateMatrix();
              ceilMatrices.push(tmpObj.matrix.clone());
            }
          }

          // Curved alien tunnel ribs inside narrow corridor cells (not open rooms)
          if (isTunnel && archGeo && roomId === -1 && !openUp && !openDown) {
            const horizNS = (mask & DIR_NY) !== 0 || (mask & DIR_PY) !== 0;
            const horizEW = (mask & DIR_NX) !== 0 || (mask & DIR_PX) !== 0;
            if (horizNS && !horizEW) {
              tmpObj.position.set(wx, yBase + wallH - 1.48, wz);
              tmpObj.rotation.set(0, 0, 0);
              tmpObj.scale.set(1.08, 1.0, 1.0);
              tmpObj.updateMatrix();
              ribMatrices.push(tmpObj.matrix.clone());
            } else if (horizEW && !horizNS) {
              tmpObj.position.set(wx, yBase + wallH - 1.48, wz);
              tmpObj.rotation.set(0, Math.PI / 2, 0);
              tmpObj.scale.set(1.08, 1.0, 1.0);
              tmpObj.updateMatrix();
              ribMatrices.push(tmpObj.matrix.clone());
            }
          }

          // Brick cellar warm lantern sconces spaced nicely
          if (isBrick && !openUp && (x + y + z) % 3 === 0) {
            if ((mask & DIR_NY) === 0) {
              sconcePositions.push(new THREE.Vector3(wx, yBase + 2.15, wz - CELL_SIZE / 2 + 0.22));
              tmpObj.position.set(wx, yBase + 2.15, wz - CELL_SIZE / 2 + 0.22);
              tmpObj.rotation.set(0, 0, 0);
              tmpObj.scale.set(1, 1, 1);
              tmpObj.updateMatrix();
              sconceMatrices.push(tmpObj.matrix.clone());
            }
          }

          // Tunnel overhead light strip bars in ceilings
          if (isTunnel && !sameRoomUp && !openUp && (x + y) % 2 === 0) {
            tmpObj.position.set(wx, yBase + wallH - 0.05, wz);
            tmpObj.rotation.set(0, 0, 0);
            tmpObj.scale.set(1.1, 0.05, 0.16);
            tmpObj.updateMatrix();
            lightStripMatrices.push(tmpObj.matrix.clone());
          }

          // Ladder placed inside cells with openUp (connects floor z -> floor z+1)
          // For multi-level rooms, place only one ladder at room corner or on vertical shafts
          if (openUp && !sameRoomUp) {
            const ladder = createLadderGroup(theme);
            ladder.position.set(wx, yBase, wz - 0.56);
            group.add(ladder);

            // Subtle hatch glow ring around ceiling opening
            const rim = new THREE.Mesh(
              new THREE.RingGeometry(0.62, 0.72, 24),
              new THREE.MeshBasicMaterial({
                color: isTunnel ? 0x38bdf8 : 0xe5a93c,
                transparent: true,
                opacity: 0.45,
                side: THREE.DoubleSide,
              }),
            );
            rim.rotation.x = Math.PI / 2;
            rim.position.set(wx, yBase + wallH - 0.03, wz);
            group.add(rim);

            ladderAnchors.push({ x, y, z, wx, wz, up: true, down: openDown });
          } else if (openDown && !sameRoomDown) {
            ladderAnchors.push({ x, y, z, wx, wz, up: openUp, down: true });
          }

          // For multi-level rooms, also give one ladder column inside corner (x0,y0) so player can climb vertically inside atrium!
          if (roomId !== -1) {
            const room = maze.rooms[roomId];
            if (room.sz > 1 && x === room.x0 && y === room.y0 && z < room.z0 + room.sz - 1) {
              const ladder = createLadderGroup(theme);
              ladder.position.set(wx - CELL_SIZE * 0.36, yBase, wz - CELL_SIZE * 0.36);
              ladder.rotation.y = Math.PI / 4;
              group.add(ladder);
              ladderAnchors.push({ x, y, z, wx, wz, up: true, down: z > room.z0 });
            } else if (room.sz > 1 && x === room.x0 && y === room.y0 && z === room.z0 + room.sz - 1) {
              ladderAnchors.push({ x, y, z, wx, wz, up: false, down: true });
            }
          }

          // Walls & Doors: generate on NY, NX (and PY on south border, PX on east border)
          // Track rounded corner posts for tunnel/hedge
          const checkCorner = (cx: number, cz: number) => pillarSet.add(`${cx.toFixed(2)},${yBase.toFixed(2)},${cz.toFixed(2)}`);

          if ((mask & DIR_NY) === 0) {
            addWallSegment(wx, y * CELL_SIZE, yBase, 'y');
            checkCorner(x * CELL_SIZE, y * CELL_SIZE);
            checkCorner((x + 1) * CELL_SIZE, y * CELL_SIZE);
          }
          if ((mask & DIR_NX) === 0) {
            addWallSegment(x * CELL_SIZE, wz, yBase, 'x');
            checkCorner(x * CELL_SIZE, y * CELL_SIZE);
            checkCorner(x * CELL_SIZE, (y + 1) * CELL_SIZE);
          }
          if (y === N - 1 && (mask & DIR_PY) === 0) {
            addWallSegment(wx, (y + 1) * CELL_SIZE, yBase, 'y');
            checkCorner(x * CELL_SIZE, (y + 1) * CELL_SIZE);
            checkCorner((x + 1) * CELL_SIZE, (y + 1) * CELL_SIZE);
          }
          if (x === M - 1 && (mask & DIR_PX) === 0) {
            addWallSegment((x + 1) * CELL_SIZE, wz, yBase, 'x');
            checkCorner((x + 1) * CELL_SIZE, y * CELL_SIZE);
            checkCorner((x + 1) * CELL_SIZE, (y + 1) * CELL_SIZE);
          }
        }
      }
    }

    // Build doors inside visible window (or all doors on smaller mazes)
    for (const door of maze.doors) {
      if (useStreaming) {
        if (
          door.z < zMin || door.z > zMax ||
          door.x < xMin - 1 || door.x > xMax ||
          door.y < yMin - 1 || door.y > yMax
        ) continue;
      }
      addDoorwayWall(door);
    }

    // Helper to batch InstancedMesh
    const addInstanced = (
      geo: THREE.BufferGeometry,
      mat: THREE.Material,
      matrices: THREE.Matrix4[],
    ) => {
      if (matrices.length === 0) return;
      const im = new THREE.InstancedMesh(geo, mat, matrices.length);
      for (let i = 0; i < matrices.length; i++) im.setMatrixAt(i, matrices[i]);
      im.instanceMatrix.needsUpdate = true;
      im.computeBoundingSphere();
      group.add(im);
    };

    addInstanced(new THREE.BoxGeometry(1, 1, 1), wallMat, wallMatrices);
    addInstanced(slabGeo, floorMat, floorMatrices);
    if (!isHedge) addInstanced(ceilGeo, ceilingMat, ceilMatrices);

    if (isHedge && hedgeCapMatrices.length > 0) {
      const capGeo = new THREE.CylinderGeometry(
        WALL_THICKNESS * 0.72,
        WALL_THICKNESS * 0.72,
        CELL_SIZE + WALL_THICKNESS * 0.8,
        8,
      );
      addInstanced(capGeo, wallMat, hedgeCapMatrices);
    }

    if (isTunnel && archGeo && ribMatrices.length > 0) {
      addInstanced(archGeo, trimMat, ribMatrices);
    }

    if (lightStripMatrices.length > 0) {
      addInstanced(new THREE.BoxGeometry(1, 1, 1), glowStripMat, lightStripMatrices);
    }

    // Corner cylindrical columns for rounded alien tunnels & lush hedge corners
    if ((isTunnel || isHedge) && pillarSet.size > 0) {
      const pMats: THREE.Matrix4[] = [];
      pillarSet.forEach((key) => {
        const [px, py, pz] = key.split(',').map(Number);
        tmpObj.position.set(px, py + wallH / 2, pz);
        tmpObj.rotation.set(0, 0, 0);
        tmpObj.scale.set(1, 1, 1);
        tmpObj.updateMatrix();
        pMats.push(tmpObj.matrix.clone());
      });
      const pGeo = new THREE.CylinderGeometry(
        isTunnel ? 0.34 : WALL_THICKNESS * 0.82,
        isTunnel ? 0.34 : WALL_THICKNESS * 0.82,
        wallH,
        10,
      );
      addInstanced(pGeo, isTunnel ? trimMat : wallMat, pMats);
    }

    // Brick sconce lanterns (emissive housing + capped real point lights for performance)
    if (isBrick && sconceMatrices.length > 0) {
      addInstanced(new THREE.BoxGeometry(0.18, 0.28, 0.16), glowStripMat, sconceMatrices);
      const maxLights = Math.min(8, sconcePositions.length);
      for (let i = 0; i < maxLights; i++) {
        const pIdx = Math.floor((i / maxLights) * sconcePositions.length);
        const pos = sconcePositions[pIdx];
        const pt = new THREE.PointLight(0xffb86c, 9, 10, 1.8);
        pt.position.set(pos.x, pos.y - 0.05, pos.z + 0.18);
        group.add(pt);
      }
    }

    // Entrance marker (subtle floor pad)
    const ent = coordToWorldCenter(maze.entrance.x, maze.entrance.y, maze.entrance.z);
    const entPad = new THREE.Mesh(
      new THREE.RingGeometry(0.55, 0.72, 24),
      new THREE.MeshBasicMaterial({
        color: 0x38bdf8,
        transparent: true,
        opacity: 0.72,
        side: THREE.DoubleSide,
      }),
    );
    entPad.rotation.x = -Math.PI / 2;
    entPad.position.set(ent.wx, ent.wy + 0.03, ent.wz);
    group.add(entPad);

    // Exit golden portal landmark
    const ext = coordToWorldCenter(maze.exit.x, maze.exit.y, maze.exit.z);
    const exitGroup = new THREE.Group();
    exitGroup.position.set(ext.wx, ext.wy, ext.wz);

    const exitBase = new THREE.Mesh(
      new THREE.CylinderGeometry(0.75, 0.88, 0.08, 24),
      new THREE.MeshStandardMaterial({
        color: 0xe5a93c,
        emissive: 0xd97706,
        emissiveIntensity: 0.7,
        metalness: 0.8,
        roughness: 0.25,
      }),
    );
    exitBase.position.y = 0.04;
    exitGroup.add(exitBase);

    const exitRing = new THREE.Mesh(
      new THREE.TorusGeometry(0.62, 0.06, 12, 32),
      new THREE.MeshStandardMaterial({
        color: 0xfde047,
        emissive: 0xf59e0b,
        emissiveIntensity: 1.3,
        metalness: 0.85,
        roughness: 0.15,
      }),
    );
    exitRing.position.y = 1.25;
    exitGroup.add(exitRing);
    exitRingRef.current = exitRing;

    const exitLight = new THREE.PointLight(0xf59e0b, 12, 9, 1.8);
    exitLight.position.y = 1.5;
    exitGroup.add(exitLight);

    group.add(exitGroup);

    // Composite floating keys inside visible window
    const keyBundles: KeyMeshBundle[] = [];
    for (const k of maze.keys) {
      if (collectedKeysRef.current.has(k.lockId)) continue;
      if (useStreaming && (k.x < xMin || k.x > xMax || k.y < yMin || k.y > yMax || k.z < zMin || k.z > zMax)) {
        continue;
      }
      const kc = coordToWorldCenter(k.x, k.y, k.z);
      const keyObj = createCompositeKey(k.lockId, maze.keys.length);
      const baseY = kc.wy + 1.05;
      keyObj.position.set(kc.wx, baseY, kc.wz);
      group.add(keyObj);
      keyBundles.push({ lockId: k.lockId, group: keyObj, baseY, wx: kc.wx, wz: kc.wz, z: k.z });
    }
    keyBundlesRef.current = keyBundles;

    // 3D Solution Path ribbon (clipped to streaming window on large mazes)
    const solGroup = new THREE.Group();
    if (maze.solutionPath.length > 1) {
      const pathColor = isHedge ? 0xfde047 : isTunnel ? 0x38bdf8 : 0xf59e0b;
      if (!useStreaming && maze.solutionPath.length <= 280) {
        const pts = maze.solutionPath.map((p) => {
          const wc = coordToWorldCenter(p.x, p.y, p.z);
          return new THREE.Vector3(wc.wx, wc.wy + 0.18, wc.wz);
        });
        const curve = new THREE.CatmullRomCurve3(pts, false, 'catmullrom', 0.08);
        const tubeGeo = new THREE.TubeGeometry(curve, Math.max(24, pts.length * 5), 0.06, 6, false);
        const tubeMat = new THREE.MeshBasicMaterial({
          color: pathColor,
          transparent: true,
          opacity: 0.85,
        });
        solGroup.add(new THREE.Mesh(tubeGeo, tubeMat));
      } else {
        // Lightweight instanced segment bars clipped to local window
        const segVerts: number[] = [];
        for (let i = 0; i + 1 < maze.solutionPath.length; i++) {
          const a = maze.solutionPath[i];
          const b = maze.solutionPath[i + 1];
          if (useStreaming) {
            const aIn = a.x >= xMin && a.x <= xMax && a.y >= yMin && a.y <= yMax && a.z >= zMin && a.z <= zMax;
            const bIn = b.x >= xMin && b.x <= xMax && b.y >= yMin && b.y <= yMax && b.z >= zMin && b.z <= zMax;
            if (!aIn && !bIn) continue;
          }
          const ca = coordToWorldCenter(a.x, a.y, a.z);
          const cb = coordToWorldCenter(b.x, b.y, b.z);
          segVerts.push(ca.wx, ca.wy + 0.22, ca.wz, cb.wx, cb.wy + 0.22, cb.wz);
        }
        if (segVerts.length > 0) {
          const lineGeo = new THREE.BufferGeometry();
          lineGeo.setAttribute('position', new THREE.Float32BufferAttribute(segVerts, 3));
          const lineMat = new THREE.LineBasicMaterial({ color: pathColor });
          solGroup.add(new THREE.LineSegments(lineGeo, lineMat));
        }
      }
    }
    solGroup.visible = showSolutionRef.current;
    solutionGroupRef.current = solGroup;
    group.add(solGroup);

    laddersRef.current = ladderAnchors;
    scene.add(group);

    // Ensure the very first frame after mount / 2D->3D switch / theme change shows the populated scene immediately
    const cam = cameraRef.current;
    if (cam) {
      const p = playerRef.current;
      cam.position.set(p.worldX, p.worldY + EYE_HEIGHT, p.worldZ);
      cam.rotation.y = p.yaw;
      cam.rotation.x = p.pitch;
      renderer.render(scene, cam);
    }
  }, [maze, theme, sceneVersion, playerRef, windowCenter]);

  // Hide collected keys reactively
  useEffect(() => {
    for (const kb of keyBundlesRef.current) {
      kb.group.visible = !collectedKeys.has(kb.lockId);
    }
  }, [collectedKeys]);

  // Initialize WebGL renderer, camera, input handlers & continuous render loop once
  useEffect(() => {
    const mount = mountRef.current;
    if (!mount) return;

    const isSoftwareGl = detectSoftwareWebGL();

    const scene = new THREE.Scene();
    sceneRef.current = scene;

    const camera = new THREE.PerspectiveCamera(
      70,
      Math.max(1, mount.clientWidth) / Math.max(1, mount.clientHeight),
      0.08,
      140,
    );
    camera.rotation.order = 'YXZ';

    const renderer = new THREE.WebGLRenderer({
      antialias: !isSoftwareGl,
      powerPreference: 'high-performance',
    });
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.08;
    renderer.setPixelRatio(isSoftwareGl ? 1 : Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(mount.clientWidth, mount.clientHeight);
    rendererRef.current = renderer;

    mount.innerHTML = '';
    mount.appendChild(renderer.domElement);

    // Zero-dependency studio reflections for metallic hull / ironwork / brass keys
    const pmrem = new THREE.PMREMGenerator(renderer);
    const envTex = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    scene.environment = envTex;
    pmrem.dispose();

    // Subtle headlamp attached to camera for dark cellar/tunnel depth
    const flashlight = new THREE.PointLight(0xbae6fd, 6, 15, 1.6);
    camera.add(flashlight);
    scene.add(camera);
    cameraRef.current = camera;
    flashlightRef.current = flashlight;
    setSceneVersion((v) => v + 1);

    // Input state
    const keysDown = new Set<string>();
    let isDragging = false;
    let lastPointerX = 0;
    let lastPointerY = 0;
    let dragDistance = 0;
    let lastReactSync = 0;
    let clockTime = 0;
    let lastFrameTime = performance.now();
    let frameId = 0;
    let disposed = false;

    const handleContextLost = (e: Event) => {
      e.preventDefault();
    };
    renderer.domElement.addEventListener('webglcontextlost', handleContextLost);

    const onResize = () => {
      if (!mount) return;
      const w = Math.max(1, mount.clientWidth);
      const h = Math.max(1, mount.clientHeight);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
    };
    const ro = new ResizeObserver(onResize);
    ro.observe(mount);

    const findNearestInteractableDoor = (): DoorMeshBundle | null => {
      const p = playerRef.current;
      let best: DoorMeshBundle | null = null;
      let bestDist = 2.65;
      _vecForward.set(-Math.sin(p.yaw), 0, -Math.cos(p.yaw));

      for (const db of doorBundlesRef.current) {
        if (db.data.z !== p.cellZ) continue;
        const dx = db.worldX - p.worldX;
        const dz = db.worldZ - p.worldZ;
        const dist = Math.hypot(dx, dz);
        if (dist > bestDist) continue;
        // Prefer doors generally in front of player (dot > -0.15 or very close)
        if (dist > 1.1) {
          const dot = (dx * _vecForward.x + dz * _vecForward.z) / Math.max(0.001, dist);
          if (dot < 0.25) continue;
        }
        best = db;
        bestDist = dist;
      }
      return best;
    };

    const isNearLadder = (): LadderAnchor | null => {
      const p = playerRef.current;
      for (const l of laddersRef.current) {
        const dy = Math.abs(p.worldY - l.z * LEVEL_HEIGHT);
        if (dy > LEVEL_HEIGHT + 0.35) continue;
        const d = Math.hypot(p.worldX - l.wx, p.worldZ - l.wz);
        if (d < 1.18) return l;
      }
      return null;
    };

    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;

      keysDown.add(e.code);

      if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space', 'PageUp', 'PageDown'].includes(e.code)) {
        e.preventDefault();
      }

      if (e.code === 'Space') {
        const d = findNearestInteractableDoor();
        if (d) {
          onToggleDoorRef.current(d.data.id);
        }
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      keysDown.delete(e.code);
    };

    const onMouseDown = (e: MouseEvent) => {
      if (e.button !== 0) return;
      isDragging = true;
      lastPointerX = e.clientX;
      lastPointerY = e.clientY;
      dragDistance = 0;
    };

    const onMouseMove = (e: MouseEvent) => {
      const p = playerRef.current;
      if (document.pointerLockElement === renderer.domElement) {
        p.yaw -= e.movementX * 0.0024;
        p.pitch = THREE.MathUtils.clamp(p.pitch - e.movementY * 0.0022, -1.18, 1.18);
      } else if (isDragging) {
        const dx = e.clientX - lastPointerX;
        const dy = e.clientY - lastPointerY;
        lastPointerX = e.clientX;
        lastPointerY = e.clientY;
        dragDistance += Math.abs(dx) + Math.abs(dy);
        p.yaw -= dx * 0.0052;
        p.pitch = THREE.MathUtils.clamp(p.pitch - dy * 0.0044, -1.18, 1.18);
      }
    };

    const onMouseUp = () => {
      if (isDragging && dragDistance < 6) {
        // Short click: interact with door if directly in front, or request pointer lock gracefully
        const d = findNearestInteractableDoor();
        if (d) {
          onToggleDoorRef.current(d.data.id);
        }
      }
      isDragging = false;
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    renderer.domElement.addEventListener('mousedown', onMouseDown);
    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('mouseup', onMouseUp);

    // Collision check helper: returns true if circle (nx, nz) at level z collides with any wall or closed door
    const collidesAt = (nx: number, nz: number, levelZ: number): boolean => {
      const m = mazeRef.current;
      const { M, N, K } = m.config;
      const cx = Math.floor(nx / CELL_SIZE);
      const cy = Math.floor(nz / CELL_SIZE);

      if (cx < 0 || cx >= M || cy < 0 || cy >= N || levelZ < 0 || levelZ >= K) return true;

      const idx = cellIndex(cx, cy, levelZ, M, N);
      const mask = m.passages[idx];
      const halfT = WALL_THICKNESS * 0.5 + PLAYER_RADIUS;

      const minX = cx * CELL_SIZE;
      const maxX = (cx + 1) * CELL_SIZE;
      const minZ = cy * CELL_SIZE;
      const maxZ = (cy + 1) * CELL_SIZE;
      const midX = (minX + maxX) / 2;
      const midZ = (minZ + maxZ) / 2;

      const checkSide = (
        blocked: boolean,
        hasDoor: boolean,
        doorClosed: boolean,
        distToEdge: number,
        alongOffset: number,
      ): boolean => {
        if (distToEdge >= halfT) return false;
        if (blocked) return true;
        if (hasDoor) {
          // Door piers block when player is outside the central doorway opening
          if (Math.abs(alongOffset) > DOOR_WIDTH * 0.5 - PLAYER_RADIUS * 0.55) return true;
          if (doorClosed) return true;
        }
        return false;
      };

      const checkEdge = (edgeKey: string | null) => {
        if (!edgeKey) return { hasDoor: false, closed: false };
        const did = m.doorByEdge[edgeKey];
        if (!did) return { hasDoor: false, closed: false };
        const st = doorStatesRef.current[did];
        return { hasDoor: true, closed: !(st && st.isOpen) };
      };

      // North (-Y / -Z)
      const eN = (mask & DIR_NY) !== 0 ? checkEdge(`${cx},${cy - 1},${levelZ},y`) : { hasDoor: false, closed: false };
      if (checkSide((mask & DIR_NY) === 0, eN.hasDoor, eN.closed, nz - minZ, nx - midX)) return true;

      // South (+Y / +Z)
      const eS = (mask & DIR_PY) !== 0 ? checkEdge(`${cx},${cy},${levelZ},y`) : { hasDoor: false, closed: false };
      if (checkSide((mask & DIR_PY) === 0, eS.hasDoor, eS.closed, maxZ - nz, nx - midX)) return true;

      // West (-X)
      const eW = (mask & DIR_NX) !== 0 ? checkEdge(`${cx - 1},${cy},${levelZ},x`) : { hasDoor: false, closed: false };
      if (checkSide((mask & DIR_NX) === 0, eW.hasDoor, eW.closed, nx - minX, nz - midZ)) return true;

      // East (+X)
      const eE = (mask & DIR_PX) !== 0 ? checkEdge(`${cx},${cy},${levelZ},x`) : { hasDoor: false, closed: false };
      if (checkSide((mask & DIR_PX) === 0, eE.hasDoor, eE.closed, maxX - nx, nz - midZ)) return true;

      return false;
    };

    const afterDraw = (cb: () => void) => {
      const gl = renderer.getContext() as WebGL2RenderingContext;
      const sync = gl.fenceSync && gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
      if (!sync) {
        frameId = window.setTimeout(cb, 80);
        return;
      }
      gl.flush();
      const poll = () => {
        if (disposed) {
          gl.deleteSync(sync);
          return;
        }
        const state = gl.getSyncParameter(sync, gl.SYNC_STATUS);
        if (state === gl.UNSIGNALED) {
          frameId = window.setTimeout(poll, 6);
        } else {
          gl.deleteSync(sync);
          frameId = window.setTimeout(cb, 80);
        }
      };
      frameId = window.setTimeout(poll, 6);
    };

    const tick = (now: number) => {
      if (disposed) return;
      const dt = Math.min(0.05, Math.max(0.001, (now - lastFrameTime) / 1000));
      lastFrameTime = now;
      clockTime += dt;

      const p = playerRef.current;
      const m = mazeRef.current;

      // Keyboard camera rotation (convenient for non-mouse navigation)
      const turnSpeed = 2.05;
      if (keysDown.has('ArrowLeft') || keysDown.has('KeyJ')) p.yaw += turnSpeed * dt;
      if (keysDown.has('ArrowRight') || keysDown.has('KeyL')) p.yaw -= turnSpeed * dt;

      // Horizontal movement with smooth wall sliding
      const moveSpeed = keysDown.has('ShiftLeft') || keysDown.has('ShiftRight') ? 4.6 : 3.4;
      _vecForward.set(-Math.sin(p.yaw), 0, -Math.cos(p.yaw));
      _vecRight.set(Math.cos(p.yaw), 0, -Math.sin(p.yaw));
      _vecMove.set(0, 0, 0);

      if (keysDown.has('KeyW') || keysDown.has('ArrowUp')) _vecMove.add(_vecForward);
      if (keysDown.has('KeyS') || keysDown.has('ArrowDown')) _vecMove.sub(_vecForward);
      if (keysDown.has('KeyD')) _vecMove.add(_vecRight);
      if (keysDown.has('KeyA')) _vecMove.sub(_vecRight);

      let moved = false;
      if (_vecMove.lengthSq() > 0.0001) {
        _vecMove.normalize().multiplyScalar(moveSpeed * dt);
        const targetX = p.worldX + _vecMove.x;
        if (!collidesAt(targetX, p.worldZ, p.cellZ)) {
          p.worldX = targetX;
          moved = true;
        }
        const targetZ = p.worldZ + _vecMove.z;
        if (!collidesAt(p.worldX, targetZ, p.cellZ)) {
          p.worldZ = targetZ;
          moved = true;
        }
      }

      // Vertical ladder climbing between Z levels
      const nearLad = isNearLadder();
      const climbUp = keysDown.has('KeyE') || keysDown.has('KeyR') || keysDown.has('PageUp');
      const climbDown = keysDown.has('KeyQ') || keysDown.has('KeyC') || keysDown.has('PageDown');
      const minFloorY = 0;
      const maxFloorY = (m.config.K - 1) * LEVEL_HEIGHT;

      if (nearLad && (climbUp || climbDown)) {
        const curIdx = cellIndex(p.cellX, p.cellY, p.cellZ, m.config.M, m.config.N);
        const mask = m.passages[curIdx];
        const climbSpeed = 2.65;
        if (climbUp && ((mask & DIR_PZ) !== 0 || p.worldY < (nearLad.z + 1) * LEVEL_HEIGHT - 0.05)) {
          const ceilLimit = (mask & DIR_PZ) !== 0 ? (p.cellZ + 1) * LEVEL_HEIGHT : p.cellZ * LEVEL_HEIGHT;
          p.worldY = Math.min(maxFloorY, Math.max(p.worldY, Math.min(ceilLimit, p.worldY + climbSpeed * dt)));
          moved = true;
        }
        if (climbDown && ((mask & DIR_NZ) !== 0 || p.worldY > p.cellZ * LEVEL_HEIGHT + 0.05)) {
          const floorLimit = (mask & DIR_NZ) !== 0 ? (p.cellZ - 1) * LEVEL_HEIGHT : p.cellZ * LEVEL_HEIGHT;
          p.worldY = Math.max(minFloorY, Math.min(p.worldY, Math.max(floorLimit, p.worldY - climbSpeed * dt)));
          moved = true;
        }
      } else {
        // Gently settle player flush onto current floor level when not climbing
        const targetFloor = p.cellZ * LEVEL_HEIGHT;
        if (Math.abs(p.worldY - targetFloor) > 0.01) {
          p.worldY = THREE.MathUtils.damp(p.worldY, targetFloor, 9, dt);
        } else {
          p.worldY = targetFloor;
        }
      }

      // Sync discrete cell coordinates
      const cell = worldToCell(p.worldX, p.worldY, p.worldZ, m.config.M, m.config.N, m.config.K);
      const cellChanged = cell.x !== p.cellX || cell.y !== p.cellY || cell.z !== p.cellZ;
      p.cellX = cell.x;
      p.cellY = cell.y;
      p.cellZ = cell.z;

      // Update camera transform
      camera.position.set(p.worldX, p.worldY + EYE_HEIGHT, p.worldZ);
      camera.rotation.y = p.yaw;
      camera.rotation.x = p.pitch;

      // Animate doors smoothly
      for (const db of doorBundlesRef.current) {
        const st = doorStatesRef.current[db.data.id];
        const target = st && st.isOpen ? 1 : 0;
        db.openProgress = THREE.MathUtils.damp(db.openProgress, target, 8.5, dt);

        if (db.isSliding && db.leftPanel && db.rightPanel) {
          const slide = db.openProgress * DOOR_WIDTH * 0.46;
          db.leftPanel.position.x = -DOOR_WIDTH / 4 - slide;
          db.rightPanel.position.x = DOOR_WIDTH / 4 + slide;
        } else if (db.hingeGroup) {
          db.hingeGroup.rotation.y = -db.openProgress * Math.PI * 0.48;
        }

        if (db.indicatorMat && db.data.lockId !== null) {
          const lockedNow = st ? st.isLocked : db.data.initialLocked;
          db.indicatorMat.emissiveIntensity = lockedNow ? 1.15 : 0.15;
          db.indicatorMat.opacity = 1;
        }
      }

      // Animate & pickup keys
      for (const kb of keyBundlesRef.current) {
        if (collectedKeysRef.current.has(kb.lockId)) {
          kb.group.visible = false;
          continue;
        }
        kb.group.rotation.y = clockTime * 1.9;
        kb.group.position.y = kb.baseY + Math.sin(clockTime * 3.1 + kb.lockId) * 0.08;

        if (kb.z === p.cellZ && Math.hypot(p.worldX - kb.wx, p.worldZ - kb.wz) < 0.85) {
          kb.group.visible = false;
          onPickupKeyRef.current(kb.lockId);
        }
      }

      // Rotate exit portal ring gently
      if (exitRingRef.current) {
        exitRingRef.current.rotation.y = clockTime * 0.9;
      }

      // Victory check
      if (
        !isVictoryRef.current &&
        p.cellX === m.exit.x &&
        p.cellY === m.exit.y &&
        p.cellZ === m.exit.z
      ) {
        onReachExitRef.current();
      }

      // Contextual interaction prompt
      const doorNear = findNearestInteractableDoor();
      let nextPrompt: InteractionPrompt | null = null;
      if (doorNear) {
        const st = doorStatesRef.current[doorNear.data.id];
        if (st && st.isLocked && doorNear.data.lockId !== null) {
          const spec = getLockSpec(doorNear.data.lockId, m.keys.length);
          const hasKey = collectedKeysRef.current.has(doorNear.data.lockId);
          nextPrompt = {
            label: hasKey ? `Space — отпереть (${spec.label} ${spec.code})` : `Заперто · нужен ключ ${spec.code}`,
            sublabel: hasKey ? 'или клик мышью' : `Найдите ${spec.label.toLowerCase()} ключ`,
            accentHex: spec.hex,
            doorId: doorNear.data.id,
          };
        } else {
          nextPrompt = {
            label: st && st.isOpen ? 'Space — закрыть дверь' : 'Space — открыть дверь',
            sublabel: 'или клик мышью',
            doorId: doorNear.data.id,
          };
        }
      } else if (nearLad) {
        const parts: string[] = [];
        const cIdx = cellIndex(p.cellX, p.cellY, p.cellZ, m.config.M, m.config.N);
        const cMask = m.passages[cIdx];
        if ((cMask & DIR_PZ) !== 0) parts.push('E — вверх');
        if ((cMask & DIR_NZ) !== 0) parts.push('Q — вниз');
        if (parts.length > 0) {
          nextPrompt = {
            label: `Лестница: ${parts.join(' · ')}`,
          };
        }
      }

      const prevLabel = activePromptRef.current?.label ?? null;
      if ((nextPrompt?.label ?? null) !== prevLabel) {
        activePromptRef.current = nextPrompt;
        onPromptChangeRef.current(nextPrompt);
      }

      // Sync React HUD state gently (~10 Hz or immediately on cell change)
      if (cellChanged || (moved && now - lastReactSync > 120)) {
        lastReactSync = now;
        onPlayerSyncRef.current({ ...p });
      }

      // Recenter streaming 3D window when player walks far from window center on huge mazes
      if (m.config.M * m.config.N * m.config.K > 2500) {
        const wc = windowCenterRef.current;
        if (Math.abs(p.cellX - wc.x) >= 5 || Math.abs(p.cellY - wc.y) >= 5 || Math.abs(p.cellZ - wc.z) >= 1) {
          const nextWc = { x: p.cellX, y: p.cellY, z: p.cellZ };
          windowCenterRef.current = nextWc;
          setWindowCenter(nextWc);
        }
      }

      renderer.render(scene, camera);

      if (isSoftwareGl) {
        afterDraw(() => tick(performance.now()));
      } else {
        frameId = requestAnimationFrame(tick);
      }
    };

    frameId = requestAnimationFrame(tick);

    return () => {
      disposed = true;
      cancelAnimationFrame(frameId);
      clearTimeout(frameId);
      ro.disconnect();
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      renderer.domElement.removeEventListener('mousedown', onMouseDown);
      renderer.domElement.removeEventListener('webglcontextlost', handleContextLost);
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('mouseup', onMouseUp);

      if (mazeGroupRef.current) {
        disposeGroup(mazeGroupRef.current);
        mazeGroupRef.current = null;
      }
      if (texCleanupRef.current) {
        texCleanupRef.current();
        texCleanupRef.current = null;
      }
      sceneRef.current = null;
      rendererRef.current = null;
      cameraRef.current = null;
      flashlightRef.current = null;
      solutionGroupRef.current = null;
      envTex.dispose();
      renderer.dispose();
    };
  }, [playerRef]);

  return (
    <div
      ref={mountRef}
      className="relative w-full h-full cursor-grab active:cursor-grabbing"
      aria-label="3D вид лабиринта от первого лица"
    />
  );
};
