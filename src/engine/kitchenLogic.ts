import {
  canAddIngredientToPlate,
  canChopIngredient,
  findMatchingOrder,
  INGREDIENT_META,
  isIngredientReadyForPlate,
} from '../shared/recipes.js';
import type {
  FeedbackKind,
  HeldItem,
  IngredientItem,
  IngredientType,
  Order,
  PlateItem,
  RecipeDefinition,
  StationState,
  TileType,
} from '../shared/types.js';

export const COOKING_CONFIG = {
  CHOP_DURATION_SEC: 1.8,
  COOK_DURATION_SEC: 5.0,
  BURN_DURATION_SEC: 8.0,
  BURN_WARNING_RATIO: 0.45,
  WASH_DURATION_SEC: 2.0,
  ACTION_TAP_BOOST_SEC: 0.36,
  DIRTY_PLATE_RETURN_DELAY_SEC: 3.5,
  ORDER_EXPIRE_PENALTY: 20,
} as const;

export function createIngredientItem(ingredient: IngredientType): IngredientItem {
  return {
    kind: 'ingredient',
    ingredient,
    state: 'raw',
    chopProgress: 0,
    cookProgress: 0,
    burnProgress: 0,
  };
}

export function createPlateItem(clean = true): PlateItem {
  return {
    kind: 'plate',
    clean,
    ingredients: [],
  };
}

export function crateIngredientType(tile: TileType): IngredientType | null {
  switch (tile) {
    case 'crate_bun':
      return 'bun';
    case 'crate_meat':
      return 'meat';
    case 'crate_cheese':
      return 'cheese';
    case 'crate_lettuce':
      return 'lettuce';
    case 'crate_tomato':
      return 'tomato';
    default:
      return null;
  }
}

export interface InteractContext {
  orders: ReadonlyArray<Order>;
  allowedRecipeIds: readonly string[];
}

export interface InteractResult {
  changed: boolean;
  heldItem: HeldItem | null;
  feedback?: {
    kind: FeedbackKind;
    message: string;
  };
  served?: {
    order: Order;
    recipe: RecipeDefinition;
  };
}

function tryAddIngredientToPlate(
  plate: PlateItem,
  item: IngredientItem,
  allowedRecipeIds: readonly string[],
): boolean {
  if (!plate.clean) return false;
  const candidate = { ingredient: item.ingredient, state: item.state };
  if (!canAddIngredientToPlate(plate.ingredients, candidate, allowedRecipeIds)) {
    return false;
  }
  plate.ingredients.push(candidate);
  return true;
}

function tryMergePlates(
  target: PlateItem,
  source: PlateItem,
  allowedRecipeIds: readonly string[],
): boolean {
  if (!target.clean || !source.clean) return false;
  if (source.ingredients.length === 0) return false;
  const simulated = [...target.ingredients];
  for (const ing of source.ingredients) {
    if (!canAddIngredientToPlate(simulated, ing, allowedRecipeIds)) {
      return false;
    }
    simulated.push(ing);
  }
  target.ingredients = simulated;
  source.ingredients = [];
  return true;
}

/**
 * Pure interaction handler for the "Pick / Place" button against a target station.
 * Mutates `station` in place and returns the updated `heldItem` + optional feedback / served order.
 */
export function applyInteract(
  heldItem: HeldItem | null,
  station: StationState,
  ctx: InteractContext,
): InteractResult {
  // 1. Ingredient crates
  const crateIng = crateIngredientType(station.type);
  if (crateIng) {
    if (!heldItem) {
      return { changed: true, heldItem: createIngredientItem(crateIng) };
    }
    // Convenience: holding a clean plate at the bun crate immediately plates a bun
    if (heldItem.kind === 'plate' && heldItem.clean) {
      const fresh = createIngredientItem(crateIng);
      if (tryAddIngredientToPlate(heldItem, fresh, ctx.allowedRecipeIds)) {
        return { changed: true, heldItem };
      }
      return { changed: false, heldItem };
    }
    // Convenience: put untouched raw ingredient back into its own crate
    if (
      heldItem.kind === 'ingredient' &&
      heldItem.ingredient === crateIng &&
      heldItem.state === 'raw' &&
      heldItem.chopProgress === 0 &&
      heldItem.cookProgress === 0
    ) {
      return { changed: true, heldItem: null };
    }
    return { changed: false, heldItem };
  }

  // 2. Plate stack (clean plates)
  if (station.type === 'plate_stack') {
    const count = station.plateCount ?? 0;
    if (!heldItem && count > 0) {
      station.plateCount = count - 1;
      return { changed: true, heldItem: createPlateItem(true) };
    }
    if (heldItem && heldItem.kind === 'plate' && heldItem.clean && heldItem.ingredients.length === 0) {
      station.plateCount = count + 1;
      return { changed: true, heldItem: null };
    }
    if (heldItem && heldItem.kind === 'ingredient' && count > 0) {
      const plate = createPlateItem(true);
      if (tryAddIngredientToPlate(plate, heldItem, ctx.allowedRecipeIds)) {
        station.plateCount = count - 1;
        return { changed: true, heldItem: plate };
      }
    }
    if (!heldItem && count === 0) {
      return {
        changed: false,
        heldItem,
        feedback: { kind: 'info', message: 'きれいな皿がありません！シンクで洗おう' },
      };
    }
    return { changed: false, heldItem };
  }

  // 3. Plate return (dirty plates returned after serving)
  if (station.type === 'plate_return') {
    const count = station.plateCount ?? 0;
    if (!heldItem && count > 0) {
      station.plateCount = count - 1;
      return { changed: true, heldItem: createPlateItem(false) };
    }
    return { changed: false, heldItem };
  }

  // 4. Sink (wash dirty plates -> clean plates)
  if (station.type === 'sink') {
    const dirtyCount = station.dirtyCount ?? 0;
    const cleanCount = station.cleanCount ?? 0;

    if (heldItem && heldItem.kind === 'plate' && !heldItem.clean) {
      station.dirtyCount = dirtyCount + 1;
      return { changed: true, heldItem: null };
    }
    if (!heldItem && cleanCount > 0) {
      station.cleanCount = cleanCount - 1;
      return { changed: true, heldItem: createPlateItem(true) };
    }
    if (heldItem && heldItem.kind === 'ingredient' && cleanCount > 0) {
      const plate = createPlateItem(true);
      if (tryAddIngredientToPlate(plate, heldItem, ctx.allowedRecipeIds)) {
        station.cleanCount = cleanCount - 1;
        return { changed: true, heldItem: plate };
      }
    }
    if (!heldItem && dirtyCount > 0 && cleanCount === 0) {
      return {
        changed: false,
        heldItem,
        feedback: { kind: 'info', message: '「切る/洗う」で皿を洗おう！' },
      };
    }
    return { changed: false, heldItem };
  }

  // 5. Trash bin
  if (station.type === 'trash') {
    if (!heldItem) {
      return { changed: false, heldItem };
    }
    if (heldItem.kind === 'ingredient') {
      const msg =
        heldItem.state === 'burnt' ? '焦げたパティを捨てた' : `${INGREDIENT_META[heldItem.ingredient].nameJa}を捨てた`;
      return {
        changed: true,
        heldItem: null,
        feedback: { kind: 'info', message: msg },
      };
    }
    if (heldItem.kind === 'plate') {
      if (heldItem.ingredients.length > 0) {
        heldItem.ingredients = [];
        return {
          changed: true,
          heldItem,
          feedback: { kind: 'info', message: 'お皿の中身を捨てた' },
        };
      }
      return {
        changed: false,
        heldItem,
        feedback: { kind: 'info', message: 'お皿は捨てられません' },
      };
    }
  }

  // 6. Serve window
  if (station.type === 'serve') {
    if (!heldItem) {
      return { changed: false, heldItem };
    }
    if (heldItem.kind !== 'plate') {
      return {
        changed: false,
        heldItem,
        feedback: { kind: 'serve_fail', message: 'お皿にのせてから提供しよう！' },
      };
    }
    if (!heldItem.clean) {
      return {
        changed: false,
        heldItem,
        feedback: { kind: 'serve_fail', message: '汚れた皿は提供できません！シンクで洗おう' },
      };
    }
    if (heldItem.ingredients.length === 0) {
      return {
        changed: false,
        heldItem,
        feedback: { kind: 'serve_fail', message: '料理をのせてから提供しよう！' },
      };
    }
    const matched = findMatchingOrder(heldItem.ingredients, ctx.orders);
    if (!matched) {
      return {
        changed: false,
        heldItem,
        feedback: { kind: 'serve_fail', message: '注文と一致しません！具材を確認しよう' },
      };
    }
    return {
      changed: true,
      heldItem: null,
      served: matched,
    };
  }

  // 7. Stove (built-in frying pan)
  if (station.type === 'stove') {
    if (!station.item) {
      if (!heldItem) return { changed: false, heldItem };
      if (heldItem.kind === 'ingredient' && heldItem.ingredient === 'meat') {
        station.item = heldItem;
        station.burnWarning =
          heldItem.state === 'cooked' && heldItem.burnProgress >= COOKING_CONFIG.BURN_WARNING_RATIO;
        return { changed: true, heldItem: null };
      }
      return {
        changed: false,
        heldItem,
        feedback: { kind: 'info', message: 'フライパンでは生肉だけ焼けます' },
      };
    }

    // Stove has an item in the pan
    if (!heldItem) {
      const taken = station.item;
      station.item = null;
      station.burnWarning = false;
      return { changed: true, heldItem: taken };
    }

    if (heldItem.kind === 'plate' && heldItem.clean && station.item.kind === 'ingredient') {
      if (station.item.state === 'burnt') {
        return {
          changed: false,
          heldItem,
          feedback: { kind: 'info', message: '焦げたパティは皿にのせられません！ゴミ箱へ' },
        };
      }
      if (tryAddIngredientToPlate(heldItem, station.item, ctx.allowedRecipeIds)) {
        station.item = null;
        station.burnWarning = false;
        return { changed: true, heldItem };
      }
      if (station.item.state === 'raw') {
        return {
          changed: false,
          heldItem,
          feedback: { kind: 'info', message: 'まだ生焼けです！' },
        };
      }
    }
    return { changed: false, heldItem };
  }

  // 8. Chopping board
  if (station.type === 'chopping_board') {
    if (!station.item) {
      if (!heldItem) return { changed: false, heldItem };
      if (heldItem.kind === 'ingredient') {
        if (heldItem.ingredient === 'meat') {
          return {
            changed: false,
            heldItem,
            feedback: { kind: 'info', message: '生肉はコンロのフライパンで焼こう！' },
          };
        }
        station.item = heldItem;
        return { changed: true, heldItem: null };
      }
      // Allow setting a plate down on chopping board if empty
      station.item = heldItem;
      return { changed: true, heldItem: null };
    }

    // Board already has something
    if (!heldItem) {
      const taken = station.item;
      station.item = null;
      return { changed: true, heldItem: taken };
    }

    if (heldItem.kind === 'plate' && heldItem.clean && station.item.kind === 'ingredient') {
      if (tryAddIngredientToPlate(heldItem, station.item, ctx.allowedRecipeIds)) {
        station.item = null;
        return { changed: true, heldItem };
      }
      if (!isIngredientReadyForPlate(station.item)) {
        return {
          changed: false,
          heldItem,
          feedback: { kind: 'info', message: '先に「切る/洗う」で切ろう！' },
        };
      }
    }

    if (heldItem.kind === 'ingredient' && station.item.kind === 'plate' && station.item.clean) {
      if (tryAddIngredientToPlate(station.item, heldItem, ctx.allowedRecipeIds)) {
        return { changed: true, heldItem: null };
      }
    }

    return { changed: false, heldItem };
  }

  // 9. Counter (general staging + plating)
  if (station.type === 'counter') {
    if (!station.item) {
      if (!heldItem) return { changed: false, heldItem };
      station.item = heldItem;
      return { changed: true, heldItem: null };
    }

    if (!heldItem) {
      const taken = station.item;
      station.item = null;
      return { changed: true, heldItem: taken };
    }

    // Plate on counter + held ingredient -> plate it
    if (station.item.kind === 'plate' && heldItem.kind === 'ingredient') {
      if (!station.item.clean) {
        return {
          changed: false,
          heldItem,
          feedback: { kind: 'info', message: '汚れた皿にはのせられません！シンクで洗おう' },
        };
      }
      if (heldItem.state === 'burnt') {
        return {
          changed: false,
          heldItem,
          feedback: { kind: 'info', message: '焦げた食材はゴミ箱へ捨てよう' },
        };
      }
      if (tryAddIngredientToPlate(station.item, heldItem, ctx.allowedRecipeIds)) {
        return { changed: true, heldItem: null };
      }
      if (!isIngredientReadyForPlate(heldItem)) {
        const hint =
          heldItem.ingredient === 'meat' ? '生肉は焼いてからのせよう！' : '切ってからのせよう！';
        return {
          changed: false,
          heldItem,
          feedback: { kind: 'info', message: hint },
        };
      }
      return { changed: false, heldItem };
    }

    // Ingredient on counter + held plate -> scoop onto held plate
    if (heldItem.kind === 'plate' && station.item.kind === 'ingredient') {
      if (!heldItem.clean) {
        return {
          changed: false,
          heldItem,
          feedback: { kind: 'info', message: '汚れた皿にはのせられません！シンクで洗おう' },
        };
      }
      if (station.item.state === 'burnt') {
        return {
          changed: false,
          heldItem,
          feedback: { kind: 'info', message: '焦げた食材はゴミ箱へ捨てよう' },
        };
      }
      if (tryAddIngredientToPlate(heldItem, station.item, ctx.allowedRecipeIds)) {
        station.item = null;
        return { changed: true, heldItem };
      }
      return { changed: false, heldItem };
    }

    // Two clean plates -> merge ingredients if valid
    if (heldItem.kind === 'plate' && station.item.kind === 'plate') {
      if (tryMergePlates(station.item, heldItem, ctx.allowedRecipeIds)) {
        return { changed: true, heldItem };
      }
      if (tryMergePlates(heldItem, station.item, ctx.allowedRecipeIds)) {
        return { changed: true, heldItem };
      }
    }

    return { changed: false, heldItem };
  }

  return { changed: false, heldItem };
}

export interface ChopTickResult {
  worked: boolean;
  completed: boolean;
}

export function advanceChopping(station: StationState, dtSec: number): ChopTickResult {
  if (station.type !== 'chopping_board' || !station.item || station.item.kind !== 'ingredient') {
    return { worked: false, completed: false };
  }
  if (!canChopIngredient(station.item)) {
    return { worked: false, completed: false };
  }
  station.item.chopProgress = Math.min(
    1,
    station.item.chopProgress + dtSec / COOKING_CONFIG.CHOP_DURATION_SEC,
  );
  if (station.item.chopProgress >= 1) {
    station.item.state = 'chopped';
    station.item.chopProgress = 1;
    return { worked: true, completed: true };
  }
  return { worked: true, completed: false };
}

export interface WashTickResult {
  worked: boolean;
  completed: boolean;
}

export function advanceWashing(station: StationState, dtSec: number): WashTickResult {
  if (station.type !== 'sink') {
    return { worked: false, completed: false };
  }
  const dirtyCount = station.dirtyCount ?? 0;
  if (dirtyCount <= 0) {
    station.washProgress = 0;
    return { worked: false, completed: false };
  }
  const next = (station.washProgress ?? 0) + dtSec / COOKING_CONFIG.WASH_DURATION_SEC;
  if (next >= 1) {
    station.dirtyCount = dirtyCount - 1;
    station.cleanCount = (station.cleanCount ?? 0) + 1;
    station.washProgress = 0;
    return { worked: true, completed: true };
  }
  station.washProgress = next;
  return { worked: true, completed: false };
}

export interface StoveTickResult {
  justCooked: boolean;
  justEnteredWarning: boolean;
  justBurnt: boolean;
}

export function advanceStoveCooking(station: StationState, dtSec: number): StoveTickResult {
  const result: StoveTickResult = {
    justCooked: false,
    justEnteredWarning: false,
    justBurnt: false,
  };
  if (station.type !== 'stove' || !station.item || station.item.kind !== 'ingredient') {
    station.burnWarning = false;
    return result;
  }
  if (station.item.ingredient !== 'meat') {
    station.burnWarning = false;
    return result;
  }

  const item = station.item;
  if (item.state === 'raw') {
    item.cookProgress = Math.min(1, item.cookProgress + dtSec / COOKING_CONFIG.COOK_DURATION_SEC);
    station.burnWarning = false;
    if (item.cookProgress >= 1) {
      item.state = 'cooked';
      item.cookProgress = 1;
      result.justCooked = true;
    }
    return result;
  }

  if (item.state === 'cooked') {
    const wasWarning = Boolean(station.burnWarning);
    item.burnProgress = Math.min(1, item.burnProgress + dtSec / COOKING_CONFIG.BURN_DURATION_SEC);
    if (item.burnProgress >= 1) {
      item.state = 'burnt';
      item.burnProgress = 1;
      station.burnWarning = false;
      result.justBurnt = true;
      return result;
    }
    const isWarning = item.burnProgress >= COOKING_CONFIG.BURN_WARNING_RATIO;
    station.burnWarning = isWarning;
    if (!wasWarning && isWarning) {
      result.justEnteredWarning = true;
    }
    return result;
  }

  // Already burnt
  station.burnWarning = false;
  return result;
}

export function calculateServeScore(
  recipe: RecipeDefinition,
  order: Order,
  nextStreak: number,
): number {
  const timeRatio = Math.max(0, Math.min(1, order.timeRemaining / Math.max(1, order.timeLimit)));
  const tipBonus = Math.round(timeRatio * 30);
  const streakBonus = Math.min(Math.max(0, nextStreak - 1), 3) * 10;
  return recipe.baseScore + tipBonus + streakBonus;
}

export function calculateStars(
  score: number,
  thresholds: readonly [number, number, number],
): 0 | 1 | 2 | 3 {
  if (score >= thresholds[2]) return 3;
  if (score >= thresholds[1]) return 2;
  if (score >= thresholds[0]) return 1;
  return 0;
}
