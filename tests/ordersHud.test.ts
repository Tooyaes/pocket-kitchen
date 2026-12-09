import { describe, expect, it } from 'vitest';
import {
  OrdersHudController,
  type HudDocumentLike,
  type HudElementLike,
  type HudNodeLike,
} from '../src/client/ordersHud.js';
import type { Order } from '../src/shared/types.js';

interface FakeNode extends HudNodeLike {
  parent: FakeElement | null;
}

class FakeTextNode implements FakeNode {
  textContent: string | null;
  parent: FakeElement | null = null;
  constructor(text: string) {
    this.textContent = text;
  }
}

class FakeElement implements HudElementLike<FakeNode>, FakeNode {
  readonly tagName: string;
  className = '';
  textContent: string | null = '';
  style = { width: '', background: '' };
  children: Array<FakeNode | string> = [];
  parent: FakeElement | null = null;
  removedCount = 0;

  constructor(tagName: string) {
    this.tagName = tagName;
  }

  append(...nodes: Array<FakeNode | string>): void {
    for (const n of nodes) {
      if (typeof n !== 'string') {
        if (n.parent) {
          const idx = n.parent.children.indexOf(n);
          if (idx !== -1) n.parent.children.splice(idx, 1);
        }
        n.parent = this;
      }
      this.children.push(n);
    }
  }

  remove(): void {
    this.removedCount += 1;
    if (this.parent) {
      const idx = this.parent.children.indexOf(this);
      if (idx !== -1) this.parent.children.splice(idx, 1);
      this.parent = null;
    }
  }
}

function createFakeDom() {
  let createdElements = 0;
  let createdTextNodes = 0;

  const doc: HudDocumentLike<FakeElement, FakeNode> = {
    createElement(tag: string) {
      createdElements += 1;
      return new FakeElement(tag);
    },
    createTextNode(text: string) {
      createdTextNodes += 1;
      return new FakeTextNode(text);
    },
  };

  const container = new FakeElement('div');
  return {
    container,
    doc,
    getCreatedElements: () => createdElements,
    getCreatedTextNodes: () => createdTextNodes,
    resetCounters: () => {
      createdElements = 0;
      createdTextNodes = 0;
    },
  };
}

describe('OrdersHudController (diffing order HUD)', () => {
  it('updates timer, progress width, color, and urgent class in place with zero DOM recreations on steady ticks', () => {
    const dom = createFakeDom();
    const hud = new OrdersHudController(dom.container, dom.doc);

    const initialOrders: Order[] = [
      { id: 'order_1', recipeId: 'simple_burger', timeLimit: 60, timeRemaining: 60 },
      { id: 'order_2', recipeId: 'cheese_burger', timeLimit: 70, timeRemaining: 70 },
    ];

    hud.update(initialOrders);
    expect(dom.container.children).toHaveLength(2);
    expect(dom.getCreatedElements()).toBeGreaterThan(0);

    const card1 = dom.container.children[0] as FakeElement;
    const card2 = dom.container.children[1] as FakeElement;
    dom.resetCounters();

    // Simulate 40 game ticks counting down across >50%, 25-50%, and <=25% (urgent) thresholds
    for (let t = 1; t <= 40; t++) {
      hud.update([
        {
          id: 'order_1',
          recipeId: 'simple_burger',
          timeLimit: 60,
          timeRemaining: Math.max(1, 60 - t * 1.4),
        },
        {
          id: 'order_2',
          recipeId: 'cheese_burger',
          timeLimit: 70,
          timeRemaining: Math.max(5, 70 - t * 1.2),
        },
      ]);
    }

    // Zero DOM elements or text nodes created, zero cards removed, exact same card instances kept
    expect(dom.getCreatedElements()).toBe(0);
    expect(dom.getCreatedTextNodes()).toBe(0);
    expect(card1.removedCount).toBe(0);
    expect(card2.removedCount).toBe(0);
    expect(dom.container.children[0]).toBe(card1);
    expect(dom.container.children[1]).toBe(card2);

    // Check urgent state & bar styling updated on order_1 (timeRemaining = 4s / 60s <= 0.25)
    expect(card1.className).toBe('order-card urgent');
    const header1 = card1.children[0] as FakeElement;
    const sec1 = header1.children[1] as FakeElement;
    const track1 = card1.children[2] as FakeElement;
    const fill1 = track1.children[0] as FakeElement;
    expect(sec1.textContent).toBe('4s');
    expect(fill1.style.width).toBe('7%');
    expect(fill1.style.background).toBe('#ef4444');
  });

  it('removes only expired orders and creates only new orders while preserving surviving DOM nodes', () => {
    const dom = createFakeDom();
    const hud = new OrdersHudController(dom.container, dom.doc);

    hud.update([
      { id: 'order_1', recipeId: 'simple_burger', timeLimit: 60, timeRemaining: 30 },
      { id: 'order_2', recipeId: 'cheese_burger', timeLimit: 70, timeRemaining: 50 },
    ]);

    const card1 = dom.container.children[0] as FakeElement;
    const card2 = dom.container.children[1] as FakeElement;
    dom.resetCounters();

    // order_1 served, order_2 survives, order_3 spawns
    hud.update([
      { id: 'order_2', recipeId: 'cheese_burger', timeLimit: 70, timeRemaining: 48 },
      { id: 'order_3', recipeId: 'classic_burger', timeLimit: 85, timeRemaining: 85 },
    ]);

    expect(card1.removedCount).toBe(1);
    expect(card2.removedCount).toBe(0);
    expect(dom.container.children).toHaveLength(2);
    expect(dom.container.children[0]).toBe(card2);
    expect(dom.container.children[1]).not.toBe(card1);
    expect(dom.getCreatedElements()).toBeGreaterThan(0);
  });

  it('renders Stage 2 sushi and Stage 3 pizza orders (with oven badge) and preserves zero DOM recreations on steady ticks', () => {
    const dom = createFakeDom();
    const hud = new OrdersHudController(dom.container, dom.doc);

    hud.update([
      { id: 'order_s1', recipeId: 'kaisen_roll', timeLimit: 85, timeRemaining: 85 },
      { id: 'order_p1', recipeId: 'pepperoni_pizza', timeLimit: 85, timeRemaining: 85 },
    ]);

    expect(dom.container.children).toHaveLength(2);
    const pizzaCard = dom.container.children[1] as FakeElement;
    const pizzaIngList = pizzaCard.children[1] as FakeElement;
    // 4 ingredients + 1 oven badge
    expect(pizzaIngList.children).toHaveLength(5);
    const lastBadge = pizzaIngList.children[4] as FakeElement;
    expect(lastBadge.className).toContain('oven-badge');

    dom.resetCounters();
    for (let t = 1; t <= 15; t++) {
      hud.update([
        { id: 'order_s1', recipeId: 'kaisen_roll', timeLimit: 85, timeRemaining: 85 - t },
        { id: 'order_p1', recipeId: 'pepperoni_pizza', timeLimit: 85, timeRemaining: 85 - t },
      ]);
    }
    expect(dom.getCreatedElements()).toBe(0);
    expect(dom.getCreatedTextNodes()).toBe(0);
  });
});
