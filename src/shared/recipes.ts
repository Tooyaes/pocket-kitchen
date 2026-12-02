import type {
  IngredientItem,
  IngredientState,
  IngredientType,
  Order,
  PlatedIngredient,
  RecipeDefinition,
} from './types.js';

export const INGREDIENT_META: Record<
  IngredientType,
  {
    nameJa: string;
    shortJa: string;
    canChop: boolean;
    canCook: boolean;
    readyState: IngredientState;
  }
> = {
  bun: {
    nameJa: 'バンズ',
    shortJa: 'バンズ',
    canChop: false,
    canCook: false,
    readyState: 'raw',
  },
  meat: {
    nameJa: '生肉',
    shortJa: 'パティ',
    canChop: false,
    canCook: true,
    readyState: 'cooked',
  },
  cheese: {
    nameJa: 'チーズ',
    shortJa: 'チーズ',
    canChop: true,
    canCook: false,
    readyState: 'chopped',
  },
  lettuce: {
    nameJa: 'レタス',
    shortJa: 'レタス',
    canChop: true,
    canCook: false,
    readyState: 'chopped',
  },
  tomato: {
    nameJa: 'トマト',
    shortJa: 'トマト',
    canChop: true,
    canCook: false,
    readyState: 'chopped',
  },
};

export const RECIPES: readonly RecipeDefinition[] = [
  {
    id: 'simple_burger',
    name: 'シンプルバーガー',
    shortName: 'シンプル',
    baseScore: 100,
    timeLimit: 60,
    requirements: [
      { ingredient: 'bun', state: 'raw', label: 'バンズ' },
      { ingredient: 'meat', state: 'cooked', label: '焼パティ' },
    ],
  },
  {
    id: 'cheese_burger',
    name: 'チーズバーガー',
    shortName: 'チーズ',
    baseScore: 130,
    timeLimit: 70,
    requirements: [
      { ingredient: 'bun', state: 'raw', label: 'バンズ' },
      { ingredient: 'meat', state: 'cooked', label: '焼パティ' },
      { ingredient: 'cheese', state: 'chopped', label: '切チーズ' },
    ],
  },
  {
    id: 'classic_burger',
    name: 'クラシックバーガー',
    shortName: 'クラシック',
    baseScore: 160,
    timeLimit: 85,
    requirements: [
      { ingredient: 'bun', state: 'raw', label: 'バンズ' },
      { ingredient: 'meat', state: 'cooked', label: '焼パティ' },
      { ingredient: 'lettuce', state: 'chopped', label: '切レタス' },
      { ingredient: 'tomato', state: 'chopped', label: '切トマト' },
    ],
  },
];

export const RECIPE_MAP: Record<string, RecipeDefinition> = Object.fromEntries(
  RECIPES.map((r) => [r.id, r]),
);

export function getRecipeById(recipeId: string): RecipeDefinition | undefined {
  return RECIPE_MAP[recipeId];
}

export function isIngredientReadyForPlate(item: Pick<IngredientItem, 'ingredient' | 'state'>): boolean {
  const meta = INGREDIENT_META[item.ingredient];
  return item.state === meta.readyState;
}

export function canChopIngredient(item: Pick<IngredientItem, 'ingredient' | 'state'>): boolean {
  const meta = INGREDIENT_META[item.ingredient];
  return meta.canChop && item.state === 'raw';
}

export function canCookIngredient(item: Pick<IngredientItem, 'ingredient' | 'state'>): boolean {
  const meta = INGREDIENT_META[item.ingredient];
  return meta.canCook && (item.state === 'raw' || item.state === 'cooked');
}

function ingredientSignature(list: ReadonlyArray<PlatedIngredient>): string {
  return [...list]
    .map((x) => `${x.ingredient}:${x.state}`)
    .sort()
    .join('|');
}

export function matchesRecipe(
  plated: ReadonlyArray<PlatedIngredient>,
  recipe: RecipeDefinition,
): boolean {
  if (plated.length !== recipe.requirements.length) {
    return false;
  }
  const plateSig = ingredientSignature(plated);
  const recipeSig = ingredientSignature(recipe.requirements);
  return plateSig === recipeSig;
}

export function identifyRecipe(
  plated: ReadonlyArray<PlatedIngredient>,
  allowedRecipeIds?: readonly string[],
): RecipeDefinition | null {
  const pool = allowedRecipeIds
    ? RECIPES.filter((r) => allowedRecipeIds.includes(r.id))
    : RECIPES;

  for (const recipe of pool) {
    if (matchesRecipe(plated, recipe)) {
      return recipe;
    }
  }
  return null;
}

/**
 * Finds the best matching active order for the plated ingredients.
 * If multiple orders match the same recipe, selects the one with the least remaining time.
 */
export function findMatchingOrder(
  plated: ReadonlyArray<PlatedIngredient>,
  orders: ReadonlyArray<Order>,
): { order: Order; recipe: RecipeDefinition } | null {
  let best: { order: Order; recipe: RecipeDefinition } | null = null;
  for (const order of orders) {
    const recipe = getRecipeById(order.recipeId);
    if (!recipe) continue;
    if (!matchesRecipe(plated, recipe)) continue;
    if (!best || order.timeRemaining < best.order.timeRemaining) {
      best = { order, recipe };
    }
  }
  return best;
}

/**
 * Checks whether adding `candidate` to existing `plated` ingredients could still form a valid recipe.
 */
export function canAddIngredientToPlate(
  plated: ReadonlyArray<PlatedIngredient>,
  candidate: PlatedIngredient,
  allowedRecipeIds?: readonly string[],
): boolean {
  if (!isIngredientReadyForPlate(candidate)) {
    return false;
  }
  // Prevent duplicate ingredient types on the same plate
  if (plated.some((existing) => existing.ingredient === candidate.ingredient)) {
    return false;
  }
  const next = [...plated, candidate];
  const pool = allowedRecipeIds
    ? RECIPES.filter((r) => allowedRecipeIds.includes(r.id))
    : RECIPES;

  // Allow any subset of at least one valid recipe so players cannot accidentally make unservable junk
  return pool.some((recipe) =>
    next.every((n) =>
      recipe.requirements.some((req) => req.ingredient === n.ingredient && req.state === n.state),
    ),
  );
}
