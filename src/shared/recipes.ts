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
    cookStation: 'stove' | 'rice_cooker' | null;
    readyState: IngredientState;
  }
> = {
  bun: {
    nameJa: 'バンズ',
    shortJa: 'バンズ',
    canChop: false,
    canCook: false,
    cookStation: null,
    readyState: 'raw',
  },
  meat: {
    nameJa: '生肉',
    shortJa: 'パティ',
    canChop: false,
    canCook: true,
    cookStation: 'stove',
    readyState: 'cooked',
  },
  cheese: {
    nameJa: 'チーズ',
    shortJa: 'チーズ',
    canChop: true,
    canCook: false,
    cookStation: null,
    readyState: 'chopped',
  },
  lettuce: {
    nameJa: 'レタス',
    shortJa: 'レタス',
    canChop: true,
    canCook: false,
    cookStation: null,
    readyState: 'chopped',
  },
  tomato: {
    nameJa: 'トマト',
    shortJa: 'トマト',
    canChop: true,
    canCook: false,
    cookStation: null,
    readyState: 'chopped',
  },
  rice: {
    nameJa: '生米',
    shortJa: 'ご飯',
    canChop: false,
    canCook: true,
    cookStation: 'rice_cooker',
    readyState: 'cooked',
  },
  nori: {
    nameJa: '海苔',
    shortJa: '海苔',
    canChop: false,
    canCook: false,
    cookStation: null,
    readyState: 'raw',
  },
  cucumber: {
    nameJa: 'キュウリ',
    shortJa: 'キュウリ',
    canChop: true,
    canCook: false,
    cookStation: null,
    readyState: 'chopped',
  },
  tuna: {
    nameJa: 'マグロ',
    shortJa: 'マグロ',
    canChop: true,
    canCook: false,
    cookStation: null,
    readyState: 'chopped',
  },
  dough: {
    nameJa: 'ピザ生地',
    shortJa: '生地',
    canChop: false,
    canCook: false,
    cookStation: null,
    readyState: 'raw',
  },
  pepperoni: {
    nameJa: 'ペパロニ',
    shortJa: 'ペパロニ',
    canChop: true,
    canCook: false,
    cookStation: null,
    readyState: 'chopped',
  },
  mushroom: {
    nameJa: 'マッシュルーム',
    shortJa: 'マッシュ',
    canChop: true,
    canCook: false,
    cookStation: null,
    readyState: 'chopped',
  },
};

export const RECIPES: readonly RecipeDefinition[] = [
  // Stage 1: Burger Kitchen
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

  // Stage 2: Sushi Kitchen
  {
    id: 'kappa_maki',
    name: 'かっぱ巻き',
    shortName: 'かっぱ巻',
    baseScore: 110,
    timeLimit: 65,
    requirements: [
      { ingredient: 'nori', state: 'raw', label: '海苔' },
      { ingredient: 'rice', state: 'cooked', label: 'ご飯' },
      { ingredient: 'cucumber', state: 'chopped', label: '切キュウリ' },
    ],
  },
  {
    id: 'tekka_maki',
    name: '鉄火巻き',
    shortName: '鉄火巻',
    baseScore: 125,
    timeLimit: 70,
    requirements: [
      { ingredient: 'nori', state: 'raw', label: '海苔' },
      { ingredient: 'rice', state: 'cooked', label: 'ご飯' },
      { ingredient: 'tuna', state: 'chopped', label: '切マグロ' },
    ],
  },
  {
    id: 'kaisen_roll',
    name: '海鮮ロール',
    shortName: '海鮮ロール',
    baseScore: 165,
    timeLimit: 85,
    requirements: [
      { ingredient: 'nori', state: 'raw', label: '海苔' },
      { ingredient: 'rice', state: 'cooked', label: 'ご飯' },
      { ingredient: 'cucumber', state: 'chopped', label: '切キュウリ' },
      { ingredient: 'tuna', state: 'chopped', label: '切マグロ' },
    ],
  },

  // Stage 3: Pizza Kitchen (Oven baked)
  {
    id: 'margherita_pizza',
    name: 'マルゲリータ',
    shortName: 'マルゲリータ',
    baseScore: 140,
    timeLimit: 75,
    requiresOven: true,
    requirements: [
      { ingredient: 'dough', state: 'raw', label: '生地' },
      { ingredient: 'tomato', state: 'chopped', label: '切トマト' },
      { ingredient: 'cheese', state: 'chopped', label: '切チーズ' },
    ],
  },
  {
    id: 'pepperoni_pizza',
    name: 'ペパロニピザ',
    shortName: 'ペパロニ',
    baseScore: 175,
    timeLimit: 85,
    requiresOven: true,
    requirements: [
      { ingredient: 'dough', state: 'raw', label: '生地' },
      { ingredient: 'tomato', state: 'chopped', label: '切トマト' },
      { ingredient: 'cheese', state: 'chopped', label: '切チーズ' },
      { ingredient: 'pepperoni', state: 'chopped', label: '切ペパロニ' },
    ],
  },
  {
    id: 'veggie_pizza',
    name: 'ベジデラックスピザ',
    shortName: 'ベジDX',
    baseScore: 175,
    timeLimit: 85,
    requiresOven: true,
    requirements: [
      { ingredient: 'dough', state: 'raw', label: '生地' },
      { ingredient: 'tomato', state: 'chopped', label: '切トマト' },
      { ingredient: 'cheese', state: 'chopped', label: '切チーズ' },
      { ingredient: 'mushroom', state: 'chopped', label: '切マッシュ' },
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
  baked = false,
): boolean {
  if (Boolean(recipe.requiresOven) !== Boolean(baked)) {
    return false;
  }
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
  baked = false,
): RecipeDefinition | null {
  const pool = allowedRecipeIds
    ? RECIPES.filter((r) => allowedRecipeIds.includes(r.id))
    : RECIPES;

  for (const recipe of pool) {
    if (matchesRecipe(plated, recipe, baked)) {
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
  baked = false,
): { order: Order; recipe: RecipeDefinition } | null {
  let best: { order: Order; recipe: RecipeDefinition } | null = null;
  for (const order of orders) {
    const recipe = getRecipeById(order.recipeId);
    if (!recipe) continue;
    if (!matchesRecipe(plated, recipe, baked)) continue;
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

/**
 * Converts a pizza's topping list into its corresponding PlatedIngredient list (including dough).
 */
export function pizzaToppingsToPlated(toppings: ReadonlyArray<IngredientType>): PlatedIngredient[] {
  return [
    { ingredient: 'dough', state: 'raw' },
    ...toppings.map((t) => ({ ingredient: t, state: INGREDIENT_META[t].readyState })),
  ];
}

/**
 * Checks whether a candidate ingredient can be added onto raw pizza dough / raw PizzaItem.
 */
export function canAddToppingToPizza(
  currentToppings: ReadonlyArray<IngredientType>,
  candidate: Pick<IngredientItem, 'ingredient' | 'state'>,
  allowedRecipeIds?: readonly string[],
): boolean {
  if (candidate.ingredient === 'dough') return false;
  if (!isIngredientReadyForPlate(candidate)) return false;
  if (currentToppings.includes(candidate.ingredient)) return false;

  const nextPlated = pizzaToppingsToPlated([...currentToppings, candidate.ingredient]);
  const pool = (
    allowedRecipeIds ? RECIPES.filter((r) => allowedRecipeIds.includes(r.id)) : RECIPES
  ).filter((r) => r.requiresOven);

  return pool.some((recipe) =>
    nextPlated.every((n) =>
      recipe.requirements.some((req) => req.ingredient === n.ingredient && req.state === n.state),
    ),
  );
}

/**
 * Returns the matching oven recipe if the given toppings form a complete raw pizza ready for the oven.
 */
export function identifyRawPizzaRecipe(
  toppings: ReadonlyArray<IngredientType>,
  allowedRecipeIds?: readonly string[],
): RecipeDefinition | null {
  const plated = pizzaToppingsToPlated(toppings);
  return identifyRecipe(plated, allowedRecipeIds, true);
}

/**
 * Checks whether an unbaked plate holds a complete raw pizza (dough + valid toppings) that can go into the oven.
 * Returns the extracted toppings list if valid, otherwise null.
 */
export function extractRawPizzaFromPlate(
  plated: ReadonlyArray<PlatedIngredient>,
  allowedRecipeIds?: readonly string[],
): IngredientType[] | null {
  const hasDough = plated.some((p) => p.ingredient === 'dough' && p.state === 'raw');
  if (!hasDough) return null;
  const recipe = identifyRecipe(plated, allowedRecipeIds, true);
  if (!recipe || !recipe.requiresOven) return null;
  return plated.filter((p) => p.ingredient !== 'dough').map((p) => p.ingredient);
}
