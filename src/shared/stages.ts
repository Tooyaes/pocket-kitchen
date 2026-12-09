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
  'I': 'crate_rice',
  'N': 'crate_nori',
  'E': 'crate_cucumber',
  'F': 'crate_tuna',
  'D': 'crate_dough',
  'Y': 'crate_pepperoni',
  'G': 'crate_mushroom',
  'K': 'chopping_board',
  'S': 'stove',
  'Q': 'rice_cooker',
  'O': 'oven',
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

/**
 * Stage 2: Split-Counter Sushi Kitchen (12 x 8)
 *
 * Completely divided by a center counter column at x=5 during 2P co-op:
 * Left (P1):  Rice crate, 2x Rice Cookers, Cucumber crate, Tuna crate, 2x Chopping Boards, Trash
 * Center:     Pass-through counter column (x=5) for bidirectional handoffs
 *             (Opens tiles (5,3) & (5,4) into floor during solo practice mode)
 * Right (P2): Nori crate, extra Chopping Board, Trash, Plate Stack, Serve (2 tiles), Plate Return, Sink
 */
const STAGE_2_LAYOUT = [
  'WIQQE#N#K#XW',
  'F....#.....P',
  'K....#.....V',
  'K....#.....V',
  '#....#.....R',
  'X....#.....U',
  '#....#.....#',
  'W##########W',
];

/**
 * Stage 3: Role-Split Pizza Kitchen (12 x 8)
 *
 * Divided into Prep/Assembly (Left, P1) and Baking/Serving (Right, P2) by x=5:
 * Left (P1):  Dough, Tomato, Cheese, Pepperoni, Mushroom crates, 2x Chopping Boards, Trash, assembly counters
 * Center:     Pass-through counter column (x=5) to hand over raw pizzas (and plates if desired)
 *             (Opens tiles (5,3) & (5,4) into floor during solo practice mode)
 * Right (P2): 2x Ovens, Trash, Plate Stack, Serve (2 tiles), Plate Return, Sink
 */
const STAGE_3_LAYOUT = [
  'WDTCY#O#O#XW',
  'G....#.....P',
  'K....#.....V',
  'K....#.....V',
  '#....#.....R',
  'X....#.....U',
  '#....#.....#',
  'W##########W',
];

export const STAGE_1: StageDefinition = {
  id: 'stage_1',
  name: 'ステージ1：クラシックバーガーキッチン',
  shortName: 'バーガー',
  themeIcon: '🍔',
  badge: 'オープン',
  description: '自由に行き来できる王道キッチン',
  guideTip:
    '💡 生肉はコンロで焼き（焦げ注意！）、チーズ・野菜はまな板で切って皿に盛り付けよう。提供後に返却された汚れた皿はシンクで洗って再利用！',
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

export const STAGE_2: StageDefinition = {
  id: 'stage_2',
  name: 'ステージ2：分断カウンター・寿司キッチン',
  shortName: 'お寿司',
  themeIcon: '🍣',
  badge: '2人分担',
  description: '中央カウンター越しにご飯・ネタ・お皿を受け渡し',
  guideTip:
    '💡 左で米を炊飯器で炊き（焦げ注意！）＆キュウリ・マグロを切って中央カウンターへ！右で海苔・ご飯・具材を皿に巻いて提供しよう（1人練習時は中央通路が開きます）。',
  width: 12,
  height: 8,
  matchDurationSec: 180,
  initialPlateCount: 4,
  maxOrders: 4,
  orderSpawnIntervalSec: 18,
  starThresholds: [280, 560, 880],
  recipeIds: ['kappa_maki', 'tekka_maki', 'kaisen_roll'],
  spawns: {
    1: { x: 2.5, y: 3.5 },
    2: { x: 8.5, y: 3.5 },
  },
  soloPassages: [
    { x: 5, y: 3 },
    { x: 5, y: 4 },
  ],
  tiles: parseTileGrid(STAGE_2_LAYOUT),
};

export const STAGE_3: StageDefinition = {
  id: 'stage_3',
  name: 'ステージ3：役割分担・ピザキッチン',
  shortName: 'ピザ',
  themeIcon: '🍕',
  badge: '2人分担',
  description: '生ピザを仕込んで受け渡し→オーブン焼成',
  guideTip:
    '💡 左でピザ生地＋切トマト＋切チーズ（＋ペパロニ／マッシュ）を合わせて生ピザを作り中央カウンターへ！右のオーブンで焼いて（焦げ注意！）皿にのせて提供しよう（1人練習時は中央通路が開きます）。',
  width: 12,
  height: 8,
  matchDurationSec: 180,
  initialPlateCount: 4,
  maxOrders: 4,
  orderSpawnIntervalSec: 19,
  starThresholds: [300, 600, 920],
  recipeIds: ['margherita_pizza', 'pepperoni_pizza', 'veggie_pizza'],
  spawns: {
    1: { x: 2.5, y: 3.5 },
    2: { x: 8.5, y: 3.5 },
  },
  soloPassages: [
    { x: 5, y: 3 },
    { x: 5, y: 4 },
  ],
  tiles: parseTileGrid(STAGE_3_LAYOUT),
};

export const STAGE_LIST: readonly StageDefinition[] = [STAGE_1, STAGE_2, STAGE_3];

export const STAGES: Record<string, StageDefinition> = {
  [STAGE_1.id]: STAGE_1,
  [STAGE_2.id]: STAGE_2,
  [STAGE_3.id]: STAGE_3,
};

export function isValidStageId(stageId: string): boolean {
  return Object.prototype.hasOwnProperty.call(STAGES, stageId);
}

export function getStageById(stageId: string): StageDefinition {
  const stage = STAGES[stageId];
  if (!stage) {
    throw new Error(`Unknown stage: ${stageId}`);
  }
  return stage;
}

/**
 * Returns the effective tile grid for a stage.
 * In solo practice mode, stages with `soloPassages` automatically open those divider tiles to floor.
 */
export function getResolvedStageTiles(stage: StageDefinition, soloMode: boolean): TileType[][] {
  const grid = stage.tiles.map((row) => [...row]);
  if (soloMode && stage.soloPassages) {
    for (const pos of stage.soloPassages) {
      if (pos.y >= 0 && pos.y < stage.height && pos.x >= 0 && pos.x < stage.width) {
        grid[pos.y][pos.x] = 'floor';
      }
    }
  }
  return grid;
}

export function isWalkableTile(tile: TileType): boolean {
  return tile === 'floor';
}

export function isInteractableTile(tile: TileType): boolean {
  return tile !== 'floor' && tile !== 'wall';
}
