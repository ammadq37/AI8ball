import { BALL_COLORS, CURRENCY_NAME, getAiTierById, getClothById, getCueById } from './data/catalog.js';
import { DEFAULT_TABLE_GEOMETRY, FIXED_DT, HEAD_SPOT, HX } from './physics/constants.js';
import {
  areBallsMoving,
  cloneBalls,
  computeAimPreview,
  stepPhysics,
  strikeCueBall
} from './physics/engine.js';
import {
  createInitialGameState,
  createRack,
  evaluateShot,
  findOpenSpot,
  getRemainingByGroup,
  isLegalTargetBall,
  needsCalledPocket
} from './game/rules.js';
import { chooseAiShot } from './game/ai.js';
import { store } from './game/store.js';
import { authService } from './game/auth.js';
import {
  createRoom,
  decodeTurnCode,
  deserializeSnapshot,
  encodeTurnCode,
  fetchRoom,
  joinRoom,
  serializeSnapshot,
  submitRoomTurn
} from './game/multiplayer.js';
import { soundEngine } from './audio/soundEngine.js';
import { TableRenderer } from './render/tableRenderer.js';
import { GameControls } from './ui/controls.js';
import { ModalManager } from './ui/modals.js';

const $ = (id) => document.getElementById(id);

class ApexEightBallApp {
  constructor() {
    this.canvas = $('pool-canvas');
    this.viewport = $('table-viewport');
    this.renderer = new TableRenderer(this.canvas);

    this.balls = createRack();
    this.gameState = createInitialGameState([store.profile.playerName || 'Player 1', 'Player 2'], 0);
    this.mode = 'pass-play'; // 'pass-play' | 'room' | 'ai' | 'practice'
    this.aiTier = getAiTierById('rookie');
    this.roomInfo = null; // { code, playerIndex, version, pollTimer }
    this.chipDeltaTimer = null;
    this.activeShotIsBreak = false;
    this.breakRackSoundPlayed = false;
    this.isSimulating = false;
    this.isAnimatingStrike = false;
    this.isAiThinking = false;
    this.isReplayingShot = false;
    this.hoveredPocketId = null;

    this.aimAngle = 0;
    this.chargePower = 0;
    this.spinX = 0;
    this.spinY = 0;
    this.cuePullback = 0;
    this.cueFollowThrough = 0;
    this.accumulator = 0;
    this.lastFrameTime = performance.now();
    this.currentShotSummary = null;
    this.lastShotParams = null;

    this.controls = new GameControls({
      canvas: this.canvas,
      renderer: this.renderer,
      powerTrack: $('power-track'),
      powerFill: $('power-fill'),
      powerCueVisual: $('power-cue-visual'),
      powerPctEl: $('power-pct'),
      powerSpeedEl: $('power-speed'),
      powerZoneEl: $('power-zone'),
      powerCancelBtn: $('power-cancel-btn'),
      fineAimWheel: $('fine-aim-wheel'),
      fineAimTicks: $('fine-aim-ticks'),
      spinBadgeBtn: $('spin-badge-btn'),
      spinBadgeCanvas: $('spin-badge-canvas'),
      spinPopover: $('spin-popover'),
      spinTargetCanvas: $('spin-target-canvas'),
      spinTelemetryEl: $('spin-telemetry'),
      spinResetBtn: $('spin-reset-btn'),
      spinCloseBtn: $('spin-close-btn'),
      callbacks: {
        canShoot: () => this.canHumanShoot(),
        getAimAngle: () => this.aimAngle,
        getBalls: () => this.balls,
        getEquippedCue: () => store.getEquippedCue(),
        isBallInHand: () => this.mode === 'practice' ? this.gameState.ballInHand : this.gameState.ballInHand,
        isKitchenOnly: () => this.mode === 'practice' ? false : this.gameState.kitchenOnly,
        needsCallPocket: () => needsCalledPocket(this.gameState, this.balls),
        onUserInteract: () => soundEngine.unlock(),
        onAimChange: (angle) => { this.aimAngle = angle; },
        onPowerChange: (p) => {
          this.chargePower = p;
          this.cuePullback = p;
        },
        onSpinChange: (sx, sy) => {
          this.spinX = sx;
          this.spinY = sy;
        },
        onMoveCueBall: (x, y) => {
          const cue = this.balls.find((b) => b.id === 0);
          if (cue && cue.state === 'active') {
            cue.x = x;
            cue.y = y;
          }
        },
        onCallPocket: (pocketId) => {
          this.gameState.calledPocketId = pocketId;
          const pName = DEFAULT_TABLE_GEOMETRY.pockets[pocketId]?.name || 'pocket';
          this.gameState.lastMessage = `Called ${pName} pocket for the 8-ball.`;
          this.flashStatus(false);
          this.updateHud();
        },
        onHoverPocket: (id) => { this.hoveredPocketId = id; },
        onShoot: (power) => this.initiateStrike(power, this.aimAngle, this.spinX, this.spinY, false)
      }
    });

    this.modals = new ModalManager({
      modalBackdrop: $('modal-backdrop'),
      modalBody: $('modal-body'),
      modalTitle: $('modal-title'),
      modalSubtitle: $('modal-subtitle'),
      modalHeaderExtra: $('modal-header-extra'),
      modalCloseBtn: $('modal-close-btn'),
      onToast: (msg, isError) => this.toast(msg, isError),
      onEquipChanged: (kind, item, silent = false) => {
        if (!silent) soundEngine.playEquipSound();
        if (kind === 'cue') {
          this.controls.renderSpinWidgets();
          this.controls.updatePowerUi(this.chargePower);
        } else {
          this.renderer.tableCache = null;
        }
        if (!silent) this.flashEquipped(kind);
        this.updateHud();
        void item;
      },
      getAuthState: () => authService.getState(),
      onOpenAccount: (initialTab = 'login') => this.openAccount(initialTab)
    });

    this.bindTopBar();
    this.setupResizeObserver();
    store.subscribe(() => this.updateHud());
    store.onHydrate(() => {
      this.renderer.tableCache = null;
      this.controls.renderSpinWidgets();
      this.controls.updatePowerUi(this.chargePower);
      soundEngine.setMuted(store.profile.muted);
      this.updateMuteButton();
      if (this.mode !== 'room') {
        this.gameState.playerNames[0] = store.profile.playerName || 'Player 1';
      }
      this.updateHud();
    });
    authService.subscribe((state) => this.updateAccountButton(state));
    this.updateAccountButton(authService.getState());
    authService.restoreSession();

    window.addEventListener('pagehide', () => {
      authService.flushPendingSave();
    });
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') {
        authService.flushPendingSave();
      }
    });

    soundEngine.setMuted(store.profile.muted);
    this.updateMuteButton();
    this.aimAngle = 0;
    this.updateHud();

    requestAnimationFrame((t) => this.loop(t));
  }

  updateAccountButton(authState) {
    const btn = $('btn-account');
    const dot = $('account-dot');
    const label = $('account-btn-label');
    if (!btn || !label) return;
    if (authState?.isSignedIn) {
      btn.classList.add('is-signed-in');
      if (dot) dot.hidden = false;
      label.textContent = authState.username;
      btn.title = `Signed in as ${authState.username} (${authState.mode === 'server' ? 'Saved on server' : 'Saved in browser'})`;
    } else {
      btn.classList.remove('is-signed-in');
      if (dot) dot.hidden = true;
      label.textContent = 'Sign in';
      btn.title = 'Sign In & Saved Progress';
    }
  }

  openAccount(initialTab = 'login') {
    this.modals.openAccount({
      initialTab,
      authService,
      onAuthChanged: (state) => {
        this.updateAccountButton(state);
        if (this.mode !== 'room') {
          this.gameState.playerNames[0] = store.profile.playerName || 'Player 1';
        }
        this.updateHud();
      }
    });
  }

  openCheats() {
    this.modals.openCheats({
      onChipsAdded: (amt) => {
        if (amt > 0) {
          this.showChipDelta(amt);
          soundEngine.playChipChime(amt >= 1000);
        }
      }
    });
  }

  bindTopBar() {
    $('wallet-btn').addEventListener('click', () => this.modals.openStore('cues'));
    $('btn-account')?.addEventListener('click', () => this.openAccount('login'));
    $('btn-store').addEventListener('click', () => this.modals.openStore('cues'));
    $('btn-cloths').addEventListener('click', () => this.modals.openLoadout('cloths'));
    $('btn-cues').addEventListener('click', () => this.modals.openLoadout('cues'));
    $('btn-cheats')?.addEventListener('click', () => this.openCheats());
    $('btn-help').addEventListener('click', () => this.modals.openHelp());
    $('btn-mute').addEventListener('click', () => {
      store.setMuted(!store.profile.muted);
      soundEngine.setMuted(store.profile.muted);
      this.updateMuteButton();
    });
    $('btn-play-menu').addEventListener('click', () => this.openPlayMenu());
    $('rematch-pill-btn').addEventListener('click', () => this.startRematch());

    // Hidden easter-egg trigger: triple-click brand title to open Cheat Console
    let brandClicks = 0;
    let brandTimer = null;
    document.querySelector('.brand-title')?.addEventListener('click', () => {
      brandClicks += 1;
      if (brandTimer) clearTimeout(brandTimer);
      if (brandClicks >= 3) {
        brandClicks = 0;
        this.openCheats();
        return;
      }
      brandTimer = setTimeout(() => { brandClicks = 0; }, 600);
    });

    // Global shortcut: backtick (`) or Shift+C toggles Cheat Console
    window.addEventListener('keydown', (e) => {
      const tag = e.target?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.key === '`' || (e.shiftKey && (e.key === 'C' || e.key === 'c') && !e.metaKey && !e.ctrlKey && !e.altKey)) {
        e.preventDefault();
        if (this.modals.activeModal === 'cheats') {
          this.modals.close();
        } else {
          this.openCheats();
        }
      }
    });

    $('practice-bih-btn').addEventListener('click', () => {
      if (this.mode !== 'practice' || this.isSimulating) return;
      this.gameState.ballInHand = !this.gameState.ballInHand;
      this.gameState.kitchenOnly = false;
      this.gameState.lastMessage = this.gameState.ballInHand ? 'Ball in hand ON — drag cue ball anywhere.' : 'Ball in hand OFF.';
      this.flashStatus(false);
      this.updateHud();
    });

    $('practice-rack-btn').addEventListener('click', () => {
      if (this.mode !== 'practice') return;
      this.startPractice();
    });

    $('room-turn-badge').addEventListener('click', () => {
      this.openPlayMenu('rooms');
    });
  }

  resetMatchIndicators() {
    $('rematch-pill-btn').hidden = true;
    $('player-card-0').classList.remove('is-winner');
    $('player-card-1').classList.remove('is-winner');
  }

  startRematch() {
    if (this.mode === 'ai') {
      if (!store.deductStake(this.aiTier.entryStake)) {
        this.toast(`Need ${this.aiTier.entryStake} ${CURRENCY_NAME} for rematch.`, true);
        this.openPlayMenu('ai');
        return;
      }
    }
    this.balls = createRack();
    this.gameState = createInitialGameState(this.gameState.playerNames, this.gameState.stake);
    this.aimAngle = 0;
    this.controls.resetSpin();
    this.resetMatchIndicators();
    this.flashStatus(false);
    this.updateHud();
  }

  openPlayMenu(initialTab = 'pass-play') {
    this.modals.openPlayMenu({
      initialTab,
      activeRoomCode: this.roomInfo?.code || null,
      canExportTurn: !this.isSimulating && !this.isAnimatingStrike,
      onStartPassAndPlay: ({ p1, p2, stake }) => {
        if (stake > 0 && !store.deductStake(stake)) {
          this.toast(`Not enough ${CURRENCY_NAME} for a ${stake} stake.`, true);
          return;
        }
        this.leaveRoom();
        this.mode = 'pass-play';
        this.balls = createRack();
        this.gameState = createInitialGameState([p1, p2], stake);
        this.aimAngle = 0;
        this.controls.resetSpin();
        this.resetMatchIndicators();
        this.modals.close();
        this.updateHud();
        this.flashStatus(false);
      },
      onCreateRoom: async ({ hostName, stake }) => {
        this.leaveRoom();
        this.mode = 'room';
        this.balls = createRack();
        this.gameState = createInitialGameState([hostName, 'Waiting...'], stake);
        this.aimAngle = 0;
        this.controls.resetSpin();
        this.resetMatchIndicators();
        const snap = serializeSnapshot(this.balls, this.gameState, store.profile.equippedClothId);
        const room = await createRoom({
          hostName,
          stake,
          clothId: store.profile.equippedClothId,
          cueId: store.profile.equippedCueId,
          state: snap
        });
        this.roomInfo = { code: room.code, playerIndex: 0, version: room.version, pollTimer: null };
        this.startRoomPolling();
        this.updateHud();
        this.toast(`Room ${room.code} created — share with your opponent.`);
        return room;
      },
      onJoinRoom: async ({ code, playerName }) => {
        const room = await joinRoom({
          code,
          playerName,
          cueId: store.profile.equippedCueId
        });
        this.leaveRoom();
        this.mode = 'room';
        this.roomInfo = { code: room.code, playerIndex: 1, version: room.version, pollTimer: null };
        this.resetMatchIndicators();
        if (room.state) {
          const loaded = deserializeSnapshot(room.state);
          this.balls = loaded.balls;
          this.gameState = loaded.gameState;
          this.gameState.playerNames[1] = playerName;
        } else {
          this.balls = createRack();
          this.gameState = createInitialGameState([room.players[0]?.name || 'Host', playerName], room.stake || 0);
        }
        this.modals.close();
        this.startRoomPolling();
        this.updateHud();
        this.flashStatus(false);
      },
      onExportTurnCode: () => {
        const snap = serializeSnapshot(this.balls, this.gameState, store.profile.equippedClothId, this.lastShotParams);
        return encodeTurnCode(snap);
      },
      onLoadTurnCode: (raw) => {
        const loaded = decodeTurnCode(raw);
        this.leaveRoom();
        this.mode = 'pass-play';
        this.balls = loaded.balls;
        this.gameState = loaded.gameState;
        this.resetMatchIndicators();
        this.modals.close();
        this.updateHud();
        this.flashStatus(false);
      },
      onStartAi: ({ tierId, stake }) => {
        if (!store.deductStake(stake)) {
          this.toast(`Need ${stake} ${CURRENCY_NAME} to enter vs ${tierId}.`, true);
          return;
        }
        this.leaveRoom();
        this.aiTier = getAiTierById(tierId);
        this.mode = 'ai';
        this.balls = createRack();
        this.gameState = createInitialGameState([store.profile.playerName || 'Player 1', `${this.aiTier.name} AI`], stake);
        this.aimAngle = 0;
        this.controls.resetSpin();
        this.resetMatchIndicators();
        this.modals.close();
        this.updateHud();
        this.flashStatus(false);
      },
      onStartPractice: () => {
        this.startPractice();
        this.modals.close();
      }
    });
  }

  startPractice() {
    this.leaveRoom();
    this.mode = 'practice';
    this.balls = createRack();
    this.gameState = createInitialGameState([store.profile.playerName || 'Shooter', 'Practice'], 0);
    this.gameState.ballInHand = true;
    this.gameState.kitchenOnly = false;
    this.gameState.lastMessage = 'Free Practice — toggle Ball in Hand anytime or experiment with spin & cloths.';
    this.aimAngle = 0;
    this.controls.resetSpin();
    this.resetMatchIndicators();
    this.updateHud();
    this.flashStatus(false);
  }

  leaveRoom() {
    if (this.roomInfo?.pollTimer) {
      clearInterval(this.roomInfo.pollTimer);
    }
    this.roomInfo = null;
  }

  startRoomPolling() {
    if (!this.roomInfo) return;
    if (this.roomInfo.pollTimer) clearInterval(this.roomInfo.pollTimer);

    this.roomInfo.pollTimer = setInterval(async () => {
      if (!this.roomInfo || this.mode !== 'room') return;
      try {
        const room = await fetchRoom(this.roomInfo.code);
        if (room.players.length >= 2) {
          this.gameState.playerNames[0] = room.players[0].name;
          this.gameState.playerNames[1] = room.players[1].name;
        }
        if (room.version > this.roomInfo.version && !this.isSimulating && !this.isReplayingShot) {
          this.roomInfo.version = room.version;
          const lastShot = room.lastShot;
          if (lastShot && lastShot.byPlayerIndex !== this.roomInfo.playerIndex && lastShot.preBalls) {
            this.replayOpponentTurn(lastShot, room.state);
          } else if (room.state) {
            const snap = deserializeSnapshot(room.state);
            this.balls = snap.balls;
            this.gameState = snap.gameState;
            this.updateHud();
          }
        } else {
          this.updateHud();
        }
      } catch {
        // Ignore transient poll errors
      }
    }, 2500);
  }

  replayOpponentTurn(lastShot, finalRoomSnap) {
    this.isReplayingShot = true;
    this.gameState.lastMessage = 'Replaying opponent shot...';
    this.updateHud();
    const preBalls = deserializeSnapshot({ balls: lastShot.preBalls, gameState: this.gameState }).balls;
    this.balls = preBalls;
    this.aimAngle = lastShot.aimAngle;
    this.spinX = lastShot.spinX || 0;
    this.spinY = lastShot.spinY || 0;
    setTimeout(() => {
      this.initiateStrike(lastShot.power, lastShot.aimAngle, lastShot.spinX || 0, lastShot.spinY || 0, true, finalRoomSnap);
    }, 450);
  }

  updateMuteButton() {
    $('btn-mute').textContent = store.profile.muted ? '🔇' : '🔊';
  }

  setupResizeObserver() {
    const doResize = () => {
      const rect = this.viewport.getBoundingClientRect();
      this.renderer.resize(rect.width, rect.height);
    };
    doResize();
    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(doResize);
      ro.observe(this.viewport);
    } else {
      window.addEventListener('resize', doResize);
    }
  }

  canHumanShoot() {
    if (this.gameState.winner !== null && this.mode !== 'practice') return false;
    if (this.isSimulating || this.isAnimatingStrike || this.isAiThinking || this.isReplayingShot) return false;
    if (this.modals.activeModal) return false;
    if (this.mode === 'ai' && this.gameState.turnIndex === 1) return false;
    if (this.mode === 'room' && this.roomInfo) {
      if (this.gameState.turnIndex !== this.roomInfo.playerIndex) return false;
    }
    return true;
  }

  initiateStrike(power, angle, spinX, spinY, isReplay = false, replayTargetSnap = null) {
    if (this.isSimulating || this.isAnimatingStrike) return;
    const cueBall = this.balls.find((b) => b.id === 0);
    if (!cueBall || cueBall.state !== 'active') return;

    this.isAnimatingStrike = true;
    const preBallsSnapshot = cloneBalls(this.balls).map((b) => ({
      id: b.id,
      x: b.x,
      y: b.y,
      q: b.q,
      state: b.state,
      pocketId: b.pocketId
    }));

    // Quick forward stroke thrust animation before imparting impulse
    this.cuePullback = power;
    this.cueFollowThrough = 0;
    const startMs = performance.now();
    const duration = 90;

    const animStrike = (now) => {
      const t = Math.min(1, (now - startMs) / duration);
      this.cuePullback = power * (1 - t);
      this.cueFollowThrough = t;
      if (t < 1) {
        requestAnimationFrame(animStrike);
        return;
      }

      this.isAnimatingStrike = false;
      this.cuePullback = 0;
      this.cueFollowThrough = 0;

      const cue = store.getEquippedCue();
      const strikeInfo = strikeCueBall(this.balls, angle, power, spinX, spinY, cue);
      if (!strikeInfo) return;

      soundEngine.playCueStrike(power, Math.hypot(spinX, spinY), cue.shaftType);
      this.activeShotIsBreak = Boolean(this.gameState.isBreakShot);
      this.breakRackSoundPlayed = false;
      this.isSimulating = true;
      this.gameState.ballInHand = false;
      this.gameState.kitchenOnly = false;
      this.gameState.shotNumber += 1;

      this.lastShotParams = {
        aimAngle: angle,
        power,
        spinX,
        spinY,
        preBalls: preBallsSnapshot
      };

      this.currentShotSummary = {
        firstContactId: null,
        railAfterContactIds: [],
        allRailBallIds: [],
        pocketed: [],
        ballHitCount: 0,
        bankHit: false,
        comboHit: false,
        cueCushionBeforeContact: false,
        replayTargetSnap: isReplay ? replayTargetSnap : null
      };

      $('telemetry-pill').textContent = `${strikeInfo.speed.toFixed(1)} m/s · ${strikeInfo.spinRpm} RPM`;
      if (!isReplay) {
        this.controls.resetSpin();
      }
      this.updateHud();
    };
    requestAnimationFrame(animStrike);
  }

  processPhysicsEvents(events) {
    if (!this.currentShotSummary) return;
    const sum = this.currentShotSummary;
    const railAfterSet = new Set(sum.railAfterContactIds);
    const allRailSet = new Set(sum.allRailBallIds);

    for (const ev of events) {
      const pan = Math.max(-0.85, Math.min(0.85, ev.x / HX));
      if (ev.type === 'ball') {
        if (this.activeShotIsBreak && !this.breakRackSoundPlayed && (ev.aId === 0 || ev.bId === 0)) {
          this.breakRackSoundPlayed = true;
          soundEngine.playBreakScatter(ev.speed, pan);
        } else {
          soundEngine.playBallClack(ev.speed, pan);
        }
        sum.ballHitCount++;
        if (sum.firstContactId === null && (ev.aId === 0 || ev.bId === 0)) {
          sum.firstContactId = ev.aId === 0 ? ev.bId : ev.aId;
        } else if (ev.aId !== 0 && ev.bId !== 0 && sum.firstContactId !== null) {
          sum.comboHit = true;
        }
      } else if (ev.type === 'cushion') {
        soundEngine.playCushionThud(ev.speed, pan, Boolean(ev.isJaw));
        allRailSet.add(ev.ballId);
        if (sum.firstContactId !== null) {
          railAfterSet.add(ev.ballId);
          if (ev.ballId !== 0) sum.bankHit = true;
        } else if (ev.ballId === 0) {
          sum.cueCushionBeforeContact = true;
        }
      } else if (ev.type === 'pocket') {
        const alreadyPocketed = this.balls.filter((b) => b.id > 0 && b.state !== 'active').length - 1;
        soundEngine.playPocketDrop(pan, ev.speed ?? 1.5, Math.max(0, alreadyPocketed));
        sum.pocketed.push({ ballId: ev.ballId, pocketId: ev.pocketId });
      }
    }

    sum.railAfterContactIds = Array.from(railAfterSet);
    sum.allRailBallIds = Array.from(allRailSet);
  }

  onShotSettled() {
    this.isSimulating = false;
    this.activeShotIsBreak = false;
    soundEngine.updateRollSound(0);
    const summary = this.currentShotSummary || { pocketed: [], railAfterContactIds: [], allRailBallIds: [] };
    this.currentShotSummary = null;

    // Respot cue ball if scratched in any mode
    const cueBall = this.balls.find((b) => b.id === 0);
    const scratched = cueBall && cueBall.state !== 'active';

    if (this.mode === 'practice') {
      this.gameState.isBreakShot = false;
      if (scratched) {
        const spot = findOpenSpot(this.balls, HEAD_SPOT.x, HEAD_SPOT.y, false);
        cueBall.x = spot.x;
        cueBall.y = spot.y;
        cueBall.vx = 0; cueBall.vy = 0; cueBall.wx = 0; cueBall.wy = 0; cueBall.wz = 0;
        cueBall.state = 'active'; cueBall.pocketId = -1; cueBall.pocketProgress = 0;
      }
      const remainingObj = this.balls.filter((b) => b.id > 0 && b.state === 'active').length;
      if (remainingObj === 0) {
        this.balls = createRack();
        this.gameState.isBreakShot = true;
        this.gameState.lastMessage = 'Table cleared — re-racked!';
        this.flashStatus(false);
        this.updateHud();
        return;
      }
      this.gameState.lastMessage = summary.pocketed.length > 0
        ? `Pocketed ${summary.pocketed.map((p) => (p.ballId === 0 ? 'Cue' : `#${p.ballId}`)).join(', ')}`
        : 'Practice shot complete.';
      this.updateHud();
      return;
    }

    // If replaying an opponent shot from a live room, snap to authoritative end state
    if (this.isReplayingShot && summary.replayTargetSnap) {
      this.isReplayingShot = false;
      const loaded = deserializeSnapshot(summary.replayTargetSnap);
      this.balls = loaded.balls;
      this.gameState = loaded.gameState;
      this.flashTurnCard(this.gameState.turnIndex);
      this.flashStatus(false);
      soundEngine.playTurnChange();
      this.updateHud();
      return;
    }
    this.isReplayingShot = false;

    const prevTurn = this.gameState.turnIndex;
    const result = evaluateShot(this.gameState, summary, this.balls);

    if (scratched && cueBall) {
      const spot = findOpenSpot(this.balls, HEAD_SPOT.x, HEAD_SPOT.y, result.kitchenOnly);
      cueBall.x = spot.x;
      cueBall.y = spot.y;
      cueBall.vx = 0; cueBall.vy = 0; cueBall.wx = 0; cueBall.wy = 0; cueBall.wz = 0;
      cueBall.state = 'active'; cueBall.pocketId = -1; cueBall.pocketProgress = 0;
    }

    this.gameState.turnIndex = result.nextTurnIndex;
    this.gameState.isBreakShot = result.isBreakShot;
    this.gameState.tableOpen = result.tableOpen;
    this.gameState.playerGroups = result.playerGroups;
    this.gameState.ballInHand = result.ballInHand;
    this.gameState.kitchenOnly = result.kitchenOnly;
    this.gameState.calledPocketId = result.calledPocketId;
    this.gameState.lastFoul = result.foul ? result.foulReason : null;
    this.gameState.lastMessage = result.statusMessage;
    this.gameState.winner = result.winner;
    this.gameState.winReason = result.winReason;

    // Award skill bonuses (only for human players, not AI)
    const isHumanShooter = this.mode === 'pass-play' || (this.mode === 'ai' && prevTurn === 0) || (this.mode === 'room' && this.roomInfo?.playerIndex === prevTurn);
    if (isHumanShooter && result.skillBonuses.length > 0) {
      const bonusTotal = result.skillBonuses.reduce((acc, b) => acc + b.amount, 0);
      if (bonusTotal > 0) {
        store.awardChips(bonusTotal);
        this.showChipDelta(bonusTotal);
        soundEngine.playChipChime(true);
      }
    }

    if (result.foul) {
      soundEngine.playFoulTone();
      this.flashStatus(true);
    } else if (result.nextTurnIndex !== prevTurn && (result.winner === null || result.winner === undefined)) {
      soundEngine.playTurnChange();
      this.flashStatus(false);
    }

    if (result.nextTurnIndex !== prevTurn) {
      this.flashTurnCard(result.nextTurnIndex);
    }

    // Sync live turn-based room if connected
    if (this.mode === 'room' && this.roomInfo) {
      const snap = serializeSnapshot(this.balls, this.gameState, store.profile.equippedClothId, this.lastShotParams);
      submitRoomTurn({
        code: this.roomInfo.code,
        playerIndex: this.roomInfo.playerIndex,
        turnIndex: this.gameState.turnIndex,
        state: snap,
        lastShot: this.lastShotParams
      }).then((room) => {
        if (this.roomInfo) this.roomInfo.version = room.version;
      }).catch((err) => {
        this.toast(`Sync issue: ${err.message}`, true);
      });
    }

    this.updateHud();

    // Check Match Over
    if (result.winner !== null && result.winner !== undefined) {
      this.handleMatchOver(result.winner, result.winReason);
      return;
    }

    // Trigger AI turn
    if (this.mode === 'ai' && this.gameState.turnIndex === 1) {
      this.scheduleAiTurn();
    }
  }

  handleMatchOver(winnerIdx, winReason) {
    const winnerName = this.gameState.playerNames[winnerIdx];
    let chipsWon = 0;
    let didProfileWin = false;

    if (this.mode === 'ai') {
      didProfileWin = winnerIdx === 0;
      if (didProfileWin) {
        chipsWon = this.gameState.stake * this.aiTier.rewardMultiplier;
        store.awardChips(chipsWon);
      }
      store.recordMatchResult(didProfileWin);
    } else if (this.mode === 'pass-play') {
      chipsWon = this.gameState.stake > 0 ? this.gameState.stake * 2 : 0;
      if (chipsWon > 0) {
        store.awardChips(chipsWon);
      }
      store.recordMatchResult(winnerIdx === 0);
    } else if (this.mode === 'room' && this.roomInfo) {
      didProfileWin = winnerIdx === this.roomInfo.playerIndex;
      if (didProfileWin) {
        chipsWon = 60;
        store.awardChips(chipsWon);
      }
      store.recordMatchResult(didProfileWin);
    }

    if (chipsWon > 0) {
      this.showChipDelta(chipsWon);
    }

    soundEngine.playWinChord();
    $('player-card-0').classList.toggle('is-winner', winnerIdx === 0);
    $('player-card-1').classList.toggle('is-winner', winnerIdx === 1);
    $('rematch-pill-btn').hidden = false;
    this.gameState.lastMessage = `${winnerName} Wins! — ${winReason}${chipsWon > 0 ? ` (+${chipsWon} ${CURRENCY_NAME})` : ''}`;
    this.flashStatus(false);
    this.updateHud();
  }

  scheduleAiTurn() {
    this.isAiThinking = true;
    this.updateHud();
    setTimeout(() => {
      if (this.mode !== 'ai' || this.gameState.turnIndex !== 1 || this.gameState.winner !== null) {
        this.isAiThinking = false;
        return;
      }
      const plan = chooseAiShot(this.balls, this.gameState, this.aiTier, DEFAULT_TABLE_GEOMETRY);
      if (!plan) {
        this.isAiThinking = false;
        return;
      }

      if (plan.placement) {
        const cue = this.balls.find((b) => b.id === 0);
        if (cue && cue.state === 'active') {
          cue.x = plan.placement.x;
          cue.y = plan.placement.y;
        }
      }

      this.gameState.calledPocketId = plan.calledPocketId;

      // Smoothly sweep cue sightline toward AI's target angle before striking
      const startAngle = this.aimAngle;
      let delta = plan.aimAngle - startAngle;
      while (delta > Math.PI) delta -= Math.PI * 2;
      while (delta < -Math.PI) delta += Math.PI * 2;
      const startMs = performance.now();
      const aimDur = 680;

      const sweep = (now) => {
        const t = Math.min(1, (now - startMs) / aimDur);
        const eased = 1 - Math.pow(1 - t, 3);
        this.aimAngle = startAngle + delta * eased;
        this.cuePullback = t > 0.65 ? ((t - 0.65) / 0.35) * plan.power : 0;
        if (t < 1) {
          requestAnimationFrame(sweep);
        } else {
          this.isAiThinking = false;
          this.initiateStrike(plan.power, plan.aimAngle, plan.spinX, plan.spinY, false);
        }
      };
      requestAnimationFrame(sweep);
    }, 650);
  }

  updateHud() {
    $('wallet-chips').textContent = store.getChips().toLocaleString();
    const cloth = store.getEquippedCloth();
    const cue = store.getEquippedCue();
    $('equipped-cloth-label').textContent = `Cloth: ${cloth.name} (${cloth.speedLabel})`;
    $('equipped-cue-label').textContent = `Cue: ${cue.name}`;

    const modeBadge = this.mode === 'ai'
      ? `vs ${this.aiTier.name}`
      : this.mode === 'room'
        ? `Room ${this.roomInfo?.code || ''}`
        : this.mode === 'practice'
          ? 'Practice'
          : '2P Local';
    $('mode-badge').textContent = modeBadge;

    $('pot-label').textContent = this.mode === 'practice'
      ? 'Free Play'
      : this.gameState.stake > 0
        ? `Pot ${this.gameState.stake * 2}`
        : 'Friendly';

    $('practice-bih-btn').hidden = this.mode !== 'practice';
    $('practice-rack-btn').hidden = this.mode !== 'practice';
    $('room-turn-badge').hidden = this.mode !== 'room' || !this.roomInfo;
    if (this.mode === 'room' && this.roomInfo) {
      const isMyTurn = this.gameState.turnIndex === this.roomInfo.playerIndex;
      $('room-turn-badge').textContent = isMyTurn ? `Room ${this.roomInfo.code} · Your Turn` : `Room ${this.roomInfo.code} · Waiting`;
    }

    for (let i = 0; i < 2; i++) {
      const card = $(`player-card-${i}`);
      card.classList.toggle('is-active', this.mode !== 'practice' && this.gameState.turnIndex === i);
      $(`player-name-${i}`).textContent = this.gameState.playerNames[i] || `Player ${i + 1}`;
      const grp = this.gameState.playerGroups[i];
      $(`player-group-${i}`).textContent = this.mode === 'practice'
        ? (i === 0 ? 'Sandbox' : 'Solo')
        : this.gameState.tableOpen
          ? 'Open'
          : grp === 'solids'
            ? 'Solids'
            : 'Stripes';

      const row = $(`player-balls-${i}`);
      row.innerHTML = '';
      if (!this.gameState.tableOpen && grp) {
        const rem = getRemainingByGroup(this.balls, grp);
        if (rem.length === 0) {
          const eight = document.createElement('span');
          eight.className = 'mini-ball is-eight';
          eight.title = 'On the 8-ball';
          row.appendChild(eight);
        } else {
          for (const id of rem) {
            const b = document.createElement('span');
            const info = BALL_COLORS[id];
            b.className = `mini-ball ${info.stripe ? 'is-stripe' : 'is-solid'}`;
            b.style.setProperty('--ball-c', info.base);
            row.appendChild(b);
          }
        }
      }
    }

    // Prompt pocket calling cleanly when on the 8-ball
    const onEight = needsCalledPocket(this.gameState, this.balls);
    let msg = this.gameState.lastMessage;
    if (onEight && this.gameState.calledPocketId === null && this.canHumanShoot()) {
      msg = 'Shooting the 8-ball — tap a pocket ring to call your shot!';
    } else if (this.mode === 'room' && this.roomInfo && this.gameState.turnIndex !== this.roomInfo.playerIndex) {
      msg = `Waiting for opponent (${this.gameState.playerNames[this.gameState.turnIndex]}) in room ${this.roomInfo.code}...`;
    } else if (this.isAiThinking) {
      msg = `${this.gameState.playerNames[1]} is lining up a shot...`;
    }
    $('status-message').textContent = msg;
  }

  flashTurnCard(playerIndex) {
    const card = $(`player-card-${playerIndex}`);
    if (!card) return;
    card.classList.remove('is-turn-flash');
    void card.offsetWidth;
    card.classList.add('is-turn-flash');
  }

  flashStatus(isFoul = false) {
    const strip = document.querySelector('.status-strip');
    if (!strip) return;
    strip.classList.remove('is-status-flash', 'is-status-foul', 'is-status-error');
    void strip.offsetWidth;
    strip.classList.add(isFoul ? 'is-status-foul' : 'is-status-flash');
  }

  showChipDelta(amount) {
    const wallet = $('wallet-btn');
    if (wallet) {
      wallet.classList.remove('is-wallet-pulse');
      void wallet.offsetWidth;
      wallet.classList.add('is-wallet-pulse');
    }
    const pill = $('chip-delta-pill');
    if (!pill) return;
    if (this.chipDeltaTimer) {
      clearTimeout(this.chipDeltaTimer);
      this.chipDeltaTimer = null;
    }
    pill.textContent = `+${amount} ${CURRENCY_NAME}`;
    pill.hidden = false;
    this.chipDeltaTimer = setTimeout(() => {
      pill.hidden = true;
      this.chipDeltaTimer = null;
    }, 2400);
  }

  flashEquipped(kind) {
    const el = $(kind === 'cue' ? 'equipped-cue-label' : 'equipped-cloth-label');
    if (!el) return;
    el.classList.remove('is-equip-flash');
    void el.offsetWidth;
    el.classList.add('is-equip-flash');
  }

  toast(message, isError = false) {
    if (isError) {
      soundEngine.playFoulTone();
    }
    if (this.modals.activeModal) {
      this.modals.showInlineNotice(message, isError);
      return;
    }
    $('status-message').textContent = message;
    const strip = document.querySelector('.status-strip');
    if (!strip) return;
    strip.classList.remove('is-status-flash', 'is-status-foul', 'is-status-error');
    void strip.offsetWidth;
    strip.classList.add(isError ? 'is-status-error' : 'is-status-flash');
  }

  loop(now) {
    const rawDt = Math.min(0.05, (now - this.lastFrameTime) / 1000);
    this.lastFrameTime = now;
    const cloth = store.getEquippedCloth();
    const cue = store.getEquippedCue();

    if (this.isSimulating) {
      this.accumulator += rawDt;
      let steps = 0;
      while (this.accumulator >= FIXED_DT && steps < 12) {
        const events = stepPhysics(this.balls, FIXED_DT, cloth, DEFAULT_TABLE_GEOMETRY, { isBreak: this.activeShotIsBreak });
        if (events.length) this.processPhysicsEvents(events);
        this.accumulator -= FIXED_DT;
        steps++;
      }
      if (steps >= 12) this.accumulator = 0;

      let totalSpeed = 0;
      for (const b of this.balls) {
        if (b.state === 'active') totalSpeed += Math.hypot(b.vx, b.vy);
      }
      soundEngine.updateRollSound(totalSpeed);

      if (!areBallsMoving(this.balls)) {
        this.onShotSettled();
      }
    } else {
      this.accumulator = 0;
      soundEngine.updateRollSound(0);
    }

    const showCue = !this.isSimulating && (this.canHumanShoot() || this.isAiThinking || this.isAnimatingStrike);
    let aimPreview = null;
    let isTargetLegal = true;
    const onEight = needsCalledPocket(this.gameState, this.balls);

    if (showCue) {
      aimPreview = computeAimPreview(this.balls, this.aimAngle, this.spinX, this.spinY, cue, DEFAULT_TABLE_GEOMETRY);
      if (aimPreview && aimPreview.targetBallId !== null && this.mode !== 'practice') {
        isTargetLegal = isLegalTargetBall(aimPreview.targetBallId, this.gameState, this.balls);
      }
    }

    this.renderer.renderFrame({
      balls: this.balls,
      cloth,
      cue,
      aimPreview,
      aimAngle: this.aimAngle,
      power: this.chargePower,
      cuePullback: this.cuePullback,
      cueFollowThrough: this.cueFollowThrough,
      showCue,
      isTargetLegal,
      ballInHand: !this.isSimulating && this.gameState.ballInHand && this.canHumanShoot(),
      kitchenOnly: this.mode === 'practice' ? false : this.gameState.kitchenOnly,
      needsCallPocket: !this.isSimulating && onEight && this.canHumanShoot(),
      calledPocketId: this.gameState.calledPocketId,
      hoveredPocketId: this.hoveredPocketId,
      timeSec: now / 1000
    });

    requestAnimationFrame((t) => this.loop(t));
  }
}

window.addEventListener('DOMContentLoaded', () => {
  new ApexEightBallApp();
});
