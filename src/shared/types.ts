export type IngredientType =
  | 'bun'
  | 'meat'
  | 'cheese'
  | 'lettuce'
  | 'tomato'
  | 'rice'
  | 'nori'
  | 'cucumber'
  | 'tuna'
  | 'dough'
  | 'pepperoni'
  | 'mushroom';

export type IngredientState = 'raw' | 'chopped' | 'cooked' | 'burnt';

export interface PlatedIngredient {
  ingredient: IngredientType;
  state: IngredientState;
}

export interface IngredientItem {
  kind: 'ingredient';
  ingredient: IngredientType;
  state: IngredientState;
  chopProgress: number; // 0..1
  cookProgress: number; // 0..1
  burnProgress: number; // 0..1 (progress after cooked toward burnt)
}

export interface PizzaItem {
  kind: 'pizza';
  /** Chopped toppings placed on top of the pizza dough (dough itself is implicit) */
  toppings: IngredientType[];
  state: 'raw' | 'cooked' | 'burnt';
  cookProgress: number; // 0..1
  burnProgress: number; // 0..1
}

export interface PlateItem {
  kind: 'plate';
  clean: boolean;
  ingredients: PlatedIngredient[];
  /** True when this plate holds a finished oven-baked dish (e.g. baked pizza) */
  baked?: boolean;
}

export type HeldItem = IngredientItem | PlateItem | PizzaItem;

export type TileType =
  | 'floor'
  | 'wall'
  | 'counter'
  | 'crate_bun'
  | 'crate_meat'
  | 'crate_cheese'
  | 'crate_lettuce'
  | 'crate_tomato'
  | 'crate_rice'
  | 'crate_nori'
  | 'crate_cucumber'
  | 'crate_tuna'
  | 'crate_dough'
  | 'crate_pepperoni'
  | 'crate_mushroom'
  | 'chopping_board'
  | 'stove'
  | 'rice_cooker'
  | 'oven'
  | 'plate_stack'
  | 'plate_return'
  | 'sink'
  | 'serve'
  | 'trash';

export interface GridPos {
  x: number;
  y: number;
}

export interface StationState {
  x: number;
  y: number;
  type: TileType;
  item: HeldItem | null;
  /** Used by plate_stack (clean plates) and plate_return (dirty plates) */
  plateCount?: number;
  /** Used by sink */
  dirtyCount?: number;
  /** Used by sink */
  cleanCount?: number;
  /** Used by sink (0..1) */
  washProgress?: number;
  /** True when stove / rice_cooker / oven item is entering the danger zone before burning */
  burnWarning?: boolean;
}

export interface RecipeRequirement {
  ingredient: IngredientType;
  state: IngredientState;
  label: string;
}

export interface RecipeDefinition {
  id: string;
  name: string;
  shortName: string;
  baseScore: number;
  timeLimit: number;
  requiresOven?: boolean;
  requirements: RecipeRequirement[];
}

export interface Order {
  id: string;
  recipeId: string;
  timeLimit: number;
  timeRemaining: number;
}

export type PlayerSlot = 1 | 2;

export interface PlayerState {
  id: string;
  slot: PlayerSlot;
  name: string;
  color: string;
  x: number;
  y: number;
  facingX: number;
  facingY: number;
  heldItem: HeldItem | null;
  isWorking: boolean;
  targetTile: GridPos | null;
  connected: boolean;
}

export interface PlayerInput {
  moveX: number;
  moveY: number;
  actionHeld: boolean;
}

export type FeedbackKind =
  | 'serve_success'
  | 'serve_fail'
  | 'order_expired'
  | 'burn_warning'
  | 'burnt'
  | 'info';

export interface GameFeedbackEvent {
  id: string;
  kind: FeedbackKind;
  message: string;
  x?: number;
  y?: number;
  deltaScore?: number;
  createdAt: number;
}

export type GamePhase = 'lobby' | 'playing' | 'finished';

export interface GameResult {
  score: number;
  servedCount: number;
  missedCount: number;
  bestStreak: number;
  stars: 0 | 1 | 2 | 3;
}

export interface RoomMemberInfo {
  id: string;
  slot: PlayerSlot;
  name: string;
  color: string;
  connected: boolean;
  isHost: boolean;
}

export interface RoomSummary {
  roomCode: string;
  phase: GamePhase;
  stageId: string;
  soloMode: boolean;
  members: RoomMemberInfo[];
}

export interface GameSnapshot {
  roomCode: string;
  phase: GamePhase;
  stageId: string;
  width: number;
  height: number;
  tick: number;
  timeLimit: number;
  timeRemaining: number;
  score: number;
  servedCount: number;
  missedCount: number;
  streak: number;
  bestStreak: number;
  players: PlayerState[];
  stations: StationState[];
  orders: Order[];
  events: GameFeedbackEvent[];
  result: GameResult | null;
  soloMode: boolean;
}

export interface StageDefinition {
  id: string;
  name: string;
  shortName: string;
  themeIcon: string;
  badge: string;
  description: string;
  guideTip: string;
  width: number;
  height: number;
  matchDurationSec: number;
  initialPlateCount: number;
  maxOrders: number;
  orderSpawnIntervalSec: number;
  starThresholds: [number, number, number];
  recipeIds: string[];
  spawns: Record<PlayerSlot, { x: number; y: number }>;
  /** Divider counter tiles opened into walkable floor during solo practice mode */
  soloPassages?: GridPos[];
  tiles: TileType[][];
}
