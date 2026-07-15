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
  StartGame('game-container');
});
