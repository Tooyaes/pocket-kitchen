import { describe, expect, it } from 'vitest';
import {
  advanceChopping,
  advanceOvenCooking,
  advanceRiceCooker,
  advanceStoveCooking,
  advanceWashing,
  applyInteract,
  COOKING_CONFIG,
  createIngredientItem,
  createPizzaItem,
  createPlateItem,
} from '../src/engine/kitchenLogic.js';
import type { Order, StationState } from '../src/shared/types.js';

const ALL_RECIPES = ['simple_burger', 'cheese_burger', 'classic_burger'] as const;

function makeStation(type: StationState['type'], overrides: Partial<StationState> = {}): StationState {
  return {
    x: 0,
    y: 0,
    type,
    item: null,
    ...overrides,
  };
}

describe('kitchenLogic pure cooking state machine', () => {
  it('chops cheese, lettuce, and tomato on chopping_board and rejects raw meat', () => {
    const board = makeStation('chopping_board');
    const rawMeat = createIngredientItem('meat');
    const rejected = applyInteract(rawMeat, board, { orders: [], allowedRecipeIds: ALL_RECIPES });
    expect(rejected.changed).toBe(false);
    expect(board.item).toBeNull();

    const rawCheese = createIngredientItem('cheese');
    const placed = applyInteract(rawCheese, board, { orders: [], allowedRecipeIds: ALL_RECIPES });
    expect(placed.changed).toBe(true);
    expect(placed.heldItem).toBeNull();

    const half = advanceChopping(board, COOKING_CONFIG.CHOP_DURATION_SEC * 0.5);
    expect(half.worked).toBe(true);
    expect(half.completed).toBe(false);
    expect(board.item?.kind === 'ingredient' && board.item.state).toBe('raw');

    const done = advanceChopping(board, COOKING_CONFIG.CHOP_DURATION_SEC * 0.6);
    expect(done.worked).toBe(true);
    expect(done.completed).toBe(true);
    expect(board.item?.kind === 'ingredient' && board.item.state).toBe('chopped');

    // Scooping chopped cheese directly onto a clean plate
    const plate = createPlateItem(true);
    const scooped = applyInteract(plate, board, { orders: [], allowedRecipeIds: ALL_RECIPES });
    expect(scooped.changed).toBe(true);
    expect(board.item).toBeNull();
    expect(scooped.heldItem?.kind === 'plate' && scooped.heldItem.ingredients).toEqual([
      { ingredient: 'cheese', state: 'chopped' },
    ]);
  });

  it('cooks raw meat on stove -> cooked -> burnWarning -> burnt, and blocks burnt plating', () => {
    const stove = makeStation('stove', { burnWarning: false });
    const rawMeat = createIngredientItem('meat');
    const placed = applyInteract(rawMeat, stove, { orders: [], allowedRecipeIds: ALL_RECIPES });
    expect(placed.changed).toBe(true);

    // Mid-cooking
    const mid = advanceStoveCooking(stove, COOKING_CONFIG.COOK_DURATION_SEC * 0.5);
    expect(mid.justCooked).toBe(false);
    expect(stove.item?.kind === 'ingredient' && stove.item.state).toBe('raw');

    // Finish cooking
    const cooked = advanceStoveCooking(stove, COOKING_CONFIG.COOK_DURATION_SEC * 0.6);
    expect(cooked.justCooked).toBe(true);
    expect(stove.item?.kind === 'ingredient' && stove.item.state).toBe('cooked');
    expect(stove.burnWarning).toBe(false);

    // Enter burn warning zone
    const warn = advanceStoveCooking(
      stove,
      COOKING_CONFIG.BURN_DURATION_SEC * (COOKING_CONFIG.BURN_WARNING_RATIO + 0.05),
    );
    expect(warn.justEnteredWarning).toBe(true);
    expect(stove.burnWarning).toBe(true);

    // Burn completely
    const burnt = advanceStoveCooking(stove, COOKING_CONFIG.BURN_DURATION_SEC);
    expect(burnt.justBurnt).toBe(true);
    expect(stove.item?.kind === 'ingredient' && stove.item.state).toBe('burnt');
    expect(stove.burnWarning).toBe(false);

    // Cannot transfer burnt patty onto a clean plate
    const plate = createPlateItem(true);
    const blocked = applyInteract(plate, stove, { orders: [], allowedRecipeIds: ALL_RECIPES });
    expect(blocked.changed).toBe(false);
    expect(blocked.feedback?.message).toContain('焦げた');

    // Pick up burnt patty with empty hands and throw it into trash
    const grabbed = applyInteract(null, stove, { orders: [], allowedRecipeIds: ALL_RECIPES });
    expect(grabbed.changed).toBe(true);
    expect(grabbed.heldItem?.kind === 'ingredient' && grabbed.heldItem.state).toBe('burnt');

    const trash = makeStation('trash');
    const trashed = applyInteract(grabbed.heldItem, trash, {
      orders: [],
      allowedRecipeIds: ALL_RECIPES,
    });
    expect(trashed.changed).toBe(true);
    expect(trashed.heldItem).toBeNull();
  });

  it('empties plate contents in trash without destroying the clean plate itself', () => {
    const trash = makeStation('trash');
    const plate = createPlateItem(true);
    plate.ingredients.push({ ingredient: 'bun', state: 'raw' });

    const emptied = applyInteract(plate, trash, { orders: [], allowedRecipeIds: ALL_RECIPES });
    expect(emptied.changed).toBe(true);
    expect(emptied.heldItem?.kind).toBe('plate');
    expect(emptied.heldItem?.kind === 'plate' && emptied.heldItem.ingredients).toHaveLength(0);

    // Empty plate is protected from disposal
    const protectedRes = applyInteract(emptied.heldItem, trash, {
      orders: [],
      allowedRecipeIds: ALL_RECIPES,
    });
    expect(protectedRes.changed).toBe(false);
    expect(protectedRes.heldItem?.kind).toBe('plate');
  });

  it('validates serve window for matching orders, wrong dishes, and dirty plates', () => {
    const serve = makeStation('serve');
    const orders: Order[] = [
      { id: 'o1', recipeId: 'cheese_burger', timeLimit: 70, timeRemaining: 50 },
    ];

    // Dirty plate rejected
    const dirtyRes = applyInteract(createPlateItem(false), serve, {
      orders,
      allowedRecipeIds: ALL_RECIPES,
    });
    expect(dirtyRes.changed).toBe(false);
    expect(dirtyRes.feedback?.kind).toBe('serve_fail');

    // Wrong dish (simple burger when cheese burger ordered) rejected
    const simplePlate = createPlateItem(true);
    simplePlate.ingredients.push(
      { ingredient: 'bun', state: 'raw' },
      { ingredient: 'meat', state: 'cooked' },
    );
    const wrongRes = applyInteract(simplePlate, serve, {
      orders,
      allowedRecipeIds: ALL_RECIPES,
    });
    expect(wrongRes.changed).toBe(false);
    expect(wrongRes.served).toBeUndefined();
    expect(wrongRes.feedback?.kind).toBe('serve_fail');

    // Correct cheese burger accepted
    simplePlate.ingredients.push({ ingredient: 'cheese', state: 'chopped' });
    const okRes = applyInteract(simplePlate, serve, {
      orders,
      allowedRecipeIds: ALL_RECIPES,
    });
    expect(okRes.changed).toBe(true);
    expect(okRes.heldItem).toBeNull();
    expect(okRes.served?.order.id).toBe('o1');
    expect(okRes.served?.recipe.id).toBe('cheese_burger');
  });

  it('completes full dish return -> sink deposit -> wash -> clean plate pickup cycle', () => {
    const plateReturn = makeStation('plate_return', { plateCount: 1 });
    const sink = makeStation('sink', { dirtyCount: 0, cleanCount: 0, washProgress: 0 });

    // Grab dirty plate from return
    const taken = applyInteract(null, plateReturn, { orders: [], allowedRecipeIds: ALL_RECIPES });
    expect(taken.changed).toBe(true);
    expect(taken.heldItem?.kind === 'plate' && taken.heldItem.clean).toBe(false);
    expect(plateReturn.plateCount).toBe(0);

    // Deposit dirty plate into sink
    const deposited = applyInteract(taken.heldItem, sink, {
      orders: [],
      allowedRecipeIds: ALL_RECIPES,
    });
    expect(deposited.changed).toBe(true);
    expect(deposited.heldItem).toBeNull();
    expect(sink.dirtyCount).toBe(1);

    // Wash halfway then finish
    const half = advanceWashing(sink, COOKING_CONFIG.WASH_DURATION_SEC * 0.5);
    expect(half.worked).toBe(true);
    expect(half.completed).toBe(false);

    const finished = advanceWashing(sink, COOKING_CONFIG.WASH_DURATION_SEC * 0.6);
    expect(finished.worked).toBe(true);
    expect(finished.completed).toBe(true);
    expect(sink.dirtyCount).toBe(0);
    expect(sink.cleanCount).toBe(1);

    // Pick up clean plate from sink
    const cleanTaken = applyInteract(null, sink, { orders: [], allowedRecipeIds: ALL_RECIPES });
    expect(cleanTaken.changed).toBe(true);
    expect(cleanTaken.heldItem?.kind === 'plate' && cleanTaken.heldItem.clean).toBe(true);
    expect(sink.cleanCount).toBe(0);
  });

  it('cooks raw rice in rice_cooker -> cooked -> burnWarning -> burnt, blocks burnt plating, and allows trash disposal', () => {
    const SUSHI_RECIPES = ['kappa_maki', 'tekka_maki', 'kaisen_roll'] as const;
    const cooker = makeStation('rice_cooker', { burnWarning: false });

    // Non-rice ingredient rejected
    const rejectCucumber = applyInteract(createIngredientItem('cucumber'), cooker, {
      orders: [],
      allowedRecipeIds: SUSHI_RECIPES,
    });
    expect(rejectCucumber.changed).toBe(false);
    expect(cooker.item).toBeNull();

    // Put raw rice into rice_cooker
    const placed = applyInteract(createIngredientItem('rice'), cooker, {
      orders: [],
      allowedRecipeIds: SUSHI_RECIPES,
    });
    expect(placed.changed).toBe(true);
    expect(placed.heldItem).toBeNull();

    // Mid-cooking
    const mid = advanceRiceCooker(cooker, COOKING_CONFIG.RICE_COOK_DURATION_SEC * 0.5);
    expect(mid.justCooked).toBe(false);
    expect(cooker.item?.kind === 'ingredient' && cooker.item.state).toBe('raw');

    // Finish cooking
    const cooked = advanceRiceCooker(cooker, COOKING_CONFIG.RICE_COOK_DURATION_SEC * 0.6);
    expect(cooked.justCooked).toBe(true);
    expect(cooker.item?.kind === 'ingredient' && cooker.item.state).toBe('cooked');
    expect(cooker.burnWarning).toBe(false);

    // Enter burn warning
    const warn = advanceRiceCooker(
      cooker,
      COOKING_CONFIG.BURN_DURATION_SEC * (COOKING_CONFIG.BURN_WARNING_RATIO + 0.05),
    );
    expect(warn.justEnteredWarning).toBe(true);
    expect(cooker.burnWarning).toBe(true);

    // Burn completely
    const burnt = advanceRiceCooker(cooker, COOKING_CONFIG.BURN_DURATION_SEC);
    expect(burnt.justBurnt).toBe(true);
    expect(cooker.item?.kind === 'ingredient' && cooker.item.state).toBe('burnt');
    expect(cooker.burnWarning).toBe(false);

    // Cannot scoop burnt rice onto a clean plate
    const blocked = applyInteract(createPlateItem(true), cooker, {
      orders: [],
      allowedRecipeIds: SUSHI_RECIPES,
    });
    expect(blocked.changed).toBe(false);
    expect(blocked.feedback?.message).toContain('焦げたご飯');

    // Pick up burnt rice and throw into trash
    const grabbed = applyInteract(null, cooker, { orders: [], allowedRecipeIds: SUSHI_RECIPES });
    expect(grabbed.changed).toBe(true);
    const trash = makeStation('trash');
    const trashed = applyInteract(grabbed.heldItem, trash, {
      orders: [],
      allowedRecipeIds: SUSHI_RECIPES,
    });
    expect(trashed.changed).toBe(true);
    expect(trashed.heldItem).toBeNull();
    expect(trashed.feedback?.message).toContain('焦げたご飯');
  });

  it('assembles raw pizza on counter or plate, bakes in oven -> burnWarning -> burnt, and enforces baked serving', () => {
    const PIZZA_RECIPES = ['margherita_pizza', 'pepperoni_pizza', 'veggie_pizza'] as const;
    const counter = makeStation('counter');
    const oven = makeStation('oven', { burnWarning: false });
    const serve = makeStation('serve');
    const orders: Order[] = [
      { id: 'op1', recipeId: 'margherita_pizza', timeLimit: 75, timeRemaining: 60 },
    ];

    // 1. Assemble raw margherita on counter without a plate: dough + chopped tomato + chopped cheese
    applyInteract(createIngredientItem('dough'), counter, {
      orders,
      allowedRecipeIds: PIZZA_RECIPES,
    });
    const choppedTomato = { ...createIngredientItem('tomato'), state: 'chopped' as const };
    const choppedCheese = { ...createIngredientItem('cheese'), state: 'chopped' as const };

    expect(
      applyInteract(choppedTomato, counter, { orders, allowedRecipeIds: PIZZA_RECIPES }).changed,
    ).toBe(true);
    expect(counter.item?.kind).toBe('pizza');

    // Incomplete raw pizza (only tomato, no cheese) cannot enter oven yet
    const incompletePizza = applyInteract(null, counter, {
      orders,
      allowedRecipeIds: PIZZA_RECIPES,
    }).heldItem;
    const rejectedIncomplete = applyInteract(incompletePizza, oven, {
      orders,
      allowedRecipeIds: PIZZA_RECIPES,
    });
    expect(rejectedIncomplete.changed).toBe(false);
    expect(oven.item).toBeNull();

    // Put back on counter and add chopped cheese
    applyInteract(incompletePizza, counter, { orders, allowedRecipeIds: PIZZA_RECIPES });
    expect(
      applyInteract(choppedCheese, counter, { orders, allowedRecipeIds: PIZZA_RECIPES }).changed,
    ).toBe(true);
    const rawPizza = applyInteract(null, counter, {
      orders,
      allowedRecipeIds: PIZZA_RECIPES,
    }).heldItem;

    // 2. Bake raw pizza in oven
    const intoOven = applyInteract(rawPizza, oven, { orders, allowedRecipeIds: PIZZA_RECIPES });
    expect(intoOven.changed).toBe(true);
    expect(intoOven.heldItem).toBeNull();

    const midBake = advanceOvenCooking(oven, COOKING_CONFIG.OVEN_COOK_DURATION_SEC * 0.5);
    expect(midBake.justCooked).toBe(false);

    const baked = advanceOvenCooking(oven, COOKING_CONFIG.OVEN_COOK_DURATION_SEC * 0.6);
    expect(baked.justCooked).toBe(true);
    expect(oven.item?.kind === 'pizza' && oven.item.state).toBe('cooked');

    // Scoop baked pizza directly onto clean plate and serve
    const platedRes = applyInteract(createPlateItem(true), oven, {
      orders,
      allowedRecipeIds: PIZZA_RECIPES,
    });
    expect(platedRes.changed).toBe(true);
    expect(oven.item).toBeNull();
    expect(platedRes.heldItem?.kind === 'plate' && platedRes.heldItem.baked).toBe(true);

    const served = applyInteract(platedRes.heldItem, serve, {
      orders,
      allowedRecipeIds: PIZZA_RECIPES,
    });
    expect(served.changed).toBe(true);
    expect(served.served?.recipe.id).toBe('margherita_pizza');

    // 3. Also supports assembling on a clean plate -> oven accepts raw pizza & keeps empty plate in hand
    const rawPlate = createPlateItem(true);
    rawPlate.ingredients.push(
      { ingredient: 'dough', state: 'raw' },
      { ingredient: 'tomato', state: 'chopped' },
      { ingredient: 'cheese', state: 'chopped' },
    );
    // Unbaked plate cannot be served directly
    const unbakedServe = applyInteract(rawPlate, serve, {
      orders,
      allowedRecipeIds: PIZZA_RECIPES,
    });
    expect(unbakedServe.changed).toBe(false);
    expect(unbakedServe.feedback?.message).toContain('オーブンで焼いて');

    const plateIntoOven = applyInteract(rawPlate, oven, {
      orders,
      allowedRecipeIds: PIZZA_RECIPES,
    });
    expect(plateIntoOven.changed).toBe(true);
    expect(plateIntoOven.heldItem?.kind).toBe('plate');
    expect(
      plateIntoOven.heldItem?.kind === 'plate' && plateIntoOven.heldItem.ingredients.length,
    ).toBe(0);
    expect(oven.item?.kind).toBe('pizza');

    // 4. Oven burn warning & burnt pizza flow
    advanceOvenCooking(oven, COOKING_CONFIG.OVEN_COOK_DURATION_SEC + 0.1);
    const warn = advanceOvenCooking(
      oven,
      COOKING_CONFIG.BURN_DURATION_SEC * (COOKING_CONFIG.BURN_WARNING_RATIO + 0.05),
    );
    expect(warn.justEnteredWarning).toBe(true);
    expect(oven.burnWarning).toBe(true);

    const burnt = advanceOvenCooking(oven, COOKING_CONFIG.BURN_DURATION_SEC);
    expect(burnt.justBurnt).toBe(true);
    expect(oven.item?.kind === 'pizza' && oven.item.state).toBe('burnt');

    // Burnt pizza cannot be plated, must be trashed
    const blockedBurnt = applyInteract(createPlateItem(true), oven, {
      orders,
      allowedRecipeIds: PIZZA_RECIPES,
    });
    expect(blockedBurnt.changed).toBe(false);
    const takenBurnt = applyInteract(null, oven, { orders, allowedRecipeIds: PIZZA_RECIPES });
    const trashed = applyInteract(takenBurnt.heldItem, makeStation('trash'), {
      orders,
      allowedRecipeIds: PIZZA_RECIPES,
    });
    expect(trashed.changed).toBe(true);
    expect(trashed.heldItem).toBeNull();
    expect(trashed.feedback?.message).toContain('焦げたピザ');

    // Sanity check createPizzaItem helper
    expect(createPizzaItem(['tomato', 'cheese']).state).toBe('raw');
  });
});
