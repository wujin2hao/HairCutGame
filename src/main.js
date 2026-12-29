import { Game } from './Game.js';

const game = new Game(document.getElementById('app'));

if (import.meta.env.DEV) {
  window.__HAIRCUT__ = game;   // 供 scripts/smoke.mjs 自动游玩
  import.meta.hot?.accept();
  import.meta.hot?.dispose(() => game.dispose());
}
