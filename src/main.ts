import './style.css';
import { SoundEngine } from './audio/SoundEngine';
import { MatchEngine } from './engine/MatchEngine';
import { InputManager } from './input/InputManager';
import { NetworkManager } from './net/NetworkManager';
import { SceneRenderer } from './render/SceneRenderer';
import { StatsStorage } from './storage/StatsStorage';
import { UIManager } from './ui/UIManager';
import type { MatchSettings } from './types/game';

function registerPWA(): void {
  if (!('serviceWorker' in navigator)) return;

  // In Vite dev mode, actively unregister any old Service Worker & clear stale caches
  // so updated physics/UI code always loads immediately on refresh!
  if (import.meta.env.DEV) {
    navigator.serviceWorker.getRegistrations().then((regs) => {
      regs.forEach((r) => r.unregister().catch(() => {}));
    }).catch(() => {});
    if ('caches' in window) {
      caches.keys().then((keys) => {
        keys.forEach((k) => caches.delete(k).catch(() => {}));
      }).catch(() => {});
    }
    return;
  }

  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch(() => {
      // Ignore in unsupported contexts
    });
  });
}

function bootstrap(): void {
  registerPWA();

  const container = document.getElementById('canvas-container');
  if (!container) return;

  const defaultSettings: MatchSettings = {
    halfDurationSec: 90, // 쉬는시간 5분 컷 기본값 (전·후반 각 1.5분)
    weather: 'day',
    audioMode: 'normal',
    refereeStrictness: 'normal',
    backpassFreq: 'very_low',
    qualityMode: 'auto',
    controlScheme: 'fifa_arrows',
    touchControlsEnabled: false,
    aiDifficulty: 'normal'
  };

  let ui!: UIManager;

  const renderer = new SceneRenderer(container, (lodActive) => {
    if (lodActive && ui) {
      ui.showVisualAlert({
        id: Date.now(),
        icon: '⚡',
        text: '저사양 자동 LOD 활성화',
        subtext: '30fps 미만 감지 → 관중석 정적 블로킹 모드로 전환되었습니다',
        color: 'cyan',
        durationMs: 2200
      });
    }
  });
  renderer.setWeather(defaultSettings.weather);
  renderer.setQualityMode(defaultSettings.qualityMode);

  const input = new InputManager();
  input.setScheme(defaultSettings.controlScheme);

  const sound = new SoundEngine();
  sound.setMode(defaultSettings.audioMode);

  const net = new NetworkManager();

  const engine = new MatchEngine(renderer, input, sound, net, defaultSettings, {
    onHudUpdate: () => ui.syncHud(),
    onAlert: (alert) => ui.showVisualAlert(alert),
    onHint: (text) => ui.showHint(text),
    onPhaseChange: (phase) => ui.onPhaseChange(phase),
    onHalftime: (stats) => ui.showHalftimeModal(stats),
    onMatchEnd: (stats, cleared) => ui.showSummaryModal(stats, cleared)
  });

  ui = new UIManager(engine);
  const savedName = StatsStorage.getPlayerName();
  if (savedName) {
    ui.playerName = savedName;
  }
  // Always ask/confirm player name at startup (pre-filled with last saved name for 1-click entry,
  // ideal for shared classroom Divets and 2-tab multiplayer testing!)
  ui.showNamePromptModal(false);
  engine.startLoop();
}

bootstrap();

