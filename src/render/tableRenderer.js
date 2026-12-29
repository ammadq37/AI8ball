import { BALL_COLORS } from '../data/catalog.js';
import {
  BALL_RADIUS,
  CORNER_GAP,
  DEFAULT_TABLE_GEOMETRY,
  FOOT_SPOT,
  HEAD_SPOT,
  HEAD_STRING_X,
  HX,
  HY,
  SIDE_HALF
} from '../physics/constants.js';
import { quatRotateVec3 } from '../physics/quat.js';

const RAIL_THICKNESS_M = 0.165; // Hardwood rail frame thickness in meters
const FRAME_MARGIN_X = 0.10;
const FRAME_MARGIN_Y = 0.10;

// 6 Aramith Pro-Cup style red spin dots on the cue ball (body space unit vectors)
const CUE_DOT_AXES = [
  [1, 0, 0],
  [-1, 0, 0],
  [0, 1, 0],
  [0, -1, 0],
  [0, 0, 1],
  [0, 0, -1]
];

function hexToRgb(hex) {
  const clean = hex.replace('#', '');
  const num = parseInt(clean, 16);
  return [(num >> 16) & 255, (num >> 8) & 255, num & 255];
}

function clampByte(v) {
  return v < 0 ? 0 : v > 255 ? 255 : v | 0;
}

export class TableRenderer {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.dpr = 1;
    this.cssW = 800;
    this.cssH = 440;
    this.scale = 300;
    this.originX = 400;
    this.originY = 220;
    this.tableCache = null;
    this.tableCacheKey = '';
    this.sphereCache = null;
    this.sphereCachePxR = 0;
    this.stripeSpriteCanvas = document.createElement('canvas');
    this.stripeSpriteCtx = this.stripeSpriteCanvas.getContext('2d');
    this.geometry = DEFAULT_TABLE_GEOMETRY;
  }

  resize(cssWidth, cssHeight) {
    const w = Math.max(260, Math.floor(cssWidth));
    const h = Math.max(200, Math.floor(cssHeight));
    const dpr = Math.min(window.devicePixelRatio || 1, 2);

    this.cssW = w;
    this.cssH = h;
    this.dpr = dpr;
    this.canvas.width = Math.round(w * dpr);
    this.canvas.height = Math.round(h * dpr);

    // Total table outer span in meters
    const spanX = (HX + RAIL_THICKNESS_M + FRAME_MARGIN_X) * 2;
    const spanY = (HY + RAIL_THICKNESS_M + FRAME_MARGIN_Y) * 2;
    this.scale = Math.min(w / spanX, h / spanY);
    this.originX = w * 0.5;
    this.originY = h * 0.5;

    const ballDevicePxR = Math.max(8, Math.round(BALL_RADIUS * this.scale * dpr));
    if (this.sphereCachePxR !== ballDevicePxR) {
      this.buildSphereCache(ballDevicePxR);
    }
    this.tableCache = null;
  }

  /**
   * World right-handed (+x right, +y up) -> CSS canvas coords (+x right, +y down)
   */
  worldToScreen(wx, wy) {
    return {
      x: this.originX + wx * this.scale,
      y: this.originY - wy * this.scale
    };
  }

  screenToWorld(sx, sy) {
    return {
      x: (sx - this.originX) / this.scale,
      y: -(sy - this.originY) / this.scale
    };
  }

  /**
   * Precomputes unit sphere normal, Lambertian dual-lamp shading, and Fresnel rim
   * once per resize so 3D quaternion-rotated striped balls render crisply at 60fps.
   */
  buildSphereCache(pxR) {
    this.sphereCachePxR = pxR;
    const size = pxR * 2 + 2;
    const cx = size * 0.5;
    const cy = size * 0.5;
    const count = size * size;
    const nx = new Float32Array(count);
    const ny = new Float32Array(count);
    const nz = new Float32Array(count);
    const inside = new Float32Array(count); // antialiased coverage [0..1]
    const light = new Float32Array(count);
    const spec = new Float32Array(count);

    // Overhead warm dual-lamp lighting normalized
    const l1x = -0.34, l1y = 0.38, l1z = 0.86;
    const l2x = 0.36, l2y = -0.25, l2z = 0.90;

    for (let py = 0; py < size; py++) {
      for (let px = 0; px < size; px++) {
        const i = py * size + px;
        const x = (px + 0.5 - cx) / pxR;
        // Flip y because screen y goes down while world y goes up
        const y = -(py + 0.5 - cy) / pxR;
        const dSq = x * x + y * y;
        const dist = Math.sqrt(dSq);
        const cov = Math.max(0, Math.min(1, (pxR + 0.65 - dist * pxR) / 1.15));
        inside[i] = cov;
        if (cov <= 0) continue;

        const z = dSq < 1 ? Math.sqrt(1 - dSq) : 0;
        const inv = dSq > 1 ? 1 / dist : 1;
        const ux = x * inv;
        const uy = y * inv;
        const uz = z;
        nx[i] = ux;
        ny[i] = uy;
        nz[i] = uz;

        const ndl1 = Math.max(0, ux * l1x + uy * l1y + uz * l1z);
        const ndl2 = Math.max(0, ux * l2x + uy * l2y + uz * l2z);
        const fresnel = Math.pow(1 - uz, 2.2) * 0.14;
        light[i] = 0.34 + 0.56 * ndl1 + 0.22 * ndl2 + fresnel;

        // Blinn-Phong specular highlight (viewer along +z)
        const h1x = l1x, h1y = l1y, h1z = l1z + 1;
        const h1l = Math.hypot(h1x, h1y, h1z);
        const s1 = Math.pow(Math.max(0, (ux * h1x + uy * h1y + uz * h1z) / h1l), 46);
        const h2x = l2x, h2y = l2y, h2z = l2z + 1;
        const h2l = Math.hypot(h2x, h2y, h2z);
        const s2 = Math.pow(Math.max(0, (ux * h2x + uy * h2y + uz * h2z) / h2l), 28);
        spec[i] = s1 * 0.85 + s2 * 0.22;
      }
    }

    this.stripeSpriteCanvas.width = size;
    this.stripeSpriteCanvas.height = size;
    this.sphereCache = {
      size,
      pxR,
      nx,
      ny,
      nz,
      inside,
      light,
      spec,
      imgData: this.stripeSpriteCtx.createImageData(size, size),
      ivoryRgb: hexToRgb('#f5f1e6')
    };
  }

  ensureTableCache(cloth) {
    const key = `${this.canvas.width}x${this.canvas.height}:${cloth.id}`;
    if (this.tableCache && this.tableCacheKey === key) return;

    const off = document.createElement('canvas');
    off.width = this.canvas.width;
    off.height = this.canvas.height;
    const ctx = off.getContext('2d');
    ctx.scale(this.dpr, this.dpr);

    this.drawTableLayer(ctx, cloth);
    this.tableCache = off;
    this.tableCacheKey = key;
  }

  drawTableLayer(ctx, cloth) {
    const s = this.scale;
    const ox = this.originX;
    const oy = this.originY;
    const wx = (x) => ox + x * s;
    const wy = (y) => oy - y * s;

    const outerHalfX = HX + RAIL_THICKNESS_M;
    const outerHalfY = HY + RAIL_THICKNESS_M;
    const frameL = wx(-outerHalfX);
    const frameT = wy(outerHalfY);
    const frameW = outerHalfX * 2 * s;
    const frameH = outerHalfY * 2 * s;
    const cornerR = 0.088 * s;

    // 1) Grounded parlor ambient shadow beneath the table
    ctx.save();
    ctx.shadowColor = 'rgba(0, 0, 0, 0.72)';
    ctx.shadowBlur = 46;
    ctx.shadowOffsetY = 20;
    this.roundRect(ctx, frameL, frameT, frameW, frameH, cornerR);
    ctx.fillStyle = cloth.woodDark;
    ctx.fill();
    ctx.restore();

    // 2) Hardwood frame with rich layered grain
    ctx.save();
    this.roundRect(ctx, frameL, frameT, frameW, frameH, cornerR);
    const woodGrad = ctx.createLinearGradient(frameL, frameT, frameL, frameT + frameH);
    woodGrad.addColorStop(0, cloth.woodLight);
    woodGrad.addColorStop(0.28, cloth.woodDark);
    woodGrad.addColorStop(0.7, cloth.woodLight);
    woodGrad.addColorStop(1, cloth.woodDark);
    ctx.fillStyle = woodGrad;
    ctx.fill();

    ctx.clip();
    // Fine horizontal wood grain strokes
    ctx.strokeStyle = cloth.woodGrain;
    for (let i = 0; i < 42; i++) {
      const gy = frameT + (i / 42) * frameH;
      ctx.lineWidth = 0.6 + (i % 3) * 0.6;
      ctx.beginPath();
      ctx.moveTo(frameL, gy);
      ctx.bezierCurveTo(
        frameL + frameW * 0.3,
        gy + Math.sin(i * 1.7) * 5,
        frameL + frameW * 0.68,
        gy - Math.cos(i * 1.3) * 5,
        frameL + frameW,
        gy + Math.sin(i * 0.9) * 3
      );
      ctx.stroke();
    }

    // Inner bevel highlight around hardwood rim
    ctx.strokeStyle = 'rgba(255, 240, 210, 0.14)';
    ctx.lineWidth = 2;
    this.roundRect(ctx, frameL + 2, frameT + 2, frameW - 4, frameH - 4, cornerR - 2);
    ctx.stroke();
    ctx.restore();

    // 3) Cloth recessed bed (slightly extends under pocket mouths so no gap shows)
    const bedPad = 0.068;
    const bedL = wx(-HX - bedPad);
    const bedT = wy(HY + bedPad);
    const bedW = (HX + bedPad) * 2 * s;
    const bedH = (HY + bedPad) * 2 * s;

    ctx.save();
    this.roundRect(ctx, bedL, bedT, bedW, bedH, 0.045 * s);
    ctx.clip();

    // Overhead table lamp radial felt lighting
    const feltGrad = ctx.createRadialGradient(ox, oy - 0.08 * s, 0.05 * s, ox, oy, outerHalfX * 0.98 * s);
    feltGrad.addColorStop(0, cloth.feltLight);
    feltGrad.addColorStop(0.58, cloth.feltMid);
    feltGrad.addColorStop(1, cloth.feltDark);
    ctx.fillStyle = feltGrad;
    ctx.fillRect(bedL, bedT, bedW, bedH);

    // Subtle procedural woven cloth grain
    this.drawClothWeave(ctx, bedL, bedT, bedW, bedH, cloth);

    // Cloth-specific ornamental watermark / crest
    this.drawClothPattern(ctx, ox, oy, s, cloth);

    // Faint authentic chalk dust & break mark wear
    const headScreen = this.worldToScreen(HEAD_SPOT.x, HEAD_SPOT.y);
    const footScreen = this.worldToScreen(FOOT_SPOT.x, FOOT_SPOT.y);
    for (const [cx, cy, r] of [
      [headScreen.x, headScreen.y, 0.075 * s],
      [footScreen.x, footScreen.y, 0.11 * s],
      [ox + 0.18 * s, oy - 0.04 * s, 0.05 * s],
      [ox - 0.25 * s, oy + 0.12 * s, 0.045 * s]
    ]) {
      const chalkG = ctx.createRadialGradient(cx, cy, 0, cx, cy, r);
      chalkG.addColorStop(0, 'rgba(225, 240, 248, 0.06)');
      chalkG.addColorStop(1, 'rgba(225, 240, 248, 0)');
      ctx.fillStyle = chalkG;
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.fill();
    }

    // Head string & table spots
    ctx.strokeStyle = cloth.markingColor;
    ctx.lineWidth = Math.max(1, 0.0028 * s);
    ctx.beginPath();
    ctx.moveTo(wx(HEAD_STRING_X), wy(HY));
    ctx.lineTo(wx(HEAD_STRING_X), wy(-HY));
    ctx.stroke();

    // Small center, head, and foot spot rings
    for (const sp of [HEAD_SPOT, { x: 0, y: 0 }, FOOT_SPOT]) {
      const pt = this.worldToScreen(sp.x, sp.y);
      ctx.fillStyle = cloth.markingColor;
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, Math.max(2.2, 0.007 * s), 0, Math.PI * 2);
      ctx.fill();
      if (sp.x === FOOT_SPOT.x) {
        ctx.strokeStyle = cloth.markingColor;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, Math.max(5, 0.015 * s), 0, Math.PI * 2);
        ctx.stroke();
      }
    }

    // Faint triangular rack outline around foot spot
    ctx.strokeStyle = cloth.markingColor;
    ctx.globalAlpha = 0.35;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(wx(FOOT_SPOT.x - 0.03), wy(0));
    ctx.lineTo(wx(FOOT_SPOT.x + 0.255), wy(0.16));
    ctx.lineTo(wx(FOOT_SPOT.x + 0.255), wy(-0.16));
    ctx.closePath();
    ctx.stroke();
    ctx.globalAlpha = 1;

    ctx.restore();

    // 4) Cushions & tapered jaws rendered cleanly on top of felt
    this.drawCushions(ctx, cloth, s, wx, wy);

    // 5) Corner & side metallic castings + deep leather pocket wells
    this.drawHardwareAndPockets(ctx, cloth, s, wx, wy);

    // 6) Inlaid diamond sights along all four hardwood rails
    this.drawSights(ctx, cloth, s, wx, wy);

    // 7) Subtle inner brass/wood seam line around playing outer rail rim
    ctx.strokeStyle = 'rgba(0, 0, 0, 0.38)';
    ctx.lineWidth = 1.5;
    this.roundRect(ctx, frameL, frameT, frameW, frameH, cornerR);
    ctx.stroke();
  }

  drawClothWeave(ctx, x, y, w, h, cloth) {
    ctx.save();
    // Cross-woven diagonal worsted micro-lines
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.022)';
    ctx.lineWidth = 1;
    const step = cloth.pattern === 'herringbone' ? 9 : 6;
    ctx.beginPath();
    for (let px = x - h; px < x + w + h; px += step) {
      ctx.moveTo(px, y);
      ctx.lineTo(px + h * 0.45, y + h);
    }
    ctx.stroke();

    ctx.strokeStyle = 'rgba(0, 0, 0, 0.038)';
    ctx.beginPath();
    for (let px = x; px < x + w + h; px += step + 1) {
      ctx.moveTo(px, y);
      ctx.lineTo(px - h * 0.45, y + h);
    }
    ctx.stroke();
    ctx.restore();
  }

  drawClothPattern(ctx, ox, oy, s, cloth) {
    ctx.save();
    ctx.strokeStyle = cloth.crestColor;
    ctx.fillStyle = cloth.crestColor;
    ctx.translate(ox, oy);

    if (cloth.pattern === 'diamond-crest') {
      // Elegant center diamond emblem
      const rx = 0.24 * s;
      const ry = 0.16 * s;
      ctx.lineWidth = Math.max(1.2, 0.004 * s);
      ctx.beginPath();
      ctx.moveTo(0, -ry);
      ctx.lineTo(rx, 0);
      ctx.lineTo(0, ry);
      ctx.lineTo(-rx, 0);
      ctx.closePath();
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(0, -ry * 0.65);
      ctx.lineTo(rx * 0.65, 0);
      ctx.lineTo(0, ry * 0.65);
      ctx.lineTo(-rx * 0.65, 0);
      ctx.closePath();
      ctx.stroke();
    } else if (cloth.pattern === 'compass') {
      const r = 0.19 * s;
      ctx.lineWidth = Math.max(1, 0.003 * s);
      ctx.beginPath();
      ctx.arc(0, 0, r, 0, Math.PI * 2);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(0, 0, r * 0.72, 0, Math.PI * 2);
      ctx.stroke();
      for (let i = 0; i < 8; i++) {
        const a = (i * Math.PI) / 4;
        const inner = i % 2 === 0 ? r * 0.18 : r * 0.3;
        const outer = i % 2 === 0 ? r * 1.15 : r * 0.85;
        ctx.beginPath();
        ctx.moveTo(Math.cos(a) * inner, Math.sin(a) * inner);
        ctx.lineTo(Math.cos(a) * outer, Math.sin(a) * outer);
        ctx.stroke();
      }
    } else if (cloth.pattern === 'filigree') {
      ctx.lineWidth = Math.max(1.2, 0.004 * s);
      ctx.beginPath();
      ctx.ellipse(0, 0, 0.34 * s, 0.19 * s, 0, 0, Math.PI * 2);
      ctx.stroke();
      ctx.beginPath();
      ctx.ellipse(0, 0, 0.31 * s, 0.16 * s, 0, 0, Math.PI * 2);
      ctx.stroke();
      ctx.font = `600 ${Math.round(0.068 * s)}px "Playfair Display", Georgia, serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('VIII', 0, 2);
    } else if (cloth.pattern === 'herringbone') {
      const w = 0.22 * s;
      const h = 0.14 * s;
      ctx.lineWidth = Math.max(1.1, 0.003 * s);
      ctx.strokeRect(-w, -h, w * 2, h * 2);
      ctx.beginPath();
      ctx.moveTo(-w * 1.15, 0);
      ctx.lineTo(-w * 0.85, 0);
      ctx.moveTo(w * 0.85, 0);
      ctx.lineTo(w * 1.15, 0);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(0, 0, 0.095 * s, 0, Math.PI * 2);
      ctx.stroke();
    } else {
      // Minimalist subtle center crest ring
      ctx.lineWidth = Math.max(1, 0.0028 * s);
      ctx.beginPath();
      ctx.arc(0, 0, 0.15 * s, 0, Math.PI * 2);
      ctx.stroke();
    }

    ctx.restore();
  }

  drawCushions(ctx, cloth, s, wx, wy) {
    const railDepth = 0.056;

    const railPolys = [
      // Top-left straight cushion
      [
        [-HX + CORNER_GAP, HY],
        [-SIDE_HALF, HY],
        [-SIDE_HALF - 0.013, HY + railDepth],
        [-HX + CORNER_GAP - 0.036, HY + railDepth]
      ],
      // Top-right straight cushion
      [
        [SIDE_HALF, HY],
        [HX - CORNER_GAP, HY],
        [HX - CORNER_GAP + 0.036, HY + railDepth],
        [SIDE_HALF + 0.013, HY + railDepth]
      ],
      // Bottom-left straight cushion
      [
        [-HX + CORNER_GAP, -HY],
        [-SIDE_HALF, -HY],
        [-SIDE_HALF - 0.013, -HY - railDepth],
        [-HX + CORNER_GAP - 0.036, -HY - railDepth]
      ],
      // Bottom-right straight cushion
      [
        [SIDE_HALF, -HY],
        [HX - CORNER_GAP, -HY],
        [HX - CORNER_GAP + 0.036, -HY - railDepth],
        [SIDE_HALF + 0.013, -HY - railDepth]
      ],
      // Left cushion
      [
        [-HX, -HY + CORNER_GAP],
        [-HX, HY - CORNER_GAP],
        [-HX - railDepth, HY - CORNER_GAP + 0.036],
        [-HX - railDepth, -HY + CORNER_GAP - 0.036]
      ],
      // Right cushion
      [
        [HX, -HY + CORNER_GAP],
        [HX, HY - CORNER_GAP],
        [HX + railDepth, HY - CORNER_GAP + 0.036],
        [HX + railDepth, -HY + CORNER_GAP - 0.036]
      ]
    ];

    for (const poly of railPolys) {
      ctx.save();
      ctx.beginPath();
      poly.forEach(([x, y], idx) => {
        if (idx === 0) ctx.moveTo(wx(x), wy(y));
        else ctx.lineTo(wx(x), wy(y));
      });
      ctx.closePath();

      // Cast cushion shadow onto the felt
      ctx.shadowColor = 'rgba(0, 0, 0, 0.45)';
      ctx.shadowBlur = 0.025 * s;
      ctx.fillStyle = cloth.cushionColor;
      ctx.fill();
      ctx.restore();

      // Highlight nose edge facing playing field
      ctx.save();
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.14)';
      ctx.lineWidth = Math.max(1.2, 0.004 * s);
      ctx.beginPath();
      ctx.moveTo(wx(poly[0][0]), wy(poly[0][1]));
      ctx.lineTo(wx(poly[1][0]), wy(poly[1][1]));
      ctx.stroke();

      // Darker outer rail seat shadow
      ctx.strokeStyle = 'rgba(0, 0, 0, 0.42)';
      ctx.lineWidth = Math.max(1.2, 0.004 * s);
      ctx.beginPath();
      ctx.moveTo(wx(poly[2][0]), wy(poly[2][1]));
      ctx.lineTo(wx(poly[3][0]), wy(poly[3][1]));
      ctx.stroke();
      ctx.restore();
    }
  }

  drawHardwareAndPockets(ctx, cloth, s, wx, wy) {
    for (const pocket of this.geometry.pockets) {
      const p = this.worldToScreen(pocket.x, pocket.y);
      const pr = pocket.visualRadius * s;

      // Metallic corner/side plate casting behind the pocket leather
      ctx.save();
      const hwGrad = ctx.createLinearGradient(p.x - pr * 1.4, p.y - pr * 1.4, p.x + pr * 1.4, p.y + pr * 1.4);
      hwGrad.addColorStop(0, cloth.hardwareLight);
      hwGrad.addColorStop(0.5, cloth.hardwareDark);
      hwGrad.addColorStop(1, cloth.hardwareLight);
      ctx.fillStyle = hwGrad;
      ctx.beginPath();
      ctx.arc(p.x, p.y, pr * 1.42, 0, Math.PI * 2);
      ctx.fill();

      // Subtle dark seam between hardware and wood
      ctx.strokeStyle = 'rgba(0,0,0,0.55)';
      ctx.lineWidth = 1.5;
      ctx.stroke();

      // Deep leather collar
      ctx.fillStyle = '#18110c';
      ctx.beginPath();
      ctx.arc(p.x, p.y, pr * 1.15, 0, Math.PI * 2);
      ctx.fill();

      // Inner drop abyss radial gradient
      const abyss = ctx.createRadialGradient(p.x, p.y, pr * 0.15, p.x, p.y, pr * 1.05);
      abyss.addColorStop(0, '#020202');
      abyss.addColorStop(0.75, '#090706');
      abyss.addColorStop(1, '#1d140e');
      ctx.fillStyle = abyss;
      ctx.beginPath();
      ctx.arc(p.x, p.y, pr * 1.02, 0, Math.PI * 2);
      ctx.fill();

      // Small gleaming brass/steel rivets on corner plates
      const rivetR = Math.max(1.5, 0.006 * s);
      const angleBase = pocket.type === 'corner'
        ? Math.atan2(-pocket.y, -pocket.x) + Math.PI
        : (pocket.y > 0 ? -Math.PI / 2 : Math.PI / 2);
      for (const offset of [-0.95, 0.95]) {
        const ra = angleBase + offset;
        const rx = p.x + Math.cos(ra) * pr * 1.28;
        const ry = p.y - Math.sin(ra) * pr * 1.28;
        ctx.fillStyle = 'rgba(255, 245, 215, 0.55)';
        ctx.beginPath();
        ctx.arc(rx, ry, rivetR, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }

    // Touch-up corner wood outer edge framing so castings sit nestled smoothly
    void wx;
    void wy;
  }

  drawSights(ctx, cloth, s, wx, wy) {
    const sightRailOffset = 0.105;
    const sightSize = Math.max(2.6, 0.0085 * s);
    ctx.save();
    ctx.fillStyle = cloth.sightColor;
    ctx.strokeStyle = 'rgba(0,0,0,0.4)';
    ctx.lineWidth = 0.8;

    const drawDiamond = (cx, cy) => {
      ctx.beginPath();
      ctx.moveTo(cx, cy - sightSize);
      ctx.lineTo(cx + sightSize * 0.72, cy);
      ctx.lineTo(cx, cy + sightSize);
      ctx.lineTo(cx - sightSize * 0.72, cy);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    };

    // 3 sights on each half of top & bottom rails (6 per long rail)
    for (const frac of [0.25, 0.5, 0.75]) {
      const lx = -HX + HX * frac;
      const rx = HX * frac;
      drawDiamond(wx(lx), wy(HY + sightRailOffset));
      drawDiamond(wx(rx), wy(HY + sightRailOffset));
      drawDiamond(wx(lx), wy(-HY - sightRailOffset));
      drawDiamond(wx(rx), wy(-HY - sightRailOffset));
    }

    // 3 sights on left & right short rails
    for (const fy of [-0.28, 0, 0.28]) {
      drawDiamond(wx(-HX - sightRailOffset), wy(fy));
      drawDiamond(wx(HX + sightRailOffset), wy(fy));
    }
    ctx.restore();
  }

  roundRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.lineTo(x + w - r, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + r);
    ctx.lineTo(x + w, y + h - r);
    ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
    ctx.lineTo(x + r, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - r);
    ctx.lineTo(x, y + r);
    ctx.quadraticCurveTo(x, y, x + r, y);
    ctx.closePath();
  }

  renderFrame({
    balls,
    cloth,
    cue,
    aimPreview,
    aimAngle,
    power = 0,
    cuePullback = 0,
    cueFollowThrough = 0,
    showCue = false,
    isTargetLegal = true,
    ballInHand = false,
    kitchenOnly = false,
    needsCallPocket = false,
    calledPocketId = null,
    timeSec = 0,
    hoveredPocketId = null
  }) {
    this.ensureTableCache(cloth);
    const ctx = this.ctx;
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);

    // Draw cached table bed
    ctx.drawImage(this.tableCache, 0, 0);

    ctx.scale(this.dpr, this.dpr);

    // 1) Kitchen boundary highlight during break ball-in-hand
    if (ballInHand && kitchenOnly) {
      this.drawKitchenZone(ctx, timeSec);
    }

    // 2) Pocket calling pulse indicators on 8-ball shots
    if (needsCallPocket || calledPocketId !== null) {
      this.drawPocketCallRings(ctx, calledPocketId, hoveredPocketId, needsCallPocket, timeSec);
    }

    // 3) Aim guide line, ghost ball, tangent/spin curve
    if (showCue && aimPreview) {
      this.drawAimOverlay(ctx, aimPreview, isTargetLegal, needsCallPocket);
    }

    // 4) All ball contact shadows first so balls never cast dark shadows onto neighbors
    for (const ball of balls) {
      if (ball.state === 'pocketed') continue;
      this.drawBallShadow(ctx, ball);
    }

    // 5) Render 3D balls (pocketing balls slightly scaled down & tucked beneath rim)
    for (const ball of balls) {
      if (ball.state === 'pocketed') continue;
      this.drawBall3D(ctx, ball);
    }

    // 6) Pulsing ball-in-hand halo ring around cue ball
    if (ballInHand) {
      const cueBall = balls.find((b) => b.id === 0);
      if (cueBall && cueBall.state === 'active') {
        const pt = this.worldToScreen(cueBall.x, cueBall.y);
        const r = BALL_RADIUS * this.scale * (1.55 + Math.sin(timeSec * 5) * 0.14);
        ctx.save();
        ctx.strokeStyle = 'rgba(240, 210, 132, 0.85)';
        ctx.lineWidth = 2;
        ctx.setLineDash([5, 4]);
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, r, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      }
    }

    // 7) Cue stick with smooth pullback & follow-through
    if (showCue) {
      const cueBall = balls.find((b) => b.id === 0);
      if (cueBall && cueBall.state === 'active') {
        this.drawCueStick(ctx, cueBall, cue, aimAngle, power, cuePullback, cueFollowThrough);
      }
    }

    ctx.restore();
  }

  drawKitchenZone(ctx, timeSec) {
    const tl = this.worldToScreen(-HX, HY);
    const br = this.worldToScreen(HEAD_STRING_X, -HY);
    const pulse = 0.05 + 0.025 * Math.sin(timeSec * 3.5);
    ctx.save();
    ctx.fillStyle = `rgba(240, 214, 138, ${pulse})`;
    ctx.fillRect(tl.x, tl.y, br.x - tl.x, br.y - tl.y);
    ctx.strokeStyle = 'rgba(240, 214, 138, 0.42)';
    ctx.lineWidth = 1.5;
    ctx.setLineDash([6, 6]);
    ctx.beginPath();
    ctx.moveTo(br.x, tl.y);
    ctx.lineTo(br.x, br.y);
    ctx.stroke();
    ctx.restore();
  }

  drawPocketCallRings(ctx, calledPocketId, hoveredPocketId, needsCall, timeSec) {
    for (const p of this.geometry.pockets) {
      const isSelected = p.id === calledPocketId;
      const isHovered = p.id === hoveredPocketId;
      if (!needsCall && !isSelected) continue;
      const pt = this.worldToScreen(p.x, p.y);
      const r = p.visualRadius * this.scale * (isSelected ? 1.18 : 1.06 + Math.sin(timeSec * 4 + p.id) * 0.05);
      ctx.save();
      if (isSelected) {
        ctx.strokeStyle = '#f2cd72';
        ctx.lineWidth = 3.2;
        ctx.shadowColor = 'rgba(242, 205, 114, 0.7)';
        ctx.shadowBlur = 12;
      } else if (isHovered) {
        ctx.strokeStyle = 'rgba(255, 240, 195, 0.9)';
        ctx.lineWidth = 2.5;
      } else {
        ctx.strokeStyle = 'rgba(242, 205, 114, 0.42)';
        ctx.lineWidth = 1.6;
        ctx.setLineDash([4, 4]);
      }
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, r, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }
  }

  drawAimOverlay(ctx, preview, isTargetLegal, needsCallPocket) {
    const start = this.worldToScreen(preview.startX, preview.startY);
    const end = this.worldToScreen(preview.visibleEndX ?? preview.ghostX, preview.visibleEndY ?? preview.ghostY);
    const hitWithinRange = preview.hitWithinRange !== false;
    const ghost = this.worldToScreen(preview.ghostX, preview.ghostY);
    const r = BALL_RADIUS * this.scale;

    ctx.save();
    // Primary sightline from cue ball toward ghost ball (capped by cue aim range)
    ctx.lineWidth = 1.75;
    ctx.setLineDash([5, 5]);
    if (hitWithinRange) {
      ctx.strokeStyle = isTargetLegal ? 'rgba(252, 246, 228, 0.78)' : 'rgba(229, 98, 86, 0.85)';
    } else {
      const grad = ctx.createLinearGradient(start.x, start.y, end.x, end.y);
      const rgb = isTargetLegal ? '252, 246, 228' : '229, 98, 86';
      grad.addColorStop(0, `rgba(${rgb}, 0.80)`);
      grad.addColorStop(0.68, `rgba(${rgb}, 0.58)`);
      grad.addColorStop(1, `rgba(${rgb}, 0)`);
      ctx.strokeStyle = grad;
    }
    ctx.beginPath();
    ctx.moveTo(start.x, start.y);
    ctx.lineTo(end.x, end.y);
    ctx.stroke();
    ctx.setLineDash([]);

    if (!hitWithinRange) {
      ctx.restore();
      return;
    }

    // Ghost ball impact circle
    ctx.strokeStyle = isTargetLegal ? 'rgba(252, 246, 228, 0.88)' : 'rgba(235, 92, 82, 0.92)';
    ctx.lineWidth = 1.7;
    ctx.beginPath();
    ctx.arc(ghost.x, ghost.y, r, 0, Math.PI * 2);
    ctx.stroke();

    // Small illegal "X" mark inside ghost ball if targeting wrong group
    if (!isTargetLegal && preview.hitType === 'ball') {
      const d = r * 0.44;
      ctx.beginPath();
      ctx.moveTo(ghost.x - d, ghost.y - d);
      ctx.lineTo(ghost.x + d, ghost.y + d);
      ctx.moveTo(ghost.x + d, ghost.y - d);
      ctx.lineTo(ghost.x - d, ghost.y + d);
      ctx.stroke();
    }

    // Object ball direction vector
    if (preview.objectPath && isTargetLegal) {
      const o1 = this.worldToScreen(preview.objectPath.x1, preview.objectPath.y1);
      const o2 = this.worldToScreen(preview.objectPath.x2, preview.objectPath.y2);
      const grad = ctx.createLinearGradient(o1.x, o1.y, o2.x, o2.y);
      grad.addColorStop(0, needsCallPocket ? 'rgba(242, 205, 114, 0.95)' : 'rgba(255, 250, 232, 0.9)');
      grad.addColorStop(1, 'rgba(255, 250, 232, 0.05)');
      ctx.strokeStyle = grad;
      ctx.lineWidth = 2.4;
      ctx.beginPath();
      ctx.moveTo(o1.x, o1.y);
      ctx.lineTo(o2.x, o2.y);
      ctx.stroke();
    }

    // Cue ball post-impact tangent + spin bias curve
    if (preview.cuePath && preview.cuePath.length >= 2) {
      ctx.strokeStyle = isTargetLegal ? 'rgba(232, 202, 128, 0.72)' : 'rgba(229, 98, 86, 0.5)';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      preview.cuePath.forEach((p, idx) => {
        const sp = this.worldToScreen(p.x, p.y);
        if (idx === 0) ctx.moveTo(sp.x, sp.y);
        else ctx.lineTo(sp.x, sp.y);
      });
      ctx.stroke();
    }
    ctx.restore();
  }

  drawBallShadow(ctx, ball) {
    const pt = this.worldToScreen(ball.x, ball.y);
    const scaleFade = ball.state === 'pocketing' ? Math.max(0.25, 1 - ball.pocketProgress * 0.65) : 1;
    const r = BALL_RADIUS * this.scale * scaleFade;
    const offsetX = r * (0.18 + (ball.x / HX) * 0.14);
    const offsetY = r * (0.24 - (ball.y / HY) * 0.1);

    const g = ctx.createRadialGradient(pt.x + offsetX, pt.y + offsetY, r * 0.15, pt.x + offsetX, pt.y + offsetY, r * 1.18);
    g.addColorStop(0, `rgba(0, 0, 0, ${0.46 * scaleFade})`);
    g.addColorStop(0.65, `rgba(0, 0, 0, ${0.18 * scaleFade})`);
    g.addColorStop(1, 'rgba(0, 0, 0, 0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(pt.x + offsetX, pt.y + offsetY, r * 1.18, 0, Math.PI * 2);
    ctx.fill();
  }

  drawBall3D(ctx, ball) {
    const info = BALL_COLORS[ball.id] || BALL_COLORS[0];
    const pt = this.worldToScreen(ball.x, ball.y);
    const shrink = ball.state === 'pocketing' ? Math.max(0.32, 1 - ball.pocketProgress * 0.68) : 1;
    const alpha = ball.state === 'pocketing' ? Math.max(0, 1 - Math.pow(ball.pocketProgress, 1.8)) : 1;
    const r = BALL_RADIUS * this.scale * shrink;

    ctx.save();
    ctx.globalAlpha = alpha;

    if (info.stripe && this.sphereCache) {
      // Exact 3D quaternion-rotated striped band!
      const sc = this.sphereCache;
      const data = sc.imgData.data;
      const [br, bg, bb] = hexToRgb(info.base);
      const [ir, ig, ib] = sc.ivoryRgb;
      const [qw, qx, qy, qz] = ball.q;

      // Body-space Y axis in world space gives exact dot product for stripe band test:
      // localY(n) = worldYAxis · n!
      const ayX = 2 * (qx * qy - qw * qz);
      const ayY = 1 - 2 * (qx * qx + qz * qz);
      const ayZ = 2 * (qy * qz + qw * qx);

      const n = sc.inside.length;
      for (let i = 0; i < n; i++) {
        const cov = sc.inside[i];
        const o = i * 4;
        if (cov <= 0) {
          data[o + 3] = 0;
          continue;
        }
        const ly = Math.abs(sc.nx[i] * ayX + sc.ny[i] * ayY + sc.nz[i] * ayZ);
        // Smooth stripe band covering |localY| < 0.56
        let mix = 0;
        if (ly < 0.53) mix = 1;
        else if (ly < 0.60) mix = (0.60 - ly) / 0.07;

        const l = sc.light[i];
        const sp = sc.spec[i] * 255;
        const baseR = ir + (br - ir) * mix;
        const baseG = ig + (bg - ig) * mix;
        const baseB = ib + (bb - ib) * mix;

        data[o] = clampByte(baseR * l + sp);
        data[o + 1] = clampByte(baseG * l + sp);
        data[o + 2] = clampByte(baseB * l + sp);
        data[o + 3] = clampByte(cov * 255);
      }

      this.stripeSpriteCtx.putImageData(sc.imgData, 0, 0);
      const drawSize = r * 2 * (sc.size / (sc.pxR * 2));
      ctx.drawImage(this.stripeSpriteCanvas, pt.x - drawSize * 0.5, pt.y - drawSize * 0.5, drawSize, drawSize);
    } else {
      // High-gloss shaded sphere for solids, 8-ball, and cue ball
      const grad = ctx.createRadialGradient(
        pt.x - r * 0.34,
        pt.y - r * 0.36,
        r * 0.06,
        pt.x,
        pt.y,
        r * 1.04
      );
      grad.addColorStop(0, info.isCue ? '#fffdf8' : this.lightenHex(info.base, 0.34));
      grad.addColorStop(0.45, info.base);
      grad.addColorStop(1, info.dark);
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, r, 0, Math.PI * 2);
      ctx.fill();
    }

    // Rotate internal surface markings using exact quaternion q
    if (info.isCue) {
      // 6 Aramith Pro-Cup crimson spin dots along ±x, ±y, ±z
      ctx.fillStyle = '#c4272d';
      for (const [ax, ay, az] of CUE_DOT_AXES) {
        const [wx, wy, wz] = quatRotateVec3(ball.q, ax, ay, az);
        if (wz <= 0.04) continue;
        const dotX = pt.x + wx * r * 0.90;
        const dotY = pt.y - wy * r * 0.90;
        const dotR = r * 0.145;
        const tangAngle = Math.atan2(-wy, wx);
        ctx.save();
        ctx.translate(dotX, dotY);
        ctx.rotate(tangAngle);
        ctx.globalAlpha = alpha * Math.min(1, wz * 3.5);
        ctx.beginPath();
        ctx.ellipse(0, 0, dotR * Math.max(0.18, wz), dotR, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }
    } else {
      // Dual opposite crisp white number medallions along ±z body axes
      for (const signZ of [1, -1]) {
        const [wx, wy, wz] = quatRotateVec3(ball.q, 0, 0, signZ);
        if (wz <= 0.12) continue;
        const mx = pt.x + wx * r * 0.86;
        const my = pt.y - wy * r * 0.86;
        const medR = r * 0.44;
        const [ux, uy] = quatRotateVec3(ball.q, 1, 0, 0);
        const [vx, vy] = quatRotateVec3(ball.q, 0, 1, 0);

        ctx.save();
        ctx.translate(mx, my);
        // Project body tangent plane into screen coords (y flipped) for authentic 3D foreshortening
        ctx.transform(ux * signZ, -uy * signZ, -vx, vy, 0, 0);
        ctx.globalAlpha = alpha * Math.min(1, (wz - 0.08) * 3.2);
        ctx.fillStyle = '#f8f5ec';
        ctx.beginPath();
        ctx.arc(0, 0, medR, 0, Math.PI * 2);
        ctx.fill();

        ctx.fillStyle = '#151517';
        ctx.font = `700 ${Math.max(6, medR * 1.18)}px "Outfit", system-ui, sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(info.label, 0, medR * 0.06);
        ctx.restore();
      }
    }

    // Top specular gloss sheen for solid/cue balls (striped balls already include Blinn-Phong spec)
    if (!info.stripe) {
      const spX = pt.x - r * 0.34;
      const spY = pt.y - r * 0.36;
      const specG = ctx.createRadialGradient(spX, spY, 0, spX, spY, r * 0.48);
      specG.addColorStop(0, 'rgba(255, 255, 255, 0.72)');
      specG.addColorStop(0.35, 'rgba(255, 255, 255, 0.22)');
      specG.addColorStop(1, 'rgba(255, 255, 255, 0)');
      ctx.fillStyle = specG;
      ctx.beginPath();
      ctx.arc(spX, spY, r * 0.48, 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.restore();
  }

  lightenHex(hex, amount) {
    const [r, g, b] = hexToRgb(hex);
    return `rgb(${clampByte(r + (255 - r) * amount)}, ${clampByte(g + (255 - g) * amount)}, ${clampByte(b + (255 - b) * amount)})`;
  }

  drawCueStick(ctx, cueBall, cue, aimAngle, power, cuePullback, cueFollowThrough) {
    const pt = this.worldToScreen(cueBall.x, cueBall.y);
    // Aim direction on screen (+y inverted)
    const dirX = Math.cos(aimAngle);
    const dirY = -Math.sin(aimAngle);
    const backAngle = Math.atan2(-dirY, -dirX);

    const s = this.scale;
    const baseGap = BALL_RADIUS * 1.45 * s;
    const pullPx = Math.max(cuePullback, power) * 0.22 * s;
    const thrustPx = cueFollowThrough * 0.09 * s;
    const tipDist = Math.max(BALL_RADIUS * 0.9 * s, baseGap + pullPx - thrustPx);
    const cueLen = 1.45 * s;

    ctx.save();
    ctx.translate(pt.x, pt.y);
    ctx.rotate(backAngle);

    // Subtle cue drop shadow onto cloth
    ctx.save();
    ctx.translate(0, 6);
    ctx.fillStyle = 'rgba(0, 0, 0, 0.28)';
    ctx.beginPath();
    ctx.moveTo(tipDist, -3);
    ctx.lineTo(tipDist + cueLen, -8.5);
    ctx.lineTo(tipDist + cueLen, 8.5);
    ctx.lineTo(tipDist, 3);
    ctx.closePath();
    ctx.fill();
    ctx.restore();

    drawCueGeometry(ctx, cue, tipDist, cueLen, Math.max(2.6, 0.0056 * s), Math.max(5.8, 0.0135 * s));
    ctx.restore();
  }
}

function drawCueGeometry(ctx, cue, xStart, length, tipHalfH, buttHalfH) {
  const halfAt = (f) => tipHalfH + (buttHalfH - tipHalfH) * f;
  const x = (f) => xStart + length * f;

  // Blue chalked leather tip
  ctx.fillStyle = cue.tipColor;
  ctx.beginPath();
  ctx.roundRect(xStart, -tipHalfH * 0.96, length * 0.012, tipHalfH * 1.92, [2, 0, 0, 2]);
  ctx.fill();

  // Ferrule
  ctx.fillStyle = cue.ferruleColor;
  ctx.beginPath();
  ctx.moveTo(x(0.011), -halfAt(0.011));
  ctx.lineTo(x(0.032), -halfAt(0.032));
  ctx.lineTo(x(0.032), halfAt(0.032));
  ctx.lineTo(x(0.011), halfAt(0.011));
  ctx.closePath();
  ctx.fill();

  // Shaft (tapered maple or carbon fiber)
  const shaftGrad = ctx.createLinearGradient(0, -halfAt(0.3), 0, halfAt(0.3));
  shaftGrad.addColorStop(0, cue.shaftShade);
  shaftGrad.addColorStop(0.38, cue.shaftColor);
  shaftGrad.addColorStop(1, cue.shaftShade);
  ctx.fillStyle = shaftGrad;
  ctx.beginPath();
  ctx.moveTo(x(0.032), -halfAt(0.032));
  ctx.lineTo(x(0.50), -halfAt(0.50));
  ctx.lineTo(x(0.50), halfAt(0.50));
  ctx.lineTo(x(0.032), halfAt(0.032));
  ctx.closePath();
  ctx.fill();

  // Joint collar ring
  ctx.fillStyle = cue.ringColor;
  ctx.beginPath();
  ctx.moveTo(x(0.50), -halfAt(0.50));
  ctx.lineTo(x(0.52), -halfAt(0.52));
  ctx.lineTo(x(0.52), halfAt(0.52));
  ctx.lineTo(x(0.50), halfAt(0.50));
  ctx.closePath();
  ctx.fill();

  // Forearm base
  ctx.fillStyle = cue.forearmColor;
  ctx.beginPath();
  ctx.moveTo(x(0.52), -halfAt(0.52));
  ctx.lineTo(x(0.70), -halfAt(0.70));
  ctx.lineTo(x(0.70), halfAt(0.70));
  ctx.lineTo(x(0.52), halfAt(0.52));
  ctx.closePath();
  ctx.fill();

  // Decorative spliced points along forearm
  ctx.fillStyle = cue.pointColor;
  for (const offset of [-0.52, 0.52]) {
    ctx.beginPath();
    ctx.moveTo(x(0.54), halfAt(0.54) * offset * 0.25);
    ctx.lineTo(x(0.70), halfAt(0.70) * (offset > 0 ? 0.96 : -0.18));
    ctx.lineTo(x(0.70), halfAt(0.70) * (offset > 0 ? 0.18 : -0.96));
    ctx.closePath();
    ctx.fill();
  }

  // Linen / leather grip wrap
  ctx.fillStyle = cue.wrapColor;
  ctx.beginPath();
  ctx.moveTo(x(0.70), -halfAt(0.70));
  ctx.lineTo(x(0.86), -halfAt(0.86));
  ctx.lineTo(x(0.86), halfAt(0.86));
  ctx.lineTo(x(0.70), halfAt(0.70));
  ctx.closePath();
  ctx.fill();

  // Subtle wrap texture hatch lines
  ctx.strokeStyle = 'rgba(255,255,255,0.08)';
  ctx.lineWidth = 0.8;
  for (let f = 0.715; f < 0.855; f += 0.015) {
    ctx.beginPath();
    ctx.moveTo(x(f), -halfAt(f));
    ctx.lineTo(x(f), halfAt(f));
    ctx.stroke();
  }

  // Butt ring
  ctx.fillStyle = cue.ringColor;
  ctx.beginPath();
  ctx.moveTo(x(0.86), -halfAt(0.86));
  ctx.lineTo(x(0.875), -halfAt(0.875));
  ctx.lineTo(x(0.875), halfAt(0.875));
  ctx.lineTo(x(0.86), halfAt(0.86));
  ctx.closePath();
  ctx.fill();

  // Butt sleeve
  const buttGrad = ctx.createLinearGradient(0, -buttHalfH, 0, buttHalfH);
  buttGrad.addColorStop(0, cue.buttColor);
  buttGrad.addColorStop(0.35, cue.pointColor);
  buttGrad.addColorStop(1, cue.buttColor);
  ctx.fillStyle = buttGrad;
  ctx.beginPath();
  ctx.moveTo(x(0.875), -halfAt(0.875));
  ctx.lineTo(x(0.975), -halfAt(0.975));
  ctx.lineTo(x(0.975), halfAt(0.975));
  ctx.lineTo(x(0.875), halfAt(0.875));
  ctx.closePath();
  ctx.fill();

  // End cap & rubber bumper
  ctx.fillStyle = cue.ringColor;
  ctx.fillRect(x(0.975), -halfAt(0.975), length * 0.012, halfAt(0.975) * 2);
  ctx.fillStyle = '#111113';
  ctx.beginPath();
  ctx.roundRect(x(0.987), -buttHalfH * 0.96, length * 0.014, buttHalfH * 1.92, [0, 3, 3, 0]);
  ctx.fill();

  // Cylindrical specular sheen running along cue length
  const sheen = ctx.createLinearGradient(0, -buttHalfH, 0, buttHalfH);
  sheen.addColorStop(0, 'rgba(255,255,255,0)');
  sheen.addColorStop(0.28, cue.shaftType === 'carbon' ? 'rgba(210,225,240,0.22)' : 'rgba(255,255,255,0.34)');
  sheen.addColorStop(0.55, 'rgba(255,255,255,0)');
  ctx.fillStyle = sheen;
  ctx.beginPath();
  ctx.moveTo(x(0.03), -halfAt(0.03));
  ctx.lineTo(x(0.98), -halfAt(0.98));
  ctx.lineTo(x(0.98), halfAt(0.98));
  ctx.lineTo(x(0.03), halfAt(0.03));
  ctx.closePath();
  ctx.fill();
}

/**
 * Renders a detailed cloth swatch preview for the Store & Quick Loadout drawers.
 */
export function renderClothPreview(canvas, cloth) {
  const ctx = canvas.getContext('2d');
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const w = canvas.clientWidth || 240;
  const h = canvas.clientHeight || 110;
  canvas.width = Math.round(w * dpr);
  canvas.height = Math.round(h * dpr);
  ctx.scale(dpr, dpr);

  // Outer wood rail border
  const woodG = ctx.createLinearGradient(0, 0, 0, h);
  woodG.addColorStop(0, cloth.woodLight);
  woodG.addColorStop(1, cloth.woodDark);
  ctx.fillStyle = woodG;
  ctx.fillRect(0, 0, w, h);

  // Corner brass/steel trims
  const trim = 12;
  ctx.fillStyle = cloth.hardwareLight;
  ctx.fillRect(0, 0, 22, trim);
  ctx.fillRect(0, 0, trim, 22);
  ctx.fillRect(w - 22, 0, 22, trim);
  ctx.fillRect(w - trim, 0, trim, 22);

  // Recessed felt rectangle
  const pad = 11;
  const fg = ctx.createRadialGradient(w * 0.5, h * 0.45, 6, w * 0.5, h * 0.5, w * 0.62);
  fg.addColorStop(0, cloth.feltLight);
  fg.addColorStop(0.6, cloth.feltMid);
  fg.addColorStop(1, cloth.feltDark);
  ctx.fillStyle = fg;
  ctx.fillRect(pad, pad, w - pad * 2, h - pad * 2);

  // Subtle woven grain
  ctx.strokeStyle = 'rgba(255,255,255,0.04)';
  ctx.lineWidth = 1;
  for (let px = -h; px < w + h; px += 7) {
    ctx.beginPath();
    ctx.moveTo(px, pad);
    ctx.lineTo(px + 28, h - pad);
    ctx.stroke();
  }

  // Mini crest
  ctx.strokeStyle = cloth.crestColor;
  ctx.lineWidth = 1.6;
  ctx.save();
  ctx.translate(w * 0.5, h * 0.5);
  if (cloth.pattern === 'diamond-crest') {
    ctx.beginPath();
    ctx.moveTo(0, -22);
    ctx.lineTo(36, 0);
    ctx.lineTo(0, 22);
    ctx.lineTo(-36, 0);
    ctx.closePath();
    ctx.stroke();
  } else if (cloth.pattern === 'compass') {
    ctx.beginPath();
    ctx.arc(0, 0, 24, 0, Math.PI * 2);
    ctx.stroke();
  } else if (cloth.pattern === 'filigree') {
    ctx.beginPath();
    ctx.ellipse(0, 0, 44, 24, 0, 0, Math.PI * 2);
    ctx.stroke();
  } else {
    ctx.beginPath();
    ctx.arc(0, 0, 22, 0, Math.PI * 2);
    ctx.stroke();
  }
  ctx.restore();

  // Miniature glossy cue + 8-ball sitting on swatch
  const drawMiniBall = (bx, by, r, c1, c2) => {
    ctx.fillStyle = 'rgba(0,0,0,0.35)';
    ctx.beginPath();
    ctx.arc(bx + 2, by + 3, r, 0, Math.PI * 2);
    ctx.fill();
    const bg = ctx.createRadialGradient(bx - r * 0.3, by - r * 0.3, r * 0.1, bx, by, r);
    bg.addColorStop(0, c1);
    bg.addColorStop(1, c2);
    ctx.fillStyle = bg;
    ctx.beginPath();
    ctx.arc(bx, by, r, 0, Math.PI * 2);
    ctx.fill();
  };
  drawMiniBall(w * 0.32, h * 0.52, 9, '#ffffff', '#cfc7b2');
  drawMiniBall(w * 0.68, h * 0.48, 9, '#484a52', '#111214');

  // Rail diamond sights
  ctx.fillStyle = cloth.sightColor;
  for (const fx of [0.28, 0.5, 0.72]) {
    ctx.fillRect(w * fx - 2.5, 4, 5, 3);
    ctx.fillRect(w * fx - 2.5, h - 7, 5, 3);
  }
}

/**
 * Renders a crisp horizontal cue stick showcase preview for Store & Loadout cards.
 */
export function renderCuePreview(canvas, cue) {
  const ctx = canvas.getContext('2d');
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const w = canvas.clientWidth || 260;
  const h = canvas.clientHeight || 56;
  canvas.width = Math.round(w * dpr);
  canvas.height = Math.round(h * dpr);
  ctx.scale(dpr, dpr);

  // Dark velvet display backdrop
  const bg = ctx.createLinearGradient(0, 0, 0, h);
  bg.addColorStop(0, '#181411');
  bg.addColorStop(1, '#261e19');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, w, h);

  ctx.save();
  ctx.translate(0, h * 0.5);
  ctx.shadowColor = 'rgba(0,0,0,0.6)';
  ctx.shadowBlur = 8;
  ctx.shadowOffsetY = 4;
  drawCueGeometry(ctx, cue, 14, w - 28, 4, 9.5);
  ctx.restore();
}
