import * as THREE from 'three';
import { MazeTheme } from './types';

export interface ThemeTextureSet {
  wallMap: THREE.CanvasTexture;
  wallBump: THREE.CanvasTexture;
  floorMap: THREE.CanvasTexture;
  floorBump: THREE.CanvasTexture;
  ceilingMap: THREE.CanvasTexture;
  doorMap: THREE.CanvasTexture;
  doorBump: THREE.CanvasTexture;
  dispose: () => void;
}

function seededRand(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function makeCanvas(size = 512): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d')!;
  return [c, ctx];
}

function finalizeTexture(
  canvas: HTMLCanvasElement,
  isColor: boolean,
  anisotropy: number,
  repeatX = 1,
  repeatY = 1,
): THREE.CanvasTexture {
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(repeatX, repeatY);
  tex.anisotropy = Math.max(1, anisotropy);
  tex.colorSpace = isColor ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function buildTunnelTextures(anisotropy: number): ThemeTextureSet {
  const size = 512;
  const rand = seededRand(101);

  // Wall albedo: sleek alien-ship composite hull panels with subtle seam grooves & recessed light trim
  const [wc, wctx] = makeCanvas(size);
  const [wb, wbctx] = makeCanvas(size);

  const grad = wctx.createLinearGradient(0, 0, 0, size);
  grad.addColorStop(0, '#364456');
  grad.addColorStop(0.5, '#415064');
  grad.addColorStop(1, '#2B3646');
  wctx.fillStyle = grad;
  wctx.fillRect(0, 0, size, size);

  wbctx.fillStyle = '#808080';
  wbctx.fillRect(0, 0, size, size);

  // Brushed horizontal metal streaks
  for (let i = 0; i < 650; i++) {
    const y = rand() * size;
    const x = rand() * size;
    const len = 30 + rand() * 140;
    const alpha = 0.02 + rand() * 0.045;
    wctx.fillStyle = rand() > 0.5 ? `rgba(210,230,255,${alpha})` : `rgba(10,18,28,${alpha})`;
    wctx.fillRect(x, y, len, 1 + rand());
  }

  // Curved biomechanical/sci-fi panel seams
  wctx.strokeStyle = '#141B24';
  wctx.lineWidth = 4;
  wbctx.strokeStyle = '#202020';
  wbctx.lineWidth = 6;
  const rows = [0, 128, 256, 384, 512];
  for (const ry of rows) {
    wctx.beginPath();
    wctx.moveTo(0, ry);
    wctx.lineTo(size, ry);
    wctx.stroke();
    wbctx.beginPath();
    wbctx.moveTo(0, ry);
    wbctx.lineTo(size, ry);
    wbctx.stroke();
  }
  const cols = [0, 256, 512];
  for (const cx of cols) {
    wctx.beginPath();
    wctx.moveTo(cx, 0);
    wctx.lineTo(cx, size);
    wctx.stroke();
    wbctx.beginPath();
    wbctx.moveTo(cx, 0);
    wbctx.lineTo(cx, size);
    wbctx.stroke();
  }

  // Hexagonal subtle recess patches
  const drawBevelRect = (x: number, y: number, w: number, h: number) => {
    wctx.fillStyle = 'rgba(255,255,255,0.035)';
    wctx.fillRect(x, y, w, h);
    wctx.strokeStyle = 'rgba(180,210,240,0.14)';
    wctx.lineWidth = 2;
    wctx.strokeRect(x + 2, y + 2, w - 4, h - 4);
    wbctx.fillStyle = '#A8A8A8';
    wbctx.fillRect(x + 4, y + 4, w - 8, h - 8);
  };
  drawBevelRect(18, 146, 220, 92);
  drawBevelRect(274, 146, 220, 92);
  drawBevelRect(18, 274, 220, 92);
  drawBevelRect(274, 274, 220, 92);

  // Thin teal guide stripe near lower hull
  wctx.fillStyle = '#1D3342';
  wctx.fillRect(0, 412, size, 16);
  wctx.fillStyle = '#38BDF8';
  wctx.fillRect(0, 417, size, 5);

  // Fastener dots along panel edges
  for (const y of [140, 248, 268, 376]) {
    for (let x = 22; x < size; x += 56) {
      wctx.fillStyle = '#1B2531';
      wctx.beginPath();
      wctx.arc(x, y, 2.8, 0, Math.PI * 2);
      wctx.fill();
      wbctx.fillStyle = '#DCDCDC';
      wbctx.beginPath();
      wbctx.arc(x, y, 2.8, 0, Math.PI * 2);
      wbctx.fill();
    }
  }

  // Floor: hex-grid composite deck plating
  const [fc, fctx] = makeCanvas(size);
  const [fb, fbctx] = makeCanvas(size);
  fctx.fillStyle = '#202833';
  fctx.fillRect(0, 0, size, size);
  fbctx.fillStyle = '#404040';
  fbctx.fillRect(0, 0, size, size);

  const step = 64;
  for (let y = 0; y < size; y += step) {
    for (let x = 0; x < size; x += step) {
      const shade = 38 + Math.floor(rand() * 14);
      fctx.fillStyle = `rgb(${shade}, ${shade + 8}, ${shade + 18})`;
      fctx.fillRect(x + 3, y + 3, step - 6, step - 6);
      fctx.strokeStyle = '#121820';
      fctx.lineWidth = 3;
      fctx.strokeRect(x + 1, y + 1, step - 2, step - 2);

      // Subtle inner tread bars
      fctx.fillStyle = 'rgba(130, 170, 200, 0.08)';
      fctx.fillRect(x + 12, y + 14, step - 24, 5);
      fctx.fillRect(x + 12, y + 30, step - 24, 5);
      fctx.fillRect(x + 12, y + 46, step - 24, 5);

      fbctx.fillStyle = '#9C9C9C';
      fbctx.fillRect(x + 4, y + 4, step - 8, step - 8);
      fbctx.fillStyle = '#C8C8C8';
      fbctx.fillRect(x + 12, y + 14, step - 24, 5);
      fbctx.fillRect(x + 12, y + 30, step - 24, 5);
      fbctx.fillRect(x + 12, y + 46, step - 24, 5);
    }
  }
  // Subtle deck cross seam glow
  fctx.strokeStyle = 'rgba(56, 189, 248, 0.25)';
  fctx.lineWidth = 2;
  fctx.strokeRect(8, 8, size - 16, size - 16);

  // Ceiling: dark ribbed hull vault
  const [cc, cctx] = makeCanvas(size);
  cctx.fillStyle = '#1D2633';
  cctx.fillRect(0, 0, size, size);
  for (let y = 0; y < size; y += 64) {
    cctx.fillStyle = '#293546';
    cctx.fillRect(0, y + 6, size, 28);
    cctx.fillStyle = '#151D27';
    cctx.fillRect(0, y + 38, size, 20);
  }

  // Door: ribbed alien airlock hatch
  const [dc, dctx] = makeCanvas(size);
  const [db, dbctx] = makeCanvas(size);
  dctx.fillStyle = '#384658';
  dctx.fillRect(0, 0, size, size);
  dbctx.fillStyle = '#808080';
  dbctx.fillRect(0, 0, size, size);
  // Diagonal hazard-free chevron ribbing
  dctx.strokeStyle = '#1E2836';
  dctx.lineWidth = 8;
  dbctx.strokeStyle = '#303030';
  dbctx.lineWidth = 10;
  for (let i = -size; i < size * 2; i += 64) {
    dctx.beginPath();
    dctx.moveTo(0, i);
    dctx.lineTo(size, i + 128);
    dctx.stroke();
    dbctx.beginPath();
    dbctx.moveTo(0, i);
    dbctx.lineTo(size, i + 128);
    dbctx.stroke();
  }
  dctx.strokeStyle = '#6B829E';
  dctx.lineWidth = 10;
  dctx.strokeRect(18, 18, size - 36, size - 36);
  dctx.fillStyle = '#1B2532';
  dctx.fillRect(size * 0.2, size * 0.36, size * 0.6, size * 0.14);
  dctx.fillStyle = 'rgba(186, 230, 253, 0.25)';
  dctx.fillRect(size * 0.24, size * 0.39, size * 0.52, size * 0.08);

  const wallMap = finalizeTexture(wc, true, anisotropy);
  const wallBump = finalizeTexture(wb, false, anisotropy);
  const floorMap = finalizeTexture(fc, true, anisotropy);
  const floorBump = finalizeTexture(fb, false, anisotropy);
  const ceilingMap = finalizeTexture(cc, true, anisotropy);
  const doorMap = finalizeTexture(dc, true, anisotropy);
  const doorBump = finalizeTexture(db, false, anisotropy);

  return {
    wallMap,
    wallBump,
    floorMap,
    floorBump,
    ceilingMap,
    doorMap,
    doorBump,
    dispose: () => {
      wallMap.dispose();
      wallBump.dispose();
      floorMap.dispose();
      floorBump.dispose();
      ceilingMap.dispose();
      doorMap.dispose();
      doorBump.dispose();
    },
  };
}

function buildBrickTextures(anisotropy: number): ThemeTextureSet {
  const size = 512;
  const rand = seededRand(202);

  // Wall: warm aged subterranean masonry running-bond brick
  const [wc, wctx] = makeCanvas(size);
  const [wb, wbctx] = makeCanvas(size);

  // Mortar background
  wctx.fillStyle = '#3B342D';
  wctx.fillRect(0, 0, size, size);
  wbctx.fillStyle = '#262626';
  wbctx.fillRect(0, 0, size, size);

  const rows = 10;
  const cols = 4;
  const brickH = size / rows;
  const brickW = size / cols;
  const mortar = 5;

  for (let r = 0; r < rows; r++) {
    const offset = r % 2 === 1 ? brickW / 2 : 0;
    for (let c = -1; c <= cols; c++) {
      const bx = c * brickW + offset;
      const by = r * brickH;
      // Rich earthy brick tones with cellar age variation
      const baseR = 112 + Math.floor(rand() * 44);
      const baseG = 58 + Math.floor(rand() * 28);
      const baseB = 42 + Math.floor(rand() * 20);
      const darken = rand() > 0.85 ? 0.72 : 1.0;

      wctx.fillStyle = `rgb(${Math.round(baseR * darken)}, ${Math.round(baseG * darken)}, ${Math.round(baseB * darken)})`;
      wctx.fillRect(bx + mortar * 0.5, by + mortar * 0.5, brickW - mortar, brickH - mortar);

      // Subtle top highlight / bottom shadow for depth
      wctx.fillStyle = 'rgba(255,220,185,0.08)';
      wctx.fillRect(bx + mortar * 0.5, by + mortar * 0.5, brickW - mortar, 5);
      wctx.fillStyle = 'rgba(0,0,0,0.18)';
      wctx.fillRect(bx + mortar * 0.5, by + brickH - mortar * 0.5 - 5, brickW - mortar, 5);

      const bumpVal = 155 + Math.floor(rand() * 70);
      wbctx.fillStyle = `rgb(${bumpVal},${bumpVal},${bumpVal})`;
      wbctx.fillRect(bx + mortar * 0.5, by + mortar * 0.5, brickW - mortar, brickH - mortar);

      // Speckled surface grain on brick
      for (let s = 0; s < 14; s++) {
        const sx = bx + mortar + rand() * (brickW - mortar * 2);
        const sy = by + mortar + rand() * (brickH - mortar * 2);
        wctx.fillStyle = rand() > 0.5 ? 'rgba(0,0,0,0.14)' : 'rgba(220,180,150,0.1)';
        wctx.fillRect(sx, sy, 3 + rand() * 5, 2 + rand() * 4);
      }
    }
  }

  // Slight dampness gradient near bottom of cellar wall
  const damp = wctx.createLinearGradient(0, size * 0.65, 0, size);
  damp.addColorStop(0, 'rgba(20,24,18,0)');
  damp.addColorStop(1, 'rgba(18,20,14,0.45)');
  wctx.fillStyle = damp;
  wctx.fillRect(0, size * 0.65, size, size * 0.35);

  // Floor: cellar stone flagstones
  const [fc, fctx] = makeCanvas(size);
  const [fb, fbctx] = makeCanvas(size);
  fctx.fillStyle = '#25211D';
  fctx.fillRect(0, 0, size, size);
  fbctx.fillStyle = '#282828';
  fbctx.fillRect(0, 0, size, size);

  const tiles = 4;
  const tileS = size / tiles;
  for (let ty = 0; ty < tiles; ty++) {
    for (let tx = 0; tx < tiles; tx++) {
      const sh = 66 + Math.floor(rand() * 24);
      fctx.fillStyle = `rgb(${sh + 6}, ${sh + 2}, ${sh - 4})`;
      fctx.fillRect(tx * tileS + 4, ty * tileS + 4, tileS - 8, tileS - 8);
      for (let g = 0; g < 35; g++) {
        fctx.fillStyle = rand() > 0.5 ? 'rgba(255,245,230,0.06)' : 'rgba(0,0,0,0.1)';
        fctx.fillRect(
          tx * tileS + 6 + rand() * (tileS - 18),
          ty * tileS + 6 + rand() * (tileS - 18),
          4 + rand() * 14,
          4 + rand() * 10,
        );
      }
      const bv = 140 + Math.floor(rand() * 65);
      fbctx.fillStyle = `rgb(${bv},${bv},${bv})`;
      fbctx.fillRect(tx * tileS + 5, ty * tileS + 5, tileS - 10, tileS - 10);
    }
  }

  // Ceiling: dark masonry / aged timber beams
  const [cc, cctx] = makeCanvas(size);
  cctx.fillStyle = '#332A23';
  cctx.fillRect(0, 0, size, size);
  for (let y = 0; y < size; y += 64) {
    cctx.fillStyle = '#271F19';
    cctx.fillRect(0, y, size, 12);
    cctx.fillStyle = 'rgba(255,220,180,0.04)';
    cctx.fillRect(0, y + 12, size, 6);
  }

  // Door: heavy iron-banded oak plank door
  const [dc, dctx] = makeCanvas(size);
  const [db, dbctx] = makeCanvas(size);
  dctx.fillStyle = '#533520';
  dctx.fillRect(0, 0, size, size);
  dbctx.fillStyle = '#7A7A7A';
  dbctx.fillRect(0, 0, size, size);

  const planks = 6;
  const pw = size / planks;
  for (let i = 0; i < planks; i++) {
    const shade = 72 + Math.floor(rand() * 24);
    dctx.fillStyle = `rgb(${shade + 18}, ${Math.round(shade * 0.72)}, ${Math.round(shade * 0.42)})`;
    dctx.fillRect(i * pw + 2, 0, pw - 4, size);
    dctx.fillStyle = '#23140A';
    dctx.fillRect(i * pw, 0, 3, size);
    dbctx.fillStyle = '#202020';
    dbctx.fillRect(i * pw, 0, 4, size);
    for (let g = 0; g < 16; g++) {
      dctx.fillStyle = 'rgba(30,15,5,0.12)';
      dctx.fillRect(i * pw + rand() * pw, 0, 2, size);
    }
  }
  // Iron straps & studs
  dctx.fillStyle = '#26292E';
  dbctx.fillStyle = '#E0E0E0';
  for (const sy of [92, 246, 404]) {
    dctx.fillRect(0, sy, size, 26);
    dbctx.fillRect(0, sy, size, 26);
    for (let sx = 28; sx < size; sx += 76) {
      dctx.fillStyle = '#4B5563';
      dctx.beginPath();
      dctx.arc(sx, sy + 13, 5, 0, Math.PI * 2);
      dctx.fill();
      dctx.fillStyle = '#26292E';
    }
  }
  // Ring handle plate
  dctx.strokeStyle = '#9CA3AF';
  dctx.lineWidth = 10;
  dctx.beginPath();
  dctx.arc(size * 0.8, size * 0.56, 22, 0, Math.PI * 2);
  dctx.stroke();

  const wallMap = finalizeTexture(wc, true, anisotropy);
  const wallBump = finalizeTexture(wb, false, anisotropy);
  const floorMap = finalizeTexture(fc, true, anisotropy);
  const floorBump = finalizeTexture(fb, false, anisotropy);
  const ceilingMap = finalizeTexture(cc, true, anisotropy);
  const doorMap = finalizeTexture(dc, true, anisotropy);
  const doorBump = finalizeTexture(db, false, anisotropy);

  return {
    wallMap,
    wallBump,
    floorMap,
    floorBump,
    ceilingMap,
    doorMap,
    doorBump,
    dispose: () => {
      wallMap.dispose();
      wallBump.dispose();
      floorMap.dispose();
      floorBump.dispose();
      ceilingMap.dispose();
      doorMap.dispose();
      doorBump.dispose();
    },
  };
}

function buildHedgeTextures(anisotropy: number): ThemeTextureSet {
  const size = 512;
  const rand = seededRand(303);

  // Wall: dense trimmed boxwood/privet hedge foliage
  const [wc, wctx] = makeCanvas(size);
  const [wb, wbctx] = makeCanvas(size);

  wctx.fillStyle = '#1B381B';
  wctx.fillRect(0, 0, size, size);
  wbctx.fillStyle = '#202020';
  wbctx.fillRect(0, 0, size, size);

  const leafColors = [
    '#1F4220',
    '#285426',
    '#32682B',
    '#3D7A32',
    '#4A8B3A',
    '#5C9B44',
    '#234A22',
    '#35602B',
  ];

  // Layered leaves (tiled with wrapping across edges so seams vanish)
  for (let i = 0; i < 3400; i++) {
    const x = rand() * size;
    const y = rand() * size;
    const rx = 5 + rand() * 11;
    const ry = 3 + rand() * 6;
    const rot = rand() * Math.PI * 2;
    const color = leafColors[Math.floor(rand() * leafColors.length)];
    const bump = 100 + Math.floor(rand() * 155);

    const drawLeaf = (ox: number, oy: number) => {
      wctx.save();
      wctx.translate(x + ox, y + oy);
      wctx.rotate(rot);
      wctx.fillStyle = color;
      wctx.beginPath();
      wctx.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2);
      wctx.fill();
      wctx.restore();

      wbctx.save();
      wbctx.translate(x + ox, y + oy);
      wbctx.rotate(rot);
      wbctx.fillStyle = `rgb(${bump},${bump},${bump})`;
      wbctx.beginPath();
      wbctx.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2);
      wbctx.fill();
      wbctx.restore();
    };

    drawLeaf(0, 0);
    if (x < 16) drawLeaf(size, 0);
    if (x > size - 16) drawLeaf(-size, 0);
    if (y < 16) drawLeaf(0, size);
    if (y > size - 16) drawLeaf(0, -size);
  }

  // Slight sunlit top-edge highlight / base shade
  const shad = wctx.createLinearGradient(0, 0, 0, size);
  shad.addColorStop(0, 'rgba(215,245,165,0.14)');
  shad.addColorStop(0.6, 'rgba(0,0,0,0)');
  shad.addColorStop(1, 'rgba(10,24,10,0.38)');
  wctx.fillStyle = shad;
  wctx.fillRect(0, 0, size, size);

  // Floor: warm sunlit garden gravel & stepping stones
  const [fc, fctx] = makeCanvas(size);
  const [fb, fbctx] = makeCanvas(size);
  fctx.fillStyle = '#B8AD95';
  fctx.fillRect(0, 0, size, size);
  fbctx.fillStyle = '#707070';
  fbctx.fillRect(0, 0, size, size);

  // Gravel pebbles
  for (let i = 0; i < 4200; i++) {
    const x = rand() * size;
    const y = rand() * size;
    const r = 1 + rand() * 3.2;
    const sh = 140 + Math.floor(rand() * 75);
    fctx.fillStyle = `rgb(${sh + 10}, ${sh + 3}, ${sh - 12})`;
    fctx.fillRect(x, y, r, r);
    const bv = 90 + Math.floor(rand() * 110);
    fbctx.fillStyle = `rgb(${bv},${bv},${bv})`;
    fbctx.fillRect(x, y, r, r);
  }
  // Inset pale limestone flagstones
  const stones = [
    [52, 52, 175, 165],
    [262, 68, 195, 150],
    [68, 258, 190, 192],
    [288, 268, 170, 184],
  ];
  for (const [sx, sy, sw, sh] of stones) {
    fctx.fillStyle = '#C9C2B2';
    fctx.fillRect(sx, sy, sw, sh);
    fctx.strokeStyle = 'rgba(70,65,50,0.35)';
    fctx.lineWidth = 4;
    fctx.strokeRect(sx, sy, sw, sh);
    fbctx.fillStyle = '#DCDCDC';
    fbctx.fillRect(sx + 2, sy + 2, sw - 4, sh - 4);
  }

  // Ceiling (unused outdoors for hedge, kept neutral)
  const [cc, cctx] = makeCanvas(64);
  cctx.fillStyle = '#86B8DC';
  cctx.fillRect(0, 0, 64, 64);

  // Door: classic cedar garden lattice gate
  const [dc, dctx] = makeCanvas(size);
  const [db, dbctx] = makeCanvas(size);
  dctx.fillStyle = '#6E4B2F';
  dctx.fillRect(0, 0, size, size);
  dbctx.fillStyle = '#707070';
  dbctx.fillRect(0, 0, size, size);

  for (let i = 0; i < 8; i++) {
    const px = i * 64;
    dctx.fillStyle = i % 2 === 0 ? '#7E5637' : '#734D30';
    dctx.fillRect(px + 4, 8, 56, size - 16);
    dbctx.fillStyle = '#B8B8B8';
    dbctx.fillRect(px + 4, 8, 56, size - 16);
  }
  // Cross brace rails
  dctx.fillStyle = '#563822';
  dctx.fillRect(0, 64, size, 40);
  dctx.fillRect(0, 408, size, 40);
  dctx.save();
  dctx.translate(size / 2, size / 2);
  dctx.rotate(-0.68);
  dctx.fillRect(-size * 0.7, -18, size * 1.4, 36);
  dctx.restore();
  dctx.strokeStyle = '#3D2716';
  dctx.lineWidth = 14;
  dctx.strokeRect(7, 7, size - 14, size - 14);

  const wallMap = finalizeTexture(wc, true, anisotropy);
  const wallBump = finalizeTexture(wb, false, anisotropy);
  const floorMap = finalizeTexture(fc, true, anisotropy);
  const floorBump = finalizeTexture(fb, false, anisotropy);
  const ceilingMap = finalizeTexture(cc, true, anisotropy);
  const doorMap = finalizeTexture(dc, true, anisotropy);
  const doorBump = finalizeTexture(db, false, anisotropy);

  return {
    wallMap,
    wallBump,
    floorMap,
    floorBump,
    ceilingMap,
    doorMap,
    doorBump,
    dispose: () => {
      wallMap.dispose();
      wallBump.dispose();
      floorMap.dispose();
      floorBump.dispose();
      ceilingMap.dispose();
      doorMap.dispose();
      doorBump.dispose();
    },
  };
}

export function createThemeTextures(theme: MazeTheme, anisotropy: number): ThemeTextureSet {
  if (theme === 'brick') return buildBrickTextures(anisotropy);
  if (theme === 'hedge') return buildHedgeTextures(anisotropy);
  return buildTunnelTextures(anisotropy);
}
