import { describe, expect, it } from 'vitest';
import {
  canAddIngredientToPlate,
  canAddToppingToPizza,
  extractRawPizzaFromPlate,
  findMatchingOrder,
  getRecipeById,
  identifyRawPizzaRecipe,
  identifyRecipe,
  matchesRecipe,
} from '../src/shared/recipes.js';
import type { Order } from '../src/shared/types.js';

describe('recipes module', () => {
  it('matches all three Stage 1 burger recipes regardless of plating order', () => {
    const simple = getRecipeById('simple_burger')!;
    const cheese = getRecipeById('cheese_burger')!;
    const classic = getRecipeById('classic_burger')!;

    expect(
      matchesRecipe(
        [
          { ingredient: 'meat', state: 'cooked' },
          { ingredient: 'bun', state: 'raw' },
        ],
        simple,
      ),
    ).toBe(true);

    expect(
      matchesRecipe(
        [
          { ingredient: 'cheese', state: 'chopped' },
          { ingredient: 'bun', state: 'raw' },
          { ingredient: 'meat', state: 'cooked' },
        ],
        cheese,
      ),
    ).toBe(true);

    expect(
      matchesRecipe(
        [
          { ingredient: 'tomato', state: 'chopped' },
          { ingredient: 'lettuce', state: 'chopped' },
          { ingredient: 'meat', state: 'cooked' },
          { ingredient: 'bun', state: 'raw' },
        ],
        classic,
      ),
    ).toBe(true);
  });

  it('rejects raw meat, unchopped toppings, burnt meat, and mismatched extras', () => {
    expect(
      identifyRecipe([
        { ingredient: 'bun', state: 'raw' },
        { ingredient: 'meat', state: 'raw' },
      ]),
    ).toBeNull();

    expect(
      identifyRecipe([
        { ingredient: 'bun', state: 'raw' },
        { ingredient: 'meat', state: 'burnt' },
      ]),
    ).toBeNull();

    expect(
      identifyRecipe([
        { ingredient: 'bun', state: 'raw' },
        { ingredient: 'meat', state: 'cooked' },
        { ingredient: 'cheese', state: 'raw' },
      ]),
    ).toBeNull();

    // Cheese + lettuce is not a valid Stage 1 recipe
    expect(
      identifyRecipe([
        { ingredient: 'bun', state: 'raw' },
        { ingredient: 'meat', state: 'cooked' },
        { ingredient: 'cheese', state: 'chopped' },
        { ingredient: 'lettuce', state: 'chopped' },
      ]),
    ).toBeNull();
  });

  it('prevents duplicate or incompatible ingredients from being plated', () => {
    const base = [
      { ingredient: 'bun' as const, state: 'raw' as const },
      { ingredient: 'meat' as const, state: 'cooked' as const },
    ];

    expect(canAddIngredientToPlate(base, { ingredient: 'bun', state: 'raw' })).toBe(false);
    expect(canAddIngredientToPlate(base, { ingredient: 'cheese', state: 'raw' })).toBe(false);
    expect(canAddIngredientToPlate(base, { ingredient: 'cheese', state: 'chopped' })).toBe(true);

    const withCheese = [...base, { ingredient: 'cheese' as const, state: 'chopped' as const }];
    // Cannot add lettuce onto a cheeseburger
    expect(canAddIngredientToPlate(withCheese, { ingredient: 'lettuce', state: 'chopped' })).toBe(
      false,
    );
  });

  it('selects the matching active order with the least remaining time', () => {
    const orders: Order[] = [
      { id: 'o1', recipeId: 'simple_burger', timeLimit: 60, timeRemaining: 45 },
      { id: 'o2', recipeId: 'cheese_burger', timeLimit: 70, timeRemaining: 20 },
      { id: 'o3', recipeId: 'simple_burger', timeLimit: 60, timeRemaining: 12 },
    ];

    const matched = findMatchingOrder(
      [
        { ingredient: 'bun', state: 'raw' },
        { ingredient: 'meat', state: 'cooked' },
      ],
      orders,
    );

    expect(matched?.order.id).toBe('o3');
    expect(matched?.recipe.id).toBe('simple_burger');
  });

  it('matches all three Stage 2 sushi recipes regardless of plating order', () => {
    const kappa = getRecipeById('kappa_maki')!;
    const tekka = getRecipeById('tekka_maki')!;
    const kaisen = getRecipeById('kaisen_roll')!;

    expect(
      matchesRecipe(
        [
          { ingredient: 'cucumber', state: 'chopped' },
          { ingredient: 'rice', state: 'cooked' },
          { ingredient: 'nori', state: 'raw' },
        ],
        kappa,
      ),
    ).toBe(true);

    expect(
      matchesRecipe(
        [
          { ingredient: 'tuna', state: 'chopped' },
          { ingredient: 'nori', state: 'raw' },
          { ingredient: 'rice', state: 'cooked' },
        ],
        tekka,
      ),
    ).toBe(true);

    expect(
      matchesRecipe(
        [
          { ingredient: 'rice', state: 'cooked' },
          { ingredient: 'tuna', state: 'chopped' },
          { ingredient: 'cucumber', state: 'chopped' },
          { ingredient: 'nori', state: 'raw' },
        ],
        kaisen,
      ),
    ).toBe(true);

    // Raw rice must be rejected
    expect(
      matchesRecipe(
        [
          { ingredient: 'nori', state: 'raw' },
          { ingredient: 'rice', state: 'raw' },
          { ingredient: 'cucumber', state: 'chopped' },
        ],
        kappa,
      ),
    ).toBe(false);
  });

  it('matches Stage 3 pizza recipes only when baked and validates raw pizza toppings', () => {
    const margherita = getRecipeById('margherita_pizza')!;
    const pepperoni = getRecipeById('pepperoni_pizza')!;
    const veggie = getRecipeById('veggie_pizza')!;

    const margheritaPlated = [
      { ingredient: 'dough' as const, state: 'raw' as const },
      { ingredient: 'tomato' as const, state: 'chopped' as const },
      { ingredient: 'cheese' as const, state: 'chopped' as const },
    ];

    // Unbaked pizza cannot match served recipe
    expect(matchesRecipe(margheritaPlated, margherita, false)).toBe(false);
    // Baked pizza matches
    expect(matchesRecipe(margheritaPlated, margherita, true)).toBe(true);
    expect(
      matchesRecipe(
        [...margheritaPlated, { ingredient: 'pepperoni', state: 'chopped' }],
        pepperoni,
        true,
      ),
    ).toBe(true);
    expect(
      matchesRecipe(
        [...margheritaPlated, { ingredient: 'mushroom', state: 'chopped' }],
        veggie,
        true,
      ),
    ).toBe(true);

    // Topping validation prevents combining pepperoni + mushroom together
    expect(
      canAddToppingToPizza(['tomato', 'cheese'], { ingredient: 'pepperoni', state: 'chopped' }),
    ).toBe(true);
    expect(
      canAddToppingToPizza(['tomato', 'cheese', 'pepperoni'], {
        ingredient: 'mushroom',
        state: 'chopped',
      }),
    ).toBe(false);

    expect(identifyRawPizzaRecipe(['tomato', 'cheese'])?.id).toBe('margherita_pizza');
    expect(identifyRawPizzaRecipe(['tomato'])).toBeNull();
    expect(extractRawPizzaFromPlate(margheritaPlated)).toEqual(['tomato', 'cheese']);
  });
});
