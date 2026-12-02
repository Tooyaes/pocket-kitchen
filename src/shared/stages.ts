import type { StageDefinition, TileType } from './types.js';

const CHAR_TO_TILE: Record<string, TileType> = {
  '.': 'floor',
  'W': 'wall',
  '#': 'counter',
  'B': 'crate_bun',
  'M': 'crate_meat',
  'C': 'crate_cheese',
  'L': 'crate_lettuce',
  'T': 'crate_tomato',
  'K': 'chopping_board',
  'S': 'stove',
  'P': 'plate_stack',
  'R': 'plate_return',
  'U': 'sink',
  'V': 'serve',
  'X': 'trash',
};

export function parseTileGrid(rows: readonly string[]): TileType[][] {
  if (rows.length === 0) {
    throw new Error('Stage grid must have at least one row');
  }
  const width = rows[0].length;
  return rows.map((row, y) => {
    if (row.length !== width) {
      throw new Error(`Stage grid row ${y} has length ${row.length}, expected ${width}`);
    }
    return [...row].map((ch) => {
      const tile = CHAR_TO_TILE[ch];
      if (!tile) {
        throw new Error(`Unknown stage tile character "${ch}" at row ${y}`);
      }
      return tile;
    });
  });
}

/**
 * Stage 1: Classic Burger Kitchen (12 x 8)
 *
 * Top row:   [W] Bun Meat Cheese Lettuce Tomato [#] Stove Stove [#] Trash [W]
 * Left wall: Counter, Counter, Plate Stack, Counters
 * Center:    Chopping Board - Counter - Chopping Board island
 * Right:     Serve (2 tiles), Plate Return, Sink
 * Bottom:    Generous counter line for assembly and handoffs
 */
const STAGE_1_LAYOUT = [
  'WBMCLT#SS#XW',
  '#..........#',
  '#..........V',
  'P...K#K....V',
  '#..........R',
  '#..........U',
  '#..........#',
  'W##########W',
];

export const STAGE_1: StageDefinition = {
  id: 'stage_1',
  name: 'ステージ1：クラシックバーガーキッチン',
  width: 12,
  height: 8,
  matchDurationSec: 180,
  initialPlateCount: 4,
  maxOrders: 4,
  orderSpawnIntervalSec: 18,
  starThresholds: [250, 500, 800],
  recipeIds: ['simple_burger', 'cheese_burger', 'classic_burger'],
  spawns: {
    1: { x: 2.5, y: 4.5 },
    2: { x: 8.5, y: 4.5 },
  },
  tiles: parseTileGrid(STAGE_1_LAYOUT),
};

export const STAGES: Record<string, StageDefinition> = {
  [STAGE_1.id]: STAGE_1,
};

export function getStageById(stageId: string): StageDefinition {
  const stage = STAGES[stageId];
  if (!stage) {
    throw new Error(`Unknown stage: ${stageId}`);
  }
  return stage;
}

export function isWalkableTile(tile: TileType): boolean {
  return tile === 'floor';
}

export function isInteractableTile(tile: TileType): boolean {
  return tile !== 'floor' && tile !== 'wall';
}
