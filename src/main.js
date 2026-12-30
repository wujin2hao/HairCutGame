import { Game } from './Game.js';

const game = new Game(document.getElementById('app'));

if (import.meta.env.DEV) {
  window.__HAIRCUT__ = game;   // 供 scripts/smoke.mjs 自动游玩
  let tuner = null, disposed = false;
  import('./dev/SelfieTuner.js').then(({ SelfieTuner }) => {
    if (!disposed) tuner = new SelfieTuner(game, document.getElementById('app'));
  });
  import.meta.hot?.accept();
  import.meta.hot?.dispose(() => { disposed = true; tuner?.dispose(); game.dispose(); });
}
