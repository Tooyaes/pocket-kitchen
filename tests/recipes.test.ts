import { describe, expect, it } from 'vitest';
import {
  canAddIngredientToPlate,
  findMatchingOrder,
  getRecipeById,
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
});
