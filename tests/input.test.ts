import { describe, expect, it, vi } from 'vitest';
import { InputController } from '../src/client/input.js';

type Listener = (event: unknown) => void;

class FakeControlElement {
  private listeners = new Map<string, Listener[]>();
  style = { transform: '' };
  classes = new Set<string>();
  throwOnCapture = false;

  classList = {
    add: (cls: string) => this.classes.add(cls),
    remove: (cls: string) => this.classes.delete(cls),
  };

  addEventListener(type: string, cb: Listener): void {
    const list = this.listeners.get(type) ?? [];
    list.push(cb);
    this.listeners.set(type, list);
  }

  dispatch(type: string, event: unknown): void {
    for (const cb of this.listeners.get(type) ?? []) {
      cb(event);
    }
  }

  setPointerCapture(): void {
    if (this.throwOnCapture) {
      throw new Error('NotFoundError: No active pointer with the given id');
    }
  }

  getBoundingClientRect() {
    return { left: 0, top: 0, width: 100, height: 100 };
  }
}

describe('InputController mobile pointer resilience', () => {
  it('survives setPointerCapture exceptions and releases joystick on lostpointercapture', () => {
    const originalWindow = globalThis.window;
    (globalThis as Record<string, unknown>).window = {
      addEventListener: vi.fn(),
    };

    try {
      const joyZone = new FakeControlElement();
      const joyBase = new FakeControlElement();
      const joyKnob = new FakeControlElement();
      const btnInteract = new FakeControlElement();
      const btnAction = new FakeControlElement();

      joyZone.throwOnCapture = true;
      btnInteract.throwOnCapture = true;
      btnAction.throwOnCapture = true;

      const onInputChange = vi.fn();
      const onInteract = vi.fn();
      const onActionTap = vi.fn();

      const controller = new InputController(
        {
          joyZone: joyZone as unknown as HTMLElement,
          joyBase: joyBase as unknown as HTMLElement,
          joyKnob: joyKnob as unknown as HTMLElement,
          btnInteract: btnInteract as unknown as HTMLElement,
          btnAction: btnAction as unknown as HTMLElement,
        },
        { onInputChange, onInteract, onActionTap },
      );

      controller.setEnabled(true);

      // Interact and Action still execute even when setPointerCapture throws
      btnInteract.dispatch('pointerdown', { pointerId: 1, preventDefault: vi.fn() });
      expect(onInteract).toHaveBeenCalledTimes(1);

      btnAction.dispatch('pointerdown', { pointerId: 2, preventDefault: vi.fn() });
      expect(onActionTap).toHaveBeenCalledTimes(1);
      btnAction.dispatch('lostpointercapture', { pointerId: 2 });
      expect(btnAction.classes.has('pressed')).toBe(false);

      // Joystick moves then releases cleanly on lostpointercapture (prevents stuck movement)
      joyZone.dispatch('pointerdown', {
        pointerId: 3,
        clientX: 88,
        clientY: 50,
        preventDefault: vi.fn(),
      });
      expect(onInputChange).toHaveBeenLastCalledWith({
        moveX: 1,
        moveY: 0,
        actionHeld: false,
      });

      joyZone.dispatch('lostpointercapture', { pointerId: 3 });
      expect(onInputChange).toHaveBeenLastCalledWith({
        moveX: 0,
        moveY: 0,
        actionHeld: false,
      });
    } finally {
      if (originalWindow === undefined) {
        delete (globalThis as Record<string, unknown>).window;
      } else {
        (globalThis as Record<string, unknown>).window = originalWindow;
      }
    }
  });
});
