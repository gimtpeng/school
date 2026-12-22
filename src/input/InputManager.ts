import type { ControlScheme, InputState } from '../types/game';

interface ChargeTracker {
  holding: boolean;
  power: number;
  released: boolean;
}

function emptyInput(): InputState {
  return {
    moveX: 0,
    moveZ: 0,
    shoot: false,
    pass: false,
    lob: false,
    through: false,
    runTrigger: false,
    sprint: false,
    tackle: false,
    offsideTrap: false,
    shootReleased: false,
    shootPower: 0,
    passPressed: false,
    lobReleased: false,
    lobPower: 0,
    throughReleased: false,
    throughPower: 0,
    runPressed: false,
    tacklePressed: false,
    offsideTrapPressed: false
  };
}

export class InputManager {
  private keys = new Set<string>();
  private scheme: ControlScheme = 'fifa_arrows';
  private touchEnabled = false;

  // Virtual touch controls state (P1)
  private touchMoveX = 0;
  private touchMoveZ = 0;
  private touchButtons = new Set<string>();
  private stickPointerId: number | null = null;

  // Charge meters for P1 & P2
  private p1Shoot: ChargeTracker = { holding: false, power: 0, released: false };
  private p1Lob: ChargeTracker = { holding: false, power: 0, released: false };
  private p1Through: ChargeTracker = { holding: false, power: 0, released: false };
  private p1Prev = { pass: false, run: false, tackle: false, trap: false };

  private p2Shoot: ChargeTracker = { holding: false, power: 0, released: false };
  private p2Lob: ChargeTracker = { holding: false, power: 0, released: false };
  private p2Through: ChargeTracker = { holding: false, power: 0, released: false };
  private p2Prev = { pass: false, run: false, tackle: false, trap: false };

  // Callbacks for global quick keys (skip replay/celeb, pause, corner 1/2/3)
  onQuickKey?: (code: string) => void;

  constructor() {
    window.addEventListener('keydown', this.handleKeyDown, { passive: false });
    window.addEventListener('keyup', this.handleKeyUp);
    window.addEventListener('blur', this.handleBlur);
    this.setupTouchControls();

    // Auto-enable touch controls if device has coarse pointer (school Divet tablet!)
    if (window.matchMedia && window.matchMedia('(pointer: coarse)').matches) {
      this.setTouchEnabled(true);
    }
  }

  setScheme(scheme: ControlScheme): void {
    this.scheme = scheme;
  }

  getScheme(): ControlScheme {
    return this.scheme;
  }

  setTouchEnabled(enabled: boolean): void {
    this.touchEnabled = enabled;
    const el = document.getElementById('touch-controls');
    if (el) el.classList.toggle('hidden', !enabled);
  }

  isTouchEnabled(): boolean {
    return this.touchEnabled;
  }

  toggleTouch(): boolean {
    this.setTouchEnabled(!this.touchEnabled);
    return this.touchEnabled;
  }

  getP1ChargePower(): number {
    return Math.max(this.p1Shoot.power, this.p1Lob.power, this.p1Through.power);
  }

  private handleKeyDown = (e: KeyboardEvent): void => {
    const target = e.target as HTMLElement | null;
    if (target && (target.tagName === 'INPUT' || target.tagName === 'SELECT' || target.tagName === 'TEXTAREA')) {
      return;
    }
    if (
      e.code === 'Space' ||
      e.code === 'ArrowUp' ||
      e.code === 'ArrowDown' ||
      e.code === 'ArrowLeft' ||
      e.code === 'ArrowRight'
    ) {
      e.preventDefault();
    }
    if (!this.keys.has(e.code)) {
      this.onQuickKey?.(e.code);
    }
    this.keys.add(e.code);
  };

  private handleKeyUp = (e: KeyboardEvent): void => {
    this.keys.delete(e.code);
  };

  private handleBlur = (): void => {
    this.keys.clear();
    this.touchButtons.clear();
    this.touchMoveX = 0;
    this.touchMoveZ = 0;
  };

  private setupTouchControls(): void {
    const stickZone = document.getElementById('touch-stick-zone');
    const knob = document.getElementById('stick-knob');

    if (stickZone && knob) {
      const updateStick = (clientX: number, clientY: number) => {
        const rect = stickZone.getBoundingClientRect();
        const cx = rect.left + rect.width / 2;
        const cy = rect.top + rect.height / 2;
        const maxR = rect.width * 0.38;
        let dx = clientX - cx;
        let dy = clientY - cy;
        const dist = Math.hypot(dx, dy);
        if (dist > maxR) {
          dx = (dx / dist) * maxR;
          dy = (dy / dist) * maxR;
        }
        knob.style.transform = `translate(calc(-50% + ${dx}px), calc(-50% + ${dy}px))`;
        this.touchMoveX = Math.abs(dx / maxR) < 0.14 ? 0 : dx / maxR;
        this.touchMoveZ = Math.abs(dy / maxR) < 0.14 ? 0 : dy / maxR;
      };

      const resetStick = () => {
        this.stickPointerId = null;
        this.touchMoveX = 0;
        this.touchMoveZ = 0;
        knob.style.transform = 'translate(-50%, -50%)';
      };

      stickZone.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        this.stickPointerId = e.pointerId;
        stickZone.setPointerCapture(e.pointerId);
        updateStick(e.clientX, e.clientY);
      });
      stickZone.addEventListener('pointermove', (e) => {
        if (e.pointerId !== this.stickPointerId) return;
        e.preventDefault();
        updateStick(e.clientX, e.clientY);
      });
      stickZone.addEventListener('pointerup', (e) => {
        if (e.pointerId === this.stickPointerId) resetStick();
      });
      stickZone.addEventListener('pointercancel', resetStick);
    }

    const buttons = document.querySelectorAll<HTMLButtonElement>('#touch-controls .tb-btn');
    buttons.forEach((btn) => {
      const keyName = btn.dataset.key;
      if (!keyName) return;
      const press = (e: Event) => {
        e.preventDefault();
        this.touchButtons.add(keyName);
        btn.classList.add('pressed');
      };
      const release = (e: Event) => {
        e.preventDefault();
        this.touchButtons.delete(keyName);
        btn.classList.remove('pressed');
      };
      btn.addEventListener('pointerdown', press);
      btn.addEventListener('pointerup', release);
      btn.addEventListener('pointerleave', release);
      btn.addEventListener('pointercancel', release);
    });
  }

  private stepCharge(tracker: ChargeTracker, down: boolean, dt: number): { released: boolean; power: number } {
    if (down) {
      tracker.holding = true;
      tracker.power = Math.min(1, tracker.power + dt * 1.45);
      return { released: false, power: tracker.power };
    }
    if (tracker.holding) {
      const pwr = Math.max(0.28, tracker.power);
      tracker.holding = false;
      tracker.power = 0;
      return { released: true, power: pwr };
    }
    return { released: false, power: 0 };
  }

  samplePlayer1(dt: number): InputState {
    const st = emptyInput();
    const k = this.keys;
    const tb = this.touchButtons;

    let mx = 0;
    let mz = 0;

    if (this.scheme === 'fifa_arrows') {
      if (k.has('ArrowLeft')) mx -= 1;
      if (k.has('ArrowRight')) mx += 1;
      if (k.has('ArrowUp')) mz -= 1;
      if (k.has('ArrowDown')) mz += 1;

      st.shoot = k.has('KeyD') || tb.has('shoot');
      st.pass = k.has('KeyS') || tb.has('pass');
      st.lob = k.has('KeyA') || tb.has('lob');
      st.through = k.has('KeyW') || tb.has('through');
      st.runTrigger = k.has('KeyQ') || tb.has('runTrigger');
      st.sprint = k.has('KeyE') || tb.has('sprint');
      st.tackle = k.has('Space') || tb.has('tackle');
      st.offsideTrap = k.has('ShiftLeft') || k.has('ShiftRight') || tb.has('offsideTrap');
    } else if (this.scheme === 'wasd_alt') {
      if (k.has('KeyA')) mx -= 1;
      if (k.has('KeyD')) mx += 1;
      if (k.has('KeyW')) mz -= 1;
      if (k.has('KeyS')) mz += 1;

      st.shoot = k.has('KeyJ') || tb.has('shoot');
      st.pass = k.has('KeyK') || tb.has('pass');
      st.lob = k.has('KeyL') || tb.has('lob');
      st.through = k.has('KeyI') || tb.has('through');
      st.runTrigger = k.has('KeyU') || tb.has('runTrigger');
      st.sprint = k.has('KeyO') || k.has('ShiftLeft') || tb.has('sprint');
      st.tackle = k.has('Space') || tb.has('tackle');
      st.offsideTrap = k.has('KeyH') || k.has('ShiftRight') || tb.has('offsideTrap');
    } else {
      // Local 2P — Player 1 uses WASD + F/G/H/R/T/ShiftLeft/Space/V
      if (k.has('KeyA')) mx -= 1;
      if (k.has('KeyD')) mx += 1;
      if (k.has('KeyW')) mz -= 1;
      if (k.has('KeyS')) mz += 1;

      st.pass = k.has('KeyF') || tb.has('pass');
      st.shoot = k.has('KeyG') || tb.has('shoot');
      st.lob = k.has('KeyH') || tb.has('lob');
      st.through = k.has('KeyR') || tb.has('through');
      st.runTrigger = k.has('KeyT') || tb.has('runTrigger');
      st.sprint = k.has('ShiftLeft') || tb.has('sprint');
      st.tackle = k.has('Space') || tb.has('tackle');
      st.offsideTrap = k.has('KeyV') || tb.has('offsideTrap');
    }

    // Merge virtual analog stick
    if (Math.hypot(this.touchMoveX, this.touchMoveZ) > 0.05) {
      mx = this.touchMoveX;
      mz = this.touchMoveZ;
    }

    const len = Math.hypot(mx, mz);
    if (len > 1) {
      mx /= len;
      mz /= len;
    }
    st.moveX = mx;
    st.moveZ = mz;

    // Charges & Edge Triggers
    const shootRes = this.stepCharge(this.p1Shoot, st.shoot, dt);
    st.shootReleased = shootRes.released;
    st.shootPower = shootRes.power;

    const lobRes = this.stepCharge(this.p1Lob, st.lob, dt);
    st.lobReleased = lobRes.released;
    st.lobPower = lobRes.power;

    const thrRes = this.stepCharge(this.p1Through, st.through, dt);
    st.throughReleased = thrRes.released;
    st.throughPower = thrRes.power;

    st.passPressed = st.pass && !this.p1Prev.pass;
    st.runPressed = st.runTrigger && !this.p1Prev.run;
    st.tacklePressed = st.tackle && !this.p1Prev.tackle;
    st.offsideTrapPressed = st.offsideTrap && !this.p1Prev.trap;

    this.p1Prev.pass = st.pass;
    this.p1Prev.run = st.runTrigger;
    this.p1Prev.tackle = st.tackle;
    this.p1Prev.trap = st.offsideTrap;

    return st;
  }

  samplePlayer2(dt: number): InputState {
    const st = emptyInput();
    if (this.scheme !== 'local_2p') return st;

    const k = this.keys;
    let mx = 0;
    let mz = 0;
    if (k.has('ArrowLeft')) mx -= 1;
    if (k.has('ArrowRight')) mx += 1;
    if (k.has('ArrowUp')) mz -= 1;
    if (k.has('ArrowDown')) mz += 1;

    const len = Math.hypot(mx, mz);
    if (len > 1) {
      mx /= len;
      mz /= len;
    }
    st.moveX = mx;
    st.moveZ = mz;

    st.pass = k.has('Numpad1') || k.has('Enter');
    st.shoot = k.has('Numpad2') || k.has('Period');
    st.lob = k.has('Numpad3') || k.has('Comma');
    st.through = k.has('Numpad4') || k.has('Semicolon');
    st.runTrigger = k.has('Numpad5') || k.has('Quote');
    st.sprint = k.has('ShiftRight');
    st.tackle = k.has('Numpad0') || k.has('Slash');
    st.offsideTrap = k.has('Numpad6') || k.has('BracketRight');

    const shootRes = this.stepCharge(this.p2Shoot, st.shoot, dt);
    st.shootReleased = shootRes.released;
    st.shootPower = shootRes.power;

    const lobRes = this.stepCharge(this.p2Lob, st.lob, dt);
    st.lobReleased = lobRes.released;
    st.lobPower = lobRes.power;

    const thrRes = this.stepCharge(this.p2Through, st.through, dt);
    st.throughReleased = thrRes.released;
    st.throughPower = thrRes.power;

    st.passPressed = st.pass && !this.p2Prev.pass;
    st.runPressed = st.runTrigger && !this.p2Prev.run;
    st.tacklePressed = st.tackle && !this.p2Prev.tackle;
    st.offsideTrapPressed = st.offsideTrap && !this.p2Prev.trap;

    this.p2Prev.pass = st.pass;
    this.p2Prev.run = st.runTrigger;
    this.p2Prev.tackle = st.tackle;
    this.p2Prev.trap = st.offsideTrap;

    return st;
  }

  /**
   * Compact bitmask encoding for 15Hz WSS multiplayer input transmission.
   */
  static encodeMask(inp: InputState): number {
    let m = 0;
    if (inp.shootReleased) m |= 1;
    if (inp.passPressed) m |= 2;
    if (inp.lobReleased) m |= 4;
    if (inp.throughReleased) m |= 8;
    if (inp.runPressed) m |= 16;
    if (inp.sprint) m |= 32;
    if (inp.tacklePressed) m |= 64;
    if (inp.offsideTrapPressed) m |= 128;
    return m;
  }

  static decodeMask(mx: number, mz: number, mask: number, pwr: number): InputState {
    const st = emptyInput();
    st.moveX = mx;
    st.moveZ = mz;
    st.shootReleased = (mask & 1) !== 0;
    st.shootPower = st.shootReleased ? pwr : 0;
    st.passPressed = (mask & 2) !== 0;
    st.lobReleased = (mask & 4) !== 0;
    st.lobPower = st.lobReleased ? pwr : 0;
    st.throughReleased = (mask & 8) !== 0;
    st.throughPower = st.throughReleased ? pwr : 0;
    st.runPressed = (mask & 16) !== 0;
    st.sprint = (mask & 32) !== 0;
    st.tacklePressed = (mask & 64) !== 0;
    st.offsideTrapPressed = (mask & 128) !== 0;
    return st;
  }
}

