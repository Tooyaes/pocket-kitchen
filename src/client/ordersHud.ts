import { getRecipeById } from '../shared/recipes.js';
import type { Order } from '../shared/types.js';

export interface HudNodeLike {
  textContent: string | null;
}

export interface HudElementLike<TNode extends HudNodeLike = HudNodeLike> extends HudNodeLike {
  className: string;
  style: {
    width: string;
    background: string;
  };
  append(...nodes: Array<TNode | string>): void;
  remove(): void;
}

export interface HudDocumentLike<
  TElement extends HudElementLike<TNode> = HudElementLike,
  TNode extends HudNodeLike = HudNodeLike,
> {
  createElement(tag: string): TElement;
  createTextNode(text: string): TNode;
}

interface OrderCardEntry<TElement extends HudElementLike<TNode>, TNode extends HudNodeLike> {
  id: string;
  recipeId: string;
  card: TElement;
  secEl: TElement;
  fillEl: TElement;
  lastSecText: string;
  lastWidth: string;
  lastColor: string;
  lastUrgent: boolean;
}

/**
 * Diff-based controller for the top order cards bar.
 * Only creates or removes DOM nodes when the active order list composition changes;
 * on steady ticks it updates timer text, progress bar width/color, and urgency class in place.
 */
export class OrdersHudController<
  TNode extends HudNodeLike = Node,
  TElement extends HudElementLike<TNode> & TNode = HudElementLike<TNode> & TNode,
> {
  private container: TElement;
  private doc: HudDocumentLike<TElement, TNode>;
  private entries = new Map<string, OrderCardEntry<TElement, TNode>>();
  private renderedOrderKeys: string[] = [];

  constructor(
    container: TElement,
    doc: HudDocumentLike<TElement, TNode> = document as unknown as HudDocumentLike<TElement, TNode>,
  ) {
    this.container = container;
    this.doc = doc;
  }

  clear(): void {
    for (const entry of this.entries.values()) {
      entry.card.remove();
    }
    this.entries.clear();
    this.renderedOrderKeys = [];
  }

  update(orders: readonly Order[]): void {
    const validOrders: Array<{ order: Order; key: string }> = [];
    for (const order of orders) {
      if (!getRecipeById(order.recipeId)) continue;
      validOrders.push({ order, key: `${order.id}:${order.recipeId}` });
    }

    const sameComposition =
      validOrders.length === this.renderedOrderKeys.length &&
      validOrders.every((item, idx) => item.key === this.renderedOrderKeys[idx]);

    if (!sameComposition) {
      const nextIds = new Set(validOrders.map((v) => v.order.id));
      for (const [id, entry] of this.entries.entries()) {
        if (!nextIds.has(id)) {
          entry.card.remove();
          this.entries.delete(id);
        }
      }

      // Remove entries whose recipeId changed for the same ID
      for (const { order } of validOrders) {
        const existing = this.entries.get(order.id);
        if (existing && existing.recipeId !== order.recipeId) {
          existing.card.remove();
          this.entries.delete(order.id);
        }
      }

      // Check if remaining existing cards already preserve relative order; append newly added ones
      let needsReorder = false;
      const survivingKeys = this.renderedOrderKeys.filter((k) =>
        validOrders.some((v) => v.key === k),
      );
      const nextExistingKeys = validOrders
        .filter((v) => this.entries.has(v.order.id))
        .map((v) => v.key);
      if (
        survivingKeys.length !== nextExistingKeys.length ||
        survivingKeys.some((k, i) => k !== nextExistingKeys[i])
      ) {
        needsReorder = true;
      }

      for (const { order } of validOrders) {
        let entry = this.entries.get(order.id);
        if (!entry) {
          entry = this.createCardEntry(order);
          this.entries.set(order.id, entry);
          this.container.append(entry.card);
        } else if (needsReorder) {
          this.container.append(entry.card);
        }
      }

      this.renderedOrderKeys = validOrders.map((v) => v.key);
    }

    for (const { order } of validOrders) {
      const entry = this.entries.get(order.id);
      if (!entry) continue;
      this.patchCardTiming(entry, order);
    }
  }

  private createCardEntry(order: Order): OrderCardEntry<TElement, TNode> {
    const recipe = getRecipeById(order.recipeId)!;
    const card = this.doc.createElement('div');
    card.className = 'order-card';

    const header = this.doc.createElement('div');
    header.className = 'order-header';
    const title = this.doc.createElement('span');
    title.className = 'order-title';
    title.textContent = recipe.shortName;
    const secEl = this.doc.createElement('span');
    secEl.className = 'order-time-sec';
    header.append(title as unknown as TNode, secEl as unknown as TNode);

    const ingList = this.doc.createElement('div');
    ingList.className = 'order-ingredients';
    for (const req of recipe.requirements) {
      const badge = this.doc.createElement('span');
      badge.className = 'ing-badge';
      const dot = this.doc.createElement('span');
      dot.className = `ing-dot ${req.ingredient}`;
      badge.append(dot as unknown as TNode, this.doc.createTextNode(req.label));
      ingList.append(badge as unknown as TNode);
    }
    if (recipe.requiresOven) {
      const ovenBadge = this.doc.createElement('span');
      ovenBadge.className = 'ing-badge oven-badge';
      ovenBadge.append(this.doc.createTextNode('🔥焼'));
      ingList.append(ovenBadge as unknown as TNode);
    }

    const track = this.doc.createElement('div');
    track.className = 'order-bar-track';
    const fillEl = this.doc.createElement('div');
    fillEl.className = 'order-bar-fill';
    track.append(fillEl as unknown as TNode);

    card.append(header as unknown as TNode, ingList as unknown as TNode, track as unknown as TNode);

    return {
      id: order.id,
      recipeId: order.recipeId,
      card,
      secEl,
      fillEl,
      lastSecText: '',
      lastWidth: '',
      lastColor: '',
      lastUrgent: false,
    };
  }

  private patchCardTiming(entry: OrderCardEntry<TElement, TNode>, order: Order): void {
    const ratio = Math.max(0, Math.min(1, order.timeRemaining / Math.max(1, order.timeLimit)));
    const isUrgent = ratio <= 0.25;
    const secText = `${Math.ceil(order.timeRemaining)}s`;
    const widthText = `${Math.round(ratio * 100)}%`;
    const barColor = ratio > 0.5 ? '#22c55e' : ratio > 0.25 ? '#f59e0b' : '#ef4444';

    if (entry.lastUrgent !== isUrgent) {
      entry.card.className = isUrgent ? 'order-card urgent' : 'order-card';
      entry.lastUrgent = isUrgent;
    }
    if (entry.lastSecText !== secText) {
      entry.secEl.textContent = secText;
      entry.lastSecText = secText;
    }
    if (entry.lastWidth !== widthText) {
      entry.fillEl.style.width = widthText;
      entry.lastWidth = widthText;
    }
    if (entry.lastColor !== barColor) {
      entry.fillEl.style.background = barColor;
      entry.lastColor = barColor;
    }
  }
}
