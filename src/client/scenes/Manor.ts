/**
 * The manor floor plan: a flat, head-on dollhouse cross-section. Four room
 * panels in a 2x2 grid (reflowing to 1x4 under 520px) inside an ornate frame,
 * rain on the stained-glass window above, candlelight breathing in each room.
 *
 * All state arrives by polling GET /api/state every POLL_MS; the scene renders
 * what the server says and nothing else. Clicking a room opens the action
 * panel; acting opens the testimony (report) panel; the HUD carries the
 * face-down role card, AP candles, cycle count, and the countdown to the turn.
 */

import * as Phaser from 'phaser';

import type { RedactedState } from '../../shared/api';
import { POLL_MS, ROOMS } from '../../shared/constants';
import type { ActionType, Room } from '../../shared/types';
import { act, fetchState, report, vote } from '../net';
import { COLORS, body, giltButton, label, ornateFrame, smallCaps, vignette } from '../theme';

const ROOM_FLAVOR: Record<Room, string> = {
  LIBRARY: 'Dust, folios, and one drawer that will not lock.',
  PARLOR: 'The fire is always lit. Nobody admits to lighting it.',
  KITCHEN: 'Knives accounted for. Mostly.',
  GARDENS: 'The hedges hear everything.',
};

export class Manor extends Phaser.Scene {
  private state!: RedactedState;
  private pollTimer?: ReturnType<typeof setInterval>;
  private countdownText?: Phaser.GameObjects.Text;
  private roomGlows = new Map<Room, Phaser.GameObjects.Rectangle>();
  private overlay?: Phaser.GameObjects.Container;
  private roleRevealed = false;
  private lastPhase = '';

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
        .then((state) => this.onState(state))
        .catch(() => {
          /* transient network noise; next poll retries */
        });
    }, POLL_MS);
    this.events.once(Phaser.Scenes.Events.SHUTDOWN, () => {
      if (this.pollTimer) clearInterval(this.pollTimer);
    });

    this.scale.on('resize', () => this.drawAll());
    this.time.addEvent({ delay: 1000, loop: true, callback: () => this.tickCountdown() });
  }

  // --- state flow -------------------------------------------------------------

  private onState(state: RedactedState): void {
    const phaseChanged = state.phase !== this.lastPhase;
    this.state = state;

    if (state.phase === 'ENDED') {
      if (this.pollTimer) clearInterval(this.pollTimer);
      this.scene.start('End', { state });
      return;
    }
    if (phaseChanged) {
      this.lastPhase = state.phase;
      // Iris to black at the turn of the phase, then dawn/dusk fades back up.
      this.cameras.main.fadeOut(450, 0, 0, 0);
      this.cameras.main.once(Phaser.Cameras.Scene2D.Events.FADE_OUT_COMPLETE, () => {
        this.drawAll();
        this.cameras.main.fadeIn(900, 26, 18, 16);
      });
    } else {
      this.drawAll();
    }
  }

  // --- layout ----------------------------------------------------------------

  private drawAll(): void {
    this.closeOverlay();
    this.children.removeAll();
    this.roomGlows.clear();

    const w = this.scale.width;
    const h = this.scale.height;
    const narrow = w < 520;

    this.cameras.main.setBackgroundColor(COLORS.ground);

    this.drawWindowAndRain(w, narrow ? 66 : 96);
    this.drawHud(w, narrow);

    // Room grid region.
    const top = narrow ? 168 : 196;
    const bottom = h - 16;
    const frameX = 12;
    const frameW = w - 24;
    ornateFrame(this.add.graphics(), frameX, top - 8, frameW, bottom - top + 8);

    const cols = narrow ? 1 : 2;
    const rows = narrow ? 4 : 2;
    const gap = 12;
    const cellW = (frameW - gap * (cols + 1)) / cols;
    const cellH = (bottom - top - gap * (rows + 1)) / rows;

    ROOMS.forEach((room, i) => {
      const col = i % cols;
      const row = Math.floor(i / cols);
      const x = frameX + gap + col * (cellW + gap);
      const y = top + gap + row * (cellH + gap);
      this.drawRoom(room, x, y, cellW, cellH, narrow);
    });

    vignette(this, w, h);
    if (this.state.me && !this.state.me.alive) this.drawDeadState(w, h);
  }

  private drawRoom(room: Room, x: number, y: number, w: number, h: number, narrow: boolean): void {
    const dead = this.state.me ? !this.state.me.alive : false;

    const base = this.add.rectangle(x, y, w, h, dead ? 0x241f1d : 0x2b2018).setOrigin(0);
    base.setStrokeStyle(1.5, dead ? 0x555049 : COLORS.gilt, 0.7);

    // Candlelight: a warm pane that breathes on a sine wave.
    const glow = this.add.rectangle(x + 2, y + 2, w - 4, h - 4, 0xc9a227, 0.08).setOrigin(0);
    this.roomGlows.set(room, glow);
    this.tweens.add({
      targets: glow,
      alpha: { from: 0.05, to: 0.14 },
      duration: 1400 + Math.random() * 600,
      yoyo: true,
      repeat: -1,
      ease: 'Sine.easeInOut',
    });

    const visited = this.state.me?.roomsVisitedThisCycle.includes(room) ?? false;
    if (visited) {
      // The active room burns brighter.
      glow.setAlpha(0.22);
      this.add
        .text(x + w - 10, y + 8, '🕯', { fontSize: '16px' })
        .setOrigin(1, 0);
    }

    this.add
      .text(x + w / 2, y + h * 0.34, smallCaps(room), {
        ...label(narrow ? 15 : 18, COLORS.giltCss),
        fontStyle: 'bold',
      })
      .setOrigin(0.5);
    this.add
      .text(x + w / 2, y + h * 0.6, ROOM_FLAVOR[room], {
        ...body(narrow ? 10 : 12),
        align: 'center',
        wordWrap: { width: w - 24 },
      })
      .setOrigin(0.5)
      .setAlpha(0.75);

    if (dead) return; // the dead may look, not touch

    // Hover ribbon + brighter candle.
    const ribbon = this.add
      .text(x + w / 2, y + 12, smallCaps(`enter the ${room}`), {
        ...label(11, COLORS.parchmentCss),
        backgroundColor: COLORS.wineCss,
        padding: { x: 8, y: 3 },
      })
      .setOrigin(0.5, 0)
      .setVisible(false);

    base.setInteractive({ useHandCursor: true });
    base.on('pointerover', () => {
      ribbon.setVisible(true);
      glow.setAlpha(0.25);
    });
    base.on('pointerout', () => {
      ribbon.setVisible(false);
      glow.setAlpha(0.1);
    });
    base.on('pointerdown', () => this.openActionPanel(room));
  }

  // --- HUD ---------------------------------------------------------------------

  private drawHud(w: number, narrow: boolean): void {
    const me = this.state.me;
    const y = narrow ? 84 : 112;

    // Role card, face-down until flipped by its owner.
    const cardW = narrow ? 64 : 78;
    const cardH = narrow ? 44 : 52;
    const cardX = 24 + cardW / 2;
    const card = this.add.container(cardX, y + cardH / 2);
    const face = this.add.graphics();
    if (this.roleRevealed && me) {
      face.fillStyle(COLORS.parchment, 1);
      face.fillRoundedRect(-cardW / 2, -cardH / 2, cardW, cardH, 5);
      card.add(face);
      card.add(
        this.add
          .text(0, 0, smallCaps(me.role), { ...label(narrow ? 9 : 11, COLORS.wineCss), fontStyle: 'bold' })
          .setOrigin(0.5)
      );
    } else {
      face.fillStyle(COLORS.wine, 1);
      face.fillRoundedRect(-cardW / 2, -cardH / 2, cardW, cardH, 5);
      face.lineStyle(1, COLORS.gilt, 0.8);
      face.strokeRoundedRect(-cardW / 2 + 3, -cardH / 2 + 3, cardW - 6, cardH - 6, 4);
      card.add(face);
      card.add(this.add.text(0, 0, '❦', { fontSize: '18px', color: COLORS.giltCss }).setOrigin(0.5));
    }
    card.setSize(cardW, cardH).setInteractive({ useHandCursor: true });
    card.on('pointerdown', () => {
      // The flip is the owner's small private ritual.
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
      .text(cardX, y + cardH + 10, smallCaps(this.roleRevealed ? 'tap to hide' : 'your role — tap'), label(9))
      .setOrigin(0.5, 0)
      .setAlpha(0.7);

    // AP candles: two flames that snuff as spent.
    const apX = cardX + cardW / 2 + (narrow ? 24 : 40);
    this.add.text(apX, y - 2, smallCaps('candles'), label(9)).setAlpha(0.7);
    const ap = me?.apRemaining ?? 0;
    for (let i = 0; i < 2; i++) {
      const lit = i < ap;
      const cx = apX + 8 + i * 22;
      const cy = y + 26;
      const g = this.add.graphics();
      g.fillStyle(COLORS.parchment, lit ? 1 : 0.35);
      g.fillRect(cx - 3, cy - 6, 6, 18);
      if (lit) {
        const flame = this.add.ellipse(cx, cy - 12, 7, 11, 0xf6c95c, 1);
        this.tweens.add({
          targets: flame,
          scaleY: { from: 0.85, to: 1.15 },
          alpha: { from: 0.8, to: 1 },
          duration: 300 + i * 90,
          yoyo: true,
          repeat: -1,
        });
      } else {
        this.add.text(cx, cy - 14, '~', label(10)).setOrigin(0.5).setAlpha(0.5);
      }
    }

    // Cycle + phase + countdown, right-aligned.
    const phaseLabel = this.state.phase === 'NIGHT' ? 'night — act & testify' : 'day — deliberate & vote';
    this.add
      .text(w - 24, y - 2, smallCaps(`cycle ${this.state.cycle} of ${this.state.maxCycles}`), {
        ...label(narrow ? 11 : 13, COLORS.giltCss),
        fontStyle: 'bold',
      })
      .setOrigin(1, 0);
    this.add
      .text(w - 24, y + 18, smallCaps(phaseLabel), label(narrow ? 9 : 11, COLORS.wineCss))
      .setOrigin(1, 0);
    this.countdownText = this.add
      .text(w - 24, y + 36, this.countdown(), label(narrow ? 11 : 13))
      .setOrigin(1, 0);

    // Primary verbs for the current phase.
    const btnY = y + (narrow ? 62 : 66);
    if (this.state.phase === 'DAY') {
      giltButton(this, w / 2, btnY, narrow ? 170 : 200, 32, 'Cast your vote', () => this.openVotePanel(), {
        fontSize: 13,
      });
    } else if (me && me.alive && me.roomsVisitedThisCycle.length > 0 && !me.hasReportedThisCycle) {
      giltButton(this, w / 2, btnY, narrow ? 190 : 220, 32, 'File your testimony', () => this.openReportPanel(), {
        fontSize: 13,
      });
    }

    // Clue satchel.
    if (me && me.clues.length > 0) {
      giltButton(
        this,
        narrow ? w / 2 : w - 90,
        narrow ? btnY + 38 : btnY,
        narrow ? 150 : 120,
        28,
        `Clues (${me.clues.length})`,
        () => this.openCluesPanel(),
        { fill: 0x2a1f1a, fontSize: 12 }
      );
    }
  }

  private countdown(): string {
    const ms = Math.max(0, this.state.phaseEndsAt - Date.now());
    const totalSeconds = Math.floor(ms / 1000);
    const hours = Math.floor(totalSeconds / 3600);
    const minutes = Math.floor((totalSeconds % 3600) / 60);
    const seconds = totalSeconds % 60;
    const stamp =
      hours > 0
        ? `${hours}h ${String(minutes).padStart(2, '0')}m`
        : `${minutes}:${String(seconds).padStart(2, '0')}`;
    return this.state.phase === 'NIGHT' ? `dawn in ${stamp}` : `nightfall in ${stamp}`;
  }

  private tickCountdown(): void {
    this.countdownText?.setText(this.countdown());
  }

  // --- rain & lightning ---------------------------------------------------------

  private buildRainTexture(): void {
    if (this.textures.exists('raindrop')) return;
    const g = this.make.graphics({ x: 0, y: 0 }, false);
    g.fillStyle(0xbfd4e6, 1);
    g.fillRect(0, 0, 2, 9);
    g.generateTexture('raindrop', 2, 9);
    g.destroy();
  }

  private drawWindowAndRain(w: number, height: number): void {
    // The stained-glass window strip across the top.
    const g = this.add.graphics();
    g.fillStyle(0x10141f, 1);
    g.fillRect(12, 12, w - 24, height);
    // Leaded panes.
    g.lineStyle(2, 0x3a3126, 1);
    const panes = Math.max(4, Math.floor(w / 90));
    for (let i = 1; i < panes; i++) {
      const px = 12 + ((w - 24) / panes) * i;
      g.lineBetween(px, 12, px, 12 + height);
      g.beginPath();
      g.arc(px - (w - 24) / panes / 2, 12 + height * 0.5, (w - 24) / panes / 2.4, Math.PI, 0);
      g.strokePath();
    }
    g.lineStyle(2, COLORS.gilt, 0.8);
    g.strokeRect(12, 12, w - 24, height);

    this.add
      .text(w / 2, 12 + height / 2, smallCaps('whispers of the manor'), {
        ...label(w < 520 ? 13 : 16, COLORS.giltCss),
        fontStyle: 'bold',
      })
      .setOrigin(0.5)
      .setAlpha(0.9);

    // Rain, falling behind the leading.
    this.add.particles(0, 0, 'raindrop', {
      x: { min: 14, max: w - 14 },
      y: 10,
      lifespan: 900,
      speedY: { min: 140, max: 220 },
      speedX: { min: -12, max: -4 },
      quantity: 2,
      frequency: 60,
      alpha: { start: 0.5, end: 0.1 },
    }).setDepth(0);

    // Occasional lightning: a brief rise in ambient light.
    this.time.addEvent({
      delay: 9000 + Math.random() * 8000,
      loop: true,
      callback: () => {
        if (Math.random() < 0.7) this.cameras.main.flash(220, 200, 205, 230, false);
      },
    });
  }

  // --- panels --------------------------------------------------------------------

  private closeOverlay(): void {
    this.overlay?.destroy();
    delete this.overlay;
  }

  private panel(width = 380, height = 300): { c: Phaser.GameObjects.Container; x: number; y: number; w: number; h: number } {
    this.closeOverlay();
    const sw = this.scale.width;
    const sh = this.scale.height;
    const w = Math.min(width, sw - 24);
    const h = Math.min(height, sh - 40);
    const x = sw / 2 - w / 2;
    const y = sh / 2 - h / 2;

    const c = this.add.container(0, 0).setDepth(50);
    const dim = this.add.rectangle(0, 0, sw, sh, 0x000000, 0.7).setOrigin(0).setInteractive();
    dim.on('pointerdown', () => this.closeOverlay());
    c.add(dim);
    const card = this.add.graphics();
    card.fillStyle(0x000000, 0.5);
    card.fillRoundedRect(x + 4, y + 6, w, h, 8);
    card.fillStyle(COLORS.parchment, 1);
    card.fillRoundedRect(x, y, w, h, 8);
    card.lineStyle(2, COLORS.wine, 0.65);
    card.strokeRoundedRect(x + 5, y + 5, w - 10, h - 10, 6);
    card.setInteractive(
      new Phaser.Geom.Rectangle(x, y, w, h),
      Phaser.Geom.Rectangle.Contains
    ); // swallow taps so the dim layer underneath doesn't close the panel
    c.add(card);
    this.overlay = c;
    return { c, x, y, w, h };
  }

  private openActionPanel(room: Room): void {
    const me = this.state.me;
    if (!me || !me.alive) return;
    if (this.state.phase !== 'NIGHT') {
      this.toast('Rooms are chosen at night. By day, the household deliberates — and votes.');
      return;
    }
    if (me.apRemaining < 1) {
      this.toast('Both candles are spent. Dawn will bring more.');
      return;
    }

    const { c, x, y, w } = this.panel(380, me.role === 'SABOTEUR' ? 316 : 262);
    c.add(
      this.add
        .text(x + w / 2, y + 28, smallCaps(`the ${room}`), { ...label(17, COLORS.wineCss), fontStyle: 'bold' })
        .setOrigin(0.5)
    );
    c.add(
      this.add
        .text(x + w / 2, y + 52, ROOM_FLAVOR[room], { ...body(12, COLORS.inkCss), align: 'center' })
        .setOrigin(0.5)
    );

    const verbs: Array<{ type: ActionType; title: string; detail: string }> = [
      { type: 'SEARCH', title: 'Search', detail: 'Comb the room for a clue. True, but never enough.' },
      { type: 'WATCH', title: 'Watch', detail: 'Count how many pass through tonight. Never who.' },
    ];
    if (me.role === 'SABOTEUR' && !me.hasStruck) {
      verbs.push({
        type: 'STRIKE',
        title: 'Strike',
        detail: 'One chance in the whole game. If the Heiress is here tonight, it ends.',
      });
    }

    verbs.forEach((verb, i) => {
      const by = y + 92 + i * 62;
      c.add(
        giltButton(
          this,
          x + 78,
          by,
          110,
          38,
          verb.title,
          () => {
            this.closeOverlay();
            act({ type: verb.type, room })
              .then((res) => {
                this.toast(res.result, verb.type === 'STRIKE' ? COLORS.lieCss : undefined);
                return fetchState().then((s) => this.onState(s));
              })
              .catch((error: Error) => this.toast(error.message));
          },
          verb.type === 'STRIKE' ? { fill: 0x5c1119 } : {}
        )
      );
      c.add(
        this.add
          .text(x + 148, by, verb.detail, { ...body(11, COLORS.inkCss), wordWrap: { width: w - 170 } })
          .setOrigin(0, 0.5)
      );
    });
  }

  private openReportPanel(): void {
    const me = this.state.me;
    if (!me || me.roomsVisitedThisCycle.length === 0) return;

    const { c, x, y, w, h } = this.panel(420, 330);
    c.add(
      this.add
        .text(x + w / 2, y + 26, smallCaps('file your testimony'), { ...label(16, COLORS.wineCss), fontStyle: 'bold' })
        .setOrigin(0.5)
    );
    c.add(
      this.add
        .text(x + w / 2, y + 50, 'Where will you SAY you spent the night?', body(12, COLORS.inkCss))
        .setOrigin(0.5)
    );

    // The claim: four room buttons, deliberately NOT pre-filled with the truth.
    let claimed: Room | null = null;
    const roomButtons = new Map<Room, Phaser.GameObjects.Container>();
    ROOMS.forEach((room, i) => {
      const bx = x + w / 2 + (i % 2 === 0 ? -85 : 85);
      const by = y + 86 + Math.floor(i / 2) * 40;
      const button = giltButton(
        this,
        bx,
        by,
        150,
        32,
        room,
        () => {
          claimed = room;
          roomButtons.forEach((rb, rr) => rb.setAlpha(rr === room ? 1 : 0.45));
        },
        { fill: 0x2a1f1a, fontSize: 12 }
      );
      roomButtons.set(room, button);
      c.add(button);
    });

    // Free-text flourish (a DOM input — Phaser has no native text entry).
    const input = this.add
      .dom(
        x + w / 2,
        y + 182,
        'input',
        `width:${w - 60}px;padding:7px;font-family:Georgia,serif;font-size:13px;` +
          `background:#f4ead2;border:1px solid ${COLORS.wineCss};border-radius:4px;color:${COLORS.inkCss};`
      )
      .setOrigin(0.5);
    (input.node as HTMLInputElement).placeholder = 'Add a word of testimony (optional)…';
    (input.node as HTMLInputElement).maxLength = 200;
    c.add(input);

    c.add(
      this.add
        .text(
          x + w / 2,
          y + 214,
          'The household will believe what you write.\nOnly the manor knows where you truly went.',
          { ...body(11, COLORS.lieCss), align: 'center', fontStyle: 'italic' }
        )
        .setOrigin(0.5)
    );

    c.add(
      giltButton(this, x + w / 2, y + h - 46, 200, 36, 'Sign & post', () => {
        if (!claimed) {
          this.toast('Choose the room you will claim.');
          return;
        }
        const message = (input.node as HTMLInputElement).value;
        this.closeOverlay();
        report(claimed, message)
          .then(() => {
            this.toast('Your testimony is posted to the thread. The manor remembers the truth.');
            return fetchState().then((s) => this.onState(s));
          })
          .catch((error: Error) => this.toast(error.message));
      })
    );
  }

  private openVotePanel(): void {
    const me = this.state.me;
    const living = this.state.players.filter((p) => p.alive && p.userId !== me?.userId);
    const { c, x, y, w, h } = this.panel(400, 130 + living.length * 40);

    c.add(
      this.add
        .text(x + w / 2, y + 26, smallCaps('the household votes'), { ...label(16, COLORS.wineCss), fontStyle: 'bold' })
        .setOrigin(0.5)
    );
    c.add(
      this.add
        .text(x + w / 2, y + 48, 'One resident is turned out at dawn. Ties spare everyone.', body(11, COLORS.inkCss))
        .setOrigin(0.5)
    );

    living.forEach((p, i) => {
      const rowY = y + 84 + i * 40;
      const tally = this.state.voteTally[p.userId] ?? 0;
      const crest = p.isNpc ? ' ⚜️' : '';
      c.add(
        this.add
          .text(x + 26, rowY, `${p.username}${crest}`, {
            ...label(13, COLORS.inkCss),
            fontStyle: this.state.me?.votedFor === p.userId ? 'bold' : 'normal',
          })
          .setOrigin(0, 0.5)
      );
      c.add(
        this.add
          .text(x + w - 130, rowY, tally > 0 ? `${tally} vote${tally === 1 ? '' : 's'}` : '', label(11, COLORS.wineCss))
          .setOrigin(1, 0.5)
      );
      if (me?.alive) {
        c.add(
          giltButton(
            this,
            x + w - 70,
            rowY,
            90,
            28,
            this.state.me?.votedFor === p.userId ? 'Voted' : 'Vote',
            () => {
              vote(p.userId)
                .then((state) => {
                  this.onState(state);
                  this.openVotePanel(); // re-render tallies in place
                })
                .catch((error: Error) => this.toast(error.message));
            },
            { fontSize: 11 }
          )
        );
      }
    });

    if (living.length === 0) {
      c.add(this.add.text(x + w / 2, y + h / 2, 'No one is left to accuse.', body(13, COLORS.inkCss)).setOrigin(0.5));
    }
  }

  private openCluesPanel(): void {
    const me = this.state.me;
    if (!me) return;
    const clues = me.clues.slice(-8);
    const { c, x, y, w } = this.panel(430, 110 + clues.length * 34);
    c.add(
      this.add
        .text(x + w / 2, y + 26, smallCaps('what you have learned'), { ...label(15, COLORS.wineCss), fontStyle: 'bold' })
        .setOrigin(0.5)
    );
    clues.forEach((clue, i) => {
      c.add(
        this.add
          .text(x + 24, y + 60 + i * 34, `❧ ${clue}`, { ...body(12, COLORS.inkCss), wordWrap: { width: w - 48 } })
          .setOrigin(0, 0.5)
      );
    });
  }

  // --- edge states -------------------------------------------------------------

  private drawDeadState(w: number, h: number): void {
    this.add.rectangle(0, 0, w, h, 0x0a0a0c, 0.45).setOrigin(0).setDepth(40);
    const banner = this.add
      .text(
        w / 2,
        h / 2,
        smallCaps('you are dead') +
          '\n\nThe manor is quieter for you now. You may read the thread\nand watch the living lie — but your candles are out.',
        { ...body(14), align: 'center' }
      )
      .setOrigin(0.5)
      .setDepth(41);
    banner.setColor('#9b948a');
  }

  private toast(message: string, color?: string): void {
    const w = this.scale.width;
    const t = this.add
      .text(w / 2, this.scale.height - 64, message, {
        ...body(13, color ?? COLORS.parchmentCss),
        align: 'center',
        backgroundColor: '#241a16',
        padding: { x: 14, y: 10 },
        wordWrap: { width: w - 60 },
      })
      .setOrigin(0.5)
      .setDepth(60);
    this.tweens.add({
      targets: t,
      alpha: 0,
      delay: 3600,
      duration: 500,
      onComplete: () => t.destroy(),
    });
  }
}
