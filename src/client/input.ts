import type { PlayerInput } from '../shared/types.js';

export interface InputCallbacks {
  onInputChange: (input: PlayerInput) => void;
  onInteract: () => void;
  onActionTap: () => void;
}

export class InputController {
  private callbacks: InputCallbacks;
  private enabled = false;

  // Touch joystick state
  private joyZone: HTMLElement;
  private joyBase: HTMLElement;
  private joyKnob: HTMLElement;
  private btnInteract: HTMLElement;
  private btnAction: HTMLElement;

  private joyPointerId: number | null = null;
  private joyOriginX = 0;
  private joyOriginY = 0;
  private joyX = 0;
  private joyY = 0;

  // Touch action hold
  private actionPointerIds = new Set<number>();

  // Keyboard state
  private keys = new Set<string>();
  private lastSent: PlayerInput = { moveX: 0, moveY: 0, actionHeld: false };

  constructor(
    elements: {
      joyZone: HTMLElement;
      joyBase: HTMLElement;
      joyKnob: HTMLElement;
      btnInteract: HTMLElement;
      btnAction: HTMLElement;
    },
    callbacks: InputCallbacks,
  ) {
    this.joyZone = elements.joyZone;
    this.joyBase = elements.joyBase;
    this.joyKnob = elements.joyKnob;
    this.btnInteract = elements.btnInteract;
    this.btnAction = elements.btnAction;
    this.callbacks = callbacks;

    this.bindTouchControls();
    this.bindKeyboard();
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    if (!enabled) {
      this.reset();
    }
  }

  reset(): void {
    this.joyPointerId = null;
    this.joyX = 0;
    this.joyY = 0;
    this.actionPointerIds.clear();
    this.keys.clear();
    this.joyKnob.style.transform = 'translate(0px, 0px)';
    this.btnInteract.classList.remove('pressed');
    this.btnAction.classList.remove('pressed');
    this.emitIfChanged(true);
  }

  private safeSetPointerCapture(target: HTMLElement, pointerId: number): void {
    try {
      if (typeof target.setPointerCapture === 'function') {
        target.setPointerCapture(pointerId);
      }
    } catch {
      // Ignore DOMException (NotFoundError / InvalidStateError) on cancelled or synthetic mobile pointers
    }
  }

  private bindTouchControls(): void {
    const maxRadius = 38;

    this.joyZone.addEventListener('pointerdown', (e) => {
      if (!this.enabled || this.joyPointerId !== null) return;
      e.preventDefault();
      this.joyPointerId = e.pointerId;
      this.safeSetPointerCapture(this.joyZone, e.pointerId);
      const rect = this.joyBase.getBoundingClientRect();
      this.joyOriginX = rect.left + rect.width / 2;
      this.joyOriginY = rect.top + rect.height / 2;
      this.updateJoystick(e.clientX, e.clientY, maxRadius);
    });

    this.joyZone.addEventListener('pointermove', (e) => {
      if (!this.enabled || e.pointerId !== this.joyPointerId) return;
      e.preventDefault();
      this.updateJoystick(e.clientX, e.clientY, maxRadius);
    });

    const releaseJoystick = (e: PointerEvent) => {
      if (e.pointerId !== this.joyPointerId) return;
      this.joyPointerId = null;
      this.joyX = 0;
      this.joyY = 0;
      this.joyKnob.style.transform = 'translate(0px, 0px)';
      this.emitIfChanged();
    };

    this.joyZone.addEventListener('pointerup', releaseJoystick);
    this.joyZone.addEventListener('pointercancel', releaseJoystick);
    this.joyZone.addEventListener('lostpointercapture', releaseJoystick);

    // Grab / Place button (discrete interact on press)
    this.btnInteract.addEventListener('pointerdown', (e) => {
      if (!this.enabled) return;
      e.preventDefault();
      this.btnInteract.classList.add('pressed');
      this.safeSetPointerCapture(this.btnInteract, e.pointerId);
      this.callbacks.onInteract();
    });

    const releaseInteract = () => {
      this.btnInteract.classList.remove('pressed');
    };
    this.btnInteract.addEventListener('pointerup', releaseInteract);
    this.btnInteract.addEventListener('pointercancel', releaseInteract);
    this.btnInteract.addEventListener('lostpointercapture', releaseInteract);

    // Chop / Wash button (supports hold + tap burst)
    this.btnAction.addEventListener('pointerdown', (e) => {
      if (!this.enabled) return;
      e.preventDefault();
      this.actionPointerIds.add(e.pointerId);
      this.btnAction.classList.add('pressed');
      this.safeSetPointerCapture(this.btnAction, e.pointerId);
      this.callbacks.onActionTap();
      this.emitIfChanged();
    });

    const releaseAction = (e: PointerEvent) => {
      if (!this.actionPointerIds.delete(e.pointerId)) return;
      if (this.actionPointerIds.size === 0) {
        this.btnAction.classList.remove('pressed');
      }
      this.emitIfChanged();
    };
    this.btnAction.addEventListener('pointerup', releaseAction);
    this.btnAction.addEventListener('pointercancel', releaseAction);
    this.btnAction.addEventListener('lostpointercapture', releaseAction);
  }

  private updateJoystick(clientX: number, clientY: number, maxRadius: number): void {
    const dx = clientX - this.joyOriginX;
    const dy = clientY - this.joyOriginY;
    const dist = Math.hypot(dx, dy);
    const clamped = Math.min(dist, maxRadius);
    const angle = Math.atan2(dy, dx);

    const knobX = Math.cos(angle) * clamped;
    const knobY = Math.sin(angle) * clamped;
    this.joyKnob.style.transform = `translate(${knobX.toFixed(1)}px, ${knobY.toFixed(1)}px)`;

    const norm = clamped / maxRadius;
    if (norm < 0.14) {
      this.joyX = 0;
      this.joyY = 0;
    } else {
      this.joyX = Number((Math.cos(angle) * norm).toFixed(3));
      this.joyY = Number((Math.sin(angle) * norm).toFixed(3));
    }
    this.emitIfChanged();
  }

  private bindKeyboard(): void {
    window.addEventListener('keydown', (e) => {
      if (!this.enabled) return;
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;

      const code = e.code;
      if (
        code === 'ArrowUp' ||
        code === 'ArrowDown' ||
        code === 'ArrowLeft' ||
        code === 'ArrowRight' ||
        code === 'Space'
      ) {
        e.preventDefault();
      }

      if (code === 'Space' && !e.repeat) {
        this.btnInteract.classList.add('pressed');
        this.callbacks.onInteract();
        return;
      }

      if ((code === 'KeyE' || code === 'ShiftLeft' || code === 'ShiftRight') && !e.repeat) {
        this.btnAction.classList.add('pressed');
        this.callbacks.onActionTap();
      }

      this.keys.add(code);
      this.emitIfChanged();
    });

    window.addEventListener('keyup', (e) => {
      const code = e.code;
      if (code === 'Space') {
        this.btnInteract.classList.remove('pressed');
      }
      if (code === 'KeyE' || code === 'ShiftLeft' || code === 'ShiftRight') {
        if (this.actionPointerIds.size === 0) {
          this.btnAction.classList.remove('pressed');
        }
      }
      if (this.keys.delete(code)) {
        this.emitIfChanged();
      }
    });

    window.addEventListener('blur', () => {
      if (this.enabled) {
        this.reset();
      }
    });
  }

  private computeCombinedInput(): PlayerInput {
    let kbX = 0;
    let kbY = 0;
    if (this.keys.has('KeyA') || this.keys.has('ArrowLeft')) kbX -= 1;
    if (this.keys.has('KeyD') || this.keys.has('ArrowRight')) kbX += 1;
    if (this.keys.has('KeyW') || this.keys.has('ArrowUp')) kbY -= 1;
    if (this.keys.has('KeyS') || this.keys.has('ArrowDown')) kbY += 1;
    if (kbX !== 0 && kbY !== 0) {
      const inv = 1 / Math.SQRT2;
      kbX *= inv;
      kbY *= inv;
    }

    const moveX = this.joyPointerId !== null ? this.joyX : kbX;
    const moveY = this.joyPointerId !== null ? this.joyY : kbY;
    const actionHeld =
      this.actionPointerIds.size > 0 ||
      this.keys.has('KeyE') ||
      this.keys.has('ShiftLeft') ||
      this.keys.has('ShiftRight');

    return {
      moveX: Number(moveX.toFixed(3)),
      moveY: Number(moveY.toFixed(3)),
      actionHeld,
    };
  }

  private emitIfChanged(force = false): void {
    const next = this.computeCombinedInput();
    const changed =
      force ||
      Math.abs(next.moveX - this.lastSent.moveX) > 0.02 ||
      Math.abs(next.moveY - this.lastSent.moveY) > 0.02 ||
      next.actionHeld !== this.lastSent.actionHeld;

    if (changed) {
      this.lastSent = next;
      this.callbacks.onInputChange(next);
    }
  }
}
