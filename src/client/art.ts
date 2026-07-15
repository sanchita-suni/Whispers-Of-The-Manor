/**
 * Procedural manor art. Every room is hand-composed here in Phaser Graphics —
 * no image assets — so the manor reads as a real, furnished place seen in
 * cross-section: bookshelves, hearths, chandeliers, a moonlit garden. Warm
 * candlelight over near-black, with living flame and drifting motes.
 *
 * Each `draw*` function paints inside a room's bounds and returns the animated
 * bits (flames) so the scene can keep or discard them.
 */

import * as Phaser from 'phaser';

import type { Room } from '../shared/types';
import { COLORS } from './theme';

const WOOD_DARK = 0x2a1a12;
const WOOD = 0x5a3a24;
const WOOD_LIGHT = 0x7a5233;
const BRASS = 0xc9a227;
const STONE = 0x4a4038;
const SHADOW = 0x0d0a08;

/** A candle/hearth flame that breathes. Returns the flame image for later reuse. */
export function flame(
  scene: Phaser.Scene,
  x: number,
  y: number,
  size = 1,
  color = 0xffca61
): Phaser.GameObjects.Ellipse {
  const glow = scene.add.ellipse(x, y, 26 * size, 26 * size, 0xff9d3c, 0.16);
  const f = scene.add.ellipse(x, y, 7 * size, 13 * size, color, 1);
  const core = scene.add.ellipse(x, y + 2 * size, 3 * size, 7 * size, 0xfff2c0, 0.9);
  scene.tweens.add({
    targets: [f, core],
    scaleY: { from: 0.82, to: 1.18 },
    scaleX: { from: 0.94, to: 1.06 },
    y: `-=${1.5 * size}`,
    duration: 260 + Math.random() * 160,
    yoyo: true,
    repeat: -1,
    ease: 'Sine.easeInOut',
  });
  scene.tweens.add({
    targets: glow,
    alpha: { from: 0.1, to: 0.24 },
    scale: { from: 0.9, to: 1.12 },
    duration: 900 + Math.random() * 500,
    yoyo: true,
    repeat: -1,
    ease: 'Sine.easeInOut',
  });
  return f;
}

/** Soft pool of warm light cast on the floor/wall behind a light source. */
function lightPool(scene: Phaser.Scene, x: number, y: number, r: number, alpha = 0.14): void {
  const g = scene.add.graphics();
  g.fillStyle(0xffb347, alpha);
  g.fillCircle(x, y, r);
  g.fillStyle(0xffd98a, alpha * 0.7);
  g.fillCircle(x, y, r * 0.55);
}

/** Dust motes drifting in the light. Pure atmosphere. */
export function motes(scene: Phaser.Scene, x: number, y: number, w: number, h: number, n = 8): void {
  for (let i = 0; i < n; i++) {
    const m = scene.add.circle(
      x + Math.random() * w,
      y + Math.random() * h,
      Math.random() * 1.4 + 0.4,
      0xffe4a8,
      Math.random() * 0.3 + 0.1
    );
    scene.tweens.add({
      targets: m,
      y: m.y - (20 + Math.random() * 40),
      x: m.x + (Math.random() * 20 - 10),
      alpha: 0,
      duration: 4000 + Math.random() * 4000,
      repeat: -1,
      delay: Math.random() * 3000,
      onRepeat: () => {
        m.y = y + h - 4;
        m.x = x + Math.random() * w;
        m.alpha = Math.random() * 0.3 + 0.1;
      },
    });
  }
}

/** The room shell: back wall, wainscot, floorboards, inner shadow. */
function shell(g: Phaser.GameObjects.Graphics, x: number, y: number, w: number, h: number, wall: number): void {
  const floorY = y + h * 0.72;
  // Back wall, lit from within (gradient top-dark to warm).
  g.fillGradientStyle(SHADOW, SHADOW, wall, wall, 1);
  g.fillRect(x, y, w, floorY - y);
  // Wainscot panel line.
  g.lineStyle(2, 0x000000, 0.25);
  g.strokeRect(x + 8, y + 8, w - 16, floorY - y - 16);
  // Floorboards.
  g.fillGradientStyle(WOOD_DARK, WOOD_DARK, 0x1a110b, 0x1a110b, 1);
  g.fillRect(x, floorY, w, y + h - floorY);
  g.lineStyle(1, 0x000000, 0.3);
  for (let bx = x + 18; bx < x + w; bx += 26) g.lineBetween(bx, floorY, bx + 10, y + h);
  g.lineStyle(1, 0x3a2416, 0.4);
  g.lineBetween(x, floorY, x + w, floorY);
  // Corner vignette.
  g.fillStyle(0x000000, 0.35);
  g.fillTriangle(x, y, x + 40, y, x, y + 40);
  g.fillTriangle(x + w, y, x + w - 40, y, x + w, y + 40);
}

export interface RoomArt {
  flames: Phaser.GameObjects.GameObject[];
}

/**
 * Draws a fully furnished interior for `room` inside the given bounds.
 * `active` brightens the room (the one you're in / hovering).
 */
export function drawRoomInterior(
  scene: Phaser.Scene,
  room: Room,
  x: number,
  y: number,
  w: number,
  h: number,
  active: boolean
): RoomArt {
  const g = scene.add.graphics();
  const flames: Phaser.GameObjects.GameObject[] = [];
  const floorY = y + h * 0.72;

  const wallColor =
    room === 'LIBRARY' ? 0x3a2a1e :
    room === 'PARLOR' ? 0x452028 :
    room === 'KITCHEN' ? 0x3a2f22 :
    0x14202a; // gardens: night blue

  if (room === 'GARDENS') {
    drawGardens(scene, g, x, y, w, h, flames);
  } else {
    shell(g, x, y, w, h, wallColor);
    if (room === 'LIBRARY') drawLibrary(scene, g, x, y, w, h, floorY, flames);
    if (room === 'PARLOR') drawParlor(scene, g, x, y, w, h, floorY, flames);
    if (room === 'KITCHEN') drawKitchen(scene, g, x, y, w, h, floorY, flames);
  }

  if (active) {
    lightPool(scene, x + w / 2, y + h * 0.5, w * 0.55, 0.12);
    motes(scene, x + 10, y + 10, w - 20, h * 0.6, 6);
  }
  return { flames };
}

function drawLibrary(
  scene: Phaser.Scene, g: Phaser.GameObjects.Graphics,
  x: number, y: number, w: number, _h: number, floorY: number,
  flames: Phaser.GameObjects.GameObject[]
): void {
  // Tall bookshelves along the back wall.
  const shelfTop = y + 14;
  const shelfBottom = floorY - 6;
  const shelfW = Math.min(w * 0.5, 150);
  const sx = x + 14;
  g.fillStyle(WOOD, 1);
  g.fillRect(sx, shelfTop, shelfW, shelfBottom - shelfTop);
  g.fillStyle(SHADOW, 1);
  const rows = 4;
  const rowH = (shelfBottom - shelfTop - 8) / rows;
  const spineColors = [0x7a2f2f, 0x2f4a6a, 0x3f6a3f, 0x6a5a2f, 0x53355a, 0x8a6a3a];
  for (let r = 0; r < rows; r++) {
    const ry = shelfTop + 4 + r * rowH;
    g.fillStyle(SHADOW, 1);
    g.fillRect(sx + 4, ry, shelfW - 8, rowH - 4);
    // Book spines.
    let bx = sx + 7;
    while (bx < sx + shelfW - 10) {
      const bw = 4 + Math.random() * 6;
      const bh = rowH - 6 - Math.random() * 6;
      g.fillStyle(spineColors[Math.floor(Math.random() * spineColors.length)]!, 1);
      g.fillRect(bx, ry + (rowH - 4 - bh), bw, bh);
      bx += bw + 2;
    }
  }
  g.lineStyle(2, WOOD_DARK, 1);
  g.strokeRect(sx, shelfTop, shelfW, shelfBottom - shelfTop);

  // Reading desk + chair on the right, with a candle.
  const deskX = x + w - 96;
  const deskY = floorY - 40;
  g.fillStyle(WOOD_LIGHT, 1);
  g.fillRect(deskX, deskY, 78, 12);
  g.fillStyle(WOOD, 1);
  g.fillRect(deskX + 6, deskY + 12, 8, 28);
  g.fillRect(deskX + 64, deskY + 12, 8, 28);
  // Open book on the desk.
  g.fillStyle(COLORS.parchment, 1);
  g.fillTriangle(deskX + 26, deskY, deskX + 40, deskY - 4, deskX + 40, deskY);
  g.fillTriangle(deskX + 54, deskY, deskX + 40, deskY - 4, deskX + 40, deskY);
  // Candlestick + flame.
  g.fillStyle(BRASS, 1);
  g.fillRect(deskX + 12, deskY - 16, 3, 16);
  lightPool(scene, deskX + 13, deskY - 20, 40, 0.16);
  flames.push(flame(scene, deskX + 13, deskY - 22, 0.9));

  // A framed portrait high on the right wall.
  portrait(g, x + w - 44, y + 24, 30, 38);
}

function drawParlor(
  scene: Phaser.Scene, g: Phaser.GameObjects.Graphics,
  x: number, y: number, w: number, _h: number, floorY: number,
  flames: Phaser.GameObjects.GameObject[]
): void {
  // Fireplace on the left with a live fire.
  const fpX = x + 16;
  const fpW = Math.min(w * 0.34, 96);
  const fpTop = floorY - 78;
  g.fillStyle(STONE, 1);
  g.fillRect(fpX, fpTop, fpW, floorY - fpTop);
  g.fillStyle(SHADOW, 1);
  g.fillRect(fpX + 12, fpTop + 24, fpW - 24, floorY - fpTop - 24);
  // Mantel.
  g.fillStyle(0x6a5b4a, 1);
  g.fillRect(fpX - 6, fpTop, fpW + 12, 12);
  // Fire.
  lightPool(scene, fpX + fpW / 2, floorY - 20, 70, 0.22);
  g.fillStyle(0x3a1c0c, 1);
  g.fillRect(fpX + 18, floorY - 16, fpW - 36, 12);
  flames.push(flame(scene, fpX + fpW / 2 - 8, floorY - 22, 1.3, 0xffb347));
  flames.push(flame(scene, fpX + fpW / 2 + 8, floorY - 20, 1.1, 0xffd98a));
  flames.push(flame(scene, fpX + fpW / 2, floorY - 26, 1.5, 0xff8c2e));

  // Portrait over the mantel.
  portrait(g, fpX + fpW / 2 - 17, fpTop - 46, 34, 42);

  // A settee on the right.
  const sofaX = x + w - 118;
  const sofaY = floorY - 30;
  g.fillStyle(COLORS.wine, 1);
  g.fillRoundedRect(sofaX, sofaY - 18, 100, 30, 6);
  g.fillStyle(0x6a1d2a, 1);
  g.fillRoundedRect(sofaX, sofaY - 30, 100, 16, 6);
  g.fillStyle(WOOD_DARK, 1);
  g.fillRect(sofaX + 4, sofaY + 10, 6, 12);
  g.fillRect(sofaX + 90, sofaY + 10, 6, 12);

  // Chandelier.
  chandelier(scene, g, x + w / 2, y + 10, flames);
}

function drawKitchen(
  scene: Phaser.Scene, g: Phaser.GameObjects.Graphics,
  x: number, y: number, w: number, _h: number, floorY: number,
  flames: Phaser.GameObjects.GameObject[]
): void {
  // Great hearth on the right.
  const hX = x + w - 110;
  const hW = 96;
  const hTop = floorY - 84;
  g.fillStyle(STONE, 1);
  g.fillRect(hX, hTop, hW, floorY - hTop);
  g.fillStyle(SHADOW, 1);
  g.fillRect(hX + 12, hTop + 20, hW - 24, floorY - hTop - 20);
  g.fillStyle(0x6a5b4a, 1);
  g.fillRect(hX - 6, hTop, hW + 12, 12);
  lightPool(scene, hX + hW / 2, floorY - 22, 64, 0.2);
  flames.push(flame(scene, hX + hW / 2 - 6, floorY - 22, 1.2, 0xffb347));
  flames.push(flame(scene, hX + hW / 2 + 8, floorY - 24, 1.0, 0xff8c2e));
  // A cauldron hanging in the hearth.
  g.fillStyle(0x1a1a1a, 1);
  g.fillEllipse(hX + hW / 2, floorY - 40, 34, 26);
  g.lineStyle(2, 0x333333, 1);
  g.beginPath();
  g.arc(hX + hW / 2, floorY - 52, 18, Math.PI, 0);
  g.strokePath();

  // Worktable with jars, left.
  const tX = x + 16;
  const tY = floorY - 34;
  g.fillStyle(WOOD_LIGHT, 1);
  g.fillRect(tX, tY, 90, 12);
  g.fillStyle(WOOD, 1);
  g.fillRect(tX + 6, tY + 12, 8, 22);
  g.fillRect(tX + 76, tY + 12, 8, 22);
  const jarColors = [0x7a8f5a, 0x8a6a3a, 0x6a4a5a];
  for (let i = 0; i < 3; i++) {
    g.fillStyle(jarColors[i]!, 0.9);
    g.fillRoundedRect(tX + 8 + i * 20, tY - 16, 12, 16, 3);
  }

  // Hanging pots on a rail.
  g.lineStyle(2, 0x2a2a2a, 1);
  g.lineBetween(x + 14, y + 22, x + w * 0.5, y + 22);
  for (let i = 0; i < 3; i++) {
    const px = x + 30 + i * 34;
    g.fillStyle(0x3a3a3a, 1);
    g.fillEllipse(px, y + 34, 18 - i * 2, 14);
  }
}

function drawGardens(
  scene: Phaser.Scene, g: Phaser.GameObjects.Graphics,
  x: number, y: number, w: number, h: number,
  flames: Phaser.GameObjects.GameObject[]
): void {
  // Night sky.
  g.fillGradientStyle(0x0a1420, 0x0a1420, 0x1c2f3a, 0x1c2f3a, 1);
  g.fillRect(x, y, w, h * 0.7);
  // Stars.
  for (let i = 0; i < 26; i++) {
    const star = scene.add.circle(
      x + Math.random() * w,
      y + Math.random() * h * 0.55,
      Math.random() * 1.2 + 0.4,
      0xfdf6d8,
      Math.random() * 0.6 + 0.3
    );
    scene.tweens.add({
      targets: star,
      alpha: { from: star.alpha, to: 0.15 },
      duration: 1200 + Math.random() * 2000,
      yoyo: true,
      repeat: -1,
    });
  }
  // Moon with glow.
  const mx = x + w * 0.74;
  const my = y + h * 0.22;
  g.fillStyle(0xf3ecc8, 0.12);
  g.fillCircle(mx, my, 34);
  g.fillStyle(0xf6efd0, 1);
  g.fillCircle(mx, my, 18);
  g.fillStyle(0x14202a, 1);
  g.fillCircle(mx + 7, my - 4, 15); // crescent bite

  // Ground.
  const gY = y + h * 0.68;
  g.fillGradientStyle(0x16241a, 0x16241a, 0x0c160e, 0x0c160e, 1);
  g.fillRect(x, gY, w, y + h - gY);

  // Stone path.
  g.fillStyle(0x3a3f3a, 1);
  g.fillTriangle(x + w / 2 - 8, gY, x + w / 2 + 8, gY, x + w / 2 + 26, y + h);
  g.fillTriangle(x + w / 2 - 8, gY, x + w / 2 - 26, y + h, x + w / 2 + 26, y + h);

  // Hedges + topiary.
  g.fillStyle(0x1e3a24, 1);
  g.fillRoundedRect(x + 8, gY - 20, w * 0.32, 30, 8);
  g.fillRoundedRect(x + w - 8 - w * 0.3, gY - 18, w * 0.3, 28, 8);
  for (const tx of [x + 26, x + w - 30]) {
    g.fillStyle(0x24482c, 1);
    g.fillCircle(tx, gY - 24, 12);
    g.fillCircle(tx, gY - 36, 9);
  }

  // A small fountain catching moonlight.
  const fx = x + w / 2;
  const fy = gY + 8;
  g.fillStyle(0x2a2f33, 1);
  g.fillEllipse(fx, fy, 46, 16);
  g.fillStyle(0x3f5b6a, 0.7);
  g.fillEllipse(fx, fy, 34, 10);
  g.fillStyle(0x2a2f33, 1);
  g.fillRect(fx - 3, fy - 18, 6, 14);
  g.fillStyle(0x9fc7d8, 0.5);
  g.fillCircle(fx, fy - 18, 4);
  // Fireflies.
  for (let i = 0; i < 5; i++) {
    const ff = scene.add.circle(x + 20 + Math.random() * (w - 40), gY - Math.random() * 30, 1.6, 0xbfff8a, 0.9);
    scene.tweens.add({
      targets: ff,
      x: ff.x + (Math.random() * 40 - 20),
      y: ff.y - (Math.random() * 20 + 6),
      alpha: { from: 0.9, to: 0.1 },
      duration: 2200 + Math.random() * 1800,
      yoyo: true,
      repeat: -1,
    });
    flames.push(ff);
  }
}

/** A gilt-framed painted portrait — decor, never a live occupant. */
function portrait(g: Phaser.GameObjects.Graphics, x: number, y: number, w: number, h: number): void {
  g.fillStyle(BRASS, 1);
  g.fillRoundedRect(x - 3, y - 3, w + 6, h + 6, 3);
  g.fillStyle(0x241a20, 1);
  g.fillRect(x, y, w, h);
  // Shoulders + head silhouette.
  g.fillStyle(0x4a3a4a, 1);
  g.fillEllipse(x + w / 2, y + h - 4, w * 0.8, h * 0.5);
  g.fillStyle(0x6a5560, 1);
  g.fillCircle(x + w / 2, y + h * 0.42, w * 0.24);
}

function chandelier(
  scene: Phaser.Scene, g: Phaser.GameObjects.Graphics,
  cx: number, topY: number, flames: Phaser.GameObjects.GameObject[]
): void {
  g.lineStyle(2, 0x2a2a2a, 1);
  g.lineBetween(cx, topY, cx, topY + 16);
  g.fillStyle(BRASS, 1);
  g.fillEllipse(cx, topY + 22, 44, 8);
  for (const dx of [-18, 0, 18]) {
    g.fillStyle(BRASS, 1);
    g.fillRect(cx + dx - 1, topY + 20, 2, 8);
    lightPool(scene, cx + dx, topY + 24, 22, 0.1);
    flames.push(flame(scene, cx + dx, topY + 22, 0.7));
  }
}
