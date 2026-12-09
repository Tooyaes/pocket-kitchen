import { getRecipeById } from '../shared/recipes.js';
import {
  getResolvedStageTiles,
  getStageById,
  isInteractableTile,
  isWalkableTile,
} from '../shared/stages.js';
import type {
  FeedbackKind,
  GameFeedbackEvent,
  GamePhase,
  GameResult,
  GameSnapshot,
  GridPos,
  Order,
  PlayerInput,
  PlayerSlot,
  PlayerState,
  StageDefinition,
  StationState,
  TileType,
} from '../shared/types.js';
import {
  advanceChopping,
  advanceOvenCooking,
  advanceRiceCooker,
  advanceStoveCooking,
  advanceWashing,
  applyInteract,
  calculateServeScore,
  calculateStars,
  COOKING_CONFIG,
} from './kitchenLogic.js';

export const PLAYER_RADIUS = 0.3;
export const PLAYER_SPEED = 4.3; // tiles per second

const PLAYER_COLORS: Record<PlayerSlot, string> = {
  1: '#ef4444',
  2: '#3b82f6',
};

const DEFAULT_NAMES: Record<PlayerSlot, string> = {
  1: 'シェフ1',
  2: 'シェフ2',
};

export interface GameEngineOptions {
  roomCode: string;
  stageId?: string;
  soloMode?: boolean;
  matchDurationSec?: number;
  rng?: () => number;
}

interface PendingPlateReturn {
  remainingSec: number;
}

export class GameEngine {
  readonly roomCode: string;
  readonly stage: StageDefinition;
  readonly soloMode: boolean;

  private tiles: TileType[][];
  private rng: () => number;
  private phase: GamePhase = 'playing';
  private tick = 0;
  private timeLimit: number;
  private timeRemaining: number;
  private score = 0;
  private servedCount = 0;
  private missedCount = 0;
  private streak = 0;
  private bestStreak = 0;
  private result: GameResult | null = null;

  private stations: StationState[] = [];
  private stationByKey = new Map<string, StationState>();
  private players = new Map<string, PlayerState>();
  private inputs = new Map<string, PlayerInput>();
  private orders: Order[] = [];
  private orderCounter = 0;
  private timeSinceLastOrder = 0;
  private pendingReturns: PendingPlateReturn[] = [];
  private events: GameFeedbackEvent[] = [];
  private eventCounter = 0;

  constructor(
    initialPlayers: ReadonlyArray<{ id: string; slot: PlayerSlot; name?: string }>,
    options: GameEngineOptions,
  ) {
    this.roomCode = options.roomCode;
    this.stage = getStageById(options.stageId ?? 'stage_1');
    this.soloMode = Boolean(options.soloMode);
    this.tiles = getResolvedStageTiles(this.stage, this.soloMode);
    this.rng = options.rng ?? Math.random;
    this.timeLimit = options.matchDurationSec ?? this.stage.matchDurationSec;
    this.timeRemaining = this.timeLimit;

    this.initStations();
    for (const p of initialPlayers) {
      this.addPlayer(p.id, p.slot, p.name);
    }
    this.spawnInitialOrders();
  }

  private key(x: number, y: number): string {
    return `${x},${y}`;
  }

  private initStations(): void {
    this.stations = [];
    this.stationByKey.clear();

    for (let y = 0; y < this.stage.height; y++) {
      for (let x = 0; x < this.stage.width; x++) {
        const type = this.tiles[y][x];
        if (!isInteractableTile(type)) continue;

        const station: StationState = {
          x,
          y,
          type,
          item: null,
        };
        if (type === 'plate_stack') {
          station.plateCount = this.stage.initialPlateCount;
        } else if (type === 'plate_return') {
          station.plateCount = 0;
        } else if (type === 'sink') {
          station.dirtyCount = 0;
          station.cleanCount = 0;
          station.washProgress = 0;
        } else if (type === 'stove' || type === 'rice_cooker' || type === 'oven') {
          station.burnWarning = false;
        }
        this.stations.push(station);
        this.stationByKey.set(this.key(x, y), station);
      }
    }
  }

  private spawnInitialOrders(): void {
    // Always start with 2 orders (beginning with the stage's signature entry recipe)
    const firstId = this.stage.recipeIds[0];
    this.spawnOrder(firstId);
    const secondId = this.pickRandomRecipeId();
    this.spawnOrder(secondId);
    this.timeSinceLastOrder = 0;
  }

  private pickRandomRecipeId(): string {
    const ids = this.stage.recipeIds;
    const idx = Math.floor(this.rng() * ids.length) % ids.length;
    return ids[idx];
  }

  private spawnOrder(forcedRecipeId?: string): void {
    if (this.orders.length >= this.stage.maxOrders) return;
    const recipeId = forcedRecipeId ?? this.pickRandomRecipeId();
    const recipe = getRecipeById(recipeId);
    if (!recipe) return;
    this.orderCounter += 1;
    this.orders.push({
      id: `order_${this.orderCounter}`,
      recipeId: recipe.id,
      timeLimit: recipe.timeLimit,
      timeRemaining: recipe.timeLimit,
    });
  }

  addPlayer(id: string, slot: PlayerSlot, name?: string): PlayerState {
    const spawn = this.stage.spawns[slot];
    const player: PlayerState = {
      id,
      slot,
      name: name?.trim() || DEFAULT_NAMES[slot],
      color: PLAYER_COLORS[slot],
      x: spawn.x,
      y: spawn.y,
      facingX: 0,
      facingY: -1,
      heldItem: null,
      isWorking: false,
      targetTile: null,
      connected: true,
    };
    player.targetTile = this.computeTargetTile(player);
    this.players.set(id, player);
    this.inputs.set(id, { moveX: 0, moveY: 0, actionHeld: false });
    return player;
  }

  setPlayerConnected(playerId: string, connected: boolean): void {
    const p = this.players.get(playerId);
    if (!p) return;
    p.connected = connected;
    if (!connected) {
      this.inputs.set(playerId, { moveX: 0, moveY: 0, actionHeld: false });
      p.isWorking = false;
    }
  }

  setPlayerInput(playerId: string, input: PlayerInput): void {
    if (!this.players.has(playerId)) return;
    const clamp = (v: number) => (Number.isFinite(v) ? Math.max(-1, Math.min(1, v)) : 0);
    let mx = clamp(input.moveX);
    let my = clamp(input.moveY);
    const mag = Math.hypot(mx, my);
    if (mag > 1) {
      mx /= mag;
      my /= mag;
    }
    this.inputs.set(playerId, {
      moveX: mx,
      moveY: my,
      actionHeld: Boolean(input.actionHeld),
    });
  }

  getTileAt(x: number, y: number): TileType | undefined {
    return this.tiles[y]?.[x];
  }

  getStationAt(x: number, y: number): StationState | undefined {
    return this.stationByKey.get(this.key(x, y));
  }

  getPlayer(playerId: string): PlayerState | undefined {
    return this.players.get(playerId);
  }

  getOrders(): readonly Order[] {
    return this.orders;
  }

  getPhase(): GamePhase {
    return this.phase;
  }

  private pushEvent(
    kind: FeedbackKind,
    message: string,
    extra?: { x?: number; y?: number; deltaScore?: number },
  ): void {
    this.eventCounter += 1;
    this.events.push({
      id: `evt_${this.eventCounter}`,
      kind,
      message,
      x: extra?.x,
      y: extra?.y,
      deltaScore: extra?.deltaScore,
      createdAt: this.tick,
    });
    if (this.events.length > 16) {
      this.events.splice(0, this.events.length - 16);
    }
  }

  private isSolidAt(tx: number, ty: number): boolean {
    if (tx < 0 || ty < 0 || tx >= this.stage.width || ty >= this.stage.height) {
      return true;
    }
    return !isWalkableTile(this.tiles[ty][tx]);
  }

  private collidesWithWorld(cx: number, cy: number): boolean {
    const r = PLAYER_RADIUS;
    const minTx = Math.floor(cx - r);
    const maxTx = Math.floor(cx + r);
    const minTy = Math.floor(cy - r);
    const maxTy = Math.floor(cy + r);

    for (let ty = minTy; ty <= maxTy; ty++) {
      for (let tx = minTx; tx <= maxTx; tx++) {
        if (!this.isSolidAt(tx, ty)) continue;
        // Closest point on tile AABB [tx, tx+1] x [ty, ty+1]
        const closestX = Math.max(tx, Math.min(cx, tx + 1));
        const closestY = Math.max(ty, Math.min(cy, ty + 1));
        const dx = cx - closestX;
        const dy = cy - closestY;
        if (dx * dx + dy * dy < r * r) {
          return true;
        }
      }
    }
    return false;
  }

  computeTargetTile(player: PlayerState): GridPos | null {
    // 1. Direct look-ahead point
    const probeDist = 0.72;
    const px = Math.floor(player.x + player.facingX * probeDist);
    const py = Math.floor(player.y + player.facingY * probeDist);
    if (this.stationByKey.has(this.key(px, py))) {
      return { x: px, y: py };
    }

    // 2. Fallback: nearest interactable tile within reach in forward hemisphere
    let best: { pos: GridPos; score: number } | null = null;
    const baseTx = Math.floor(player.x);
    const baseTy = Math.floor(player.y);
    for (let ty = baseTy - 1; ty <= baseTy + 1; ty++) {
      for (let tx = baseTx - 1; tx <= baseTx + 1; tx++) {
        if (!this.stationByKey.has(this.key(tx, ty))) continue;
        const cx = tx + 0.5;
        const cy = ty + 0.5;
        const dx = cx - player.x;
        const dy = cy - player.y;
        const dist = Math.hypot(dx, dy);
        if (dist > 1.25 || dist < 0.001) continue;
        const dot = (dx * player.facingX + dy * player.facingY) / dist;
        if (dot < 0.35) continue;
        const score = dot * 1.4 - dist;
        if (!best || score > best.score) {
          best = { pos: { x: tx, y: ty }, score };
        }
      }
    }
    return best ? best.pos : null;
  }

  handleInteract(playerId: string): boolean {
    if (this.phase !== 'playing') return false;
    const player = this.players.get(playerId);
    if (!player || !player.connected) return false;

    const target = this.computeTargetTile(player);
    player.targetTile = target;
    if (!target) return false;

    const station = this.getStationAt(target.x, target.y);
    if (!station) return false;

    const outcome = applyInteract(player.heldItem, station, {
      orders: this.orders,
      allowedRecipeIds: this.stage.recipeIds,
    });
    player.heldItem = outcome.heldItem;

    if (outcome.feedback) {
      this.pushEvent(outcome.feedback.kind, outcome.feedback.message, {
        x: station.x + 0.5,
        y: station.y + 0.5,
      });
    }

    if (outcome.served) {
      const { order, recipe } = outcome.served;
      const idx = this.orders.findIndex((o) => o.id === order.id);
      if (idx !== -1) {
        this.orders.splice(idx, 1);
      }
      this.streak += 1;
      if (this.streak > this.bestStreak) {
        this.bestStreak = this.streak;
      }
      const gained = calculateServeScore(recipe, order, this.streak);
      this.score += gained;
      this.servedCount += 1;
      this.pendingReturns.push({ remainingSec: COOKING_CONFIG.DIRTY_PLATE_RETURN_DELAY_SEC });

      const streakLabel = this.streak >= 2 ? ` (${this.streak}連続!)` : '';
      this.pushEvent('serve_success', `+${gained} ${recipe.shortName}${streakLabel}`, {
        x: station.x + 0.5,
        y: station.y + 0.5,
        deltaScore: gained,
      });
    }

    return outcome.changed;
  }

  /**
   * Discrete tap boost for the "Chop / Wash" button so mobile players can either hold OR tap repeatedly.
   */
  handleActionTap(playerId: string): boolean {
    if (this.phase !== 'playing') return false;
    const player = this.players.get(playerId);
    if (!player || !player.connected) return false;
    return this.performWorkStep(player, COOKING_CONFIG.ACTION_TAP_BOOST_SEC);
  }

  private performWorkStep(player: PlayerState, dtSec: number): boolean {
    const target = this.computeTargetTile(player);
    player.targetTile = target;
    if (!target) return false;
    const station = this.getStationAt(target.x, target.y);
    if (!station) return false;

    if (station.type === 'chopping_board') {
      const res = advanceChopping(station, dtSec);
      return res.worked;
    }
    if (station.type === 'sink') {
      const res = advanceWashing(station, dtSec);
      return res.worked;
    }
    return false;
  }

  step(dtSec: number): void {
    if (this.phase !== 'playing' || dtSec <= 0) return;

    this.tick += 1;

    // 1. Update player movement & continuous work
    for (const player of this.players.values()) {
      if (!player.connected) continue;
      const input = this.inputs.get(player.id) ?? { moveX: 0, moveY: 0, actionHeld: false };

      const moveMag = Math.hypot(input.moveX, input.moveY);
      if (moveMag > 0.08) {
        player.facingX = input.moveX / moveMag;
        player.facingY = input.moveY / moveMag;

        const dx = input.moveX * PLAYER_SPEED * dtSec;
        const dy = input.moveY * PLAYER_SPEED * dtSec;

        // Axis-separated sliding collision
        const nextX = player.x + dx;
        if (!this.collidesWithWorld(nextX, player.y)) {
          player.x = nextX;
        }
        const nextY = player.y + dy;
        if (!this.collidesWithWorld(player.x, nextY)) {
          player.y = nextY;
        }
      }

      player.targetTile = this.computeTargetTile(player);
      if (input.actionHeld && moveMag <= 0.35) {
        player.isWorking = this.performWorkStep(player, dtSec);
      } else {
        player.isWorking = false;
      }
    }

    // 2. Soft player-to-player separation
    const activePlayers = [...this.players.values()].filter((p) => p.connected);
    if (activePlayers.length === 2) {
      const [a, b] = activePlayers;
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const dist = Math.hypot(dx, dy);
      const minDist = PLAYER_RADIUS * 1.95;
      if (dist > 0.0001 && dist < minDist) {
        const push = (minDist - dist) * 0.5;
        const nx = dx / dist;
        const ny = dy / dist;
        if (!this.collidesWithWorld(a.x - nx * push, a.y - ny * push)) {
          a.x -= nx * push;
          a.y -= ny * push;
        }
        if (!this.collidesWithWorld(b.x + nx * push, b.y + ny * push)) {
          b.x += nx * push;
          b.y += ny * push;
        }
      }
    }

    // 3. Advance all automatic heat cooking stations (stove, rice_cooker, oven)
    for (const station of this.stations) {
      if (station.type === 'stove') {
        const res = advanceStoveCooking(station, dtSec);
        if (res.justEnteredWarning) {
          this.pushEvent('burn_warning', '焦げそう！火から降ろして！', {
            x: station.x + 0.5,
            y: station.y + 0.5,
          });
        }
        if (res.justBurnt) {
          this.pushEvent('burnt', 'パティが焦げてしまった！', {
            x: station.x + 0.5,
            y: station.y + 0.5,
          });
        }
      } else if (station.type === 'rice_cooker') {
        const res = advanceRiceCooker(station, dtSec);
        if (res.justEnteredWarning) {
          this.pushEvent('burn_warning', 'ご飯が焦げそう！炊飯器から出して！', {
            x: station.x + 0.5,
            y: station.y + 0.5,
          });
        }
        if (res.justBurnt) {
          this.pushEvent('burnt', 'ご飯が焦げてしまった！', {
            x: station.x + 0.5,
            y: station.y + 0.5,
          });
        }
      } else if (station.type === 'oven') {
        const res = advanceOvenCooking(station, dtSec);
        if (res.justEnteredWarning) {
          this.pushEvent('burn_warning', 'ピザが焦げそう！オーブンから出して！', {
            x: station.x + 0.5,
            y: station.y + 0.5,
          });
        }
        if (res.justBurnt) {
          this.pushEvent('burnt', 'ピザが焦げてしまった！', {
            x: station.x + 0.5,
            y: station.y + 0.5,
          });
        }
      }
    }

    // 4. Advance pending dirty plate returns
    const returnStation = this.stations.find((s) => s.type === 'plate_return');
    if (returnStation && this.pendingReturns.length > 0) {
      for (let i = this.pendingReturns.length - 1; i >= 0; i--) {
        this.pendingReturns[i].remainingSec -= dtSec;
        if (this.pendingReturns[i].remainingSec <= 0) {
          this.pendingReturns.splice(i, 1);
          returnStation.plateCount = (returnStation.plateCount ?? 0) + 1;
        }
      }
    }

    // 5. Update orders countdown & expirations
    for (let i = this.orders.length - 1; i >= 0; i--) {
      const order = this.orders[i];
      order.timeRemaining -= dtSec;
      if (order.timeRemaining <= 0) {
        this.orders.splice(i, 1);
        this.missedCount += 1;
        this.streak = 0;
        const prev = this.score;
        this.score = Math.max(0, this.score - COOKING_CONFIG.ORDER_EXPIRE_PENALTY);
        const lost = prev - this.score;
        this.pushEvent('order_expired', `注文時間切れ！ -${lost}`, { deltaScore: -lost });
      }
    }

    // 6. Spawn new orders
    this.timeSinceLastOrder += dtSec;
    const spawnInterval = this.orders.length === 0 ? 1.5 : this.stage.orderSpawnIntervalSec;
    if (this.orders.length < this.stage.maxOrders && this.timeSinceLastOrder >= spawnInterval) {
      this.spawnOrder();
      this.timeSinceLastOrder = 0;
    }

    // 7. Prune old transient feedback events (keep last ~3.5 seconds at 20Hz -> 70 ticks)
    if (this.events.length > 0) {
      this.events = this.events.filter((e) => this.tick - e.createdAt <= 75);
    }

    // 8. Match timer countdown
    this.timeRemaining = Math.max(0, this.timeRemaining - dtSec);
    if (this.timeRemaining <= 0) {
      this.finishMatch();
    }
  }

  private finishMatch(): void {
    this.phase = 'finished';
    for (const p of this.players.values()) {
      p.isWorking = false;
    }
    this.result = {
      score: this.score,
      servedCount: this.servedCount,
      missedCount: this.missedCount,
      bestStreak: this.bestStreak,
      stars: calculateStars(this.score, this.stage.starThresholds),
    };
  }

  getSnapshot(): GameSnapshot {
    return {
      roomCode: this.roomCode,
      phase: this.phase,
      stageId: this.stage.id,
      width: this.stage.width,
      height: this.stage.height,
      tick: this.tick,
      timeLimit: this.timeLimit,
      timeRemaining: Number(this.timeRemaining.toFixed(2)),
      score: this.score,
      servedCount: this.servedCount,
      missedCount: this.missedCount,
      streak: this.streak,
      bestStreak: this.bestStreak,
      players: [...this.players.values()].map((p) => ({
        ...p,
        heldItem: p.heldItem ? structuredClone(p.heldItem) : null,
        targetTile: p.targetTile ? { ...p.targetTile } : null,
      })),
      stations: this.stations.map((s) => ({
        ...s,
        item: s.item ? structuredClone(s.item) : null,
      })),
      orders: this.orders.map((o) => ({
        ...o,
        timeRemaining: Number(Math.max(0, o.timeRemaining).toFixed(2)),
      })),
      events: this.events.map((e) => ({ ...e })),
      result: this.result ? { ...this.result } : null,
      soloMode: this.soloMode,
    };
  }
}
