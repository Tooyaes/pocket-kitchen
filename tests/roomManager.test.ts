import { afterEach, describe, expect, it } from 'vitest';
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
});
