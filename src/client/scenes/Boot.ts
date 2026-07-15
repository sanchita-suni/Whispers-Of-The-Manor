/**
 * The title card: ornate name, a how-to that explains the whole game in one
 * short paragraph, JOIN THE HOUSEHOLD, and "Spectate the last match" so a
 * brand-new judge sees the Ledger payoff before ever playing.
 */

import * as Phaser from 'phaser';

import type { RedactedState } from '../../shared/api';
import { fetchState, join, spectate } from '../net';
import {
  COLORS,
  body,
  giltButton,
  heading,
  label,
  ornateFrame,
  smallCaps,
} from '../theme';

const HOW_TO =
  'Someone in this house killed Lord Halloway, and means to finish the Heiress. ' +
  'Each night, choose a room and act. Then testify in the comments about where you were — ' +
  'truthfully, or not. Each dawn brings clues that are true but never the whole truth, ' +
  'and a vote to banish one resident. Find the Saboteur before the Heiress falls. ' +
  'The manor keeps a ledger of every claim; when this ends, every lie is published.';

export class Boot extends Phaser.Scene {
  constructor() {
    super('Boot');
  }

  create(): void {
    this.drawAll();
    this.scale.on('resize', () => {
      this.children.removeAll();
      this.drawAll();
    });
  }

  private drawAll(): void {
    const w = this.scale.width;
    const h = this.scale.height;
    const cx = w / 2;
    const narrow = w < 520;

    this.cameras.main.setBackgroundColor(COLORS.ground);
    ornateFrame(this.add.graphics(), 12, 12, w - 24, h - 24);

    const title = narrow ? 'Whispers\nof the Manor' : 'Whispers of the Manor';
    this.add.text(cx, h * 0.14, title, heading(narrow ? 30 : 44)).setOrigin(0.5);
    this.add
      .text(cx, h * 0.14 + (narrow ? 52 : 42), smallCaps('someone in this house is lying'), {
        ...label(13, COLORS.wineCss),
        fontStyle: 'italic',
      })
      .setOrigin(0.5);

    // Candle flicker on the title.
    const glow = this.add
      .text(cx, h * 0.14, title, heading(narrow ? 30 : 44))
      .setOrigin(0.5)
      .setTint(0xfff2c4)
      .setAlpha(0.25);
    this.tweens.add({
      targets: glow,
      alpha: { from: 0.1, to: 0.35 },
      duration: 900,
      yoyo: true,
      repeat: -1,
      ease: 'Sine.easeInOut',
    });

    const howto = this.add
      .text(cx, h * 0.42, HOW_TO, {
        ...body(narrow ? 13 : 15),
        align: 'center',
        wordWrap: { width: Math.min(w - 80, 620) },
      })
      .setOrigin(0.5);
    const pad = 18;
    ornateFrame(
      this.add.graphics(),
      howto.getBounds().x - pad,
      howto.getBounds().y - pad,
      howto.getBounds().width + pad * 2,
      howto.getBounds().height + pad * 2,
      COLORS.wine
    );

    const busy = this.add.text(cx, h * 0.68, '', label(14)).setOrigin(0.5);

    giltButton(this, cx, h * 0.78, Math.min(w - 80, 280), 46, 'Join the Household', () => {
      busy.setText('The door creaks open…');
      join()
        .then((state) => this.enter(state))
        .catch((error: Error) => {
          // Already joined is a fine reason to just walk in.
          if (/already/.test(error.message)) {
            fetchState()
              .then((state) => this.enter(state))
              .catch(() => busy.setText(error.message));
          } else {
            busy.setText(error.message);
          }
        });
    });

    giltButton(
      this,
      cx,
      h * 0.78 + 58,
      Math.min(w - 80, 280),
      36,
      'Spectate the last match',
      () => this.showLastMatch(),
      { fill: 0x2a1f1a, fontSize: 13 }
    );

    // If the viewer already sits at the table, walk straight in.
    fetchState()
      .then((state) => {
        if (state.me) this.enter(state);
      })
      .catch(() => {
        /* lobby view is fine without state */
      });
  }

  private enter(state: RedactedState): void {
    this.scale.off('resize');
    this.scene.start(state.phase === 'ENDED' ? 'End' : 'Manor', { state });
  }

  /** A parchment overlay with the previous game's Ledger of Lies. */
  private showLastMatch(): void {
    const w = this.scale.width;
    const h = this.scale.height;
    const overlay = this.add.container(0, 0);
    const dim = this.add.rectangle(0, 0, w, h, 0x000000, 0.75).setOrigin(0).setInteractive();
    overlay.add(dim);

    spectate()
      .then(({ lastMatch }) => {
        const cw = Math.min(w - 40, 560);
        const ch = Math.min(h - 60, 460);
        const cx = w / 2 - cw / 2;
        const cy = h / 2 - ch / 2;
        const card = this.add.graphics();
        card.fillStyle(COLORS.parchment, 1);
        card.fillRoundedRect(cx, cy, cw, ch, 8);
        card.lineStyle(2, COLORS.wine, 0.7);
        card.strokeRoundedRect(cx + 5, cy + 5, cw - 10, ch - 10, 6);
        overlay.add(card);

        if (!lastMatch) {
          overlay.add(
            this.add
              .text(
                w / 2,
                h / 2,
                'No match has finished in this manor yet.\nYours may be the first story it tells.',
                { ...body(15, COLORS.inkCss), align: 'center' }
              )
              .setOrigin(0.5)
          );
        } else {
          overlay.add(
            this.add
              .text(w / 2, cy + 30, smallCaps('the ledger of lies — last match'), label(15, COLORS.wineCss))
              .setOrigin(0.5)
          );
          overlay.add(
            this.add
              .text(w / 2, cy + 52, `Winner: ${lastMatch.winner}`, label(13, COLORS.inkCss))
              .setOrigin(0.5)
          );
          const rows = lastMatch.ledger.slice(0, 12);
          rows.forEach((r, i) => {
            const lied = r.claimedRoom !== r.trueRoom;
            const name = lastMatch.usernames[r.userId] ?? r.userId;
            overlay.add(
              this.add
                .text(
                  cx + 24,
                  cy + 80 + i * 26,
                  `C${r.cycle}  ${name} — claimed ${r.claimedRoom}, was in ${r.trueRoom}`,
                  label(12, COLORS.inkCss)
                )
                .setOrigin(0, 0.5)
            );
            overlay.add(
              this.add
                .text(cx + cw - 24, cy + 80 + i * 26, lied ? 'LIE' : 'TRUTH', {
                  ...label(12, lied ? COLORS.lieCss : COLORS.truthCss),
                  fontStyle: 'bold',
                })
                .setOrigin(1, 0.5)
            );
          });
          if (lastMatch.ledger.length === 0) {
            overlay.add(
              this.add
                .text(w / 2, h / 2, 'No testimony was filed. Suspicious in itself.', body(14, COLORS.inkCss))
                .setOrigin(0.5)
            );
          }
        }
        overlay.add(
          giltButton(this, w / 2, cy + ch - 34, 140, 34, 'Close', () => overlay.destroy(), {
            fontSize: 13,
          })
        );
      })
      .catch(() => overlay.destroy());
  }
}
