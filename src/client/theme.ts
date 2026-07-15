/**
 * The manor's look, in one place. A warm candlelit palette over near-black,
 * with every frame drawn procedurally — no image assets to load or lose.
 */

import * as Phaser from 'phaser';

export const COLORS = {
  ground: 0x1a1210,
  groundCss: '#1a1210',
  gilt: 0xd4af37,
  giltCss: '#d4af37',
  wine: 0x8b2635,
  wineCss: '#8b2635',
  parchment: 0xe8dcc4,
  parchmentCss: '#e8dcc4',
  inkCss: '#2a1f1a',
  emberCss: '#c9a227',
  truthCss: '#3a7d44',
  lieCss: '#a02128',
} as const;

/** Serif display for headings; small-caps for labels. System stack — nothing to load. */
export const FONTS = {
  display: 'Georgia, "Times New Roman", serif',
  label: 'Georgia, "Times New Roman", serif',
} as const;

export const heading = (size: number): Phaser.Types.GameObjects.Text.TextStyle => ({
  fontFamily: FONTS.display,
  fontSize: `${size}px`,
  color: COLORS.giltCss,
  align: 'center',
});

export const body = (size: number, color: string = COLORS.parchmentCss): Phaser.Types.GameObjects.Text.TextStyle => ({
  fontFamily: FONTS.label,
  fontSize: `${size}px`,
  color,
  align: 'left',
  wordWrap: { width: 0 },
});

export const label = (size: number, color: string = COLORS.parchmentCss): Phaser.Types.GameObjects.Text.TextStyle => ({
  fontFamily: FONTS.label,
  fontSize: `${size}px`,
  color,
});

/** Small-caps effect: Phaser has no font-variant, so labels are upper-cased small text. */
export const smallCaps = (text: string): string => text.toUpperCase();

/**
 * The ornate double-rule border every panel gets: outer gilt rule, inner thin
 * rule, tiny corner diamonds. Draws into (and returns) a Graphics object.
 */
export function ornateFrame(
  g: Phaser.GameObjects.Graphics,
  x: number,
  y: number,
  w: number,
  h: number,
  color: number = COLORS.gilt
): Phaser.GameObjects.Graphics {
  g.lineStyle(2, color, 0.9);
  g.strokeRect(x, y, w, h);
  g.lineStyle(1, color, 0.5);
  g.strokeRect(x + 5, y + 5, w - 10, h - 10);
  g.fillStyle(color, 0.9);
  for (const [cx, cy] of [
    [x, y],
    [x + w, y],
    [x, y + h],
    [x + w, y + h],
  ] as const) {
    g.fillTriangle(cx, cy - 4, cx + 4, cy, cx, cy + 4);
    g.fillTriangle(cx, cy - 4, cx - 4, cy, cx, cy + 4);
  }
  return g;
}

/** Full-canvas soft vignette so edges fall into candle-shadow. */
export function vignette(scene: Phaser.Scene, w: number, h: number): Phaser.GameObjects.Graphics {
  const g = scene.add.graphics();
  const steps = 6;
  for (let i = 0; i < steps; i++) {
    const inset = i * 14;
    g.lineStyle(28, 0x000000, 0.05 + i * 0.015);
    g.strokeRect(inset, inset, w - inset * 2, h - inset * 2);
  }
  return g;
}

/** Rounded parchment card with ink-dark drop shadow. */
export function parchmentCard(
  scene: Phaser.Scene,
  x: number,
  y: number,
  w: number,
  h: number
): Phaser.GameObjects.Graphics {
  const g = scene.add.graphics();
  g.fillStyle(0x000000, 0.45);
  g.fillRoundedRect(x + 4, y + 6, w, h, 8);
  g.fillStyle(COLORS.parchment, 1);
  g.fillRoundedRect(x, y, w, h, 8);
  g.lineStyle(2, COLORS.wine, 0.6);
  g.strokeRoundedRect(x + 4, y + 4, w - 8, h - 8, 6);
  return g;
}

/** A gilt-framed button. Returns the container; fires `onClick` on tap. */
export function giltButton(
  scene: Phaser.Scene,
  x: number,
  y: number,
  w: number,
  h: number,
  text: string,
  onClick: () => void,
  options: { fill?: number; textColor?: string; fontSize?: number } = {}
): Phaser.GameObjects.Container {
  const fill = options.fill ?? COLORS.wine;
  const g = scene.add.graphics();
  g.fillStyle(fill, 1);
  g.fillRoundedRect(-w / 2, -h / 2, w, h, 6);
  g.lineStyle(1.5, COLORS.gilt, 0.9);
  g.strokeRoundedRect(-w / 2, -h / 2, w, h, 6);
  const t = scene.add
    .text(0, 0, smallCaps(text), {
      fontFamily: FONTS.label,
      fontSize: `${options.fontSize ?? 15}px`,
      color: options.textColor ?? COLORS.parchmentCss,
    })
    .setOrigin(0.5);
  const container = scene.add.container(x, y, [g, t]);
  container.setSize(w, h);
  container.setInteractive({ useHandCursor: true });
  container.on('pointerover', () => container.setScale(1.04));
  container.on('pointerout', () => container.setScale(1));
  container.on('pointerdown', onClick);
  return container;
}
