/**
 * The reveal. Every role card flips face-up, then the Ledger of Lies plays out
 * row by row, each claim stamped TRUTH (wax-seal green) or LIE (red ink slash).
 * This scene is the payoff the whole game builds toward — it must feel like a
 * verdict being read aloud.
 */

import * as Phaser from 'phaser';

import type { RedactedState } from '../../shared/api';
import { POLL_MS } from '../../shared/constants';
import { fetchState } from '../net';
import { COLORS, body, heading, label, ornateFrame, smallCaps, vignette } from '../theme';

export class End extends Phaser.Scene {
  private state!: RedactedState;
  private pollTimer?: ReturnType<typeof setInterval>;

  constructor() {
    super('End');
  }

  init(data: { state: RedactedState }): void {
    this.state = data.state;
  }

  create(): void {
    const w = this.scale.width;
    const h = this.scale.height;
    const narrow = w < 520;
    const reveal = this.state.reveal;

    this.cameras.main.setBackgroundColor(COLORS.ground);
    this.cameras.main.fadeIn(800, 0, 0, 0);
    ornateFrame(this.add.graphics(), 12, 12, w - 24, h - 24);

    // The post auto-restarts after the reveal lingers. Watch for the fresh
    // match and slip back into the manor when it deals — seamlessly continuous.
    this.pollTimer = setInterval(() => {
      fetchState()
        .then((s) => {
          if (s.phase !== 'ENDED') {
            if (this.pollTimer) clearInterval(this.pollTimer);
            this.scene.start('Manor', { state: s });
          }
        })
        .catch(() => {});
    }, POLL_MS);
    this.events.once(Phaser.Scenes.Events.SHUTDOWN, () => {
      if (this.pollTimer) clearInterval(this.pollTimer);
    });

    if (!reveal) {
      this.add
        .text(w / 2, h / 2, 'The manor has gone quiet, but the record is not yet public.', body(14))
        .setOrigin(0.5);
      return;
    }

    const winnerLine =
      reveal.winner === 'SABOTEUR'
        ? 'The Saboteur has won the manor.'
        : 'The household prevails. The manor is safe.';
    this.add.text(w / 2, 44, smallCaps('the reveal'), heading(narrow ? 22 : 30)).setOrigin(0.5);
    this.add
      .text(w / 2, narrow ? 78 : 88, winnerLine, {
        ...label(narrow ? 13 : 16, reveal.winner === 'SABOTEUR' ? COLORS.lieCss : COLORS.truthCss),
        fontStyle: 'bold',
      })
      .setOrigin(0.5);

    // 1. Flip every role card, one beat apart.
    const players = this.state.players;
    const cardW = narrow ? 88 : 112;
    const cardH = 34;
    const perRow = Math.max(2, Math.floor((w - 48) / (cardW + 10)));
    players.forEach((p, i) => {
      const col = i % perRow;
      const row = Math.floor(i / perRow);
      const x = w / 2 + (col - (Math.min(players.length, perRow) - 1) / 2) * (cardW + 10);
      const y = (narrow ? 112 : 128) + row * (cardH + 10);
      const role = reveal.roles[p.userId] ?? 'HOUSEHOLD';

      const card = this.add.container(x, y);
      const back = this.add.graphics();
      back.fillStyle(COLORS.wine, 1);
      back.fillRoundedRect(-cardW / 2, -cardH / 2, cardW, cardH, 4);
      card.add(back);
      card.add(this.add.text(0, 0, '❦', { fontSize: '14px', color: COLORS.giltCss }).setOrigin(0.5));

      this.time.delayedCall(400 + i * 220, () => {
        this.tweens.add({
          targets: card,
          scaleX: 0,
          duration: 130,
          yoyo: true,
          onYoyo: () => {
            card.removeAll(true);
            const face = this.add.graphics();
            face.fillStyle(COLORS.parchment, 1);
            face.fillRoundedRect(-cardW / 2, -cardH / 2, cardW, cardH, 4);
            if (!p.alive) {
              face.lineStyle(2, 0x555049, 1);
              face.lineBetween(-cardW / 2 + 6, cardH / 2 - 6, cardW / 2 - 6, -cardH / 2 + 6);
            }
            card.add(face);
            const roleColor =
              role === 'SABOTEUR' ? COLORS.lieCss : role === 'HEIRESS' ? COLORS.giltCss : COLORS.inkCss;
            card.add(
              this.add
                .text(0, -7, p.username + (p.isNpc ? ' ⚜️' : ''), label(narrow ? 9 : 10, COLORS.inkCss))
                .setOrigin(0.5)
            );
            card.add(
              this.add
                .text(0, 8, smallCaps(role), { ...label(narrow ? 9 : 10, roleColor), fontStyle: 'bold' })
                .setOrigin(0.5)
            );
          },
        });
      });
    });

    // 2. The Ledger of Lies, row by row.
    const rosterRows = Math.ceil(players.length / perRow);
    const ledgerTop = (narrow ? 112 : 128) + rosterRows * (cardH + 10) + 24;
    this.add
      .text(w / 2, ledgerTop, smallCaps('the ledger of lies'), {
        ...label(narrow ? 14 : 17, COLORS.giltCss),
        fontStyle: 'bold',
      })
      .setOrigin(0.5);

    const usernames = new Map(players.map((p) => [p.userId, p.username]));
    const rows = reveal.ledger;
    const rowH = narrow ? 30 : 32;
    const maxRows = Math.max(1, Math.floor((h - ledgerTop - 90) / rowH));
    const shown = rows.slice(-maxRows); // the freshest lies fit on screen

    const baseDelay = 400 + players.length * 220 + 400;
    shown.forEach((r, i) => {
      const y = ledgerTop + 26 + i * rowH;
      const lied = r.claimedRoom !== r.trueRoom;
      const name = usernames.get(r.userId) ?? r.userId;

      this.time.delayedCall(baseDelay + i * 340, () => {
        const line = this.add
          .text(
            28,
            y,
            `C${r.cycle}  ${name} — claimed the ${titleCase(r.claimedRoom)}, stood in the ${titleCase(r.trueRoom)}`,
            { ...label(narrow ? 10 : 12), wordWrap: { width: w - 130 } }
          )
          .setOrigin(0, 0.5)
          .setAlpha(0);
        this.tweens.add({ targets: line, alpha: 1, duration: 240 });

        // The stamp: wax seal for TRUTH, ink slash for LIE.
        const stamp = this.add
          .text(w - 30, y, lied ? 'LIE' : 'TRUTH', {
            ...label(narrow ? 11 : 13, lied ? COLORS.lieCss : COLORS.truthCss),
            fontStyle: 'bold',
          })
          .setOrigin(1, 0.5)
          .setScale(2.4)
          .setAlpha(0);
        this.tweens.add({
          targets: stamp,
          alpha: 1,
          scale: 1,
          duration: 200,
          ease: 'Back.easeIn',
          onComplete: () => {
            if (lied) {
              const slash = this.add.graphics();
              slash.lineStyle(2, 0xa02128, 0.8);
              const b = stamp.getBounds();
              slash.lineBetween(b.left - 4, b.bottom + 1, b.right + 4, b.top - 1);
            }
            this.cameras.main.shake(60, 0.002);
          },
        });
      });
    });

    if (rows.length === 0) {
      this.time.delayedCall(baseDelay, () => {
        this.add
          .text(w / 2, ledgerTop + 40, 'No testimony was ever filed. The manor finds that suspicious in itself.', {
            ...body(13),
            align: 'center',
          })
          .setOrigin(0.5);
      });
    }

    this.add
      .text(w / 2, h - 44, smallCaps('the full record is posted in the comments below'), label(11, COLORS.wineCss))
      .setOrigin(0.5)
      .setAlpha(0.9);

    const reopen = this.add
      .text(w / 2, h - 26, smallCaps('the manor will reopen shortly — a new match is dealt'), label(10, COLORS.emberCss))
      .setOrigin(0.5)
      .setAlpha(0);
    this.tweens.add({ targets: reopen, alpha: 0.9, duration: 1200, delay: 2500 });

    vignette(this, w, h);
  }
}

function titleCase(room: string): string {
  return room.charAt(0) + room.slice(1).toLowerCase();
}
