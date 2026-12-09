import { afterEach, describe, expect, it, vi } from 'vitest';
import { createIngredientItem } from '../src/engine/kitchenLogic.js';
import { RoomManager } from '../src/engine/roomManager.js';

describe('RoomManager lifecycle', () => {
  let manager: RoomManager;

  afterEach(() => {
    manager?.stopAll();
  });

  it('issues 4-digit room codes, supports 2-player join, blocks 3rd player, and cleans up on leave', () => {
    manager = new RoomManager({ rng: () => 0.4829 });
    const created = manager.createRoom('s1');
    expect(created.roomCode).toBe('4829');
    expect(created.slot).toBe(1);
    expect(created.summary.members).toHaveLength(1);

    const badJoin = manager.joinRoom('9999', 's2');
    expect(badJoin.ok).toBe(false);

    const joined = manager.joinRoom('4829', 's2');
    expect(joined.ok).toBe(true);
    if (joined.ok) {
      expect(joined.slot).toBe(2);
      expect(joined.summary.members).toHaveLength(2);
    }

    const third = manager.joinRoom('4829', 's3');
    expect(third.ok).toBe(false);

    manager.leaveRoom('s1');
    expect(manager.getActiveRoomCount()).toBe(1);
    const afterHostLeft = manager.getRoomSummary('4829')!;
    expect(afterHostLeft.members).toHaveLength(1);
    expect(afterHostLeft.members[0].isHost).toBe(true);

    manager.leaveRoom('s2');
    expect(manager.getActiveRoomCount()).toBe(0);
  });

  it('supports solo practice start, coop start validation, rematch, and return to lobby', () => {
    manager = new RoomManager({ tickRateHz: 20, matchDurationSec: 30, rng: () => 0.1234 });
    const { roomCode } = manager.createRoom('host');

    // Coop start fails with 1 player
    const failCoop = manager.startGame('host', { solo: false });
    expect(failCoop.ok).toBe(false);

    // Solo practice succeeds with 1 player
    const okSolo = manager.startGame('host', { solo: true });
    expect(okSolo.ok).toBe(true);
    if (okSolo.ok) {
      expect(okSolo.snapshot.soloMode).toBe(true);
      expect(okSolo.snapshot.phase).toBe('playing');
      expect(okSolo.snapshot.roomCode).toBe(roomCode);
    }

    // Rematch resets cleanly
    const rematch = manager.rematch('host');
    expect(rematch.ok).toBe(true);
    if (rematch.ok) {
      expect(rematch.snapshot.score).toBe(0);
      expect(rematch.snapshot.tick).toBe(0);
    }

    // Return to lobby
    const back = manager.returnToLobby('host');
    expect(back.ok).toBe(true);
    if (back.ok) {
      expect(back.summary.phase).toBe('lobby');
    }
  });

  it('keeps lobby room alive during host grace period so guest can join and host can reconnect with same clientId', () => {
    vi.useFakeTimers();
    try {
      manager = new RoomManager({
        rng: () => 0.4829,
        lobbyGraceMs: 60_000,
        playingGraceMs: 45_000,
      });

      const created = manager.createRoom('host_sock_1', undefined, { clientId: 'host-uuid' });
      expect(created.roomCode).toBe('4829');
      expect(created.playerId).toBe('host-uuid');

      // Host switches apps to LINE -> WebSocket drops temporarily
      manager.handleDisconnect('host_sock_1');
      expect(manager.getActiveRoomCount()).toBe(1);
      const duringGrace = manager.getRoomSummary('4829')!;
      expect(duringGrace.members).toHaveLength(1);
      expect(duringGrace.members[0].connected).toBe(false);

      // Guest opens ?room=4829 while host is temporarily disconnected -> succeeds!
      const guestJoined = manager.joinRoom('4829', 'guest_sock_1', undefined, {
        clientId: 'guest-uuid',
      });
      expect(guestJoined.ok).toBe(true);
      if (guestJoined.ok) {
        expect(guestJoined.slot).toBe(2);
      }

      // Host returns to Safari on a new socket with same clientId -> seamlessly restored!
      const hostRejoined = manager.rejoinRoom('4829', 'host_sock_2', undefined, {
        clientId: 'host-uuid',
      });
      expect(hostRejoined.ok).toBe(true);
      if (hostRejoined.ok) {
        expect(hostRejoined.slot).toBe(1);
        expect(hostRejoined.summary.members).toHaveLength(2);
        expect(hostRejoined.summary.members.every((m) => m.connected)).toBe(true);
        expect(hostRejoined.summary.members[0].isHost).toBe(true);
      }

      // Both connected -> 2P game starts cleanly
      const started = manager.startGame('host_sock_2', { solo: false });
      expect(started.ok).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('preserves player position, held item, and control across mid-game disconnect and clientId rejoin, and cleans up after grace expiry', () => {
    vi.useFakeTimers();
    try {
      manager = new RoomManager({
        tickRateHz: 20,
        lobbyGraceMs: 5_000,
        playingGraceMs: 10_000,
        rng: () => 0.5678,
      });

      const created = manager.createRoom('host_s1', undefined, { clientId: 'host-cid' });
      manager.joinRoom(created.roomCode, 'guest_s1', undefined, { clientId: 'guest-cid' });
      const started = manager.startGame('host_s1', { solo: false });
      expect(started.ok).toBe(true);

      // Move P2 and give P2 a held item to verify state continuity
      const engine = manager.getEngine(created.roomCode)!;
      const p2 = engine.getPlayer('guest-cid')!;
      p2.x = 6.25;
      p2.y = 5.25;
      p2.heldItem = createIngredientItem('bun');

      // Guest disconnects mid-game
      manager.handleDisconnect('guest_s1');
      expect(engine.getPlayer('guest-cid')?.connected).toBe(false);
      expect(engine.getPlayer('guest-cid')?.x).toBe(6.25);
      expect(engine.getPlayer('guest-cid')?.heldItem?.kind).toBe('ingredient');

      // Guest reconnects on a new socket with same clientId before grace period expires
      vi.advanceTimersByTime(4_000);
      const rejoined = manager.rejoinRoom(created.roomCode, 'guest_s2', undefined, {
        clientId: 'guest-cid',
      });
      expect(rejoined.ok).toBe(true);
      if (rejoined.ok) {
        expect(rejoined.slot).toBe(2);
        expect(rejoined.snapshot).not.toBeNull();
        const restoredP2 = rejoined.snapshot!.players.find((p) => p.id === 'guest-cid')!;
        expect(restoredP2.connected).toBe(true);
        expect(restoredP2.x).toBe(6.25);
        expect(restoredP2.y).toBe(5.25);
        expect(restoredP2.heldItem?.kind).toBe('ingredient');
      }

      // Stale disconnect event from old socket after reconnect must NOT drop active player
      manager.handleDisconnect('guest_s1');
      expect(engine.getPlayer('guest-cid')?.connected).toBe(true);

      // Guest input on new socket moves P2 again
      manager.handleInput('guest_s2', { moveX: 1, moveY: 0, actionHeld: false });
      engine.step(0.1);
      expect(engine.getPlayer('guest-cid')!.x).toBeGreaterThan(6.25);

      // If both players disconnect and exceed grace period, room is cleanly deleted
      manager.handleDisconnect('host_s1');
      manager.handleDisconnect('guest_s2');
      expect(manager.getActiveRoomCount()).toBe(1);
      vi.advanceTimersByTime(10_000);
      expect(manager.getActiveRoomCount()).toBe(0);

      const joinAfterCleanup = manager.joinRoom(created.roomCode, 'late_s1', undefined, {
        clientId: 'late-cid',
      });
      expect(joinAfterCleanup.ok).toBe(false);
      if (!joinAfterCleanup.ok) {
        expect(joinAfterCleanup.errorCode).toBe('ROOM_NOT_FOUND');
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it('allows only host to select valid stages in lobby, starts and rematches on selected stage, and allows re-selection after returning to lobby', () => {
    const updates: string[] = [];
    manager = new RoomManager({
      tickRateHz: 20,
      matchDurationSec: 30,
      rng: () => 0.3456,
      onRoomUpdated: (summary) => {
        updates.push(`${summary.phase}:${summary.stageId}`);
      },
    });

    const created = manager.createRoom('host_sock');
    expect(created.summary.stageId).toBe('stage_1');

    const joined = manager.joinRoom(created.roomCode, 'guest_sock');
    expect(joined.ok).toBe(true);

    // Non-host cannot change stage
    const guestSelect = manager.selectStage('guest_sock', 'stage_2');
    expect(guestSelect.ok).toBe(false);
    if (!guestSelect.ok) {
      expect(guestSelect.errorCode).toBe('NOT_HOST');
    }

    // Invalid stage ID rejected
    const badStage = manager.selectStage('host_sock', 'stage_99');
    expect(badStage.ok).toBe(false);
    if (!badStage.ok) {
      expect(badStage.errorCode).toBe('INVALID_STAGE');
    }

    // Host selects Stage 2 -> summary updates
    const okStage2 = manager.selectStage('host_sock', 'stage_2');
    expect(okStage2.ok).toBe(true);
    if (okStage2.ok) {
      expect(okStage2.summary.stageId).toBe('stage_2');
    }
    expect(updates).toContain('lobby:stage_2');

    // Start 2P game -> engine initialized on Stage 2 with sushi orders only
    const started = manager.startGame('host_sock', { solo: false });
    expect(started.ok).toBe(true);
    if (started.ok) {
      expect(started.snapshot.stageId).toBe('stage_2');
      expect(
        started.snapshot.orders.every((o) =>
          ['kappa_maki', 'tekka_maki', 'kaisen_roll'].includes(o.recipeId),
        ),
      ).toBe(true);
    }

    // Stage change blocked during active match
    const midGameSelect = manager.selectStage('host_sock', 'stage_3');
    expect(midGameSelect.ok).toBe(false);
    if (!midGameSelect.ok) {
      expect(midGameSelect.errorCode).toBe('GAME_IN_PROGRESS');
    }

    // Rematch preserves Stage 2
    const rematch = manager.rematch('guest_sock');
    expect(rematch.ok).toBe(true);
    if (rematch.ok) {
      expect(rematch.snapshot.stageId).toBe('stage_2');
    }

    // Return to lobby and switch to Stage 3
    const back = manager.returnToLobby('host_sock');
    expect(back.ok).toBe(true);
    const okStage3 = manager.selectStage('host_sock', 'stage_3');
    expect(okStage3.ok).toBe(true);
    const started3 = manager.startGame('host_sock', { solo: false });
    expect(started3.ok).toBe(true);
    if (started3.ok) {
      expect(started3.snapshot.stageId).toBe('stage_3');
      expect(
        started3.snapshot.orders.every((o) =>
          ['margherita_pizza', 'pepperoni_pizza', 'veggie_pizza'].includes(o.recipeId),
        ),
      ).toBe(true);
    }
  });
});
