import { afterEach, describe, expect, it, vi } from 'vitest';
import { KitchenRenderer } from '../src/client/renderer.js';
import type { GameSnapshot } from '../src/shared/types.js';

function createMockCanvasAndShell(initialShellW = 600, initialShellH = 360) {
  let widthVal = 300;
  let heightVal = 150;
  let widthSetCount = 0;
  let heightSetCount = 0;
  let saveDepth = 0;
  let maxSaveDepth = 0;

  const setTransformCalls: Array<number[]> = [];
  const fillTextCalls: string[] = [];
  const alphaValuesSeen: number[] = [];

  const ctx = {
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    font: '',
    textAlign: 'start',
    textBaseline: 'alphabetic',
    _globalAlpha: 1,
    get globalAlpha() {
      return this._globalAlpha;
    },
    set globalAlpha(v: number) {
      this._globalAlpha = v;
      alphaValuesSeen.push(v);
    },
    setTransform: vi.fn((...args: number[]) => {
      setTransformCalls.push(args);
    }),
    clearRect: vi.fn(),
    fillRect: vi.fn(),
    strokeRect: vi.fn(),
    beginPath: vi.fn(),
    closePath: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    quadraticCurveTo: vi.fn(),
    arc: vi.fn(),
    ellipse: vi.fn(),
    fill: vi.fn(),
    stroke: vi.fn(),
    setLineDash: vi.fn(),
    fillText: vi.fn((text: string) => {
      fillTextCalls.push(text);
    }),
    strokeText: vi.fn(),
    save: vi.fn(() => {
      saveDepth += 1;
      if (saveDepth > maxSaveDepth) maxSaveDepth = saveDepth;
    }),
    restore: vi.fn(() => {
      saveDepth -= 1;
    }),
    translate: vi.fn(),
    scale: vi.fn(),
  };

  const canvas = {
    style: { width: '', height: '' },
    get width() {
      return widthVal;
    },
    set width(v: number) {
      widthSetCount += 1;
      widthVal = v;
    },
    get height() {
      return heightVal;
    },
    set height(v: number) {
      heightSetCount += 1;
      heightVal = v;
    },
    getContext: vi.fn(() => ctx),
  };

  const shell = {
    clientWidth: initialShellW,
    clientHeight: initialShellH,
  };

  return {
    canvas: canvas as unknown as HTMLCanvasElement,
    shell: shell as unknown as HTMLElement,
    shellMutable: shell,
    ctx,
    getCounts: () => ({ widthSetCount, heightSetCount }),
    resetCounts: () => {
      widthSetCount = 0;
      heightSetCount = 0;
    },
    getSaveDepth: () => saveDepth,
    setTransformCalls,
    fillTextCalls,
    alphaValuesSeen,
  };
}

function makeSnapshot(overrides: Partial<GameSnapshot> = {}): GameSnapshot {
  return {
    roomCode: '4829',
    phase: 'playing',
    stageId: 'stage_1',
    width: 12,
    height: 8,
    tick: 10,
    timeLimit: 180,
    timeRemaining: 179.5,
    score: 0,
    servedCount: 0,
    missedCount: 0,
    streak: 0,
    bestStreak: 0,
    players: [
      {
        id: 'client-p1',
        slot: 1,
        name: 'シェフ1',
        color: '#ef4444',
        x: 2.5,
        y: 4.5,
        facingX: 0,
        facingY: -1,
        heldItem: null,
        isWorking: false,
        targetTile: null,
        connected: true,
      },
      {
        id: 'client-p2',
        slot: 2,
        name: 'シェフ2',
        color: '#3b82f6',
        x: 8.5,
        y: 4.5,
        facingX: 0,
        facingY: -1,
        heldItem: null,
        isWorking: false,
        targetTile: null,
        connected: false,
      },
    ],
    stations: [],
    orders: [],
    events: [],
    result: null,
    soloMode: false,
    ...overrides,
  };
}

describe('KitchenRenderer (iOS Safari GPU resize & disconnected player rendering)', () => {
  const originalWindow = globalThis.window;

  afterEach(() => {
    if (originalWindow === undefined) {
      delete (globalThis as Record<string, unknown>).window;
    } else {
      (globalThis as Record<string, unknown>).window = originalWindow;
    }
  });

  it('does not reassign canvas.width or canvas.height when target backing resolution is unchanged (DPR 3 clamped to 2)', () => {
    (globalThis as Record<string, unknown>).window = { devicePixelRatio: 3 };
    const env = createMockCanvasAndShell(600, 360);
    const renderer = new KitchenRenderer(env.canvas, env.shell);

    // First resize sets backing store once (12 * 64 * 2 = 1536, 8 * 64 * 2 = 1024)
    renderer.resize(12, 8);
    expect(env.canvas.width).toBe(1536);
    expect(env.canvas.height).toBe(1024);
    expect(env.getCounts()).toEqual({ widthSetCount: 1, heightSetCount: 1 });

    // Simulate 30 rapid visualViewport / window resize events (including CSS shell size shifts)
    env.resetCounts();
    for (let i = 0; i < 30; i++) {
      env.shellMutable.clientWidth = 580 + (i % 5) * 4;
      env.shellMutable.clientHeight = 320 + (i % 4) * 3;
      renderer.resize(12, 8);
    }

    // Zero GPU backing buffer reallocations!
    expect(env.getCounts()).toEqual({ widthSetCount: 0, heightSetCount: 0 });
    expect(env.canvas.width).toBe(1536);
    expect(env.canvas.height).toBe(1024);
  });

  it('enforces DPR setTransform every frame, keeps save/restore balanced, and renders disconnected players with reconnecting badge', () => {
    (globalThis as Record<string, unknown>).window = { devicePixelRatio: 2 };
    const env = createMockCanvasAndShell(600, 360);
    const renderer = new KitchenRenderer(env.canvas, env.shell);

    renderer.resize(12, 8);
    env.resetCounts();
    env.setTransformCalls.length = 0;

    const snap = makeSnapshot();
    renderer.render(snap, 'client-p1', 1000);
    renderer.render(snap, 'client-p1', 1016);

    // Zero backing reallocations during render frames
    expect(env.getCounts()).toEqual({ widthSetCount: 0, heightSetCount: 0 });
    // setTransform(2, 0, 0, 2, 0, 0) called on every frame
    expect(env.setTransformCalls).toEqual([
      [2, 0, 0, 2, 0, 0],
      [2, 0, 0, 2, 0, 0],
    ]);
    // All save()/restore() calls balanced
    expect(env.getSaveDepth()).toBe(0);
    // Disconnected P2 is drawn translucent with a reconnecting badge rather than disappearing
    expect(env.alphaValuesSeen).toContain(0.45);
    expect(env.fillTextCalls).toContain('P2');
    expect(env.fillTextCalls).toContain('再接続中...');
  });

  it('renders Stage 2 sushi stations/items and Stage 3 pizza stations/items with balanced save/restore and zero backing reallocations', () => {
    (globalThis as Record<string, unknown>).window = { devicePixelRatio: 2 };
    const env = createMockCanvasAndShell(640, 380);
    const renderer = new KitchenRenderer(env.canvas, env.shell);

    renderer.resize(12, 8);
    env.resetCounts();

    const stage2Snap = makeSnapshot({
      stageId: 'stage_2',
      stations: [
        { x: 1, y: 0, type: 'crate_rice', item: null },
        {
          x: 2,
          y: 0,
          type: 'rice_cooker',
          item: {
            kind: 'ingredient',
            ingredient: 'rice',
            state: 'cooked',
            chopProgress: 0,
            cookProgress: 1,
            burnProgress: 0.6,
          },
          burnWarning: true,
        },
        { x: 6, y: 0, type: 'crate_nori', item: null },
        {
          x: 5,
          y: 2,
          type: 'counter',
          item: {
            kind: 'plate',
            clean: true,
            ingredients: [
              { ingredient: 'nori', state: 'raw' },
              { ingredient: 'rice', state: 'cooked' },
              { ingredient: 'cucumber', state: 'chopped' },
              { ingredient: 'tuna', state: 'chopped' },
            ],
          },
        },
      ],
    });

    const stage3Snap = makeSnapshot({
      stageId: 'stage_3',
      stations: [
        { x: 1, y: 0, type: 'crate_dough', item: null },
        { x: 4, y: 0, type: 'crate_pepperoni', item: null },
        { x: 0, y: 1, type: 'crate_mushroom', item: null },
        {
          x: 6,
          y: 0,
          type: 'oven',
          item: {
            kind: 'pizza',
            toppings: ['tomato', 'cheese', 'pepperoni'],
            state: 'raw',
            cookProgress: 0.5,
            burnProgress: 0,
          },
          burnWarning: false,
        },
        {
          x: 5,
          y: 2,
          type: 'counter',
          item: {
            kind: 'plate',
            clean: true,
            baked: true,
            ingredients: [
              { ingredient: 'dough', state: 'raw' },
              { ingredient: 'tomato', state: 'chopped' },
              { ingredient: 'cheese', state: 'chopped' },
              { ingredient: 'mushroom', state: 'chopped' },
            ],
          },
        },
      ],
    });

    renderer.render(stage2Snap, 'client-p1', 1000);
    renderer.render(stage3Snap, 'client-p1', 1016);

    expect(env.getCounts()).toEqual({ widthSetCount: 0, heightSetCount: 0 });
    expect(env.getSaveDepth()).toBe(0);
    expect(env.fillTextCalls).toContain('生米');
    expect(env.fillTextCalls).toContain('海苔');
    expect(env.fillTextCalls).toContain('生地');
  });
});
