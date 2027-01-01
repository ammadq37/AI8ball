import { BALL_DIAMETER, BALL_RADIUS, DEFAULT_TABLE_GEOMETRY } from '../physics/constants.js';
import { findOpenSpot } from '../game/rules.js';
import { getMaxSpeedForCue, getMaxSpinRadius, powerToSpeed } from '../physics/engine.js';

/**
 * Computes constant-speed relative aim rotation (radians) from a screen-space drag segment.
 * Dragging anywhere on the canvas — including directly on the cue stick — rotates the aim
 * around the cue ball at a steady speed (independent of distance from the cue ball).
 */
export function computeRelativeAimDelta(cueScreen, prevScreen, currScreen, currentAngle, radPerPx = 0.0046) {
  const dx = currScreen.x - prevScreen.x;
  const dy = currScreen.y - prevScreen.y;
  if (dx === 0 && dy === 0) return 0;

  const rx = (currScreen.x - dx * 0.5) - cueScreen.x;
  const ry = (currScreen.y - dy * 0.5) - cueScreen.y;
  const dist = Math.hypot(rx, ry);

  // Unit tangent for counter-clockwise (+aimAngle) rotation in screen coords (+x right, +y down)
  let tx;
  let ty;
  if (dist >= 22) {
    tx = ry / dist;
    ty = -rx / dist;
  } else {
    // Near cue-ball center fallback: perpendicular to current aim angle
    tx = -Math.sin(currentAngle);
    ty = -Math.cos(currentAngle);
  }

  const tangentialPx = dx * tx + dy * ty;
  return tangentialPx * radPerPx;
}

/**
 * Unified Pointer Events controller supporting both mouse and touch:
 * - Fixed aim that never snaps on press; drag anywhere on canvas to rotate smoothly at constant speed
 * - Drag cue ball directly when ball-in-hand
 * - Tap/click pockets to call the 8-ball pocket
 * - Dedicated Knurled Fine-Aim wheel for 0.08x precision adjustments
 * - Dedicated Pull-Back Cue Power bar with live % / m/s / zone readout & cancel
 * - Interactive Spin Control ball with safe miscue boundary scaled by cue Spin stat
 * - Desktop keyboard shortcuts (ArrowLeft/Right, Shift, Space, Escape, R)
 */
export class GameControls {
  constructor({
    canvas,
    renderer,
    powerTrack,
    powerFill,
    powerCueVisual,
    powerPctEl,
    powerSpeedEl,
    powerZoneEl,
    powerCancelBtn,
    fineAimWheel,
    fineAimTicks,
    spinBadgeBtn,
    spinBadgeCanvas,
    spinPopover,
    spinTargetCanvas,
    spinTelemetryEl,
    spinResetBtn,
    spinCloseBtn,
    callbacks
  }) {
    this.canvas = canvas;
    this.renderer = renderer;
    this.powerTrack = powerTrack;
    this.powerFill = powerFill;
    this.powerCueVisual = powerCueVisual;
    this.powerPctEl = powerPctEl;
    this.powerSpeedEl = powerSpeedEl;
    this.powerZoneEl = powerZoneEl;
    this.powerCancelBtn = powerCancelBtn;
    this.fineAimWheel = fineAimWheel;
    this.fineAimTicks = fineAimTicks;
    this.spinBadgeBtn = spinBadgeBtn;
    this.spinBadgeCanvas = spinBadgeCanvas;
    this.spinPopover = spinPopover;
    this.spinTargetCanvas = spinTargetCanvas;
    this.spinTelemetryEl = spinTelemetryEl;
    this.spinResetBtn = spinResetBtn;
    this.spinCloseBtn = spinCloseBtn;
    this.cb = callbacks;

    this.aimAngle = 0;
    this.power = 0;
    this.spinX = 0;
    this.spinY = 0;
    this.spinOpen = false;
    this.tickOffset = 0;
    this.draggingTable = false;
    this.draggingBallInHand = false;
    this.draggingPower = false;
    this.draggingFineAim = false;
    this.draggingSpin = false;
    this.spaceCharging = false;
    this.spaceChargeDir = 1;
    this.spaceRaf = null;
    this.lastPointerScreen = null;
    this.powerPointerId = null;
    this.powerStartY = 0;
    this.powerStartX = 0;
    this.finePointerId = null;
    this.fineLastY = 0;
    this.fineLastX = 0;
    this.spinPointerId = null;
    this.tablePointerId = null;
    this.enabled = true;

    this.bindEvents();
    this.renderSpinWidgets();
    this.updatePowerUi(0);
  }

  bindEvents() {
    // 1) Canvas Aiming, Ball-in-Hand, & Pocket Calling
    this.canvas.addEventListener('pointerdown', (e) => this.onTablePointerDown(e));
    this.canvas.addEventListener('pointermove', (e) => this.onTablePointerMove(e));
    this.canvas.addEventListener('pointerup', (e) => this.onTablePointerUp(e));
    this.canvas.addEventListener('pointercancel', (e) => this.onTablePointerUp(e));
    this.canvas.addEventListener('wheel', (e) => {
      if (!this.canInteract()) return;
      e.preventDefault();
      const step = e.shiftKey ? 0.0025 : 0.012;
      this.setAimAngle(this.getCurrentAimAngle() + Math.sign(e.deltaY) * step);
    }, { passive: false });

    // 2) Pull-Back Power Bar
    this.powerTrack.addEventListener('pointerdown', (e) => this.onPowerDown(e));
    this.powerTrack.addEventListener('pointermove', (e) => this.onPowerMove(e));
    this.powerTrack.addEventListener('pointerup', (e) => this.onPowerUp(e));
    this.powerTrack.addEventListener('pointercancel', () => this.cancelPowerDrag());
    if (this.powerCancelBtn) {
      this.powerCancelBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        this.cancelPowerDrag();
      });
    }

    // 3) Fine-Aim Knurled Wheel
    this.fineAimWheel.addEventListener('pointerdown', (e) => this.onFineDown(e));
    this.fineAimWheel.addEventListener('pointermove', (e) => this.onFineMove(e));
    this.fineAimWheel.addEventListener('pointerup', (e) => this.onFineUp(e));
    this.fineAimWheel.addEventListener('pointercancel', (e) => this.onFineUp(e));

    // 4) Spin Control Widget
    this.spinBadgeBtn.addEventListener('click', () => this.toggleSpinPopover());
    this.spinCloseBtn.addEventListener('click', () => this.toggleSpinPopover(false));
    this.spinResetBtn.addEventListener('click', () => {
      this.setSpin(0, 0);
    });
    this.spinTargetCanvas.addEventListener('pointerdown', (e) => this.onSpinDown(e));
    this.spinTargetCanvas.addEventListener('pointermove', (e) => this.onSpinMove(e));
    this.spinTargetCanvas.addEventListener('pointerup', (e) => this.onSpinUp(e));
    this.spinTargetCanvas.addEventListener('pointercancel', (e) => this.onSpinUp(e));

    // Close spin popover when clicking outside
    document.addEventListener('pointerdown', (e) => {
      if (!this.spinOpen) return;
      if (!this.spinPopover.contains(e.target) && !this.spinBadgeBtn.contains(e.target)) {
        this.toggleSpinPopover(false);
      }
    });

    // 5) Keyboard Shortcuts (Desktop)
    window.addEventListener('keydown', (e) => this.onKeyDown(e));
    window.addEventListener('keyup', (e) => this.onKeyUp(e));
  }

  canInteract() {
    return this.enabled && this.cb.canShoot();
  }

  setEnabled(flag) {
    this.enabled = Boolean(flag);
    if (!this.enabled) {
      this.cancelPowerDrag();
      this.draggingTable = false;
      this.draggingBallInHand = false;
      this.lastPointerScreen = null;
      this.canvas.classList.remove('is-dragging');
    }
  }

  getCurrentAimAngle() {
    return typeof this.cb.getAimAngle === 'function' ? this.cb.getAimAngle() : this.aimAngle;
  }

  setAimAngle(rad) {
    let a = rad;
    while (a > Math.PI) a -= Math.PI * 2;
    while (a < -Math.PI) a += Math.PI * 2;
    this.aimAngle = a;
    this.cb.onAimChange(a);
  }

  setSpin(sx, sy) {
    const cue = this.cb.getEquippedCue();
    const maxR = getMaxSpinRadius(cue);
    const mag = Math.hypot(sx, sy);
    if (mag > maxR) {
      sx = (sx / mag) * maxR;
      sy = (sy / mag) * maxR;
    }
    this.spinX = sx;
    this.spinY = sy;
    this.cb.onSpinChange(sx, sy);
    this.renderSpinWidgets();
  }

  resetSpin() {
    this.setSpin(0, 0);
  }

  toggleSpinPopover(force) {
    this.spinOpen = typeof force === 'boolean' ? force : !this.spinOpen;
    this.spinPopover.hidden = !this.spinOpen;
    this.spinBadgeBtn.setAttribute('aria-expanded', String(this.spinOpen));
    if (this.spinOpen) {
      this.renderSpinWidgets();
    }
  }

  canvasPoint(e) {
    const rect = this.canvas.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  }

  findPocketAtWorld(wx, wy) {
    for (const p of DEFAULT_TABLE_GEOMETRY.pockets) {
      if (Math.hypot(wx - p.x, wy - p.y) <= p.visualRadius * 1.9) {
        return p.id;
      }
    }
    return null;
  }

  onTablePointerDown(e) {
    if (!this.canInteract()) return;
    this.cb.onUserInteract();
    if (this.spinOpen) this.toggleSpinPopover(false);

    const pt = this.canvasPoint(e);
    const world = this.renderer.screenToWorld(pt.x, pt.y);
    const balls = this.cb.getBalls();
    const cueBall = balls.find((b) => b.id === 0);

    // 1) Check pocket tap for 8-ball pocket calling
    if (this.cb.needsCallPocket()) {
      const pocketId = this.findPocketAtWorld(world.x, world.y);
      if (pocketId !== null) {
        this.cb.onCallPocket(pocketId);
        return;
      }
    }

    // 2) Check ball-in-hand cue ball drag grab
    if (this.cb.isBallInHand() && cueBall && cueBall.state === 'active') {
      const dist = Math.hypot(world.x - cueBall.x, world.y - cueBall.y);
      if (dist <= BALL_RADIUS * 2.4) {
        this.draggingBallInHand = true;
        this.tablePointerId = e.pointerId;
        this.canvas.setPointerCapture(e.pointerId);
        this.canvas.classList.add('is-dragging');
        return;
      }
    }

    // 3) Fixed aim: never snap on press; rotate relatively when dragging anywhere on canvas
    this.draggingTable = true;
    this.tablePointerId = e.pointerId;
    this.lastPointerScreen = pt;
    this.canvas.setPointerCapture(e.pointerId);
    this.canvas.classList.add('is-dragging');
  }

  onTablePointerMove(e) {
    const pt = this.canvasPoint(e);
    const world = this.renderer.screenToWorld(pt.x, pt.y);

    // Hover feedback for calling 8-ball pocket
    if (this.canInteract() && this.cb.needsCallPocket() && !this.draggingTable && !this.draggingBallInHand) {
      this.cb.onHoverPocket(this.findPocketAtWorld(world.x, world.y));
    } else {
      this.cb.onHoverPocket(null);
    }

    if (e.pointerId !== this.tablePointerId) return;
    if (!this.canInteract()) return;

    const balls = this.cb.getBalls();
    const cueBall = balls.find((b) => b.id === 0);
    if (!cueBall || cueBall.state !== 'active') return;

    if (this.draggingBallInHand) {
      const spot = findOpenSpot(balls, world.x, world.y, this.cb.isKitchenOnly());
      this.cb.onMoveCueBall(spot.x, spot.y);
      return;
    }

    if (this.draggingTable) {
      if (!this.lastPointerScreen) {
        this.lastPointerScreen = pt;
        return;
      }
      const cueScreen = this.renderer.worldToScreen(cueBall.x, cueBall.y);
      const curAngle = this.getCurrentAimAngle();
      const radPerPx = e.shiftKey ? 0.0014 : 0.0046;
      const delta = computeRelativeAimDelta(cueScreen, this.lastPointerScreen, pt, curAngle, radPerPx);
      this.lastPointerScreen = pt;
      if (delta !== 0) {
        this.setAimAngle(curAngle + delta);
      }
    }
  }

  onTablePointerUp(e) {
    if (e.pointerId !== this.tablePointerId) return;
    this.draggingTable = false;
    this.draggingBallInHand = false;
    this.tablePointerId = null;
    this.lastPointerScreen = null;
    this.canvas.classList.remove('is-dragging');
    try {
      this.canvas.releasePointerCapture(e.pointerId);
    } catch {
      // already released
    }
  }

  // Pull-back power bar (supports vertical track on desktop & horizontal track on mobile portrait)
  isPowerHorizontal() {
    const rect = this.powerTrack.getBoundingClientRect();
    return rect.width > rect.height;
  }

  onPowerDown(e) {
    if (!this.canInteract()) return;
    e.preventDefault();
    this.cb.onUserInteract();
    this.draggingPower = true;
    this.powerPointerId = e.pointerId;
    this.powerStartY = e.clientY;
    this.powerStartX = e.clientX;
    this.powerTrack.setPointerCapture(e.pointerId);
    this.powerTrack.classList.add('is-charging');
    if (this.powerCancelBtn) this.powerCancelBtn.hidden = false;
    this.updatePowerFromEvent(e);
  }

  onPowerMove(e) {
    if (!this.draggingPower || e.pointerId !== this.powerPointerId) return;
    e.preventDefault();
    this.updatePowerFromEvent(e);
  }

  updatePowerFromEvent(e) {
    const rect = this.powerTrack.getBoundingClientRect();
    let frac;
    if (this.isPowerHorizontal()) {
      // Drag right to pull cue back
      frac = (e.clientX - rect.left) / Math.max(1, rect.width);
    } else {
      // Drag downward to pull cue back
      frac = (e.clientY - rect.top) / Math.max(1, rect.height);
    }
    this.power = Math.max(0, Math.min(1, frac));
    this.updatePowerUi(this.power);
    this.cb.onPowerChange(this.power);
  }

  onPowerUp(e) {
    if (!this.draggingPower || e.pointerId !== this.powerPointerId) return;
    const finalPower = this.power;
    this.draggingPower = false;
    this.powerPointerId = null;
    this.powerTrack.classList.remove('is-charging');
    if (this.powerCancelBtn) this.powerCancelBtn.hidden = true;
    try {
      this.powerTrack.releasePointerCapture(e.pointerId);
    } catch {
      // ignore
    }

    if (finalPower >= 0.04 && this.canInteract()) {
      this.cb.onShoot(finalPower);
    }
    this.power = 0;
    this.updatePowerUi(0);
    this.cb.onPowerChange(0);
  }

  cancelPowerDrag() {
    if (this.draggingPower) {
      this.draggingPower = false;
      this.powerPointerId = null;
      this.powerTrack.classList.remove('is-charging');
      if (this.powerCancelBtn) this.powerCancelBtn.hidden = true;
    }
    if (this.spaceCharging) {
      this.spaceCharging = false;
      cancelAnimationFrame(this.spaceRaf);
      this.spaceRaf = null;
    }
    this.power = 0;
    this.updatePowerUi(0);
    this.cb.onPowerChange(0);
  }

  updatePowerUi(p) {
    const pct = Math.round(p * 100);
    const cue = this.cb.getEquippedCue();
    const maxSpeedMs = getMaxSpeedForCue(cue);
    const speedMs = p >= 0.04 ? powerToSpeed(p, cue) : 0;

    if (this.isPowerHorizontal()) {
      this.powerFill.style.width = `${pct}%`;
      this.powerFill.style.height = '100%';
      this.powerCueVisual.style.transform = `translateX(${p * 70}px)`;
    } else {
      this.powerFill.style.height = `${pct}%`;
      this.powerFill.style.width = '100%';
      this.powerCueVisual.style.transform = `translateY(${p * 96}px)`;
    }

    this.powerPctEl.textContent = `${pct}%`;
    this.powerSpeedEl.textContent = p >= 0.04 ? `${speedMs.toFixed(1)} m/s` : `≤${maxSpeedMs.toFixed(1)} m/s`;

    let zone = 'Ready';
    if (p >= 0.04 && p < 0.22) zone = 'Touch';
    else if (p >= 0.22 && p < 0.45) zone = 'Soft';
    else if (p >= 0.45 && p < 0.72) zone = 'Medium';
    else if (p >= 0.72 && p < 0.90) zone = 'Firm';
    else if (p >= 0.90) zone = 'Break';
    this.powerZoneEl.textContent = zone;
    this.powerZoneEl.dataset.zone = zone.toLowerCase();

    // Sync miniature power cue color to equipped cue
    this.powerCueVisual.style.setProperty('--cue-shaft', cue.shaftColor);
    this.powerCueVisual.style.setProperty('--cue-butt', cue.buttColor);
    this.powerCueVisual.style.setProperty('--cue-ring', cue.ringColor);
    this.powerCueVisual.style.setProperty('--cue-tip', cue.tipColor);
  }

  // Fine-aim knurled wheel (0.08x micro precision)
  onFineDown(e) {
    if (!this.canInteract()) return;
    e.preventDefault();
    this.cb.onUserInteract();
    this.draggingFineAim = true;
    this.finePointerId = e.pointerId;
    this.fineLastY = e.clientY;
    this.fineLastX = e.clientX;
    this.fineAimWheel.setPointerCapture(e.pointerId);
    this.fineAimWheel.classList.add('is-active');
  }

  onFineMove(e) {
    if (!this.draggingFineAim || e.pointerId !== this.finePointerId) return;
    const rect = this.fineAimWheel.getBoundingClientRect();
    const isHoriz = rect.width > rect.height;
    const delta = isHoriz ? e.clientX - this.fineLastX : e.clientY - this.fineLastY;
    this.fineLastX = e.clientX;
    this.fineLastY = e.clientY;
    this.tickOffset = (this.tickOffset + delta) % 16;
    if (this.fineAimTicks) {
      this.fineAimTicks.style.backgroundPosition = isHoriz
        ? `${this.tickOffset}px 0`
        : `0 ${this.tickOffset}px`;
    }
    this.setAimAngle(this.getCurrentAimAngle() + delta * 0.0014);
  }

  onFineUp(e) {
    if (e.pointerId !== this.finePointerId) return;
    this.draggingFineAim = false;
    this.finePointerId = null;
    this.fineAimWheel.classList.remove('is-active');
    try {
      this.fineAimWheel.releasePointerCapture(e.pointerId);
    } catch {
      // ignore
    }
  }

  // Spin popover target ball
  onSpinDown(e) {
    e.preventDefault();
    this.cb.onUserInteract();
    this.draggingSpin = true;
    this.spinPointerId = e.pointerId;
    this.spinTargetCanvas.setPointerCapture(e.pointerId);
    this.updateSpinFromEvent(e);
  }

  onSpinMove(e) {
    if (!this.draggingSpin || e.pointerId !== this.spinPointerId) return;
    e.preventDefault();
    this.updateSpinFromEvent(e);
  }

  onSpinUp(e) {
    if (e.pointerId !== this.spinPointerId) return;
    this.draggingSpin = false;
    this.spinPointerId = null;
    try {
      this.spinTargetCanvas.releasePointerCapture(e.pointerId);
    } catch {
      // ignore
    }
  }

  updateSpinFromEvent(e) {
    const rect = this.spinTargetCanvas.getBoundingClientRect();
    const cx = rect.width * 0.5;
    const cy = rect.height * 0.5;
    const radius = Math.min(cx, cy) - 8;
    const nx = (e.clientX - rect.left - cx) / radius;
    const ny = -(e.clientY - rect.top - cy) / radius; // +y = follow / topspin
    const maxR = getMaxSpinRadius(this.cb.getEquippedCue());
    const scale = 0.7; // map visual ball edge nicely to realistic miscue zone
    let sx = nx * scale;
    let sy = ny * scale;
    const mag = Math.hypot(sx, sy);
    if (mag > maxR) {
      sx = (sx / mag) * maxR;
      sy = (sy / mag) * maxR;
    }
    this.setSpin(sx, sy);
  }

  renderSpinWidgets() {
    const cue = this.cb.getEquippedCue();
    const maxR = getMaxSpinRadius(cue);
    this.drawSpinBall(this.spinBadgeCanvas, 44, this.spinX, this.spinY, maxR, true);
    if (this.spinTargetCanvas) {
      this.drawSpinBall(this.spinTargetCanvas, 152, this.spinX, this.spinY, maxR, false);
    }
    if (this.spinTelemetryEl) {
      const vertLabel = Math.abs(this.spinY) < 0.03 ? 'Center' : this.spinY > 0 ? `Follow +${Math.round((this.spinY / maxR) * 100)}%` : `Draw ${Math.round((this.spinY / maxR) * 100)}%`;
      const horzLabel = Math.abs(this.spinX) < 0.03 ? 'Straight' : this.spinX > 0 ? `Right ${Math.round((this.spinX / maxR) * 100)}%` : `Left ${Math.round((-this.spinX / maxR) * 100)}%`;
      this.spinTelemetryEl.textContent = `${vertLabel} · ${horzLabel}`;
    }
  }

  drawSpinBall(canvas, cssSize, spinX, spinY, maxR, compact) {
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(cssSize * dpr);
    canvas.height = Math.round(cssSize * dpr);
    canvas.style.width = `${cssSize}px`;
    canvas.style.height = `${cssSize}px`;
    ctx.scale(dpr, dpr);

    const cx = cssSize * 0.5;
    const cy = cssSize * 0.5;
    const r = cssSize * 0.5 - (compact ? 3 : 8);

    // Shaded ivory cue ball
    const g = ctx.createRadialGradient(cx - r * 0.32, cy - r * 0.34, r * 0.08, cx, cy, r);
    g.addColorStop(0, '#ffffff');
    g.addColorStop(0.6, '#efe9da');
    g.addColorStop(1, '#c3b8a0');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fill();

    // Subtle crosshair & miscue safe circle
    ctx.strokeStyle = 'rgba(40, 32, 24, 0.2)';
    ctx.lineWidth = compact ? 0.8 : 1;
    ctx.beginPath();
    ctx.moveTo(cx - r * 0.85, cy);
    ctx.lineTo(cx + r * 0.85, cy);
    ctx.moveTo(cx, cy - r * 0.85);
    ctx.lineTo(cx, cy + r * 0.85);
    ctx.stroke();

    const safeVisualR = (maxR / 0.7) * r;
    ctx.save();
    ctx.strokeStyle = 'rgba(196, 52, 52, 0.42)';
    ctx.lineWidth = compact ? 1 : 1.4;
    ctx.setLineDash(compact ? [2, 2] : [4, 3]);
    ctx.beginPath();
    ctx.arc(cx, cy, safeVisualR, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();

    // Tip contact dot
    const tx = cx + (spinX / 0.7) * r;
    const ty = cy - (spinY / 0.7) * r;
    const dotR = compact ? 3.8 : 8.5;
    ctx.fillStyle = '#c4272d';
    ctx.beginPath();
    ctx.arc(tx, ty, dotR, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#fff9ee';
    ctx.lineWidth = compact ? 1.2 : 2;
    ctx.stroke();

    void BALL_DIAMETER;
  }

  onKeyDown(e) {
    if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA') return;
    if (!this.canInteract()) return;

    if (e.key === 'ArrowLeft') {
      e.preventDefault();
      this.setAimAngle(this.getCurrentAimAngle() + (e.shiftKey ? 0.0028 : 0.014));
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      this.setAimAngle(this.getCurrentAimAngle() - (e.shiftKey ? 0.0028 : 0.014));
    } else if (e.key === 'r' || e.key === 'R') {
      this.resetSpin();
    } else if (e.key === 'Escape') {
      this.cancelPowerDrag();
      this.toggleSpinPopover(false);
    } else if (e.key === ' ' && !this.spaceCharging) {
      e.preventDefault();
      this.cb.onUserInteract();
      this.spaceCharging = true;
      this.spaceChargeDir = 1;
      let last = performance.now();
      const tick = (now) => {
        if (!this.spaceCharging) return;
        const dt = Math.min(0.05, (now - last) / 1000);
        last = now;
        this.power += dt * 0.92 * this.spaceChargeDir;
        if (this.power >= 1) {
          this.power = 1;
          this.spaceChargeDir = -1;
        } else if (this.power <= 0.06) {
          this.power = 0.06;
          this.spaceChargeDir = 1;
        }
        this.updatePowerUi(this.power);
        this.cb.onPowerChange(this.power);
        this.spaceRaf = requestAnimationFrame(tick);
      };
      this.spaceRaf = requestAnimationFrame(tick);
    }
  }

  onKeyUp(e) {
    if (e.key === ' ' && this.spaceCharging) {
      e.preventDefault();
      this.spaceCharging = false;
      cancelAnimationFrame(this.spaceRaf);
      this.spaceRaf = null;
      const p = this.power;
      this.power = 0;
      this.updatePowerUi(0);
      this.cb.onPowerChange(0);
      if (p >= 0.04 && this.canInteract()) {
        this.cb.onShoot(p);
      }
    }
  }
}
