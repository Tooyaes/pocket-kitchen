import { describe, expect, it } from 'vitest';
import { GameEngine, PLAYER_RADIUS } from '../src/engine/gameEngine.js';
import { COOKING_CONFIG } from '../src/engine/kitchenLogic.js';

function movePlayerTo(
  engine: GameEngine,
  playerId: string,
  targetX: number,
  targetY: number,
  faceX: number,
  faceY: number,
) {
  const player = engine.getPlayer(playerId)!;
  player.x = targetX;
  player.y = targetY;
  player.facingX = faceX;
  player.facingY = faceY;
  player.targetTile = engine.computeTargetTile(player);
}

describe('GameEngine authoritative simulation', () => {
  it('moves players smoothly and prevents walking through solid counters/walls', () => {
    const engine = new GameEngine([{ id: 'p1', slot: 1 }], {
      roomCode: '1234',
      soloMode: true,
      rng: () => 0,
    });

    // Push player straight up into top wall/crates for 3 seconds
    engine.setPlayerInput('p1', { moveX: 0, moveY: -1, actionHeld: false });
    for (let i = 0; i < 60; i++) {
      engine.step(0.05);
    }

    const p1 = engine.getPlayer('p1')!;
    // Row 0 is solid (y in [0, 1]), so player center must stay >= 1 + PLAYER_RADIUS
    expect(p1.y).toBeGreaterThanOrEqual(1 + PLAYER_RADIUS - 0.01);
  });

  it('runs a complete burger cooking, serving, dirty plate return, and sink washing loop', () => {
    const engine = new GameEngine([{ id: 'p1', slot: 1 }], {
      roomCode: '4321',
      soloMode: true,
      rng: () => 0, // ensures simple_burger is in initial orders
    });

    // 1. Grab raw meat from crate_meat at (2, 0)
    movePlayerTo(engine, 'p1', 2.5, 1.4, 0, -1);
    expect(engine.handleInteract('p1')).toBe(true);
    expect(engine.getPlayer('p1')?.heldItem?.kind).toBe('ingredient');

    // 2. Place raw meat on stove at (7, 0)
    movePlayerTo(engine, 'p1', 7.5, 1.4, 0, -1);
    expect(engine.handleInteract('p1')).toBe(true);
    expect(engine.getPlayer('p1')?.heldItem).toBeNull();

    // 3. Step simulation until meat finishes cooking
    const cookSteps = Math.ceil((COOKING_CONFIG.COOK_DURATION_SEC + 0.2) / 0.05);
    for (let i = 0; i < cookSteps; i++) {
      engine.step(0.05);
    }
    const stove = engine.getStationAt(7, 0)!;
    expect(stove.item?.kind === 'ingredient' && stove.item.state).toBe('cooked');

    // 4. Grab a clean plate from plate_stack at (0, 3)
    movePlayerTo(engine, 'p1', 1.4, 3.5, -1, 0);
    expect(engine.handleInteract('p1')).toBe(true);
    expect(engine.getStationAt(0, 3)?.plateCount).toBe(3);

    // 5. Scoop cooked patty straight from stove onto held plate
    movePlayerTo(engine, 'p1', 7.5, 1.4, 0, -1);
    expect(engine.handleInteract('p1')).toBe(true);
    expect(stove.item).toBeNull();

    // 6. Add bun directly from crate_bun at (1, 0) onto held plate
    movePlayerTo(engine, 'p1', 1.5, 1.4, 0, -1);
    expect(engine.handleInteract('p1')).toBe(true);
    const held = engine.getPlayer('p1')?.heldItem;
    expect(held?.kind === 'plate' && held.ingredients).toHaveLength(2);

    // 7. Serve simple burger at serve window (11, 2)
    movePlayerTo(engine, 'p1', 10.6, 2.5, 1, 0);
    expect(engine.handleInteract('p1')).toBe(true);

    let snap = engine.getSnapshot();
    expect(snap.servedCount).toBe(1);
    expect(snap.score).toBeGreaterThanOrEqual(100);
    expect(snap.streak).toBe(1);
    expect(engine.getPlayer('p1')?.heldItem).toBeNull();

    // 8. Wait for dirty plate to arrive at plate_return (11, 4)
    const returnSteps = Math.ceil((COOKING_CONFIG.DIRTY_PLATE_RETURN_DELAY_SEC + 0.2) / 0.05);
    for (let i = 0; i < returnSteps; i++) {
      engine.step(0.05);
    }
    expect(engine.getStationAt(11, 4)?.plateCount).toBe(1);

    // 9. Pick up dirty plate and deposit into sink (11, 5)
    movePlayerTo(engine, 'p1', 10.6, 4.5, 1, 0);
    expect(engine.handleInteract('p1')).toBe(true);

    movePlayerTo(engine, 'p1', 10.6, 5.5, 1, 0);
    expect(engine.handleInteract('p1')).toBe(true);
    expect(engine.getStationAt(11, 5)?.dirtyCount).toBe(1);

    // 10. Hold action button to wash plate in sink
    engine.setPlayerInput('p1', { moveX: 0, moveY: 0, actionHeld: true });
    const washSteps = Math.ceil((COOKING_CONFIG.WASH_DURATION_SEC + 0.2) / 0.05);
    for (let i = 0; i < washSteps; i++) {
      engine.step(0.05);
    }
    engine.setPlayerInput('p1', { moveX: 0, moveY: 0, actionHeld: false });

    const sink = engine.getStationAt(11, 5)!;
    expect(sink.dirtyCount).toBe(0);
    expect(sink.cleanCount).toBe(1);

    // Pick up clean plate from sink
    expect(engine.handleInteract('p1')).toBe(true);
    snap = engine.getSnapshot();
    expect(snap.players[0].heldItem?.kind === 'plate' && snap.players[0].heldItem.clean).toBe(true);
  });

  it('penalizes expired orders and finishes match cleanly when time runs out', () => {
    const engine = new GameEngine([{ id: 'p1', slot: 1 }], {
      roomCode: '9999',
      soloMode: true,
      matchDurationSec: 70,
      rng: () => 0,
    });

    // Advance 61 seconds so initial 60s simple_burger orders expire
    for (let i = 0; i < 61 * 20; i++) {
      engine.step(0.05);
    }

    let snap = engine.getSnapshot();
    expect(snap.missedCount).toBeGreaterThanOrEqual(2);
    expect(snap.streak).toBe(0);
    expect(snap.phase).toBe('playing');

    // Advance remaining 10 seconds to end match
    for (let i = 0; i < 10 * 20; i++) {
      engine.step(0.05);
    }

    snap = engine.getSnapshot();
    expect(snap.phase).toBe('finished');
    expect(snap.timeRemaining).toBe(0);
    expect(snap.result).not.toBeNull();
    expect(snap.result?.missedCount).toBe(snap.missedCount);
  });

  it('supports chopping via actionTap and serves a classic burger (bun + cooked meat + chopped lettuce + chopped tomato)', () => {
    const engine = new GameEngine([{ id: 'p1', slot: 1 }], {
      roomCode: '5678',
      soloMode: true,
      rng: () => 0.9, // picks classic_burger as second initial order
    });

    const hasClassic = engine.getOrders().some((o) => o.recipeId === 'classic_burger');
    expect(hasClassic).toBe(true);

    // Put raw meat on stove (7, 0)
    movePlayerTo(engine, 'p1', 2.5, 1.4, 0, -1);
    engine.handleInteract('p1');
    movePlayerTo(engine, 'p1', 7.5, 1.4, 0, -1);
    engine.handleInteract('p1');

    // Grab lettuce (4, 0), put on chopping board (4, 3), tap to chop
    movePlayerTo(engine, 'p1', 4.5, 1.4, 0, -1);
    engine.handleInteract('p1');
    movePlayerTo(engine, 'p1', 4.5, 2.4, 0, 1);
    engine.handleInteract('p1');
    for (let i = 0; i < 6; i++) {
      engine.handleActionTap('p1');
    }
    const choppedLettuce = engine.getStationAt(4, 3)?.item;
    expect(choppedLettuce?.kind === 'ingredient' && choppedLettuce.state).toBe('chopped');

    // Grab tomato (5, 0), put on chopping board (6, 3), tap to chop
    movePlayerTo(engine, 'p1', 5.5, 1.4, 0, -1);
    engine.handleInteract('p1');
    movePlayerTo(engine, 'p1', 6.5, 2.4, 0, 1);
    engine.handleInteract('p1');
    for (let i = 0; i < 6; i++) {
      engine.handleActionTap('p1');
    }
    const choppedTomato = engine.getStationAt(6, 3)?.item;
    expect(choppedTomato?.kind === 'ingredient' && choppedTomato.state).toBe('chopped');

    // Finish cooking meat
    const cookSteps = Math.ceil((COOKING_CONFIG.COOK_DURATION_SEC + 0.1) / 0.05);
    for (let i = 0; i < cookSteps; i++) {
      engine.step(0.05);
    }

    // Grab clean plate (0, 3), scoop bun (1, 0), cooked meat (7, 0), chopped lettuce (4, 3), chopped tomato (6, 3)
    movePlayerTo(engine, 'p1', 1.4, 3.5, -1, 0);
    engine.handleInteract('p1');
    movePlayerTo(engine, 'p1', 1.5, 1.4, 0, -1);
    engine.handleInteract('p1');
    movePlayerTo(engine, 'p1', 7.5, 1.4, 0, -1);
    engine.handleInteract('p1');
    movePlayerTo(engine, 'p1', 4.5, 2.4, 0, 1);
    engine.handleInteract('p1');
    movePlayerTo(engine, 'p1', 6.5, 2.4, 0, 1);
    engine.handleInteract('p1');

    // Serve classic burger at (11, 2)
    movePlayerTo(engine, 'p1', 10.6, 2.5, 1, 0);
    expect(engine.handleInteract('p1')).toBe(true);
    const snap = engine.getSnapshot();
    expect(snap.servedCount).toBe(1);
    expect(snap.score).toBeGreaterThanOrEqual(160);
  });

  it('Stage 2 (2P Sushi): blocks crossing divider counter, supports center handoff, and serves kappa_maki, tekka_maki, and kaisen_roll', () => {
    // Sequence rng so initial orders include kappa_maki + kaisen_roll, then tekka_maki spawns
    const rngSeq = [0.9, 0.4, 0.4];
    let rngIdx = 0;
    const engine = new GameEngine(
      [
        { id: 'p1', slot: 1 },
        { id: 'p2', slot: 2 },
      ],
      {
        roomCode: '2222',
        stageId: 'stage_2',
        soloMode: false,
        rng: () => rngSeq[Math.min(rngIdx++, rngSeq.length - 1)],
      },
    );

    // P1 spawns left of divider (x < 5), P2 spawns right of divider (x > 5)
    expect(engine.getPlayer('p1')!.x).toBeLessThan(5);
    expect(engine.getPlayer('p2')!.x).toBeGreaterThan(5);
    expect(engine.getTileAt(5, 3)).toBe('counter');
    expect(engine.getTileAt(5, 4)).toBe('counter');

    // Stage 2 only generates sushi recipes
    expect(
      engine
        .getOrders()
        .every((o) => ['kappa_maki', 'tekka_maki', 'kaisen_roll'].includes(o.recipeId)),
    ).toBe(true);

    // Push P1 right against divider counter at x=5 -> must be blocked (x <= 5 - PLAYER_RADIUS)
    engine.setPlayerInput('p1', { moveX: 1, moveY: 0, actionHeld: false });
    for (let i = 0; i < 60; i++) {
      engine.step(0.05);
    }
    engine.setPlayerInput('p1', { moveX: 0, moveY: 0, actionHeld: false });
    expect(engine.getPlayer('p1')!.x).toBeLessThanOrEqual(5 - PLAYER_RADIUS + 0.01);

    // Helper: cook rice in (2,0) & (3,0), chop fillings on (0,2) & (0,3), pass via divider (5,2) & (5,3)
    const cookRiceAndDeliverToDivider = (cookerX: number, dividerY: number) => {
      // Grab rice (1,0) -> rice_cooker (cookerX, 0)
      movePlayerTo(engine, 'p1', 1.5, 1.4, 0, -1);
      expect(engine.handleInteract('p1')).toBe(true);
      movePlayerTo(engine, 'p1', cookerX + 0.5, 1.4, 0, -1);
      expect(engine.handleInteract('p1')).toBe(true);

      const steps = Math.ceil((COOKING_CONFIG.RICE_COOK_DURATION_SEC + 0.1) / 0.05);
      for (let i = 0; i < steps; i++) engine.step(0.05);
      expect(engine.getStationAt(cookerX, 0)?.item?.kind).toBe('ingredient');

      // Pick cooked rice -> place on divider (5, dividerY)
      movePlayerTo(engine, 'p1', cookerX + 0.5, 1.4, 0, -1);
      expect(engine.handleInteract('p1')).toBe(true);
      movePlayerTo(engine, 'p1', 4.6, dividerY + 0.5, 1, 0);
      expect(engine.handleInteract('p1')).toBe(true);
    };

    const chopAndDeliverToDivider = (
      crateX: number,
      crateY: number,
      faceX: number,
      faceY: number,
      boardY: number,
      dividerY: number,
    ) => {
      movePlayerTo(engine, 'p1', crateX === 0 ? 1.4 : crateX + 0.5, crateY === 0 ? 1.4 : crateY + 0.5, faceX, faceY);
      expect(engine.handleInteract('p1')).toBe(true);
      movePlayerTo(engine, 'p1', 1.4, boardY + 0.5, -1, 0);
      expect(engine.handleInteract('p1')).toBe(true);
      for (let i = 0; i < 6; i++) engine.handleActionTap('p1');
      expect(engine.handleInteract('p1')).toBe(true);
      movePlayerTo(engine, 'p1', 4.6, dividerY + 0.5, 1, 0);
      expect(engine.handleInteract('p1')).toBe(true);
    };

    // 1. Serve kappa_maki (nori + cooked rice + chopped cucumber)
    cookRiceAndDeliverToDivider(2, 2);
    chopAndDeliverToDivider(4, 0, 0, -1, 2, 3);

    // P2 grabs plate (11,1) -> nori (6,0) -> scoops rice (5,2) & cucumber (5,3) across divider -> serves (11,2)
    movePlayerTo(engine, 'p2', 10.6, 1.5, 1, 0);
    expect(engine.handleInteract('p2')).toBe(true);
    movePlayerTo(engine, 'p2', 6.5, 1.4, 0, -1);
    expect(engine.handleInteract('p2')).toBe(true);
    movePlayerTo(engine, 'p2', 6.4, 2.5, -1, 0);
    expect(engine.handleInteract('p2')).toBe(true);
    movePlayerTo(engine, 'p2', 6.4, 3.5, -1, 0);
    expect(engine.handleInteract('p2')).toBe(true);
    movePlayerTo(engine, 'p2', 10.6, 2.5, 1, 0);
    expect(engine.handleInteract('p2')).toBe(true);
    expect(engine.getSnapshot().servedCount).toBe(1);

    // 2. Serve kaisen_roll (nori + cooked rice + chopped cucumber + chopped tuna)
    cookRiceAndDeliverToDivider(2, 2);
    chopAndDeliverToDivider(4, 0, 0, -1, 2, 3);
    chopAndDeliverToDivider(0, 1, -1, 0, 3, 4);

    movePlayerTo(engine, 'p2', 10.6, 1.5, 1, 0);
    expect(engine.handleInteract('p2')).toBe(true);
    movePlayerTo(engine, 'p2', 6.5, 1.4, 0, -1);
    expect(engine.handleInteract('p2')).toBe(true);
    movePlayerTo(engine, 'p2', 6.4, 2.5, -1, 0);
    expect(engine.handleInteract('p2')).toBe(true);
    movePlayerTo(engine, 'p2', 6.4, 3.5, -1, 0);
    expect(engine.handleInteract('p2')).toBe(true);
    movePlayerTo(engine, 'p2', 6.4, 4.5, -1, 0);
    expect(engine.handleInteract('p2')).toBe(true);
    movePlayerTo(engine, 'p2', 10.6, 2.5, 1, 0);
    expect(engine.handleInteract('p2')).toBe(true);
    expect(engine.getSnapshot().servedCount).toBe(2);

    // Wait 2s for next order (tekka_maki from rngSeq=0.4) to spawn
    for (let i = 0; i < 40; i++) engine.step(0.05);
    expect(engine.getOrders().some((o) => o.recipeId === 'tekka_maki')).toBe(true);

    // 3. Serve tekka_maki (nori + cooked rice + chopped tuna)
    cookRiceAndDeliverToDivider(3, 2);
    chopAndDeliverToDivider(0, 1, -1, 0, 3, 3);

    movePlayerTo(engine, 'p2', 10.6, 1.5, 1, 0);
    expect(engine.handleInteract('p2')).toBe(true);
    movePlayerTo(engine, 'p2', 6.5, 1.4, 0, -1);
    expect(engine.handleInteract('p2')).toBe(true);
    movePlayerTo(engine, 'p2', 6.4, 2.5, -1, 0);
    expect(engine.handleInteract('p2')).toBe(true);
    movePlayerTo(engine, 'p2', 6.4, 3.5, -1, 0);
    expect(engine.handleInteract('p2')).toBe(true);
    movePlayerTo(engine, 'p2', 10.6, 2.5, 1, 0);
    expect(engine.handleInteract('p2')).toBe(true);
    expect(engine.getSnapshot().servedCount).toBe(3);
  });

  it('Stage 2 (Solo): opens center divider passages so one player can walk freely across both areas', () => {
    const engine = new GameEngine([{ id: 'p1', slot: 1 }], {
      roomCode: '2200',
      stageId: 'stage_2',
      soloMode: true,
      rng: () => 0,
    });

    expect(engine.getTileAt(5, 3)).toBe('floor');
    expect(engine.getTileAt(5, 4)).toBe('floor');
    expect(engine.getStationAt(5, 3)).toBeUndefined();

    // Walk P1 straight right from (2.5, 3.5) through the opened passage into the right side (x > 6)
    engine.setPlayerInput('p1', { moveX: 1, moveY: 0, actionHeld: false });
    for (let i = 0; i < 30; i++) {
      engine.step(0.05);
    }
    expect(engine.getPlayer('p1')!.x).toBeGreaterThan(6.5);
  });

  it('Stage 3 (2P Pizza): splits prep & baking, passes raw pizza across divider, bakes in oven, and serves all 3 pizza recipes', () => {
    // Sequence rng so initial orders are margherita_pizza + pepperoni_pizza, then veggie_pizza spawns
    const rngSeq = [0.4, 0.9, 0.9];
    let rngIdx = 0;
    const engine = new GameEngine(
      [
        { id: 'p1', slot: 1 },
        { id: 'p2', slot: 2 },
      ],
      {
        roomCode: '3333',
        stageId: 'stage_3',
        soloMode: false,
        rng: () => rngSeq[Math.min(rngIdx++, rngSeq.length - 1)],
      },
    );

    expect(engine.getPlayer('p1')!.x).toBeLessThan(5);
    expect(engine.getPlayer('p2')!.x).toBeGreaterThan(5);
    expect(engine.getTileAt(5, 3)).toBe('counter');

    // Stage 3 only generates pizza recipes
    expect(
      engine
        .getOrders()
        .every((o) => ['margherita_pizza', 'pepperoni_pizza', 'veggie_pizza'].includes(o.recipeId)),
    ).toBe(true);

    // P1 cannot cross divider counter at x=5
    engine.setPlayerInput('p1', { moveX: 1, moveY: 0, actionHeld: false });
    for (let i = 0; i < 50; i++) engine.step(0.05);
    engine.setPlayerInput('p1', { moveX: 0, moveY: 0, actionHeld: false });
    expect(engine.getPlayer('p1')!.x).toBeLessThanOrEqual(5 - PLAYER_RADIUS + 0.01);

    const buildRawPizzaOnDivider = (extra?: 'pepperoni' | 'mushroom') => {
      // Place dough (1,0) on divider counter (5,2)
      movePlayerTo(engine, 'p1', 1.5, 1.4, 0, -1);
      expect(engine.handleInteract('p1')).toBe(true);
      movePlayerTo(engine, 'p1', 4.6, 2.5, 1, 0);
      expect(engine.handleInteract('p1')).toBe(true);

      // Chop tomato (2,0) on board (0,2) -> add onto dough on (5,2)
      movePlayerTo(engine, 'p1', 2.5, 1.4, 0, -1);
      expect(engine.handleInteract('p1')).toBe(true);
      movePlayerTo(engine, 'p1', 1.4, 2.5, -1, 0);
      expect(engine.handleInteract('p1')).toBe(true);
      for (let i = 0; i < 6; i++) engine.handleActionTap('p1');
      expect(engine.handleInteract('p1')).toBe(true);
      movePlayerTo(engine, 'p1', 4.6, 2.5, 1, 0);
      expect(engine.handleInteract('p1')).toBe(true);

      // Chop cheese (3,0) on board (0,2) -> add onto pizza on (5,2)
      movePlayerTo(engine, 'p1', 3.5, 1.4, 0, -1);
      expect(engine.handleInteract('p1')).toBe(true);
      movePlayerTo(engine, 'p1', 1.4, 2.5, -1, 0);
      expect(engine.handleInteract('p1')).toBe(true);
      for (let i = 0; i < 6; i++) engine.handleActionTap('p1');
      expect(engine.handleInteract('p1')).toBe(true);
      movePlayerTo(engine, 'p1', 4.6, 2.5, 1, 0);
      expect(engine.handleInteract('p1')).toBe(true);

      if (extra === 'pepperoni') {
        movePlayerTo(engine, 'p1', 4.5, 1.4, 0, -1);
        expect(engine.handleInteract('p1')).toBe(true);
        movePlayerTo(engine, 'p1', 1.4, 3.5, -1, 0);
        expect(engine.handleInteract('p1')).toBe(true);
        for (let i = 0; i < 6; i++) engine.handleActionTap('p1');
        expect(engine.handleInteract('p1')).toBe(true);
        movePlayerTo(engine, 'p1', 4.6, 2.5, 1, 0);
        expect(engine.handleInteract('p1')).toBe(true);
      } else if (extra === 'mushroom') {
        movePlayerTo(engine, 'p1', 1.4, 1.5, -1, 0);
        expect(engine.handleInteract('p1')).toBe(true);
        movePlayerTo(engine, 'p1', 1.4, 3.5, -1, 0);
        expect(engine.handleInteract('p1')).toBe(true);
        for (let i = 0; i < 6; i++) engine.handleActionTap('p1');
        expect(engine.handleInteract('p1')).toBe(true);
        movePlayerTo(engine, 'p1', 4.6, 2.5, 1, 0);
        expect(engine.handleInteract('p1')).toBe(true);
      }
    };

    const p2BakeAndServeFromDivider = (ovenX: number) => {
      // P2 picks up raw pizza from (5,2) -> puts into oven (ovenX, 0)
      movePlayerTo(engine, 'p2', 6.4, 2.5, -1, 0);
      expect(engine.handleInteract('p2')).toBe(true);
      movePlayerTo(engine, 'p2', ovenX + 0.5, 1.4, 0, -1);
      expect(engine.handleInteract('p2')).toBe(true);

      const bakeSteps = Math.ceil((COOKING_CONFIG.OVEN_COOK_DURATION_SEC + 0.1) / 0.05);
      for (let i = 0; i < bakeSteps; i++) engine.step(0.05);
      expect(engine.getStationAt(ovenX, 0)?.item?.kind).toBe('pizza');

      // P2 grabs clean plate (11,1) -> takes baked pizza from oven -> serves at (11,2)
      movePlayerTo(engine, 'p2', 10.6, 1.5, 1, 0);
      expect(engine.handleInteract('p2')).toBe(true);
      movePlayerTo(engine, 'p2', ovenX + 0.5, 1.4, 0, -1);
      expect(engine.handleInteract('p2')).toBe(true);
      movePlayerTo(engine, 'p2', 10.6, 2.5, 1, 0);
      expect(engine.handleInteract('p2')).toBe(true);
    };

    // 1. Margherita
    buildRawPizzaOnDivider();
    p2BakeAndServeFromDivider(6);
    expect(engine.getSnapshot().servedCount).toBe(1);

    // 2. Pepperoni Pizza
    buildRawPizzaOnDivider('pepperoni');
    p2BakeAndServeFromDivider(8);
    expect(engine.getSnapshot().servedCount).toBe(2);

    // Wait 2s for next order (veggie_pizza from rngSeq=0.9)
    for (let i = 0; i < 40; i++) engine.step(0.05);
    expect(engine.getOrders().some((o) => o.recipeId === 'veggie_pizza')).toBe(true);

    // 3. Veggie Deluxe Pizza
    buildRawPizzaOnDivider('mushroom');
    p2BakeAndServeFromDivider(6);
    expect(engine.getSnapshot().servedCount).toBe(3);
  });

  it('Stage 3 (Solo): opens center divider passages so one player can walk freely between prep and ovens', () => {
    const engine = new GameEngine([{ id: 'p1', slot: 1 }], {
      roomCode: '3300',
      stageId: 'stage_3',
      soloMode: true,
      rng: () => 0,
    });

    expect(engine.getTileAt(5, 3)).toBe('floor');
    expect(engine.getTileAt(5, 4)).toBe('floor');

    engine.setPlayerInput('p1', { moveX: 1, moveY: 0, actionHeld: false });
    for (let i = 0; i < 30; i++) {
      engine.step(0.05);
    }
    expect(engine.getPlayer('p1')!.x).toBeGreaterThan(6.5);
  });
});
