# Pocket Kitchen（スマホ版オーバークック）

スマホ2台・2人協力で遊べるリアルタイム2Dクッキングゲーム（v1.2）です。  
**Cloudflare Workers + SQLite-backed Durable Objects + Workers Static Assets** 構成により、無料枠でもスリープなし・超低遅延で常時稼働します。

---

## 主な機能（v1.2）

- **全3ステージ & ロビーでのリアルタイムステージ選択同期**
  - **Stage 1：クラシックバーガーキッチン**（シンプル／チーズ／クラシックバーガー）
  - **Stage 2：分断カウンター寿司キッチン**（かっぱ巻／鉄火巻／海鮮ロール・左右分断＆受け渡し協力）
  - **Stage 3：役割分担ピザキッチン**（マルゲリータ／ペパロニ／ベジタブルピザ・オーブン焼き＆分業）
  - ホストが選んだステージはゲスト画面へリアルタイム同期され、1人練習モードでは分断カウンターの通路が自動開放されます。
- **4桁ルームコード & URL共有リンク & 切断復帰**
  - 4桁ルームコードと `?room=XXXX` 共有リンクを発行（ワンタップコピー対応）
  - 永続 `clientId` による切断猶予（ロビー90秒・試合中60秒）と、指数バックオフ自動再接続＆自動 `room:rejoin`（座標・持ち物・スコア維持）に対応
- **Cloudflare Workers + Durable Objects（1ルーム = 1 DO）**
  - 標準 WebSocket（JSONプロトコル・`reqId` ack・ping/pong ハートビート）で 20Hz 権威ゲームループを同期
  - `new_sqlite_classes` マイグレーションにより Cloudflare Workers 無料枠で利用可能
  - Vite ビルド済み静的クライアントを Workers Static Assets から直接配信
- **スマホ横持ち（ランドスケープ）最適化 UI & iOS Safari 対策**
  - 横持ち3カラム構成（左：仮想ジョイスティック / 中央：Canvas / 右：`持つ/置く`・`切る/洗う` ボタン、マルチタッチ対応）
  - iOS Safari のダブルタップズーム・ピンチズーム抑止、Canvas 同サイズ再代入0回ガード、注文HUD差分更新、PCキーボード操作両対応

---

## 操作方法

| 操作 | スマホ（タッチ） | PC（キーボード） |
| --- | --- | --- |
| 移動 | 左下の仮想ジョイスティック | `W A S D` または 矢印キー |
| 持つ / 置く / 盛り付け / 提供 | 右下の **持つ/置く** ボタン | `Space` |
| 切る（まな板）/ 洗う（シンク） | 右下の **切る/洗う** ボタン（長押し or 連打） | `E` または `Shift`（長押し or 連打） |

---

## アーキテクチャ概要

- **Worker エントリーポイント**（`src/worker/index.ts`）
  - `GET /api/health` — 稼働・バージョン確認 JSON（`version: "1.2.0"`, `runtime: "cloudflare-workers"`）
  - `POST /api/rooms` — 空いている 4桁ルームコードを Durable Object に予約して発行
  - `GET /api/ws/:roomCode` — WebSocket Upgrade リクエストを `KITCHEN_ROOMS.idFromName(roomCode)` の Durable Object へ転送
  - その他すべて — `ASSETS` バインディング（Workers Static Assets / SPA フォールバック）から静的ファイル配信
- **Durable Object**（`src/worker/roomDurableObject.ts` + `src/engine/roomSession.ts`）
  - 1ルーム = 1 `KitchenRoomDO` インスタンス（`wrangler.jsonc` で `new_sqlite_classes` 指定）
  - 最大2人管理、ホスト権限ステージ選択、20Hz `GameEngine` ループ、切断猶予・再復帰、ワンタップ再戦を処理

---

## ローカル開発手順

### 前提条件
- Node.js 20 以上（推奨: Node.js 22+）

### 1. 依存パッケージのインストール
```bash
npm install
```

### 2. ローカル起動（Workers + Static Assets 統合確認・推奨）
```bash
npm run dev
```
フロントエンドを `dist/client` にビルドしたうえで `wrangler dev` を起動します。  
起動後、ブラウザで `http://127.0.0.1:8787` を開いて動作確認できます。

### 3. フロントエンド HMR 開発モード（任意）
2つのターミナルで並行起動すると Vite のホットリロードが使えます（`/api` の HTTP / WebSocket は自動的に `127.0.0.1:8787` へプロキシされます）：
```bash
# ターミナル1: Cloudflare Worker + Durable Object（ポート 8787）
npm run dev:worker

# ターミナル2: Vite 開発サーバー（ポート 5173）
npm run dev:client
```

---

## 自動テスト・型チェック・ビルド確認

```bash
# TypeScript 型チェック
npm run typecheck

# Vitest 自動テスト全件実行（レシピ・調理ロジック・3ステージ・HUD/Canvas・WebSocketルーム同期・切断復帰）
npm test

# クライアント本番ビルド + 型チェック
npm run build

# Cloudflare デプロイのドライラン検証（アカウント認証不要でバンドル・設定を検証）
npm run deploy:dry-run
```

---

## Cloudflare Workers へのデプロイ手順

### 方法 A：GitHub 連携（Cloudflare Workers Builds・推奨）
`main` ブランチへのプッシュだけで自動ビルド＆デプロイできます。

1. Cloudflare ダッシュボードで **Workers & Pages → Create → Import a repository** を選択し、`pocket-kitchen` リポジトリを連携します。
2. ビルド設定を以下のように指定します：
   - **Production branch**: `main`
   - **Build command**: `npm run build`
   - **Deploy command**: `npx wrangler deploy`
3. デプロイ完了後、発行された `https://pocket-kitchen.<your-subdomain>.workers.dev` をスマホ2台で開いてプレイできます（`/api/health` で稼働確認可能）。

### 方法 B：手元から CLI で直接デプロイ
```bash
# 初回のみ Cloudflare ログイン
npx wrangler login

# ビルド＆本番デプロイ
npm run deploy
```

---

## ディレクトリ構成

```text
wrangler.jsonc              # Cloudflare Workers + Static Assets + SQLite DO 設定
src/
├── shared/
│   ├── types.ts            # ゲーム状態・アイテム・設備・スナップショット型定義
│   ├── recipes.ts          # 全3ステージのレシピ定義・判定ロジック
│   ├── stages.ts           # 全3ステージマップ定義・1人練習通路定義
│   └── protocol.ts         # 標準 JSON WebSocket メッセージ型定義
├── engine/
│   ├── kitchenLogic.ts     # 調理ステートマシン（切る・焼く・炊飯・オーブン・皿洗い・提供）
│   ├── gameEngine.ts       # 権威ゲームシミュレーション（移動・衝突・注文・スコア・タイマー）
│   ├── roomSession.ts      # 1ルーム=1DO 向け WebSocket セッション＆切断猶予ロジック
│   └── roomManager.ts      # 純粋ルーム管理ロジック
├── worker/
│   ├── index.ts            # Cloudflare Worker エントリーポイント（/api/health, /api/rooms, /api/ws/:roomCode, ASSETS）
│   └── roomDurableObject.ts# KitchenRoomDO（Durable Object WebSocket アダプタ）
└── client/
    ├── main.ts             # ロビー・ステージ選択・HUD・リザルト・iOSズーム抑止制御
    ├── network.ts          # 標準 WebSocket クライアント（ws/wss自動判定・ack・指数バックオフ再接続・ping/pong）
    ├── renderer.ts         # HTML5 Canvas 2D レンダラー（同サイズ再代入0回ガード・60fps補間）
    ├── ordersHud.ts        # 注文HUD差分更新コントローラ
    ├── input.ts            # マルチタッチ仮想ジョイスティック＆ボタン＋PCキーボード入力
    ├── orientation.ts      # 縦横判定・横画面ロック補助
    └── styles.css          # 横持ち3カラム・タッチ最適化CSS
tests/                      # Vitest 単体・結合テスト一式
```
