/**
 * The manor: a furnished, candlelit cross-section of a house you step into, not
 * four labelled boxes. Rooms are drawn by `art.ts` — bookshelves, hearths, a
 * moonlit garden — inside a walled exterior with a roofline and rain.
 *
 * State arrives by polling GET /api/state; the scene renders what the server
 * says and NEVER redraws while a panel is open, so nothing you're reading gets
 * yanked away. Acting opens a persistent result you dismiss yourself; clues
 * collect in a Case Journal you assemble; a Rules card explains everything.
 */

import * as Phaser from 'phaser';

import type { RedactedState } from '../../shared/api';
import { POLL_MS, ROOMS } from '../../shared/constants';
import type { ActionType, Room } from '../../shared/types';
import { act, fetchState, report, vote } from '../net';
import { audio } from '../audio';
import { drawRoomInterior, flame, motes } from '../art';
import { COLORS, body, giltButton, label, ornateFrame, smallCaps, vignette } from '../theme';

const ROOM_FLAVOR: Record<Room, string> = {
  LIBRARY: 'Dust, folios, and one drawer that will not lock.',
  PARLOR: 'The fire is always lit. Nobody admits to lighting it.',
  KITCHEN: 'Knives accounted for. Mostly.',
  GARDENS: 'The hedges hear everything.',
};

const RULES = [
  'A murder has been done, and the killer is still in the house.',
  '',
  '• You hold a secret role. The HEIRESS must survive; the SABOTEUR means to end her; the HOUSEHOLD must unmask them.',
  '• NIGHT: spend two candles. SEARCH a room to find evidence, WATCH to count who passed through, or — Saboteur only, once ever — STRIKE.',
  '• Then TESTIFY in the comments where you were. Truthfully… or not. Only the manor knows where you truly went.',
  '• DAY: weigh the evidence and VOTE to turn one resident out. A tie spares everyone.',
  '• The Saboteur strikes a ROOM, not a name — they must guess where the Heiress hides.',
  '',
  'Household wins by banishing the Saboteur or keeping the Heiress alive to the end.',
  'The Saboteur wins by striking her down. At the finish, every lie is published.',
];

export class Manor extends Phaser.Scene {
  private state!: RedactedState;
  private pollTimer?: ReturnType<typeof setInterval>;
  private countdownText?: Phaser.GameObjects.Text;
  private overlay?: Phaser.GameObjects.Container;
  private roleRevealed = false;
  private lastPhase = '';
  private lastSig = '';
  private lastWidth = 0;

  constructor() {
    super('Manor');
  }

  init(data: { state: RedactedState }): void {
    this.state = data.state;
    this.lastPhase = data.state.phase;
  }

  create(): void {
    this.buildRainTexture();
    this.drawAll();

    this.pollTimer = setInterval(() => {
      fetchState()
        .then((s) => this.onState(s))
        .catch(() => {});
    }, POLL_MS);
    this.events.once(Phaser.Scenes.Events.SHUTDOWN, () => {
      if (this.pollTimer) clearInterval(this.pollTimer);
    });

    this.scale.on('resize', () => {
      if (Math.abs(this.scale.width - this.lastWidth) > 2) this.drawAll();
    });
    this.time.addEvent({ delay: 1000, loop: true, callback: () => this.tickCountdown() });
  }

  // --- state flow -------------------------------------------------------------

  private onState(state: RedactedState): void {
    const phaseChanged = state.phase !== this.lastPhase;
    const sig = this.signature(state);
    const changed = sig !== this.lastSig;
    this.state = state;
    this.lastSig = sig;

    if (state.phase === 'ENDED') {
      if (this.pollTimer) clearInterval(this.pollTimer);
      this.scene.start('End', { state });
      return;
    }
    if (phaseChanged) {
      this.lastPhase = state.phase;
      this.closeOverlay();
      if (state.phase === 'NIGHT') audio.bell();
      this.cameras.main.fadeOut(450, 0, 0, 0);
      this.cameras.main.once(Phaser.Cameras.Scene2D.Events.FADE_OUT_COMPLETE, () => {
        this.drawAll();
        this.cameras.main.fadeIn(900, 26, 18, 16);
      });
      return;
    }
    if (!changed || this.overlay) return; // nothing new, or a panel is open — leave it be
    this.drawAll();
  }

  private signature(s: RedactedState): string {
    return JSON.stringify({
      phase: s.phase,
      cycle: s.cycle,
      ap: s.me?.apRemaining,
      alive: s.me?.alive,
      rooms: s.me?.roomsVisitedThisCycle,
      reported: s.me?.hasReportedThisCycle,
      voted: s.me?.votedFor,
      clues: s.me?.clues.length,
      players: s.players.map((p) => `${p.userId}:${p.alive ? 1 : 0}`),
      tally: s.voteTally,
      narr: s.narrations.length,
    });
  }

  // --- layout ----------------------------------------------------------------

  private drawAll(): void {
    this.closeOverlay();
    this.children.removeAll();

    const w = this.scale.width;
    const h = this.scale.height;
    this.lastWidth = w;
    const narrow = w < 560;

    // Night is dark, rainy, candlelit; day is pale, still, and cold. The two
    // read at a glance so you always know which half of the cycle you're in.
    const isNight = this.state.phase === 'NIGHT';
    this.cameras.main.setBackgroundColor(isNight ? COLORS.ground : 0x343640);
    if (isNight) this.drawRain(w);
    else this.drawDaylight(w, h);

    const headerH = narrow ? 92 : 104;
    this.drawHeader(w, headerH, narrow);

    // The house: an ornate walled frame with a roofline, holding the rooms.
    const top = headerH + (narrow ? 6 : 12);
    const bottom = h - 12;
    const frameX = 14;
    const frameW = w - 28;
    this.drawHouseShell(frameX, top, frameW, bottom - top);

    const cols = narrow ? 1 : 2;
    const rows = narrow ? 4 : 2;
    const gap = 10;
    const pad = 14;
    const gridX = frameX + pad;
    const gridY = top + pad + 10;
    const gridW = frameW - pad * 2;
    const gridH = bottom - top - pad * 2 - 10;
    const cellW = (gridW - gap * (cols - 1)) / cols;
    const cellH = (gridH - gap * (rows - 1)) / rows;

    const dead = this.state.me ? !this.state.me.alive : false;
    ROOMS.forEach((room, i) => {
      const col = i % cols;
      const row = Math.floor(i / cols);
      const x = gridX + col * (cellW + gap);
      const y = gridY + row * (cellH + gap);
      this.drawRoom(room, x, y, cellW, cellH, narrow, dead);
    });

    vignette(this, w, h);
    if (dead) this.drawDeadState(w, h);
  }

  private drawHouseShell(x: number, y: number, w: number, h: number): void {
    const g = this.add.graphics();
    // Roofline.
    g.fillStyle(0x241a14, 1);
    g.fillTriangle(x - 6, y + 12, x + w + 6, y + 12, x + w / 2, y - 16);
    g.lineStyle(2, COLORS.gilt, 0.5);
    g.lineBetween(x - 6, y + 12, x + w / 2, y - 16);
    g.lineBetween(x + w + 6, y + 12, x + w / 2, y - 16);
    // Chimneys.
    g.fillStyle(0x2a1f18, 1);
    g.fillRect(x + w * 0.7, y - 8, 14, 20);
    g.fillRect(x + w * 0.24, y - 4, 12, 16);
    // Outer walls.
    g.fillStyle(0x1f1611, 1);
    g.fillRect(x, y + 10, w, h - 10);
    ornateFrame(g, x, y + 10, w, h - 10);
  }

  private drawRoom(room: Room, x: number, y: number, w: number, h: number, narrow: boolean, dead: boolean): void {
    const visited = this.state.me?.roomsVisitedThisCycle.includes(room) ?? false;
    const active = visited;

    drawRoomInterior(this, room, x, y, w, h, active);

    // Phase & candle washes over each room:
    //  • DAY — a cold, even daylight; rooms are calm and not for acting.
    //  • NIGHT, candles spent — the room falls dark; your night is done.
    //  • NIGHT, still able to act — cool moon-shadow, the room you're in stays bright.
    const isNight = this.state.phase === 'NIGHT';
    const alive = this.state.me?.alive ?? false;
    const candlesSpent = isNight && alive && (this.state.me?.apRemaining ?? 0) === 0;
    if (dead) {
      this.add.rectangle(x, y, w, h, 0x0a0a0c, 0.5).setOrigin(0);
    } else if (!isNight) {
      this.add.rectangle(x, y, w, h, 0x9fb0cc, 0.16).setOrigin(0); // daylight
    } else if (candlesSpent) {
      this.add.rectangle(x, y, w, h, 0x04060c, 0.62).setOrigin(0); // gone dark
    } else if (!active) {
      this.add.rectangle(x, y, w, h, 0x0a1224, 0.3).setOrigin(0); // moon-shadow
    }

    // Name plate.
    const plate = this.add.graphics();
    plate.fillStyle(0x1a120c, 0.82);
    plate.fillRoundedRect(x + w / 2 - (narrow ? 66 : 78), y + h - 30, narrow ? 132 : 156, 22, 5);
    plate.lineStyle(1, COLORS.gilt, 0.5);
    plate.strokeRoundedRect(x + w / 2 - (narrow ? 66 : 78), y + h - 30, narrow ? 132 : 156, 22, 5);
    this.add
      .text(x + w / 2, y + h - 19, smallCaps(room), {
        ...label(narrow ? 12 : 14, COLORS.giltCss),
        fontStyle: 'bold',
      })
      .setOrigin(0.5);

    if (visited) {
      this.add.text(x + w - 16, y + 12, '🕯', { fontSize: '16px' }).setOrigin(0.5);
    }

    if (dead) return;

    // A persistent "tap to enter" prompt so it's never a mystery that rooms are
    // clickable — plus a hover ribbon and a dedicated input Zone (Zones hit-test
    // reliably where a transparent rectangle does not).
    const canAct = this.state.phase === 'NIGHT' && (this.state.me?.apRemaining ?? 0) > 0;
    const frame = this.add.graphics().setDepth(4);
    const drawFrame = (lw: number, alpha: number): void => {
      frame.clear();
      frame.lineStyle(lw, canAct ? COLORS.gilt : 0x6a5a3a, alpha);
      frame.strokeRect(x + 2, y + 2, w - 4, h - 4);
    };
    drawFrame(1.5, canAct ? 0.5 : 0.25);

    const ribbon = this.add
      .text(x + w / 2, y + 8, smallCaps(canAct ? `tap to enter the ${room}` : room), {
        ...label(11, COLORS.parchmentCss),
        backgroundColor: canAct ? COLORS.wineCss : '#2a2019',
        padding: { x: 8, y: 3 },
      })
      .setOrigin(0.5, 0)
      .setDepth(6)
      .setAlpha(canAct ? 0.92 : 0);

    const zone = this.add.zone(x, y, w, h).setOrigin(0).setDepth(5);
    zone.setInteractive({ useHandCursor: true });
    zone.on('pointerover', () => {
      ribbon.setAlpha(1);
      drawFrame(2.5, 0.95);
    });
    zone.on('pointerout', () => {
      ribbon.setAlpha(canAct ? 0.92 : 0);
      drawFrame(1.5, canAct ? 0.5 : 0.25);
    });
    zone.on('pointerdown', () => this.openActionPanel(room));
  }

  // --- header / HUD ------------------------------------------------------------

  private drawHeader(w: number, headerH: number, narrow: boolean): void {
    const me = this.state.me;
    const pad = 12;

    // Title.
    this.add
      .text(w / 2, 8, smallCaps('whispers of the manor'), {
        ...label(narrow ? 13 : 17, COLORS.giltCss),
        fontStyle: 'bold',
      })
      .setOrigin(0.5, 0);

    // One menu button folds Rules / Journal / Sound away, keeping the header calm.
    giltButton(this, w - pad - 16, 22, 32, 24, '☰', () => this.openMenu(), {
      fill: 0x2a1f1a,
      fontSize: 15,
    });

    // Cycle + countdown, right-aligned beneath the menu.
    this.add
      .text(w - pad, 42, smallCaps(`cycle ${this.state.cycle} / ${this.state.maxCycles}`), {
        ...label(narrow ? 11 : 12, COLORS.giltCss),
        fontStyle: 'bold',
      })
      .setOrigin(1, 0);
    this.countdownText = this.add
      .text(w - pad, 60, this.countdown(), label(narrow ? 11 : 12, COLORS.parchmentCss))
      .setOrigin(1, 0);

    // Role card (face-down until flipped).
    const cardW = 50;
    const cardH = 34;
    const cardX = pad + cardW / 2;
    const cardY = 34 + cardH / 2;
    const card = this.add.container(cardX, cardY);
    const face = this.add.graphics();
    if (this.roleRevealed && me) {
      const rc = me.role === 'SABOTEUR' ? COLORS.wine : COLORS.parchment;
      face.fillStyle(rc, 1);
      face.fillRoundedRect(-cardW / 2, -cardH / 2, cardW, cardH, 5);
      card.add(face);
      card.add(
        this.add
          .text(0, 0, smallCaps(me.role), {
            ...label(9, me.role === 'SABOTEUR' ? COLORS.parchmentCss : COLORS.wineCss),
            fontStyle: 'bold',
          })
          .setOrigin(0.5)
      );
    } else {
      face.fillStyle(COLORS.wine, 1);
      face.fillRoundedRect(-cardW / 2, -cardH / 2, cardW, cardH, 5);
      face.lineStyle(1, COLORS.gilt, 0.8);
      face.strokeRoundedRect(-cardW / 2 + 3, -cardH / 2 + 3, cardW - 6, cardH - 6, 4);
      card.add(face);
      card.add(this.add.text(0, 0, '❦', { fontSize: '16px', color: COLORS.giltCss }).setOrigin(0.5));
    }
    card.setSize(cardW, cardH).setInteractive({ useHandCursor: true });
    card.on('pointerdown', () => {
      audio.page();
      this.tweens.add({
        targets: card,
        scaleX: 0,
        duration: 120,
        yoyo: true,
        onYoyo: () => {
          this.roleRevealed = !this.roleRevealed;
          this.drawAll();
        },
      });
    });
    this.add
      .text(cardX, cardY + cardH / 2 + 3, smallCaps(this.roleRevealed ? 'hide' : 'your role'), label(8))
      .setOrigin(0.5, 0)
      .setAlpha(0.7);

    // AP candles beside the card.
    const apX = pad + cardW + 14;
    const ap = me?.apRemaining ?? 0;
    for (let i = 0; i < 2; i++) {
      const lit = i < ap;
      const cx = apX + 8 + i * 18;
      const cy = cardY - 2;
      const g = this.add.graphics();
      g.fillStyle(lit ? COLORS.parchment : 0x4a423a, 1);
      g.fillRect(cx - 3, cy - 4, 6, 16);
      if (lit) flame(this, cx, cy - 8, 0.7);
    }
    this.add.text(apX + 2, cardY + cardH / 2 + 3, smallCaps('candles'), label(8)).setOrigin(0, 0).setAlpha(0.7);

    // ONE clear instruction / primary action, centered — the "what do I do now".
    this.drawInstruction(w, headerH - 15, narrow, me);
  }

  /** The single line that tells the player exactly what to do this moment. */
  private drawInstruction(w: number, y: number, narrow: boolean, me: RedactedState['me']): void {
    if (!me) return;
    if (!me.alive) {
      this.add
        .text(w / 2, y, smallCaps('you are dead — watch and read the thread'), label(11, '#9b948a'))
        .setOrigin(0.5);
      return;
    }
    if (this.state.phase === 'DAY') {
      giltButton(this, w / 2, y, narrow ? 170 : 200, 28, 'Cast your vote', () => this.openVotePanel(), {
        fontSize: 12,
      });
      return;
    }
    // NIGHT
    if (me.roomsVisitedThisCycle.length > 0 && !me.hasReportedThisCycle) {
      giltButton(this, w / 2, y, narrow ? 190 : 220, 28, 'File your testimony', () => this.openReportPanel(), {
        fontSize: 12,
      });
      return;
    }
    if (me.hasReportedThisCycle) {
      this.add
        .text(w / 2, y, smallCaps('testimony filed · await the dawn'), label(11, COLORS.emberCss))
        .setOrigin(0.5)
        .setAlpha(0.9);
      return;
    }
    if (me.apRemaining > 0) {
      const n = me.apRemaining === 1 ? '1 candle' : '2 candles';
      this.add
        .text(w / 2, y, smallCaps(`night · tap a room to act · ${n} left`), label(11, COLORS.parchmentCss))
        .setOrigin(0.5)
        .setAlpha(0.9);
      return;
    }
    this.add
      .text(w / 2, y, smallCaps('candles spent · await the dawn'), label(11))
      .setOrigin(0.5)
      .setAlpha(0.75);
  }

  /** The tucked-away menu: rules, journal, sound — off the main screen. */
  private openMenu(): void {
    const { c, x, y, w } = this.panel(300, 264);
    c.add(
      this.add.text(x + w / 2, y + 24, smallCaps('the manor'), { ...label(15, COLORS.wineCss), fontStyle: 'bold' }).setOrigin(0.5)
    );
    c.add(giltButton(this, x + w / 2, y + 72, 200, 34, 'How to play', () => this.openRules(), { fontSize: 12 }));
    const clueN = this.state.me?.clues.length ?? 0;
    c.add(
      giltButton(this, x + w / 2, y + 116, 200, 34, `Case Journal (${clueN})`, () => this.openJournal(), {
        fill: 0x2a1f1a,
        fontSize: 12,
      })
    );
    c.add(
      giltButton(this, x + w / 2, y + 160, 200, 34, audio.isOn() ? 'Sound: on' : 'Sound: off', () => {
        audio.toggle();
        this.openMenu();
      }, { fill: 0x2a1f1a, fontSize: 12 })
    );
    c.add(giltButton(this, x + w / 2, y + 214, 120, 30, 'Close', () => this.closeOverlay(), { fontSize: 11 }));
  }

  private countdown(): string {
    const ms = Math.max(0, this.state.phaseEndsAt - Date.now());
    const total = Math.floor(ms / 1000);
    const hh = Math.floor(total / 3600);
    const mm = Math.floor((total % 3600) / 60);
    const ss = total % 60;
    const stamp = hh > 0 ? `${hh}h ${String(mm).padStart(2, '0')}m` : `${mm}:${String(ss).padStart(2, '0')}`;
    return this.state.phase === 'NIGHT' ? `dawn in ${stamp}` : `nightfall in ${stamp}`;
  }

  private tickCountdown(): void {
    this.countdownText?.setText(this.countdown());
  }

  // --- rain --------------------------------------------------------------------

  private buildRainTexture(): void {
    if (this.textures.exists('raindrop')) return;
    const g = this.make.graphics({ x: 0, y: 0 }, false);
    g.fillStyle(0xbfd4e6, 1);
    g.fillRect(0, 0, 2, 9);
    g.generateTexture('raindrop', 2, 9);
    g.destroy();
  }

  private drawRain(w: number): void {
    this.add
      .particles(0, 0, 'raindrop', {
        x: { min: 0, max: w },
        y: -10,
        lifespan: 1400,
        speedY: { min: 200, max: 320 },
        speedX: { min: -16, max: -6 },
        quantity: 2,
        frequency: 40,
        alpha: { start: 0.35, end: 0.05 },
      })
      .setDepth(0);
  }

  /** A cold morning light instead of rain — the visual signature of DAY. */
  private drawDaylight(w: number, h: number): void {
    const g = this.add.graphics().setDepth(0);
    g.fillGradientStyle(0x8a97ad, 0x8a97ad, 0x343640, 0x343640, 0.55);
    g.fillRect(0, 0, w, h * 0.5);
  }

  // --- panels ------------------------------------------------------------------

  private closeOverlay(): void {
    this.overlay?.destroy();
    delete this.overlay;
  }

  private panel(width: number, height: number): { c: Phaser.GameObjects.Container; x: number; y: number; w: number; h: number } {
    this.closeOverlay();
    audio.page();
    const sw = this.scale.width;
    const sh = this.scale.height;
    const w = Math.min(width, sw - 20);
    const h = Math.min(height, sh - 28);
    const x = sw / 2 - w / 2;
    const y = sh / 2 - h / 2;

    const c = this.add.container(0, 0).setDepth(50);
    const dim = this.add.rectangle(0, 0, sw, sh, 0x000000, 0.72).setOrigin(0).setInteractive();
    dim.on('pointerdown', () => this.closeOverlay());
    c.add(dim);
    const card = this.add.graphics();
    card.fillStyle(0x000000, 0.5);
    card.fillRoundedRect(x + 5, y + 7, w, h, 8);
    card.fillStyle(COLORS.parchment, 1);
    card.fillRoundedRect(x, y, w, h, 8);
    card.lineStyle(2, COLORS.wine, 0.65);
    card.strokeRoundedRect(x + 5, y + 5, w - 10, h - 10, 6);
    card.setInteractive(new Phaser.Geom.Rectangle(x, y, w, h), Phaser.Geom.Rectangle.Contains);
    c.add(card);
    motes(this, x, y, w, h * 0.4, 4);
    this.overlay = c;
    return { c, x, y, w, h };
  }

  /** A result that STAYS until dismissed — the fix for feedback that used to vanish. */
  private showResult(heading: string, text: string, tint: string = COLORS.inkCss): void {
    const { c, x, y, w, h } = this.panel(420, 240);
    c.add(this.add.text(x + w / 2, y + 26, smallCaps(heading), { ...label(16, COLORS.wineCss), fontStyle: 'bold' }).setOrigin(0.5));
    c.add(
      this.add
        .text(x + w / 2, y + h / 2 - 6, text, { ...body(15, tint), align: 'center', wordWrap: { width: w - 56 } })
        .setOrigin(0.5)
    );
    c.add(giltButton(this, x + w / 2, y + h - 34, 150, 34, 'Note it & close', () => this.closeOverlay(), { fontSize: 12 }));
  }

  private openActionPanel(room: Room): void {
    const me = this.state.me;
    if (!me || !me.alive) return;
    if (this.state.phase !== 'NIGHT') {
      this.showResult('Not yet', 'Rooms are chosen at night. By day, the household deliberates — and votes.');
      return;
    }
    if (me.apRemaining < 1) {
      this.showResult('Both candles spent', 'You have acted twice tonight. Now testify — then wait for the dawn.');
      return;
    }

    const canStrike = me.role === 'SABOTEUR' && !me.hasStruck;
    const { c, x, y, w } = this.panel(400, canStrike ? 330 : 272);
    c.add(this.add.text(x + w / 2, y + 26, smallCaps(`the ${room}`), { ...label(17, COLORS.wineCss), fontStyle: 'bold' }).setOrigin(0.5));
    c.add(this.add.text(x + w / 2, y + 50, ROOM_FLAVOR[room], { ...body(12, COLORS.inkCss), align: 'center' }).setOrigin(0.5));

    const verbs: Array<{ type: ActionType; title: string; detail: string }> = [
      { type: 'SEARCH', title: 'Search', detail: 'Comb the room for physical evidence — a footprint, a scent, a thing left behind.' },
      { type: 'WATCH', title: 'Watch', detail: 'Keep count of how many pass through tonight. Never who.' },
    ];
    if (canStrike) {
      verbs.push({ type: 'STRIKE', title: 'Strike', detail: 'Your one chance, ever. If the Heiress is here tonight, it ends at dawn.' });
    }

    verbs.forEach((verb, i) => {
      const by = y + 92 + i * 62;
      c.add(
        giltButton(this, x + 74, by, 108, 40, verb.title, () => this.performAction(verb.type, room),
          verb.type === 'STRIKE' ? { fill: 0x5c1119 } : {})
      );
      c.add(this.add.text(x + 140, by, verb.detail, { ...body(11, COLORS.inkCss), wordWrap: { width: w - 160 } }).setOrigin(0, 0.5));
    });
  }

  private performAction(type: ActionType, room: Room): void {
    this.closeOverlay();
    act({ type, room })
      .then((res) => {
        const heading = type === 'SEARCH' ? 'Evidence' : type === 'WATCH' ? 'You kept watch' : 'The deed is done';
        this.showResult(heading, res.result, type === 'STRIKE' ? COLORS.lieCss : COLORS.inkCss);
        return fetchState().then((s) => {
          this.state = s;
          this.lastSig = this.signature(s);
        });
      })
      .catch((error: Error) => this.showResult('The manor resists', error.message));
  }

  private openReportPanel(): void {
    const me = this.state.me;
    if (!me || me.roomsVisitedThisCycle.length === 0) return;

    const { c, x, y, w, h } = this.panel(430, 340);
    c.add(this.add.text(x + w / 2, y + 24, smallCaps('file your testimony'), { ...label(16, COLORS.wineCss), fontStyle: 'bold' }).setOrigin(0.5));
    c.add(this.add.text(x + w / 2, y + 48, 'Where will you SAY you spent the night?', body(12, COLORS.inkCss)).setOrigin(0.5));

    let claimed: Room | null = null;
    const buttons = new Map<Room, Phaser.GameObjects.Container>();
    ROOMS.forEach((room, i) => {
      const bx = x + w / 2 + (i % 2 === 0 ? -85 : 85);
      const by = y + 84 + Math.floor(i / 2) * 40;
      const b = giltButton(this, bx, by, 150, 32, room, () => {
        claimed = room;
        buttons.forEach((rb, rr) => rb.setAlpha(rr === room ? 1 : 0.45));
      }, { fill: 0x2a1f1a, fontSize: 12 });
      buttons.set(room, b);
      c.add(b);
    });

    const input = this.add
      .dom(x + w / 2, y + 180, 'input',
        `width:${w - 60}px;padding:7px;font-family:Georgia,serif;font-size:13px;` +
        `background:#f4ead2;border:1px solid ${COLORS.wineCss};border-radius:4px;color:${COLORS.inkCss};`)
      .setOrigin(0.5);
    (input.node as HTMLInputElement).placeholder = 'Add a word of testimony (optional)…';
    (input.node as HTMLInputElement).maxLength = 200;
    c.add(input);

    c.add(
      this.add
        .text(x + w / 2, y + 214, 'The household will believe what you write.\nOnly the manor knows where you truly went.', {
          ...body(11, COLORS.lieCss), align: 'center', fontStyle: 'italic',
        })
        .setOrigin(0.5)
    );
    c.add(
      giltButton(this, x + w / 2, y + h - 40, 200, 36, 'Sign & post', () => {
        if (!claimed) return;
        const message = (input.node as HTMLInputElement).value;
        this.closeOverlay();
        report(claimed, message)
          .then(() => {
            this.showResult('Testimony posted', 'Your account is in the thread for all to read. The manor remembers the truth.');
            return fetchState().then((s) => { this.state = s; this.lastSig = this.signature(s); });
          })
          .catch((error: Error) => this.showResult('Rejected', error.message));
      })
    );
  }

  private openVotePanel(): void {
    const me = this.state.me;
    const living = this.state.players.filter((p) => p.alive && p.userId !== me?.userId);
    const { c, x, y, w, h } = this.panel(400, 120 + living.length * 40);
    c.add(this.add.text(x + w / 2, y + 24, smallCaps('the household votes'), { ...label(16, COLORS.wineCss), fontStyle: 'bold' }).setOrigin(0.5));
    c.add(this.add.text(x + w / 2, y + 46, 'One resident is turned out at dawn. Ties spare all.', body(11, COLORS.inkCss)).setOrigin(0.5));

    living.forEach((p, i) => {
      const rowY = y + 80 + i * 40;
      const tally = this.state.voteTally[p.userId] ?? 0;
      c.add(this.add.text(x + 24, rowY, `${p.username}${p.isNpc ? ' ⚜️' : ''}`, {
        ...label(13, COLORS.inkCss),
        fontStyle: this.state.me?.votedFor === p.userId ? 'bold' : 'normal',
      }).setOrigin(0, 0.5));
      c.add(this.add.text(x + w - 128, rowY, tally > 0 ? `${tally} vote${tally === 1 ? '' : 's'}` : '', label(11, COLORS.wineCss)).setOrigin(1, 0.5));
      if (me?.alive) {
        c.add(giltButton(this, x + w - 68, rowY, 88, 28, this.state.me?.votedFor === p.userId ? 'Voted' : 'Vote', () => {
          vote(p.userId).then((s) => { this.onState(s); this.openVotePanel(); }).catch((e: Error) => this.showResult('Rejected', e.message));
        }, { fontSize: 11 }));
      }
    });
    if (living.length === 0) c.add(this.add.text(x + w / 2, y + h / 2, 'No one is left to accuse.', body(13, COLORS.inkCss)).setOrigin(0.5));
  }

  private openJournal(): void {
    const me = this.state.me;
    if (!me) return;
    const clues = me.clues;
    const { c, x, y, w, h } = this.panel(460, 120 + Math.min(clues.length, 9) * 34);
    c.add(this.add.text(x + w / 2, y + 24, smallCaps('case journal'), { ...label(16, COLORS.wineCss), fontStyle: 'bold' }).setOrigin(0.5));
    c.add(this.add.text(x + w / 2, y + 46, 'The evidence you have gathered. Piece it together — no single line convicts.', {
      ...body(11, COLORS.inkCss), align: 'center', wordWrap: { width: w - 60 },
    }).setOrigin(0.5));
    clues.slice(-9).forEach((clue, i) => {
      c.add(this.add.text(x + 24, y + 78 + i * 34, `❧ ${clue}`, { ...body(12, COLORS.inkCss), wordWrap: { width: w - 48 } }).setOrigin(0, 0.5));
    });
    if (clues.length === 0) c.add(this.add.text(x + w / 2, y + h / 2, 'No evidence yet. Search the rooms.', body(13, COLORS.inkCss)).setOrigin(0.5));
  }

  private openRules(): void {
    const { c, x, y, w, h } = this.panel(500, 400);
    c.add(this.add.text(x + w / 2, y + 26, smallCaps('how to play'), { ...label(17, COLORS.wineCss), fontStyle: 'bold' }).setOrigin(0.5));
    c.add(this.add.text(x + 26, y + 50, RULES.join('\n'), { ...body(12, COLORS.inkCss), wordWrap: { width: w - 52 }, lineSpacing: 3 }).setOrigin(0, 0));
    c.add(giltButton(this, x + w / 2, y + h - 32, 130, 32, 'Close', () => this.closeOverlay(), { fontSize: 12 }));
  }

  // --- edge states -------------------------------------------------------------

  private drawDeadState(w: number, h: number): void {
    this.add.rectangle(0, 0, w, h, 0x0a0a0c, 0.5).setOrigin(0).setDepth(40);
    this.add
      .text(w / 2, h / 2,
        smallCaps('you are dead') +
          '\n\nThe manor is quieter for you now.\nYou may read the thread and watch the living lie —\nbut your candles are out.',
        { ...body(14), align: 'center' })
      .setOrigin(0.5)
      .setDepth(41)
      .setColor('#9b948a');
  }
}
