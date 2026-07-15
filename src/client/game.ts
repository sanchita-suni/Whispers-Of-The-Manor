import * as Phaser from 'phaser';
import { AUTO, Game } from 'phaser';

import { Boot } from './scenes/Boot';
import { End } from './scenes/End';
import { Manor } from './scenes/Manor';
import { COLORS } from './theme';

const config: Phaser.Types.Core.GameConfig = {
  type: AUTO,
  parent: 'game-container',
  backgroundColor: COLORS.groundCss,
  scale: {
    // Fill the webview and re-layout on size changes; scenes listen for
    // `resize` and reflow (2x2 room grid becomes 1x4 under 520px).
    mode: Phaser.Scale.RESIZE,
    autoCenter: Phaser.Scale.CENTER_BOTH,
    width: 1024,
    height: 768,
  },
  // The testimony panel uses a DOM <input> for free text.
  dom: { createContainer: true },
  scene: [Boot, Manor, End],
};

const StartGame = (parent: string) => {
  return new Game({ ...config, parent });
};

document.addEventListener('DOMContentLoaded', () => {
  const game = StartGame('game-container');

  // Devvit resizes the webview iframe from the OUTSIDE, and the inner window
  // often never fires a 'resize' event — so Phaser's RESIZE mode can get stuck
  // at the initial (narrow) size, leaving a dead band and a phone layout on
  // desktop. A ResizeObserver on the container catches every iframe/orientation
  // change and drives the canvas to the real size.
  const container = document.getElementById('game-container');
  if (container) {
    const fit = () => {
      const rect = container.getBoundingClientRect();
      const w = Math.floor(Math.max(rect.width, container.clientWidth, window.innerWidth));
      const h = Math.floor(Math.max(rect.height, container.clientHeight, window.innerHeight));
      if (w > 0 && h > 0) game.scale.resize(w, h);
    };
    new ResizeObserver(fit).observe(container);
    window.addEventListener('resize', fit);
    window.visualViewport?.addEventListener('resize', fit);
    // Run once after layout settles, in case the observer's first tick is early.
    setTimeout(fit, 0);
    setTimeout(fit, 250);
  }
});
