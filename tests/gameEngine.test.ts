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
});
