import { AI_TIERS, CLOTHS, CUES, CURRENCY_NAME, MATCH_STAKES, REFILL_AMOUNT } from '../data/catalog.js';
import { getAimMetricsForCue, getMaxSpeedForCue } from '../physics/engine.js';
import { renderClothPreview, renderCuePreview } from '../render/tableRenderer.js';
import { encodeProfileBackup, store } from '../game/store.js';

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function statBarRow(label, value) {
  const row = el('div', 'stat-row');
  row.appendChild(el('span', 'stat-label', label));
  const track = el('div', 'stat-track');
  const fill = el('div', 'stat-fill');
  fill.style.width = `${Math.max(10, Math.min(100, value))}%`;
  track.appendChild(fill);
  row.appendChild(track);
  row.appendChild(el('span', 'stat-val', String(value)));
  return row;
}

export class ModalManager {
  constructor({
    modalBackdrop,
    modalBody,
    modalTitle,
    modalSubtitle,
    modalHeaderExtra,
    modalCloseBtn,
    onToast,
    onEquipChanged,
    getAuthState = null,
    onOpenAccount = null
  }) {
    this.backdrop = modalBackdrop;
    this.body = modalBody;
    this.title = modalTitle;
    this.subtitle = modalSubtitle;
    this.headerExtra = modalHeaderExtra;
    this.closeBtn = modalCloseBtn;
    this.onToast = onToast;
    this.onEquipChanged = onEquipChanged;
    this.getAuthState = getAuthState;
    this.onOpenAccount = onOpenAccount;
    this.activeModal = null;
    this.defaultSubtitle = '';
    this.noticeTimer = null;

    this.closeBtn.addEventListener('click', () => this.close());
    this.backdrop.addEventListener('click', (e) => {
      if (e.target === this.backdrop) this.close();
    });
    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && this.activeModal) this.close();
    });
  }

  buildGuestSyncBar() {
    if (!this.getAuthState || !this.onOpenAccount) return null;
    const state = this.getAuthState();
    if (state?.isSignedIn) return null;
    const bar = el('div', 'guest-sync-bar');
    bar.appendChild(el('span', '', 'Playing as Guest — sign in to keep your progress in an account.'));
    const btn = el('button', 'btn btn-secondary btn-xs', 'Sign In');
    btn.type = 'button';
    btn.onclick = () => this.onOpenAccount('login');
    bar.appendChild(btn);
    return bar;
  }

  open(id, title, subtitle = '') {
    if (this.noticeTimer) {
      clearTimeout(this.noticeTimer);
      this.noticeTimer = null;
    }
    this.activeModal = id;
    this.defaultSubtitle = subtitle;
    this.title.textContent = title;
    this.subtitle.textContent = subtitle;
    this.subtitle.classList.remove('is-notice', 'is-error');
    this.headerExtra.innerHTML = '';
    this.body.innerHTML = '';
    this.backdrop.hidden = false;
  }

  showInlineNotice(message, isError = false) {
    if (!this.activeModal || !this.subtitle) return;
    if (this.noticeTimer) {
      clearTimeout(this.noticeTimer);
      this.noticeTimer = null;
    }
    this.subtitle.textContent = message;
    this.subtitle.classList.remove('is-notice', 'is-error');
    void this.subtitle.offsetWidth;
    this.subtitle.classList.add(isError ? 'is-error' : 'is-notice');
    this.noticeTimer = setTimeout(() => {
      if (!this.activeModal) return;
      this.subtitle.textContent = this.defaultSubtitle;
      this.subtitle.classList.remove('is-notice', 'is-error');
      this.noticeTimer = null;
    }, 2400);
  }

  close() {
    if (this.noticeTimer) {
      clearTimeout(this.noticeTimer);
      this.noticeTimer = null;
    }
    this.activeModal = null;
    this.defaultSubtitle = '';
    this.subtitle.classList.remove('is-notice', 'is-error');
    this.backdrop.hidden = true;
    this.body.innerHTML = '';
    this.headerExtra.innerHTML = '';
  }

  openStore(initialTab = 'cues') {
    let tab = initialTab;
    const render = () => {
      this.open('store', 'Pro Shop & Armory', `Spend ${CURRENCY_NAME} to unlock tournament cues and cloth weaves.`);
      const wallet = el('div', 'wallet-chip-pill', `${store.getChips().toLocaleString()} ${CURRENCY_NAME}`);
      this.headerExtra.appendChild(wallet);

      const guestBar = this.buildGuestSyncBar();
      if (guestBar) this.body.appendChild(guestBar);

      const topRow = el('div', 'modal-tabs-row');
      const tabs = el('div', 'segmented-tabs');
      const cueTab = el('button', `seg-tab${tab === 'cues' ? ' is-active' : ''}`, `Cues (${CUES.length})`);
      cueTab.id = 'store-tab-cues';
      const clothTab = el('button', `seg-tab${tab === 'cloths' ? ' is-active' : ''}`, `Table Cloths (${CLOTHS.length})`);
      clothTab.id = 'store-tab-cloths';
      cueTab.onclick = () => { tab = 'cues'; render(); };
      clothTab.onclick = () => { tab = 'cloths'; render(); };
      tabs.append(cueTab, clothTab);
      topRow.appendChild(tabs);

      if (store.canRefill()) {
        const refillBtn = el('button', 'btn btn-brass btn-sm', `House Refill +${REFILL_AMOUNT} ${CURRENCY_NAME}`);
        refillBtn.id = 'store-refill-btn';
        refillBtn.onclick = () => {
          const res = store.claimHouseRefill();
          if (res.ok) {
            render();
            this.onToast(`+${res.amount} ${CURRENCY_NAME} added from the house!`);
          }
        };
        topRow.appendChild(refillBtn);
      }
      this.body.appendChild(topRow);

      const grid = el('div', tab === 'cues' ? 'catalog-grid cues-grid' : 'catalog-grid cloths-grid');

      if (tab === 'cues') {
        const equippedId = store.profile.equippedCueId;
        for (const baseCue of CUES) {
          const cue = store.getCueWithOverrides(baseCue.id);
          const isCustom = store.hasCueOverride(cue.id);
          const owned = store.ownsCue(cue.id);
          const equipped = equippedId === cue.id;
          const card = el('article', `catalog-card${equipped ? ' is-equipped' : ''}`);
          card.dataset.cueId = cue.id;

          const head = el('div', 'card-head');
          const titleWrap = el('div');
          titleWrap.appendChild(el('h3', 'card-title', cue.name));
          titleWrap.appendChild(el('span', 'card-tier', `${cue.tier}${isCustom ? ' · Custom' : ''}`));
          head.appendChild(titleWrap);
          head.appendChild(el('span', 'card-price', owned ? 'Owned' : `${cue.price} ${CURRENCY_NAME}`));
          card.appendChild(head);

          const preview = document.createElement('canvas');
          preview.className = 'cue-preview-canvas';
          card.appendChild(preview);

          card.appendChild(el('p', 'card-desc', cue.description));

          const stats = el('div', 'stat-list');
          stats.append(
            statBarRow('Power', cue.power),
            statBarRow('Spin', cue.spin),
            statBarRow('Aim', cue.aim),
            statBarRow('Control', cue.control)
          );
          card.appendChild(stats);

          const action = el('button', equipped ? 'btn btn-ghost btn-block' : owned ? 'btn btn-secondary btn-block' : 'btn btn-brass btn-block');
          action.id = `store-cue-btn-${cue.id}`;
          action.disabled = equipped;
          action.textContent = equipped ? 'Equipped' : owned ? 'Equip Cue' : `Buy · ${cue.price} ${CURRENCY_NAME}`;
          action.onclick = () => {
            let notice = '';
            if (owned) {
              store.equipCue(cue.id);
              this.onEquipChanged('cue', cue);
              notice = `Equipped ${cue.name}`;
            } else {
              const res = store.buyCue(cue.id);
              if (!res.ok) {
                this.onToast(res.error, true);
                return;
              }
              this.onEquipChanged('cue', cue);
              notice = `Unlocked & equipped ${cue.name}!`;
            }
            render();
            this.onToast(notice);
          };
          card.appendChild(action);
          grid.appendChild(card);

          requestAnimationFrame(() => renderCuePreview(preview, cue));
        }
      } else {
        const equippedId = store.profile.equippedClothId;
        for (const cloth of CLOTHS) {
          const owned = store.ownsCloth(cloth.id);
          const equipped = equippedId === cloth.id;
          const card = el('article', `catalog-card${equipped ? ' is-equipped' : ''}`);
          card.dataset.clothId = cloth.id;

          const head = el('div', 'card-head');
          const titleWrap = el('div');
          titleWrap.appendChild(el('h3', 'card-title', cloth.name));
          titleWrap.appendChild(el('span', 'card-tier', `${cloth.speedLabel} Felt`));
          head.appendChild(titleWrap);
          head.appendChild(el('span', 'card-price', owned ? 'Owned' : `${cloth.price} ${CURRENCY_NAME}`));
          card.appendChild(head);

          const preview = document.createElement('canvas');
          preview.className = 'cloth-preview-canvas';
          card.appendChild(preview);

          card.appendChild(el('p', 'card-desc', cloth.description));

          const stats = el('div', 'stat-list');
          stats.append(
            statBarRow('Roll Speed', cloth.speedRating),
            statBarRow('Friction', Math.round((cloth.muRoll / 0.042) * 100))
          );
          card.appendChild(stats);

          const action = el('button', equipped ? 'btn btn-ghost btn-block' : owned ? 'btn btn-secondary btn-block' : 'btn btn-brass btn-block');
          action.id = `store-cloth-btn-${cloth.id}`;
          action.disabled = equipped;
          action.textContent = equipped ? 'Equipped' : owned ? 'Equip Cloth' : `Buy · ${cloth.price} ${CURRENCY_NAME}`;
          action.onclick = () => {
            let notice = '';
            if (owned) {
              store.equipCloth(cloth.id);
              this.onEquipChanged('cloth', cloth);
              notice = `Switched cloth to ${cloth.name}`;
            } else {
              const res = store.buyCloth(cloth.id);
              if (!res.ok) {
                this.onToast(res.error, true);
                return;
              }
              this.onEquipChanged('cloth', cloth);
              notice = `Unlocked & equipped ${cloth.name}!`;
            }
            render();
            this.onToast(notice);
          };
          card.appendChild(action);
          grid.appendChild(card);

          requestAnimationFrame(() => renderClothPreview(preview, cloth));
        }
      }

      this.body.appendChild(grid);
    };
    render();
  }

  openLoadout(kind = 'cloths') {
    let tab = kind;
    const render = () => {
      this.open('loadout', 'Customize Table & Cue', 'Instantly swap your cloth design or cue stick mid-session.');
      const tabs = el('div', 'segmented-tabs');
      const clothTab = el('button', `seg-tab${tab === 'cloths' ? ' is-active' : ''}`, 'Table Cloth');
      const cueTab = el('button', `seg-tab${tab === 'cues' ? ' is-active' : ''}`, 'Cue Stick');
      clothTab.onclick = () => { tab = 'cloths'; render(); };
      cueTab.onclick = () => { tab = 'cues'; render(); };
      tabs.append(clothTab, cueTab);
      this.body.appendChild(tabs);

      const list = el('div', 'quick-grid');
      if (tab === 'cloths') {
        for (const cloth of CLOTHS) {
          const owned = store.ownsCloth(cloth.id);
          const equipped = store.profile.equippedClothId === cloth.id;
          const card = el('div', `quick-card${equipped ? ' is-equipped' : ''}${!owned ? ' is-locked' : ''}`);
          const preview = document.createElement('canvas');
          preview.className = 'cloth-preview-canvas mini';
          card.appendChild(preview);
          const info = el('div', 'quick-info');
          info.appendChild(el('strong', '', cloth.name));
          info.appendChild(el('span', '', `${cloth.speedLabel} · ${owned ? (equipped ? 'Active' : 'Owned') : `${cloth.price} ${CURRENCY_NAME}`}`));
          card.appendChild(info);
          card.onclick = () => {
            if (owned) {
              store.equipCloth(cloth.id);
              this.onEquipChanged('cloth', cloth);
              render();
              this.onToast(`Cloth changed to ${cloth.name}`);
            } else {
              this.openStore('cloths');
            }
          };
          list.appendChild(card);
          requestAnimationFrame(() => renderClothPreview(preview, cloth));
        }
      } else {
        for (const baseCue of CUES) {
          const cue = store.getCueWithOverrides(baseCue.id);
          const owned = store.ownsCue(cue.id);
          const equipped = store.profile.equippedCueId === cue.id;
          const card = el('div', `quick-card${equipped ? ' is-equipped' : ''}${!owned ? ' is-locked' : ''}`);
          const preview = document.createElement('canvas');
          preview.className = 'cue-preview-canvas mini';
          card.appendChild(preview);
          const info = el('div', 'quick-info');
          info.appendChild(el('strong', '', `${cue.name}${store.hasCueOverride(cue.id) ? ' *' : ''}`));
          info.appendChild(el('span', '', `PWR ${cue.power} · AIM ${cue.aim} · ${owned ? (equipped ? 'Active' : 'Owned') : `${cue.price} ${CURRENCY_NAME}`}`));
          card.appendChild(info);
          card.onclick = () => {
            if (owned) {
              store.equipCue(cue.id);
              this.onEquipChanged('cue', cue);
              render();
              this.onToast(`Cue changed to ${cue.name}`);
            } else {
              this.openStore('cues');
            }
          };
          list.appendChild(card);
          requestAnimationFrame(() => renderCuePreview(preview, cue));
        }
      }
      this.body.appendChild(list);

      const foot = el('div', 'modal-footer-bar');
      const storeBtn = el('button', 'btn btn-brass', 'Browse Pro Shop');
      storeBtn.onclick = () => this.openStore(tab);
      foot.appendChild(storeBtn);
      this.body.appendChild(foot);
    };
    render();
  }

  openPlayMenu({
    onStartPassAndPlay,
    onCreateRoom,
    onJoinRoom,
    onLoadTurnCode,
    onExportTurnCode,
    onStartAi,
    onStartPractice,
    activeRoomCode = null,
    canExportTurn = false,
    initialTab = 'pass-play'
  }) {
    let tab = initialTab;
    let selectedStake = 50;
    let selectedAiTier = 'rookie';

    const render = () => {
      this.open('play', 'Play & Turn-Based Multiplayer', 'Challenge a friend locally, share a room code, exchange turn codes, or practice solo.');

      const tabs = el('div', 'segmented-tabs multi-tabs');
      const defs = [
        ['pass-play', '2P Pass & Play'],
        ['rooms', 'Turn-Based Rooms'],
        ['ai', 'vs AI'],
        ['practice', 'Practice']
      ];
      for (const [id, label] of defs) {
        const b = el('button', `seg-tab${tab === id ? ' is-active' : ''}`, label);
        b.id = `play-tab-${id}`;
        b.onclick = () => { tab = id; render(); };
        tabs.appendChild(b);
      }
      this.body.appendChild(tabs);

      const panel = el('div', 'mode-panel');

      if (tab === 'pass-play') {
        const row = el('div', 'form-grid');
        const p1Group = el('label', 'field-group');
        p1Group.appendChild(el('span', 'field-label', 'Player 1 Name'));
        const p1Input = document.createElement('input');
        p1Input.id = 'pp-player1';
        p1Input.className = 'text-input';
        p1Input.value = store.profile.playerName || 'Player 1';
        p1Input.maxLength = 20;
        p1Group.appendChild(p1Input);

        const p2Group = el('label', 'field-group');
        p2Group.appendChild(el('span', 'field-label', 'Player 2 Name'));
        const p2Input = document.createElement('input');
        p2Input.id = 'pp-player2';
        p2Input.className = 'text-input';
        p2Input.value = 'Player 2';
        p2Input.maxLength = 20;
        p2Group.appendChild(p2Input);
        row.append(p1Group, p2Group);
        panel.appendChild(row);

        panel.appendChild(this.buildStakePicker(selectedStake, (s) => { selectedStake = s; }));

        const startBtn = el('button', 'btn btn-brass btn-lg btn-block', selectedStake > 0 ? `Start Match (${selectedStake} ${CURRENCY_NAME} Stake)` : 'Start Friendly Match');
        startBtn.id = 'pp-start-btn';
        startBtn.onclick = () => {
          const p1 = p1Input.value.trim() || 'Player 1';
          const p2 = p2Input.value.trim() || 'Player 2';
          store.setPlayerName(p1);
          onStartPassAndPlay({ p1, p2, stake: selectedStake });
        };
        panel.appendChild(startBtn);
      } else if (tab === 'rooms') {
        if (activeRoomCode) {
          const activeBox = el('div', 'callout-box');
          activeBox.appendChild(el('strong', '', `Active Room: ${activeRoomCode}`));
          activeBox.appendChild(el('span', '', 'Share this 4-character code with your opponent to play turn by turn.'));
          panel.appendChild(activeBox);
        }

        const cards = el('div', 'rooms-split');

        // Create Room card
        const createCard = el('div', 'mode-card');
        createCard.appendChild(el('h3', 'card-title', 'Create Online Room'));
        createCard.appendChild(el('p', 'card-desc', 'Generate a 4-character room code for live turn-based play with animated shot replay.'));
        const hostInput = document.createElement('input');
        hostInput.id = 'room-host-name';
        hostInput.className = 'text-input';
        hostInput.placeholder = 'Your name';
        hostInput.value = store.profile.playerName || 'Player 1';
        hostInput.maxLength = 20;
        createCard.appendChild(hostInput);
        const createBtn = el('button', 'btn btn-brass btn-block', 'Create Room');
        createBtn.id = 'room-create-btn';
        createBtn.onclick = async () => {
          createBtn.disabled = true;
          createBtn.textContent = 'Creating...';
          try {
            const name = hostInput.value.trim() || 'Player 1';
            store.setPlayerName(name);
            const room = await onCreateRoom({ hostName: name, stake: 0 });
            const codeBanner = el('div', 'room-code-display');
            codeBanner.id = 'created-room-code';
            codeBanner.appendChild(el('span', 'field-label', 'Room Code'));
            codeBanner.appendChild(el('div', 'code-big', room.code));
            codeBanner.appendChild(el('p', 'card-desc', 'Waiting for Player 2 to join this code in another tab or device...'));
            const copyBtn = el('button', 'btn btn-secondary btn-sm', 'Copy Code');
            copyBtn.onclick = () => {
              navigator.clipboard?.writeText(room.code).catch(() => {});
              this.onToast(`Copied room code ${room.code}`);
            };
            codeBanner.appendChild(copyBtn);
            createCard.appendChild(codeBanner);
            createBtn.textContent = 'Room Active';
          } catch (err) {
            this.onToast(err.message, true);
            createBtn.disabled = false;
            createBtn.textContent = 'Create Room';
          }
        };
        createCard.appendChild(createBtn);

        // Join Room card
        const joinCard = el('div', 'mode-card');
        joinCard.appendChild(el('h3', 'card-title', 'Join Online Room'));
        joinCard.appendChild(el('p', 'card-desc', 'Enter a friend\'s 4-character room code to take your seat at the table.'));
        const guestInput = document.createElement('input');
        guestInput.id = 'room-guest-name';
        guestInput.className = 'text-input';
        guestInput.placeholder = 'Your name';
        guestInput.value = 'Player 2';
        guestInput.maxLength = 20;
        const codeInput = document.createElement('input');
        codeInput.id = 'room-join-code';
        codeInput.className = 'text-input code-input';
        codeInput.placeholder = 'ABCD';
        codeInput.maxLength = 4;
        joinCard.append(guestInput, codeInput);
        const joinBtn = el('button', 'btn btn-secondary btn-block', 'Join Room');
        joinBtn.id = 'room-join-btn';
        joinBtn.onclick = async () => {
          joinBtn.disabled = true;
          try {
            await onJoinRoom({
              code: codeInput.value.trim().toUpperCase(),
              playerName: guestInput.value.trim() || 'Player 2'
            });
          } catch (err) {
            this.onToast(err.message, true);
            joinBtn.disabled = false;
          }
        };
        joinCard.appendChild(joinBtn);
        cards.append(createCard, joinCard);
        panel.appendChild(cards);

        // Async Turn Code Exchange (works even offline)
        const asyncBox = el('div', 'mode-card async-card');
        asyncBox.appendChild(el('h3', 'card-title', 'Async Turn Code Exchange'));
        asyncBox.appendChild(el('p', 'card-desc', 'Copy the exact table & shot state as a text code to pass turns asynchronously via chat.'));
        const asyncRow = el('div', 'async-actions');
        const exportBtn = el('button', 'btn btn-secondary', 'Copy Current Turn Code');
        exportBtn.id = 'export-turn-code-btn';
        exportBtn.disabled = !canExportTurn;
        const codeOutput = document.createElement('textarea');
        codeOutput.id = 'turn-code-io';
        codeOutput.className = 'turn-code-box';
        codeOutput.rows = 2;
        codeOutput.placeholder = 'Paste an AI8-... turn code here or click Copy Current Turn Code above.';
        exportBtn.onclick = () => {
          const code = onExportTurnCode();
          codeOutput.value = code;
          codeOutput.select();
          navigator.clipboard?.writeText(code).catch(() => {});
          this.onToast('Turn code generated & copied!');
        };
        const importBtn = el('button', 'btn btn-brass', 'Load Turn Code');
        importBtn.id = 'load-turn-code-btn';
        importBtn.onclick = () => {
          try {
            onLoadTurnCode(codeOutput.value.trim());
          } catch (err) {
            this.onToast(err.message || 'Invalid turn code', true);
          }
        };
        asyncRow.append(exportBtn, importBtn);
        asyncBox.append(asyncRow, codeOutput);
        panel.appendChild(asyncBox);
      } else if (tab === 'ai') {
        const tierGrid = el('div', 'ai-tier-grid');
        for (const tier of AI_TIERS) {
          const card = el('button', `tier-card${selectedAiTier === tier.id ? ' is-selected' : ''}`);
          card.id = `ai-tier-${tier.id}`;
          card.appendChild(el('h3', 'card-title', tier.name));
          card.appendChild(el('p', 'card-desc', tier.subtitle));
          card.appendChild(el('span', 'card-price', `${tier.entryStake} ${CURRENCY_NAME} Entry → ${tier.entryStake * tier.rewardMultiplier} Pot`));
          card.onclick = () => { selectedAiTier = tier.id; render(); };
          tierGrid.appendChild(card);
        }
        panel.appendChild(tierGrid);

        const activeTier = AI_TIERS.find((t) => t.id === selectedAiTier) || AI_TIERS[0];
        const btn = el('button', 'btn btn-brass btn-lg btn-block', `Challenge ${activeTier.name} (${activeTier.entryStake} ${CURRENCY_NAME})`);
        btn.id = 'ai-start-btn';
        btn.onclick = () => onStartAi({ tierId: activeTier.id, stake: activeTier.entryStake });
        panel.appendChild(btn);
      } else if (tab === 'practice') {
        const box = el('div', 'mode-card');
        box.appendChild(el('h3', 'card-title', 'Free Practice Table'));
        box.appendChild(el('p', 'card-desc', 'Experiment with draw, follow, English, cushion rebounds, and different table cloths with instant ball-in-hand and live shot telemetry. Zero Chips risked.'));
        const btn = el('button', 'btn btn-brass btn-lg btn-block', 'Enter Practice Mode');
        btn.id = 'practice-start-btn';
        btn.onclick = () => onStartPractice();
        box.appendChild(btn);
        panel.appendChild(box);
      }

      this.body.appendChild(panel);
    };
    render();
  }

  buildStakePicker(selected, onChange) {
    const wrap = el('div', 'stake-wrap');
    wrap.appendChild(el('span', 'field-label', `Table Stake (${CURRENCY_NAME})`));
    const row = el('div', 'stake-row');
    for (const s of MATCH_STAKES) {
      const btn = el('button', `stake-pill${selected === s ? ' is-active' : ''}`, s === 0 ? 'Free' : `${s}`);
      btn.type = 'button';
      btn.onclick = () => {
        onChange(s);
        row.querySelectorAll('.stake-pill').forEach((p) => p.classList.remove('is-active'));
        btn.classList.add('is-active');
      };
      row.appendChild(btn);
    }
    wrap.appendChild(row);
    return wrap;
  }

  openMatchOver({ winnerName, winReason, chipsWon, modeLabel, onRematch, onOpenMenu, onOpenStore }) {
    this.open('match-over', `${winnerName} Wins!`, winReason);
    const card = el('div', 'match-over-card');
    if (chipsWon > 0) {
      card.appendChild(el('div', 'reward-banner', `+${chipsWon} ${CURRENCY_NAME} Awarded`));
    }
    card.appendChild(el('p', 'card-desc', `${modeLabel} · Record: ${store.profile.stats.won}W / ${store.profile.stats.played}P · Best Streak: ${store.profile.stats.bestStreak}`));
    const actions = el('div', 'match-over-actions');
    const rematchBtn = el('button', 'btn btn-brass btn-lg', 'Rematch');
    rematchBtn.id = 'match-rematch-btn';
    rematchBtn.onclick = () => { this.close(); onRematch(); };
    const storeBtn = el('button', 'btn btn-secondary', 'Pro Shop');
    storeBtn.onclick = () => onOpenStore();
    const menuBtn = el('button', 'btn btn-ghost', 'Switch Mode');
    menuBtn.onclick = () => onOpenMenu();
    actions.append(rematchBtn, storeBtn, menuBtn);
    card.appendChild(actions);
    this.body.appendChild(card);
  }

  openCheats({ onChipsAdded } = {}) {
    let selectedCueId = store.profile.equippedCueId;

    const formatMetrics = (cue) => {
      const speed = getMaxSpeedForCue(cue).toFixed(1);
      const lineLen = getAimMetricsForCue(cue).objectLineLen.toFixed(2);
      return `Max Speed: ${speed} m/s · Directional Line: ${lineLen} m`;
    };

    const render = (notice = null, isError = false) => {
      this.open('cheats', 'Cheat Console', `Add ${CURRENCY_NAME}, tune cue stats live, or apply a cheat code.`);
      const wallet = el('div', 'wallet-chip-pill', `${store.getChips().toLocaleString()} ${CURRENCY_NAME}`);
      this.headerExtra.appendChild(wallet);

      const guestBar = this.buildGuestSyncBar();
      if (guestBar) this.body.appendChild(guestBar);

      const grid = el('div', 'cheat-grid');

      // 1) Coins / Chips card
      const coinsCard = el('div', 'cheat-card');
      coinsCard.appendChild(el('h3', 'card-title', `${CURRENCY_NAME} Balance`));
      coinsCard.appendChild(el('p', 'card-desc', `Quickly add ${CURRENCY_NAME} or set any custom balance.`));

      const presetRow = el('div', 'cheat-preset-row');
      for (const amt of [100, 500, 1000, 5000, 10000]) {
        const b = el('button', 'btn btn-secondary btn-sm', `+${amt.toLocaleString()}`);
        b.id = `cheat-add-${amt}`;
        b.type = 'button';
        b.onclick = () => {
          const res = store.cheatAddChips(amt);
          if (res.ok) {
            onChipsAdded?.(res.added);
            render(`Added +${res.added.toLocaleString()} ${CURRENCY_NAME} (Balance: ${res.balance.toLocaleString()}).`);
          } else {
            this.onToast(res.error, true);
          }
        };
        presetRow.appendChild(b);
      }
      coinsCard.appendChild(presetRow);

      const amountInput = document.createElement('input');
      amountInput.id = 'cheat-chips-input';
      amountInput.className = 'text-input';
      amountInput.type = 'number';
      amountInput.min = '0';
      amountInput.max = '99999999';
      amountInput.step = '100';
      amountInput.value = '2500';
      amountInput.placeholder = `Custom ${CURRENCY_NAME}`;

      const chipsRow = el('div', 'cheat-inline-row');
      const addBtn = el('button', 'btn btn-brass btn-sm', `Add ${CURRENCY_NAME}`);
      addBtn.id = 'cheat-add-chips-btn';
      addBtn.type = 'button';
      addBtn.onclick = () => {
        const res = store.cheatAddChips(amountInput.value);
        if (res.ok) {
          onChipsAdded?.(res.added);
          render(`Added +${res.added.toLocaleString()} ${CURRENCY_NAME} (Balance: ${res.balance.toLocaleString()}).`);
        } else {
          this.onToast(res.error, true);
        }
      };

      const setBtn = el('button', 'btn btn-ghost btn-sm', 'Set Balance');
      setBtn.id = 'cheat-set-chips-btn';
      setBtn.type = 'button';
      setBtn.onclick = () => {
        const res = store.cheatSetChips(amountInput.value);
        if (res.ok) {
          render(`Balance set to ${res.balance.toLocaleString()} ${CURRENCY_NAME}.`);
        } else {
          this.onToast(res.error, true);
        }
      };
      chipsRow.append(amountInput, addBtn, setBtn);
      coinsCard.appendChild(chipsRow);

      // 2) Cue Stat Editor card
      const cueCard = el('div', 'cheat-card');
      cueCard.appendChild(el('h3', 'card-title', 'Cue Stat Editor'));

      const select = document.createElement('select');
      select.id = 'cheat-cue-select';
      select.className = 'cheat-select';
      for (const baseCue of CUES) {
        const opt = document.createElement('option');
        opt.value = baseCue.id;
        const eqTag = baseCue.id === store.profile.equippedCueId ? ' (Equipped)' : '';
        const modTag = store.hasCueOverride(baseCue.id) ? ' *' : '';
        opt.textContent = `${baseCue.name}${eqTag}${modTag}`;
        if (baseCue.id === selectedCueId) opt.selected = true;
        select.appendChild(opt);
      }
      select.onchange = () => {
        selectedCueId = select.value;
        render();
      };
      cueCard.appendChild(select);

      const activeCue = store.getCueWithOverrides(selectedCueId);
      const metricsEl = el('div', 'cheat-metrics-pill', formatMetrics(activeCue));
      metricsEl.id = 'cheat-cue-metrics';
      cueCard.appendChild(metricsEl);

      const sliderList = el('div', 'cheat-slider-list');
      const statDefs = [
        ['power', 'Power'],
        ['aim', 'Aim'],
        ['spin', 'Spin'],
        ['control', 'Control']
      ];
      for (const [key, label] of statDefs) {
        const row = el('label', 'cheat-slider-row');
        row.appendChild(el('span', 'stat-label', label));
        const input = document.createElement('input');
        input.id = `cheat-stat-${key}`;
        input.className = 'cheat-range';
        input.type = 'range';
        input.min = '20';
        input.max = '100';
        input.step = '1';
        input.value = String(activeCue[key]);
        const valEl = el('span', 'stat-val', String(activeCue[key]));
        valEl.id = `cheat-stat-val-${key}`;

        input.oninput = () => {
          const val = Number(input.value);
          valEl.textContent = String(val);
          const res = store.cheatSetCueStats(selectedCueId, { [key]: val });
          if (res.ok) {
            metricsEl.textContent = formatMetrics(res.cue);
            if (selectedCueId === store.profile.equippedCueId) {
              this.onEquipChanged('cue', res.cue, true);
            }
          }
        };
        row.append(input, valEl);
        sliderList.appendChild(row);
      }
      cueCard.appendChild(sliderList);

      const cueBtnRow = el('div', 'cheat-preset-row');
      const maxBtn = el('button', 'btn btn-brass btn-sm', 'Max Cue (100)');
      maxBtn.id = 'cheat-max-cue-btn';
      maxBtn.type = 'button';
      maxBtn.onclick = () => {
        const res = store.cheatSetCueStats(selectedCueId, { power: 100, aim: 100, spin: 100, control: 100 });
        if (res.ok) {
          if (selectedCueId === store.profile.equippedCueId) {
            this.onEquipChanged('cue', res.cue, true);
          }
          render(`${res.cue.name} stats maxed to 100!`);
        }
      };

      const resetBtn = el('button', 'btn btn-secondary btn-sm', 'Reset Cue');
      resetBtn.id = 'cheat-reset-cue-btn';
      resetBtn.type = 'button';
      resetBtn.onclick = () => {
        store.cheatResetCueStats(selectedCueId);
        const restored = store.getCueWithOverrides(selectedCueId);
        if (selectedCueId === store.profile.equippedCueId) {
          this.onEquipChanged('cue', restored, true);
        }
        render(`${restored.name} reset to factory stats.`);
      };

      const unlockBtn = el('button', 'btn btn-ghost btn-sm', 'Unlock All Gear');
      unlockBtn.id = 'cheat-unlock-all-btn';
      unlockBtn.type = 'button';
      unlockBtn.onclick = () => {
        store.cheatUnlockAll();
        render('All cues & cloths unlocked in the Pro Shop!');
      };

      cueBtnRow.append(maxBtn, resetBtn, unlockBtn);
      cueCard.appendChild(cueBtnRow);

      // 3) Cheat Code input card
      const codeCard = el('div', 'cheat-card cheat-card-wide');
      codeCard.appendChild(el('h3', 'card-title', 'Cheat Code'));
      const codeRow = el('div', 'cheat-inline-row');
      const codeInput = document.createElement('input');
      codeInput.id = 'cheat-code-input';
      codeInput.className = 'text-input code-input';
      codeInput.placeholder = 'RICH · JACKPOT · MAXCUE · UNLOCKALL · RESET';
      codeInput.maxLength = 24;

      const submitCode = () => {
        const res = store.applyCheatCode(codeInput.value);
        if (!res.ok) {
          this.onToast(res.error, true);
          return;
        }
        if (res.kind === 'chips' && res.amount > 0) {
          onChipsAdded?.(res.amount);
        }
        if (res.kind === 'reset') {
          selectedCueId = store.profile.equippedCueId;
          if (res.cue) this.onEquipChanged('cue', res.cue, true);
          if (res.cloth) this.onEquipChanged('cloth', res.cloth, true);
        } else if (res.kind === 'cue' && res.cue) {
          this.onEquipChanged('cue', res.cue, true);
        }
        render(res.message, false);
      };

      const applyBtn = el('button', 'btn btn-brass btn-sm', 'Apply Code');
      applyBtn.id = 'cheat-code-btn';
      applyBtn.type = 'button';
      applyBtn.onclick = submitCode;
      codeInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          submitCode();
        }
      });

      codeRow.append(codeInput, applyBtn);
      codeCard.appendChild(codeRow);

      grid.append(coinsCard, cueCard, codeCard);
      this.body.appendChild(grid);

      if (notice) {
        this.onToast(notice, isError);
      }
    };

    render();
  }

  openAccount({ initialTab = 'login', authService, onAuthChanged } = {}) {
    let tab = initialTab === 'register' ? 'register' : 'login';

    const render = (notice = null, isError = false) => {
      const authState = authService.getState();

      if (!authState.isSignedIn) {
        this.open(
          'account',
          'Player Account',
          'Sign in or create an account to keep your Chips, gear, stats, and tuning.'
        );

        const tabs = el('div', 'segmented-tabs');
        const loginTab = el('button', `seg-tab${tab === 'login' ? ' is-active' : ''}`, 'Sign In');
        loginTab.id = 'auth-tab-login';
        loginTab.type = 'button';
        const regTab = el('button', `seg-tab${tab === 'register' ? ' is-active' : ''}`, 'Create Account');
        regTab.id = 'auth-tab-register';
        regTab.type = 'button';
        loginTab.onclick = () => { tab = 'login'; render(); };
        regTab.onclick = () => { tab = 'register'; render(); };
        tabs.append(loginTab, regTab);
        this.body.appendChild(tabs);

        const form = el('form', 'auth-form');
        form.autocomplete = 'on';

        if (tab === 'login') {
          const userGroup = el('label', 'field-group');
          userGroup.appendChild(el('span', 'field-label', 'Username'));
          const userInput = document.createElement('input');
          userInput.id = 'auth-login-username';
          userInput.className = 'text-input';
          userInput.type = 'text';
          userInput.placeholder = 'Enter username';
          userInput.maxLength = 20;
          userInput.autocomplete = 'username';
          userGroup.appendChild(userInput);

          const passGroup = el('label', 'field-group');
          passGroup.appendChild(el('span', 'field-label', 'Password'));
          const passInput = document.createElement('input');
          passInput.id = 'auth-login-password';
          passInput.className = 'text-input';
          passInput.type = 'password';
          passInput.placeholder = 'Enter password';
          passInput.maxLength = 72;
          passInput.autocomplete = 'current-password';
          passGroup.appendChild(passInput);

          const submitBtn = el('button', 'btn btn-brass btn-lg btn-block', 'Sign In');
          submitBtn.id = 'auth-login-btn';
          submitBtn.type = 'submit';

          form.onsubmit = async (e) => {
            e.preventDefault();
            submitBtn.disabled = true;
            submitBtn.textContent = 'Signing in...';
            const res = await authService.login({
              username: userInput.value,
              password: passInput.value
            });
            if (!res.ok) {
              submitBtn.disabled = false;
              submitBtn.textContent = 'Sign In';
              this.onToast(res.error, true);
              return;
            }
            onAuthChanged?.(authService.getState());
            render(`Welcome back, ${res.account.username}!`);
          };

          form.append(userGroup, passGroup, submitBtn);
        } else {
          const userGroup = el('label', 'field-group');
          userGroup.appendChild(el('span', 'field-label', 'Username (3–20 characters)'));
          const userInput = document.createElement('input');
          userInput.id = 'auth-reg-username';
          userInput.className = 'text-input';
          userInput.type = 'text';
          userInput.placeholder = 'Choose a username';
          userInput.maxLength = 20;
          userInput.autocomplete = 'username';
          userGroup.appendChild(userInput);

          const passGroup = el('label', 'field-group');
          passGroup.appendChild(el('span', 'field-label', 'Password (min 4 characters)'));
          const passInput = document.createElement('input');
          passInput.id = 'auth-reg-password';
          passInput.className = 'text-input';
          passInput.type = 'password';
          passInput.placeholder = 'Create a password';
          passInput.maxLength = 72;
          passInput.autocomplete = 'new-password';
          passGroup.appendChild(passInput);

          const confirmGroup = el('label', 'field-group');
          confirmGroup.appendChild(el('span', 'field-label', 'Confirm Password'));
          const confirmInput = document.createElement('input');
          confirmInput.id = 'auth-reg-confirm';
          confirmInput.className = 'text-input';
          confirmInput.type = 'password';
          confirmInput.placeholder = 'Re-enter password';
          confirmInput.maxLength = 72;
          confirmInput.autocomplete = 'new-password';
          confirmGroup.appendChild(confirmInput);

          const keepLabel = el('label', 'auth-checkbox-row');
          const keepCheckbox = document.createElement('input');
          keepCheckbox.id = 'auth-keep-guest';
          keepCheckbox.type = 'checkbox';
          keepCheckbox.checked = true;
          keepLabel.append(keepCheckbox, el('span', '', 'Keep current guest progress (Chips, gear & stats)'));

          const submitBtn = el('button', 'btn btn-brass btn-lg btn-block', 'Create Account');
          submitBtn.id = 'auth-reg-btn';
          submitBtn.type = 'submit';

          form.onsubmit = async (e) => {
            e.preventDefault();
            if (passInput.value !== confirmInput.value) {
              this.onToast('Passwords do not match.', true);
              return;
            }
            submitBtn.disabled = true;
            submitBtn.textContent = 'Creating...';
            const res = await authService.register({
              username: userInput.value,
              password: passInput.value,
              keepGuestProgress: keepCheckbox.checked
            });
            if (!res.ok) {
              submitBtn.disabled = false;
              submitBtn.textContent = 'Create Account';
              this.onToast(res.error, true);
              return;
            }
            onAuthChanged?.(authService.getState());
            render(`Account "${res.account.username}" created — progress saved!`);
          };

          form.append(userGroup, passGroup, confirmGroup, keepLabel, submitBtn);
        }

        this.body.appendChild(form);
        if (notice) this.onToast(notice, isError);
        return;
      }

      // Signed-in account overview
      this.open(
        'account',
        'Player Account',
        authState.mode === 'server'
          ? 'Your Chips, unlocked cues, cloths, stats, and tuning auto-save to this account.'
          : 'Your progress is saved privately in this browser for this account.'
      );

      const panel = el('div', 'mode-panel');

      const hero = el('div', 'account-hero');
      const heroLeft = el('div', 'account-hero-left');
      const initial = (authState.username || 'P').charAt(0).toUpperCase();
      heroLeft.appendChild(el('div', 'account-avatar', initial));
      const meta = el('div', 'account-meta');
      meta.appendChild(el('h3', 'account-username', authState.username));
      const badgeClass = authState.syncStatus === 'error'
        ? 'sync-badge is-error'
        : authState.mode === 'local'
          ? 'sync-badge is-local'
          : 'sync-badge';
      const badgeText = authState.syncStatus === 'error'
        ? 'Sync Issue'
        : authState.syncStatus === 'saving'
          ? 'Saving...'
          : authState.mode === 'local'
            ? 'Browser Vault'
            : 'Account Synced';
      meta.appendChild(el('span', badgeClass, badgeText));
      heroLeft.appendChild(meta);

      const logoutBtn = el('button', 'btn btn-secondary btn-sm', 'Sign Out');
      logoutBtn.id = 'auth-logout-btn';
      logoutBtn.type = 'button';
      logoutBtn.onclick = async () => {
        logoutBtn.disabled = true;
        await authService.logout();
        onAuthChanged?.(authService.getState());
        tab = 'login';
        render('Signed out — back on guest table.');
      };
      hero.append(heroLeft, logoutBtn);
      panel.appendChild(hero);

      // Editable Table Display Name
      const nameCard = el('div', 'account-backup-box');
      nameCard.appendChild(el('span', 'field-label', 'Table Display Name'));
      const nameRow = el('div', 'cheat-inline-row');
      const nameInput = document.createElement('input');
      nameInput.id = 'account-player-name';
      nameInput.className = 'text-input';
      nameInput.maxLength = 20;
      nameInput.value = store.profile.playerName || authState.username;
      const saveNameBtn = el('button', 'btn btn-brass btn-sm', 'Save Name');
      saveNameBtn.id = 'account-save-name-btn';
      saveNameBtn.type = 'button';
      saveNameBtn.onclick = () => {
        const clean = nameInput.value.trim();
        if (!clean) {
          this.onToast('Enter a valid display name.', true);
          return;
        }
        store.setPlayerName(clean);
        onAuthChanged?.(authService.getState());
        render(`Display name updated to ${store.profile.playerName}.`);
      };
      nameRow.append(nameInput, saveNameBtn);
      nameCard.appendChild(nameRow);
      panel.appendChild(nameCard);

      // 6-tile Saved Progress Grid
      const statsGrid = el('div', 'account-stats-grid');
      const stats = store.profile.stats;
      const tiles = [
        [`${CURRENCY_NAME} Balance`, store.getChips().toLocaleString()],
        ['Cues Unlocked', `${store.profile.ownedCues.length} / ${CUES.length}`],
        ['Cloths Unlocked', `${store.profile.ownedCloths.length} / ${CLOTHS.length}`],
        ['Match Record', `${stats.won}W / ${stats.played}P`],
        ['Best Streak', String(stats.bestStreak)],
        [`Total ${CURRENCY_NAME} Earned`, stats.totalChipsEarned.toLocaleString()]
      ];
      for (const [label, value] of tiles) {
        const tile = el('div', 'account-stat-tile');
        tile.appendChild(el('span', 'account-stat-label', label));
        tile.appendChild(el('span', 'account-stat-value', value));
        statsGrid.appendChild(tile);
      }
      panel.appendChild(statsGrid);

      // Portable Backup / Restore code
      const backupBox = el('div', 'account-backup-box');
      backupBox.appendChild(el('span', 'field-label', 'Transfer / Backup Progress'));
      const backupInput = document.createElement('textarea');
      backupInput.id = 'account-backup-input';
      backupInput.className = 'turn-code-box';
      backupInput.rows = 2;
      backupInput.placeholder = 'Paste an AI8P-... backup code here to restore, or click Copy Backup Code below.';
      const backupRow = el('div', 'async-actions');
      const exportBtn = el('button', 'btn btn-secondary btn-sm', 'Copy Backup Code');
      exportBtn.id = 'account-export-btn';
      exportBtn.type = 'button';
      exportBtn.onclick = () => {
        const code = encodeProfileBackup(store.getSerializableProfile());
        backupInput.value = code;
        backupInput.select();
        navigator.clipboard?.writeText(code).catch(() => {});
        this.onToast('Backup code copied!');
      };
      const importBtn = el('button', 'btn btn-brass btn-sm', 'Restore Code');
      importBtn.id = 'account-import-btn';
      importBtn.type = 'button';
      importBtn.onclick = () => {
        try {
          authService.importBackupCode(backupInput.value);
          onAuthChanged?.(authService.getState());
          render('Progress restored from backup code!');
        } catch (err) {
          this.onToast(err.message || 'Invalid backup code.', true);
        }
      };
      backupRow.append(exportBtn, importBtn);
      backupBox.append(backupInput, backupRow);
      panel.appendChild(backupBox);

      this.body.appendChild(panel);
      if (notice) this.onToast(notice, isError);
    };

    render();
  }

  openHelp() {
    this.open('help', 'Controls & 8-Ball Guide', 'Built for both mouse and touchscreens.');
    const grid = el('div', 'help-grid');
    const items = [
      ['Aim (Mouse / Touch)', 'Aim stays fixed when you press — drag anywhere on the canvas (even on the cue stick) to rotate smoothly at a steady speed. Hold Shift while dragging or use the knurled Fine-Aim wheel for ultra-fine precision. Post-impact directional aim lines grow longer as you buy better cues in the Pro Shop.'],
      ['Power & Strike', 'Pull the cue power bar down (or right on compact mobile portrait) and release to shoot. Slide back under 4% or tap Cancel to abort. Max shot power increases only when purchasing better cues in the Pro Shop.'],
      ['Spin / English', 'Open the cue-ball Spin badge to place the tip contact point for Follow (top), Draw (back), or Left/Right English. Max safe tip offset scales with your cue\'s Spin stat.'],
      ['Ball in Hand & Calling 8', 'On the break or after an opponent foul, drag the glowing cue ball directly. When shooting the 8-ball, tap any pocket ring to call your target pocket.'],
      ['Keyboard Shortcuts', 'Arrow Left/Right aim · Hold Shift for ultra-fine · Hold Space to charge & release to shoot · R resets spin · Esc cancels · Shift+C or ~ opens Cheat Console.'],
      ['Single Currency (Chips)', 'Earn Chips by winning matches, sinking balls on the break, banks, combos, and called 8-ball finishes — or tap the ⚡ Cheat Console button to add Chips or customize cue stats.']
    ];
    for (const [title, desc] of items) {
      const box = el('div', 'mode-card');
      box.appendChild(el('h3', 'card-title', title));
      box.appendChild(el('p', 'card-desc', desc));
      grid.appendChild(box);
    }
    this.body.appendChild(grid);
  }
}
