import { getStageById } from '../shared/stages.js';
import type {
  GameSnapshot,
  HeldItem,
  IngredientItem,
  IngredientType,
  PizzaItem,
  PlateItem,
  PlayerState,
  StationState,
  TileType,
} from '../shared/types.js';

const TILE_PX = 64;

interface InterpPlayer {
  x: number;
  y: number;
  facingX: number;
  facingY: number;
}

export class KitchenRenderer {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private shell: HTMLElement;
  private interp = new Map<string, InterpPlayer>();

  constructor(canvas: HTMLCanvasElement, shell: HTMLElement) {
    this.canvas = canvas;
    this.shell = shell;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Could not initialize 2D canvas context');
    }
    this.ctx = ctx;
  }

  private lastDisplayW = 0;
  private lastDisplayH = 0;

  private getDpr(): number {
    const raw = typeof window !== 'undefined' ? window.devicePixelRatio : 1;
    return Math.min(raw || 1, 2);
  }

  resize(gridW: number, gridH: number): void {
    const availW = Math.max(200, this.shell.clientWidth);
    const availH = Math.max(140, this.shell.clientHeight);
    const aspect = gridW / gridH;

    let displayW = availW;
    let displayH = displayW / aspect;
    if (displayH > availH) {
      displayH = availH;
      displayW = displayH * aspect;
    }

    const flooredW = Math.floor(displayW);
    const flooredH = Math.floor(displayH);
    if (flooredW !== this.lastDisplayW) {
      this.canvas.style.width = `${flooredW}px`;
      this.lastDisplayW = flooredW;
    }
    if (flooredH !== this.lastDisplayH) {
      this.canvas.style.height = `${flooredH}px`;
      this.lastDisplayH = flooredH;
    }

    const dpr = this.getDpr();
    const targetWidth = Math.round(gridW * TILE_PX * dpr);
    const targetHeight = Math.round(gridH * TILE_PX * dpr);
    if (this.canvas.width !== targetWidth) {
      this.canvas.width = targetWidth;
    }
    if (this.canvas.height !== targetHeight) {
      this.canvas.height = targetHeight;
    }
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  render(snapshot: GameSnapshot, localPlayerId: string | undefined, nowMs: number): void {
    const stage = getStageById(snapshot.stageId);
    const ctx = this.ctx;
    const dpr = this.getDpr();
    const targetWidth = Math.round(snapshot.width * TILE_PX * dpr);
    const targetHeight = Math.round(snapshot.height * TILE_PX * dpr);
    if (this.canvas.width !== targetWidth || this.canvas.height !== targetHeight) {
      this.resize(snapshot.width, snapshot.height);
    }
    // Always enforce exact DPR transform at the start of every frame
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const totalW = snapshot.width * TILE_PX;
    const totalH = snapshot.height * TILE_PX;

    ctx.clearRect(0, 0, totalW, totalH);

    // 1. Floor & base walls
    for (let y = 0; y < snapshot.height; y++) {
      for (let x = 0; x < snapshot.width; x++) {
        const tile = stage.tiles[y][x];
        this.drawFloorOrWall(x, y, tile);
      }
    }

    // 2. Stations
    const localPlayer = snapshot.players.find((p) => p.id === localPlayerId);
    const targetTile = localPlayer?.targetTile ?? null;

    for (const station of snapshot.stations) {
      const isTargeted =
        targetTile !== null && targetTile.x === station.x && targetTile.y === station.y;
      this.drawStation(station, isTargeted, nowMs);
    }

    // 3. Players (with smooth interpolation; disconnected players shown translucent with badge)
    for (const player of snapshot.players) {
      this.drawPlayer(player, player.id === localPlayerId, nowMs);
    }

    // 4. Floating in-world event popups
    this.drawWorldEvents(snapshot, nowMs);
  }

  private drawFloorOrWall(gx: number, gy: number, tile: TileType): void {
    const ctx = this.ctx;
    const px = gx * TILE_PX;
    const py = gy * TILE_PX;

    if (tile === 'wall') {
      ctx.fillStyle = '#3b332f';
      ctx.fillRect(px, py, TILE_PX, TILE_PX);
      ctx.fillStyle = '#4c423d';
      ctx.fillRect(px + 4, py + 4, TILE_PX - 8, TILE_PX - 8);
      return;
    }

    // Warm checkered tile floor
    const even = (gx + gy) % 2 === 0;
    ctx.fillStyle = even ? '#f3e7d3' : '#e6d6bc';
    ctx.fillRect(px, py, TILE_PX, TILE_PX);
    ctx.strokeStyle = 'rgba(120, 90, 60, 0.08)';
    ctx.lineWidth = 1;
    ctx.strokeRect(px + 0.5, py + 0.5, TILE_PX - 1, TILE_PX - 1);
  }

  private drawStation(station: StationState, isTargeted: boolean, nowMs: number): void {
    const ctx = this.ctx;
    const px = station.x * TILE_PX;
    const py = station.y * TILE_PX;
    const s = TILE_PX;

    // Base counter cabinet
    ctx.fillStyle = '#7c5539';
    ctx.fillRect(px + 1, py + 1, s - 2, s - 2);
    ctx.fillStyle = '#c9a074';
    ctx.fillRect(px + 3, py + 3, s - 6, s - 9);
    ctx.fillStyle = '#9c714d';
    ctx.fillRect(px + 3, py + s - 7, s - 6, 5);

    switch (station.type) {
      case 'crate_bun':
      case 'crate_meat':
      case 'crate_cheese':
      case 'crate_lettuce':
      case 'crate_tomato':
      case 'crate_rice':
      case 'crate_nori':
      case 'crate_cucumber':
      case 'crate_tuna':
      case 'crate_dough':
      case 'crate_pepperoni':
      case 'crate_mushroom':
        this.drawCrate(px, py, station.type);
        break;
      case 'chopping_board':
        this.drawChoppingBoard(px, py, station);
        break;
      case 'stove':
        this.drawStove(px, py, station, nowMs);
        break;
      case 'rice_cooker':
        this.drawRiceCooker(px, py, station, nowMs);
        break;
      case 'oven':
        this.drawOven(px, py, station, nowMs);
        break;
      case 'plate_stack':
        this.drawPlateStack(px, py, station.plateCount ?? 0);
        break;
      case 'plate_return':
        this.drawPlateReturn(px, py, station.plateCount ?? 0);
        break;
      case 'sink':
        this.drawSink(px, py, station);
        break;
      case 'serve':
        this.drawServeWindow(px, py, nowMs);
        break;
      case 'trash':
        this.drawTrash(px, py);
        break;
      case 'counter':
        if (station.item) {
          this.drawHeldItem(station.item, px + s / 2, py + s / 2 - 2, 1);
        }
        break;
      default:
        break;
    }

    // Target selection highlight for local player
    if (isTargeted) {
      const pulse = 0.72 + 0.28 * Math.sin(nowMs / 140);
      ctx.save();
      ctx.strokeStyle = `rgba(250, 204, 21, ${pulse.toFixed(2)})`;
      ctx.lineWidth = 4;
      ctx.strokeRect(px + 3, py + 3, s - 6, s - 6);
      ctx.restore();
    }
  }

  private drawCrate(px: number, py: number, type: TileType): void {
    const ctx = this.ctx;
    const s = TILE_PX;

    ctx.fillStyle = '#8b5e34';
    ctx.fillRect(px + 4, py + 4, s - 8, s - 8);
    ctx.fillStyle = '#b07d4f';
    ctx.fillRect(px + 8, py + 8, s - 16, s - 16);

    const map: Record<string, { ing: IngredientType; label: string }> = {
      crate_bun: { ing: 'bun', label: 'バンズ' },
      crate_meat: { ing: 'meat', label: '生肉' },
      crate_cheese: { ing: 'cheese', label: 'チーズ' },
      crate_lettuce: { ing: 'lettuce', label: 'レタス' },
      crate_tomato: { ing: 'tomato', label: 'トマト' },
      crate_rice: { ing: 'rice', label: '生米' },
      crate_nori: { ing: 'nori', label: '海苔' },
      crate_cucumber: { ing: 'cucumber', label: 'キュウリ' },
      crate_tuna: { ing: 'tuna', label: 'マグロ' },
      crate_dough: { ing: 'dough', label: '生地' },
      crate_pepperoni: { ing: 'pepperoni', label: 'ペパロニ' },
      crate_mushroom: { ing: 'mushroom', label: 'マッシュ' },
    };
    const info = map[type];
    if (!info) return;

    this.drawIngredientGraphic(info.ing, 'raw', px + s / 2, py + s / 2 - 5, 0.92);

    ctx.fillStyle = 'rgba(28, 25, 23, 0.85)';
    ctx.fillRect(px + 6, py + s - 18, s - 12, 13);
    ctx.fillStyle = '#fef3c7';
    ctx.font = 'bold 9.5px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(info.label, px + s / 2, py + s - 11.5);
  }

  private drawChoppingBoard(px: number, py: number, station: StationState): void {
    const ctx = this.ctx;
    const s = TILE_PX;

    // Wooden board
    ctx.fillStyle = '#ecd3ad';
    this.roundRect(px + 9, py + 10, s - 18, s - 22, 6);
    ctx.fill();
    ctx.strokeStyle = '#a37b4d';
    ctx.lineWidth = 2;
    ctx.stroke();

    // Small knife icon when empty
    if (!station.item) {
      ctx.save();
      ctx.strokeStyle = '#64748b';
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(px + 20, py + 38);
      ctx.lineTo(px + 42, py + 20);
      ctx.stroke();
      ctx.strokeStyle = '#475569';
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.moveTo(px + 16, py + 42);
      ctx.lineTo(px + 23, py + 35);
      ctx.stroke();
      ctx.restore();
    } else {
      this.drawHeldItem(station.item, px + s / 2, py + s / 2 - 2, 0.96);
      if (
        station.item.kind === 'ingredient' &&
        station.item.state === 'raw' &&
        station.item.chopProgress > 0
      ) {
        this.drawProgressBar(px + 8, py + 4, s - 16, 7, station.item.chopProgress, '#22c55e');
      }
    }
  }

  private drawCookingStatusOverlay(
    px: number,
    py: number,
    state: 'raw' | 'cooked' | 'burnt' | 'chopped',
    cookProgress: number,
    burnProgress: number,
    burnWarning: boolean,
    cookBarColor: string,
    nowMs: number,
  ): void {
    const ctx = this.ctx;
    const s = TILE_PX;

    if (state === 'raw') {
      this.drawProgressBar(px + 8, py + 4, s - 16, 7, cookProgress, cookBarColor);
    } else if (state === 'cooked') {
      if (burnWarning) {
        const flash = Math.sin(nowMs / 85) > 0;
        this.drawProgressBar(
          px + 8,
          py + 4,
          s - 16,
          8,
          burnProgress,
          flash ? '#ef4444' : '#f97316',
        );
        ctx.fillStyle = flash ? '#ef4444' : '#f59e0b';
        ctx.beginPath();
        ctx.arc(px + s - 12, py + 15, 9, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#fff';
        ctx.font = 'bold 12px sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText('!', px + s - 12, py + 15.5);
      } else {
        ctx.fillStyle = '#22c55e';
        ctx.beginPath();
        ctx.arc(px + s - 12, py + 15, 9, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#fff';
        ctx.font = 'bold 11px sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText('✓', px + s - 12, py + 15.5);
      }
    } else if (state === 'burnt') {
      const puff = (nowMs / 350) % 1;
      ctx.fillStyle = `rgba(120, 113, 108, ${(0.7 - puff * 0.6).toFixed(2)})`;
      ctx.beginPath();
      ctx.arc(px + s / 2, py + 16 - puff * 10, 6 + puff * 4, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  private drawStove(px: number, py: number, station: StationState, nowMs: number): void {
    const ctx = this.ctx;
    const s = TILE_PX;

    // Dark stove top
    ctx.fillStyle = '#292524';
    ctx.fillRect(px + 5, py + 5, s - 10, s - 10);

    // Burner ring
    const isCooking =
      station.item?.kind === 'ingredient' &&
      (station.item.state === 'raw' || station.item.state === 'cooked');
    ctx.strokeStyle = isCooking ? '#f97316' : '#57534e';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.arc(px + s / 2, py + s / 2, 20, 0, Math.PI * 2);
    ctx.stroke();

    // Frying pan
    ctx.fillStyle = '#44403c';
    ctx.beginPath();
    ctx.arc(px + s / 2, py + s / 2, 17, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#78716c';
    ctx.lineWidth = 2;
    ctx.stroke();
    // Pan handle
    ctx.fillStyle = '#57534e';
    ctx.fillRect(px + s - 14, py + s / 2 - 3, 10, 6);

    if (station.item && station.item.kind === 'ingredient') {
      this.drawIngredientGraphic(
        station.item.ingredient,
        station.item.state,
        px + s / 2,
        py + s / 2,
        0.92,
      );
      this.drawCookingStatusOverlay(
        px,
        py,
        station.item.state,
        station.item.cookProgress,
        station.item.burnProgress,
        Boolean(station.burnWarning),
        '#f59e0b',
        nowMs,
      );
    }
  }

  private drawRiceCooker(px: number, py: number, station: StationState, nowMs: number): void {
    const ctx = this.ctx;
    const s = TILE_PX;

    // Counter pad
    ctx.fillStyle = '#334155';
    this.roundRect(px + 6, py + 6, s - 12, s - 12, 10);
    ctx.fill();

    // Outer white metallic rice cooker body
    ctx.fillStyle = '#e2e8f0';
    ctx.beginPath();
    ctx.arc(px + s / 2, py + s / 2 + 1, 21, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#64748b';
    ctx.lineWidth = 2;
    ctx.stroke();

    // Inner pot rim
    ctx.fillStyle = '#1e293b';
    ctx.beginPath();
    ctx.arc(px + s / 2, py + s / 2 + 1, 15, 0, Math.PI * 2);
    ctx.fill();

    // Status LED on front of cooker
    const item = station.item?.kind === 'ingredient' ? station.item : null;
    let ledColor = '#64748b';
    if (item?.state === 'raw') ledColor = '#f97316';
    else if (item?.state === 'cooked') ledColor = station.burnWarning ? '#ef4444' : '#22c55e';
    else if (item?.state === 'burnt') ledColor = '#1c1917';

    ctx.fillStyle = ledColor;
    ctx.beginPath();
    ctx.arc(px + s / 2, py + s - 10, 3.2, 0, Math.PI * 2);
    ctx.fill();

    if (item) {
      this.drawIngredientGraphic(item.ingredient, item.state, px + s / 2, py + s / 2 + 1, 0.9);
      // Soft steam puff while cooking/cooked
      if (item.state === 'raw' || item.state === 'cooked') {
        const puff = (nowMs / 420) % 1;
        ctx.fillStyle = `rgba(255, 255, 255, ${(0.55 - puff * 0.45).toFixed(2)})`;
        ctx.beginPath();
        ctx.arc(px + s / 2 - 4, py + 20 - puff * 10, 4 + puff * 3, 0, Math.PI * 2);
        ctx.fill();
      }
      this.drawCookingStatusOverlay(
        px,
        py,
        item.state,
        item.cookProgress,
        item.burnProgress,
        Boolean(station.burnWarning),
        '#38bdf8',
        nowMs,
      );
    } else {
      ctx.fillStyle = '#cbd5e1';
      ctx.font = 'bold 10px sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('炊飯', px + s / 2, py + s / 2 + 1);
    }
  }

  private drawOven(px: number, py: number, station: StationState, nowMs: number): void {
    const ctx = this.ctx;
    const s = TILE_PX;

    const pizza = station.item?.kind === 'pizza' ? station.item : null;
    const activeHeat = pizza !== null && (pizza.state === 'raw' || pizza.state === 'cooked');

    // Brick pizza oven exterior
    ctx.fillStyle = '#9a3412';
    this.roundRect(px + 4, py + 5, s - 8, s - 10, 8);
    ctx.fill();
    ctx.strokeStyle = '#431407';
    ctx.lineWidth = 2;
    ctx.stroke();

    // Brick accents
    ctx.fillStyle = 'rgba(254, 215, 170, 0.25)';
    ctx.fillRect(px + 8, py + 8, 12, 4);
    ctx.fillRect(px + 25, py + 8, 14, 4);
    ctx.fillRect(px + 44, py + 8, 10, 4);

    // Oven arch window
    const glow = activeHeat ? 0.8 + 0.2 * Math.sin(nowMs / 110) : 0;
    ctx.fillStyle = activeHeat
      ? `rgba(249, 115, 22, ${(0.35 + glow * 0.35).toFixed(2)})`
      : '#1c1917';
    this.roundRect(px + 9, py + 15, s - 18, s - 24, 9);
    ctx.fill();
    ctx.strokeStyle = activeHeat ? '#fb923c' : '#57534e';
    ctx.lineWidth = 2;
    ctx.stroke();

    if (pizza) {
      this.drawPizzaGraphic(pizza.toppings, pizza.state, px + s / 2, py + s / 2 + 2, 0.92);
      this.drawCookingStatusOverlay(
        px,
        py,
        pizza.state,
        pizza.cookProgress,
        pizza.burnProgress,
        Boolean(station.burnWarning),
        '#f97316',
        nowMs,
      );
    } else {
      ctx.fillStyle = '#fed7aa';
      ctx.font = 'bold 9.5px sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('オーブン', px + s / 2, py + s / 2 + 3);
    }
  }

  private drawPlateStack(px: number, py: number, count: number): void {
    const ctx = this.ctx;
    const s = TILE_PX;

    if (count > 0) {
      const visible = Math.min(count, 4);
      for (let i = 0; i < visible; i++) {
        this.drawPlateGraphic(true, [], false, px + s / 2, py + s / 2 + 4 - i * 4, 0.9);
      }
    }
    this.drawCountBadge(px + s - 14, py + 12, `皿${count}`, count > 0 ? '#16a34a' : '#78716c');
  }

  private drawPlateReturn(px: number, py: number, count: number): void {
    const ctx = this.ctx;
    const s = TILE_PX;

    ctx.fillStyle = '#57534e';
    ctx.fillRect(px + 7, py + 7, s - 14, s - 14);
    ctx.strokeStyle = '#fbbf24';
    ctx.setLineDash([4, 3]);
    ctx.lineWidth = 2;
    ctx.strokeRect(px + 9, py + 9, s - 18, s - 18);
    ctx.setLineDash([]);

    if (count > 0) {
      const visible = Math.min(count, 3);
      for (let i = 0; i < visible; i++) {
        this.drawPlateGraphic(false, [], false, px + s / 2, py + s / 2 + 2 - i * 4, 0.85);
      }
      this.drawCountBadge(px + s - 14, py + 12, `汚${count}`, '#b45309');
    } else {
      ctx.fillStyle = '#d6d3d1';
      ctx.font = 'bold 11px sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('返却口', px + s / 2, py + s / 2);
    }
  }

  private drawSink(px: number, py: number, station: StationState): void {
    const ctx = this.ctx;
    const s = TILE_PX;

    // Sink basin
    ctx.fillStyle = '#94a3b8';
    ctx.fillRect(px + 5, py + 5, s - 10, s - 10);
    ctx.fillStyle = '#38bdf8';
    this.roundRect(px + 10, py + 12, s - 20, s - 22, 6);
    ctx.fill();

    // Faucet
    ctx.fillStyle = '#e2e8f0';
    ctx.fillRect(px + s / 2 - 4, py + 5, 8, 9);

    const dirty = station.dirtyCount ?? 0;
    const clean = station.cleanCount ?? 0;
    if (dirty > 0) {
      this.drawPlateGraphic(false, [], false, px + 24, py + 36, 0.62);
      this.drawCountBadge(px + 17, py + 52, `汚${dirty}`, '#b45309');
    }
    if (clean > 0) {
      this.drawPlateGraphic(true, [], false, px + 42, py + 36, 0.62);
      this.drawCountBadge(px + 47, py + 52, `済${clean}`, '#16a34a');
    }
    if (dirty === 0 && clean === 0) {
      ctx.fillStyle = '#0c4a6e';
      ctx.font = 'bold 10px sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('シンク', px + s / 2, py + s / 2 + 4);
    }

    if ((station.washProgress ?? 0) > 0) {
      this.drawProgressBar(px + 8, py + 4, s - 16, 7, station.washProgress ?? 0, '#0ea5e9');
    }
  }

  private drawServeWindow(px: number, py: number, nowMs: number): void {
    const ctx = this.ctx;
    const s = TILE_PX;

    ctx.fillStyle = '#d97706';
    ctx.fillRect(px + 3, py + 3, s - 6, s - 6);
    ctx.fillStyle = '#f59e0b';
    ctx.fillRect(px + 7, py + 7, s - 14, s - 14);

    // Animated belt chevrons
    const shift = ((nowMs / 40) % 16) - 8;
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.45)';
    ctx.lineWidth = 2.5;
    for (let i = -1; i <= 1; i++) {
      const cx = px + s / 2 + i * 14 + shift * 0.4;
      ctx.beginPath();
      ctx.moveTo(cx - 4, py + 18);
      ctx.lineTo(cx + 3, py + s / 2);
      ctx.lineTo(cx - 4, py + s - 18);
      ctx.stroke();
    }

    ctx.fillStyle = '#451a03';
    ctx.font = 'bold 12px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('提供', px + s / 2, py + s / 2);
  }

  private drawTrash(px: number, py: number): void {
    const ctx = this.ctx;
    const s = TILE_PX;

    ctx.fillStyle = '#3f3f46';
    this.roundRect(px + 10, py + 10, s - 20, s - 20, 8);
    ctx.fill();
    ctx.strokeStyle = '#a1a1aa';
    ctx.lineWidth = 2;
    ctx.stroke();

    ctx.fillStyle = '#f4f4f5';
    ctx.font = 'bold 11px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('ゴミ', px + s / 2, py + s / 2);
  }

  private drawPlayer(player: PlayerState, isLocal: boolean, nowMs: number): void {
    const ctx = this.ctx;
    let cur = this.interp.get(player.id);
    if (!cur) {
      cur = { x: player.x, y: player.y, facingX: player.facingX, facingY: player.facingY };
      this.interp.set(player.id, cur);
    } else {
      const alpha = 0.35;
      cur.x += (player.x - cur.x) * alpha;
      cur.y += (player.y - cur.y) * alpha;
      cur.facingX += (player.facingX - cur.facingX) * 0.4;
      cur.facingY += (player.facingY - cur.facingY) * 0.4;
    }

    const cx = cur.x * TILE_PX;
    const cy = cur.y * TILE_PX;
    const workShake = player.connected && player.isWorking ? Math.sin(nowMs / 45) * 3 : 0;

    ctx.save();
    if (!player.connected) {
      ctx.globalAlpha = 0.45;
    }

    // Ground shadow
    ctx.fillStyle = 'rgba(0, 0, 0, 0.25)';
    ctx.beginPath();
    ctx.ellipse(cx, cy + 16, 18, 9, 0, 0, Math.PI * 2);
    ctx.fill();

    // Local player ring
    if (isLocal) {
      ctx.strokeStyle = 'rgba(250, 204, 21, 0.9)';
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.arc(cx, cy + 2, 22, 0, Math.PI * 2);
      ctx.stroke();
    }

    // Chef body
    ctx.fillStyle = player.color;
    ctx.beginPath();
    ctx.arc(cx + workShake, cy, 17, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#fff';
    ctx.lineWidth = 2.5;
    ctx.stroke();

    // Chef hat
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.arc(cx + workShake, cy - 6, 11, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#d6d3d1';
    ctx.lineWidth = 1.5;
    ctx.stroke();

    // Directional eyes
    const fMag = Math.hypot(cur.facingX, cur.facingY) || 1;
    const fx = cur.facingX / fMag;
    const fy = cur.facingY / fMag;
    const perpX = -fy;
    const perpY = fx;
    const eyeBaseX = cx + workShake + fx * 8;
    const eyeBaseY = cy + fy * 8;

    ctx.fillStyle = '#1c1917';
    ctx.beginPath();
    ctx.arc(eyeBaseX + perpX * 4, eyeBaseY + perpY * 4, 2.3, 0, Math.PI * 2);
    ctx.arc(eyeBaseX - perpX * 4, eyeBaseY - perpY * 4, 2.3, 0, Math.PI * 2);
    ctx.fill();

    // Player badge (P1 / P2)
    ctx.fillStyle = '#fff';
    ctx.font = 'bold 10px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(`P${player.slot}`, cx + workShake, cy - 6);

    // Held item in front of player
    if (player.heldItem) {
      const holdX = cx + fx * 22;
      const holdY = cy + fy * 22;
      this.drawHeldItem(player.heldItem, holdX, holdY, 0.88);
    }

    ctx.restore();

    // Reconnecting badge for temporarily disconnected player
    if (!player.connected) {
      ctx.save();
      const badgeW = 66;
      const badgeH = 18;
      const bx = cx - badgeW / 2;
      const by = cy - 36;
      ctx.fillStyle = 'rgba(28, 25, 23, 0.88)';
      this.roundRect(bx, by, badgeW, badgeH, 9);
      ctx.fill();
      ctx.strokeStyle = '#f59e0b';
      ctx.lineWidth = 1.5;
      ctx.stroke();
      ctx.fillStyle = '#fde68a';
      ctx.font = 'bold 10px sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('再接続中...', cx, by + badgeH / 2 + 0.5);
      ctx.restore();
    }
  }

  private drawHeldItem(item: HeldItem, cx: number, cy: number, scale: number): void {
    if (item.kind === 'ingredient') {
      this.drawIngredientGraphic(item.ingredient, item.state, cx, cy, scale);
    } else if (item.kind === 'pizza') {
      this.drawPizzaGraphic(item.toppings, item.state, cx, cy, scale);
    } else {
      this.drawPlateGraphic(item.clean, item.ingredients, Boolean(item.baked), cx, cy, scale);
    }
  }

  private drawIngredientGraphic(
    ingredient: IngredientType,
    state: IngredientItem['state'],
    cx: number,
    cy: number,
    scale: number,
  ): void {
    const ctx = this.ctx;
    ctx.save();
    ctx.translate(cx, cy);
    ctx.scale(scale, scale);

    if (ingredient === 'bun') {
      ctx.fillStyle = '#e8a24a';
      ctx.beginPath();
      ctx.arc(0, 0, 14, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = '#b4691e';
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.fillStyle = '#fef3c7';
      ctx.fillRect(-5, -5, 3, 2);
      ctx.fillRect(3, -4, 3, 2);
      ctx.fillRect(-1, 3, 3, 2);
    } else if (ingredient === 'meat') {
      const fill =
        state === 'burnt' ? '#1c1917' : state === 'cooked' ? '#78350f' : '#dc2626';
      const stroke =
        state === 'burnt' ? '#57534e' : state === 'cooked' ? '#451a03' : '#991b1b';
      ctx.fillStyle = fill;
      ctx.beginPath();
      ctx.ellipse(0, 0, 14, 11, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = stroke;
      ctx.lineWidth = 2;
      ctx.stroke();
      if (state === 'cooked') {
        ctx.strokeStyle = '#451a03';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(-6, -4);
        ctx.lineTo(6, -4);
        ctx.moveTo(-6, 3);
        ctx.lineTo(6, 3);
        ctx.stroke();
      }
    } else if (ingredient === 'cheese') {
      ctx.fillStyle = '#facc15';
      ctx.strokeStyle = '#ca8a04';
      ctx.lineWidth = 2;
      if (state === 'chopped') {
        ctx.fillRect(-11, -8, 22, 16);
        ctx.strokeRect(-11, -8, 22, 16);
      } else {
        ctx.beginPath();
        ctx.moveTo(-12, 9);
        ctx.lineTo(0, -11);
        ctx.lineTo(13, 9);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
      }
    } else if (ingredient === 'lettuce') {
      ctx.fillStyle = state === 'chopped' ? '#4ade80' : '#22c55e';
      ctx.strokeStyle = '#15803d';
      ctx.lineWidth = 2;
      if (state === 'chopped') {
        ctx.fillRect(-11, -6, 10, 6);
        ctx.fillRect(0, -8, 11, 6);
        ctx.fillRect(-7, 2, 14, 6);
      } else {
        ctx.beginPath();
        ctx.arc(0, 0, 13, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      }
    } else if (ingredient === 'tomato') {
      ctx.fillStyle = '#ef4444';
      ctx.strokeStyle = '#991b1b';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(0, 0, state === 'chopped' ? 11 : 12, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      if (state === 'chopped') {
        ctx.fillStyle = '#fca5a5';
        ctx.beginPath();
        ctx.arc(0, 0, 6, 0, Math.PI * 2);
        ctx.fill();
      } else {
        ctx.fillStyle = '#16a34a';
        ctx.fillRect(-3, -12, 6, 4);
      }
    } else if (ingredient === 'rice') {
      if (state === 'burnt') {
        ctx.fillStyle = '#292524';
        ctx.strokeStyle = '#57534e';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(0, 0, 12, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      } else if (state === 'cooked') {
        // Fluffy steamed white rice mound
        ctx.fillStyle = '#ffffff';
        ctx.strokeStyle = '#cbd5e1';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.ellipse(0, 2, 13, 10, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = '#e2e8f0';
        ctx.fillRect(-6, -3, 3, 2);
        ctx.fillRect(2, -4, 3, 2);
        ctx.fillRect(-1, 2, 3, 2);
      } else {
        // Uncooked cream rice grains bag/pile
        ctx.fillStyle = '#fef3c7';
        ctx.strokeStyle = '#d97706';
        ctx.lineWidth = 1.8;
        ctx.beginPath();
        ctx.ellipse(0, 1, 12, 9, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = '#f59e0b';
        ctx.fillRect(-5, -2, 3, 2);
        ctx.fillRect(2, -1, 3, 2);
        ctx.fillRect(-2, 3, 3, 2);
      }
    } else if (ingredient === 'nori') {
      // Dark green-black crisp nori seaweed sheet
      ctx.fillStyle = '#0f2f24';
      ctx.strokeStyle = '#22c55e';
      ctx.lineWidth = 1.6;
      ctx.fillRect(-13, -10, 26, 20);
      ctx.strokeRect(-13, -10, 26, 20);
      ctx.fillStyle = 'rgba(74, 222, 128, 0.22)';
      ctx.fillRect(-10, -5, 20, 2);
      ctx.fillRect(-10, 2, 20, 2);
    } else if (ingredient === 'cucumber') {
      if (state === 'chopped') {
        // 3 sliced cucumber rounds
        const offsets = [
          { x: -6, y: -3 },
          { x: 6, y: -2 },
          { x: 0, y: 5 },
        ];
        for (const o of offsets) {
          ctx.fillStyle = '#15803d';
          ctx.beginPath();
          ctx.arc(o.x, o.y, 6.5, 0, Math.PI * 2);
          ctx.fill();
          ctx.fillStyle = '#bbf7d0';
          ctx.beginPath();
          ctx.arc(o.x, o.y, 4.2, 0, Math.PI * 2);
          ctx.fill();
        }
      } else {
        // Whole elongated cucumber
        ctx.fillStyle = '#16a34a';
        ctx.strokeStyle = '#14532d';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.ellipse(0, 0, 14, 6.5, -0.3, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      }
    } else if (ingredient === 'tuna') {
      if (state === 'chopped') {
        // Neat sashimi strips
        ctx.fillStyle = '#f43f5e';
        ctx.strokeStyle = '#9f1239';
        ctx.lineWidth = 1.5;
        ctx.fillRect(-11, -7, 22, 5.5);
        ctx.strokeRect(-11, -7, 22, 5.5);
        ctx.fillRect(-11, 1, 22, 5.5);
        ctx.strokeRect(-11, 1, 22, 5.5);
        ctx.fillStyle = '#fecdd3';
        ctx.fillRect(-7, -5, 14, 1.5);
        ctx.fillRect(-7, 3, 14, 1.5);
      } else {
        // Whole sashimi tuna block
        ctx.fillStyle = '#e11d48';
        ctx.strokeStyle = '#881337';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.ellipse(0, 0, 14, 9, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        ctx.strokeStyle = '#fda4af';
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(-8, -4);
        ctx.lineTo(-2, 4);
        ctx.moveTo(0, -5);
        ctx.lineTo(6, 4);
        ctx.stroke();
      }
    } else if (ingredient === 'dough') {
      // Pale raw pizza dough disc
      ctx.fillStyle = '#fef08a';
      ctx.strokeStyle = '#ca8a04';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(0, 0, 14, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = '#fef9c3';
      ctx.beginPath();
      ctx.arc(0, 0, 10, 0, Math.PI * 2);
      ctx.fill();
    } else if (ingredient === 'pepperoni') {
      if (state === 'chopped') {
        const coords = [
          { x: -6, y: -3 },
          { x: 6, y: -2 },
          { x: 0, y: 5 },
        ];
        for (const c of coords) {
          ctx.fillStyle = '#b91c1c';
          ctx.strokeStyle = '#7f1d1d';
          ctx.lineWidth = 1.4;
          ctx.beginPath();
          ctx.arc(c.x, c.y, 5.8, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
          ctx.fillStyle = '#fca5a5';
          ctx.fillRect(c.x - 2, c.y - 1, 2, 2);
        }
      } else {
        ctx.fillStyle = '#991b1b';
        ctx.strokeStyle = '#450a0a';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.ellipse(0, 0, 13, 8, -0.25, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = '#fecaca';
        ctx.fillRect(-5, -2, 2.5, 2.5);
        ctx.fillRect(2, 1, 2.5, 2.5);
      }
    } else if (ingredient === 'mushroom') {
      if (state === 'chopped') {
        const coords = [
          { x: -6, y: -2 },
          { x: 6, y: -2 },
          { x: 0, y: 5 },
        ];
        for (const c of coords) {
          ctx.fillStyle = '#92400e';
          ctx.beginPath();
          ctx.arc(c.x, c.y - 1, 5, Math.PI, Math.PI * 2);
          ctx.fill();
          ctx.fillStyle = '#fde68a';
          ctx.fillRect(c.x - 2.2, c.y - 1, 4.4, 4);
        }
      } else {
        // Whole mushroom
        ctx.fillStyle = '#fde68a';
        ctx.fillRect(-4, 1, 8, 9);
        ctx.fillStyle = '#a16207';
        ctx.strokeStyle = '#713f12';
        ctx.lineWidth = 1.8;
        ctx.beginPath();
        ctx.arc(0, 1, 11, Math.PI, Math.PI * 2);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
      }
    }

    ctx.restore();
  }

  private drawPizzaGraphic(
    toppings: ReadonlyArray<IngredientType>,
    state: PizzaItem['state'],
    cx: number,
    cy: number,
    scale: number,
  ): void {
    const ctx = this.ctx;
    ctx.save();
    ctx.translate(cx, cy);
    ctx.scale(scale, scale);

    if (state === 'burnt') {
      ctx.fillStyle = '#1c1917';
      ctx.strokeStyle = '#57534e';
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.arc(0, 0, 15, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.restore();
      return;
    }

    const baked = state === 'cooked';
    const hasTomato = toppings.includes('tomato');
    const hasCheese = toppings.includes('cheese');
    const hasPepperoni = toppings.includes('pepperoni');
    const hasMushroom = toppings.includes('mushroom');

    // Crust rim
    ctx.fillStyle = baked ? '#d97706' : '#fef08a';
    ctx.strokeStyle = baked ? '#92400e' : '#ca8a04';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(0, 0, 15, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    // Inner dough / tomato sauce
    ctx.fillStyle = hasTomato ? (baked ? '#dc2626' : '#ef4444') : '#fef9c3';
    ctx.beginPath();
    ctx.arc(0, 0, 11.5, 0, Math.PI * 2);
    ctx.fill();

    // Cheese layer
    if (hasCheese) {
      ctx.fillStyle = baked ? '#facc15' : '#fef08a';
      ctx.beginPath();
      ctx.arc(0, 0, 9.2, 0, Math.PI * 2);
      ctx.fill();
    }

    // Pepperoni slices
    if (hasPepperoni) {
      ctx.fillStyle = baked ? '#991b1b' : '#dc2626';
      const pts = [
        [-4.5, -3.5],
        [4.5, -3],
        [0, 4.5],
      ];
      for (const [px, py] of pts) {
        ctx.beginPath();
        ctx.arc(px, py, 3, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // Mushroom slices
    if (hasMushroom) {
      ctx.fillStyle = baked ? '#713f12' : '#92400e';
      const pts = [
        [-4.5, -2.5],
        [4.5, -2],
        [0, 4],
      ];
      for (const [mx, my] of pts) {
        ctx.beginPath();
        ctx.arc(mx, my, 2.8, Math.PI, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#fde68a';
        ctx.fillRect(mx - 1.2, my, 2.4, 2.2);
        ctx.fillStyle = baked ? '#713f12' : '#92400e';
      }
    }

    // Subtle basil / slice lines when freshly baked
    if (baked) {
      ctx.strokeStyle = 'rgba(120, 53, 15, 0.45)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(-12, 0);
      ctx.lineTo(12, 0);
      ctx.moveTo(0, -12);
      ctx.lineTo(0, 12);
      ctx.stroke();
    }

    ctx.restore();
  }

  private drawPlateGraphic(
    clean: boolean,
    ingredients: PlateItem['ingredients'],
    baked: boolean,
    cx: number,
    cy: number,
    scale: number,
  ): void {
    const ctx = this.ctx;
    ctx.save();
    ctx.translate(cx, cy);
    ctx.scale(scale, scale);

    // Plate dish
    ctx.fillStyle = clean ? '#f8fafc' : '#d6cfc2';
    ctx.beginPath();
    ctx.arc(0, 0, 18, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = clean ? '#cbd5e1' : '#92400e';
    ctx.lineWidth = 2;
    ctx.stroke();

    ctx.strokeStyle = clean ? '#e2e8f0' : '#a16207';
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.arc(0, 0, 12, 0, Math.PI * 2);
    ctx.stroke();

    if (!clean) {
      // Dirty sauce smudges
      ctx.fillStyle = 'rgba(146, 64, 14, 0.55)';
      ctx.beginPath();
      ctx.arc(-5, -3, 4, 0, Math.PI * 2);
      ctx.arc(5, 4, 5, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
      return;
    }

    if (ingredients.length > 0) {
      const hasSushi = ingredients.some(
        (i) =>
          i.ingredient === 'nori' ||
          i.ingredient === 'rice' ||
          i.ingredient === 'cucumber' ||
          i.ingredient === 'tuna',
      );
      const hasPizza =
        baked ||
        ingredients.some(
          (i) =>
            i.ingredient === 'dough' ||
            i.ingredient === 'pepperoni' ||
            i.ingredient === 'mushroom',
        );

      if (hasSushi) {
        this.drawPlatedSushi(ingredients);
      } else if (hasPizza) {
        const toppings = ingredients
          .filter((i) => i.ingredient !== 'dough')
          .map((i) => i.ingredient);
        this.drawPizzaGraphic(toppings, baked ? 'cooked' : 'raw', 0, 0, 0.92);
      } else {
        this.drawPlatedBurger(ingredients);
      }
    }

    ctx.restore();
  }

  private drawPlatedSushi(ingredients: PlateItem['ingredients']): void {
    const ctx = this.ctx;
    const hasNori = ingredients.some((i) => i.ingredient === 'nori');
    const hasRice = ingredients.some((i) => i.ingredient === 'rice');
    const hasCucumber = ingredients.some((i) => i.ingredient === 'cucumber');
    const hasTuna = ingredients.some((i) => i.ingredient === 'tuna');

    // Complete maki roll visuals (3 neat cut sushi pieces!)
    if (hasNori && hasRice && (hasCucumber || hasTuna)) {
      const pieces = [
        { x: -7, y: -3 },
        { x: 7, y: -3 },
        { x: 0, y: 6 },
      ];
      for (const p of pieces) {
        // Outer nori ring
        ctx.fillStyle = '#0f2f24';
        ctx.beginPath();
        ctx.arc(p.x, p.y, 6.2, 0, Math.PI * 2);
        ctx.fill();
        // White rice ring
        ctx.fillStyle = '#ffffff';
        ctx.beginPath();
        ctx.arc(p.x, p.y, 4.5, 0, Math.PI * 2);
        ctx.fill();
        // Center filling(s)
        if (hasCucumber && hasTuna) {
          ctx.fillStyle = '#22c55e';
          ctx.beginPath();
          ctx.arc(p.x - 1.3, p.y, 2, 0, Math.PI * 2);
          ctx.fill();
          ctx.fillStyle = '#f43f5e';
          ctx.beginPath();
          ctx.arc(p.x + 1.3, p.y, 2, 0, Math.PI * 2);
          ctx.fill();
        } else if (hasCucumber) {
          ctx.fillStyle = '#22c55e';
          ctx.beginPath();
          ctx.arc(p.x, p.y, 2.4, 0, Math.PI * 2);
          ctx.fill();
        } else if (hasTuna) {
          ctx.fillStyle = '#f43f5e';
          ctx.beginPath();
          ctx.arc(p.x, p.y, 2.4, 0, Math.PI * 2);
          ctx.fill();
        }
      }
      return;
    }

    // Partial sushi assembly layers on plate
    if (hasNori) {
      ctx.fillStyle = '#0f2f24';
      ctx.fillRect(-10, -8, 20, 16);
    }
    if (hasRice) {
      ctx.fillStyle = '#ffffff';
      ctx.strokeStyle = '#cbd5e1';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.ellipse(0, 0, 9, 6.5, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }
    if (hasCucumber) {
      ctx.fillStyle = '#22c55e';
      ctx.fillRect(-7, -2.5, 14, 3);
    }
    if (hasTuna) {
      ctx.fillStyle = '#f43f5e';
      ctx.fillRect(-7, 1, 14, 3.5);
    }
  }

  private drawPlatedBurger(ingredients: PlateItem['ingredients']): void {
    const ctx = this.ctx;
    const hasBun = ingredients.some((i) => i.ingredient === 'bun');
    const hasMeat = ingredients.some((i) => i.ingredient === 'meat');
    const hasCheese = ingredients.some((i) => i.ingredient === 'cheese');
    const hasLettuce = ingredients.some((i) => i.ingredient === 'lettuce');
    const hasTomato = ingredients.some((i) => i.ingredient === 'tomato');

    let y = 6;
    if (hasBun) {
      ctx.fillStyle = '#d98a36';
      ctx.beginPath();
      ctx.ellipse(0, y, 12, 5, 0, 0, Math.PI * 2);
      ctx.fill();
      y -= 3;
    }
    if (hasLettuce) {
      ctx.fillStyle = '#4ade80';
      ctx.beginPath();
      ctx.ellipse(0, y, 12, 4, 0, 0, Math.PI * 2);
      ctx.fill();
      y -= 2.5;
    }
    if (hasTomato) {
      ctx.fillStyle = '#ef4444';
      ctx.beginPath();
      ctx.ellipse(0, y, 10, 3.5, 0, 0, Math.PI * 2);
      ctx.fill();
      y -= 2.5;
    }
    if (hasMeat) {
      ctx.fillStyle = '#78350f';
      ctx.beginPath();
      ctx.ellipse(0, y, 11.5, 4.5, 0, 0, Math.PI * 2);
      ctx.fill();
      y -= 3;
    }
    if (hasCheese) {
      ctx.fillStyle = '#facc15';
      ctx.fillRect(-10, y - 2, 20, 4);
      y -= 2.5;
    }
    if (hasBun) {
      ctx.fillStyle = '#f2ae52';
      ctx.beginPath();
      ctx.ellipse(0, y - 1, 12, 6, 0, Math.PI, Math.PI * 2);
      ctx.fill();
      ctx.beginPath();
      ctx.ellipse(0, y - 1, 12, 3.5, 0, 0, Math.PI);
      ctx.fill();
      ctx.fillStyle = '#fef3c7';
      ctx.fillRect(-4, y - 4, 2, 1.5);
      ctx.fillRect(2, y - 4, 2, 1.5);
    }
  }

  private drawProgressBar(
    x: number,
    y: number,
    w: number,
    h: number,
    ratio: number,
    color: string,
  ): void {
    const ctx = this.ctx;
    const clamped = Math.max(0, Math.min(1, ratio));
    ctx.fillStyle = 'rgba(0, 0, 0, 0.65)';
    this.roundRect(x, y, w, h, 3);
    ctx.fill();
    ctx.fillStyle = color;
    this.roundRect(x + 1, y + 1, Math.max(0, (w - 2) * clamped), h - 2, 2);
    ctx.fill();
  }

  private drawCountBadge(cx: number, cy: number, text: string, bg: string): void {
    const ctx = this.ctx;
    ctx.fillStyle = bg;
    this.roundRect(cx - 14, cy - 8, 28, 16, 8);
    ctx.fill();
    ctx.fillStyle = '#fff';
    ctx.font = 'bold 10px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, cx, cy + 0.5);
  }

  private drawWorldEvents(snapshot: GameSnapshot, _nowMs: number): void {
    const ctx = this.ctx;
    for (const evt of snapshot.events) {
      if (evt.x === undefined || evt.y === undefined) continue;
      const ageTicks = snapshot.tick - evt.createdAt;
      if (ageTicks < 0 || ageTicks > 36) continue;
      const progress = ageTicks / 36;
      const alpha = 1 - progress;
      const px = evt.x * TILE_PX;
      const py = evt.y * TILE_PX - 12 - progress * 24;

      ctx.save();
      ctx.globalAlpha = Math.max(0, alpha);
      ctx.font = 'bold 13px sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.lineWidth = 3;
      ctx.strokeStyle = 'rgba(0,0,0,0.8)';
      ctx.strokeText(evt.message, px, py);
      ctx.fillStyle =
        evt.kind === 'serve_success'
          ? '#86efac'
          : evt.kind === 'burnt' || evt.kind === 'serve_fail'
            ? '#fca5a5'
            : '#fde68a';
      ctx.fillText(evt.message, px, py);
      ctx.restore();
    }
  }

  private roundRect(x: number, y: number, w: number, h: number, r: number): void {
    const ctx = this.ctx;
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.lineTo(x + w - r, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + r);
    ctx.lineTo(x + w, y + h - r);
    ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
    ctx.lineTo(x + r, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - r);
    ctx.lineTo(x, y + r);
    ctx.quadraticCurveTo(x, y, x + r, y);
    ctx.closePath();
  }
}
