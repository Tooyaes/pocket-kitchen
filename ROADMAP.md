# ROADMAP — Pocket Kitchen（スマホ版オーバークック）

## 1. 最終ゴール
- スマホ2台・2人協力で遊べるリアルタイム2Dクッキングゲーム（スマホ版オーバークック）を、**Cloudflare Workers + Durable Objects** 上でスリープなし・超低遅延に常時稼働させる。
- GitHub（Publicリポジトリ：`pocket-kitchen`）と Cloudflare を連携し、`main` へのプッシュだけで数十秒で自動デプロイ・バージョンアップできる体制にする。

## 2. 完了済みマイルストーン
- **v1.0**: MVP（ハンバーガー3種・4桁ルームコード・スマホ横持ち・iOS Safariズーム/メモリ対策・切断猶予＆自動再復帰）
- **v1.1**: 全3ステージ（クラシックバーガー／分断カウンター寿司／役割分担ピザ）・1人練習通路・ロビーでのステージ選択同期

---

## 3. v1.2 計画：Cloudflare Workers + Durable Objects 完全移行

### 3-1. 最終ゴール＆方針
- Render（Express + Socket.IO）構成から **Cloudflare Workers + SQLite-backed Durable Objects + Workers Static Assets** へ完全移行し、無料枠でスリープなし＆低遅延プレイを実現する。
- ゲームロジック（`src/shared/*`, `src/engine/kitchenLogic.ts`, `src/engine/gameEngine.ts`）およびスマホ横持ちCanvasクライアント・iOS対策はそのまま維持し、**通信層のみ Socket.IO → 標準 WebSocket（JSONプロトコル）へ刷新**する。

### 3-2. 必須機能（v1.1 の全機能を劣化なく維持）
- 全3ステージ（バーガー／分断カウンター寿司／役割分担ピザ）＆1人練習モード通路開放
- 4桁ルームコード発行・URL共有（`?room=XXXX`）・ホストのステージ選択＆ゲスト画面へのリアルタイム同期
- 永続 `clientId`・切断猶予（ロビー90秒／試合60秒）・自動再復帰・一時切断中の半透明「再接続中」バッジ
- スマホ横持ち3カラムUI・iOS Safariズーム完全抑止・Canvas同サイズ再代入0回ガード・注文HUD差分更新
- `/api/health` エンドポイント（バージョン・稼働確認用）

### 3-3. 技術スタック＆デプロイ構成
- **ランタイム**: Cloudflare Workers（TypeScript）＋ `wrangler.jsonc`（または `wrangler.toml`）
- **静的アセット配信**: Workers Static Assets（Vite ビルド出力 `dist/client` を Workers から直接配信）
- **ルーム＆リアルタイム通信**: SQLite-backed Durable Objects（`new_sqlite_classes` により Workers 無料枠対応・1ルーム＝1 Durable Object、標準 WebSocket＋JSONメッセージ＋クライアント側自動再接続・ハートビート）
- **不要構成の整理**: Express / Socket.IO / `render.yaml` / `Dockerfile` 等の旧Render構成をクリーンに整理し、Cloudflare 1本構成に統一
- **デプロイ・更新**: GitHub 連携（Workers Builds）により `main` へプッシュするだけで自動デプロイ（手元からは `npx wrangler deploy` でも即時反映）

### 3-4. 実装・進行計画（独立ブランチ `v1.2-cloudflare`）
1. **プロジェクト設定刷新**: `wrangler` 設定（Static Assets + `new_sqlite_classes` Durable Object）、`package.json` スクリプト整理（`dev`, `build`, `test`, `deploy`）
2. **サーバー・Durable Object 実装**: `src/worker/index.ts`（HTTP API・ルームコード作成・`/api/ws/:roomCode` へのルーティング）＋ `src/worker/roomDurableObject.ts`（1ルーム管理・ゲームループ・切断猶予・ステージ選択・再戦・WebSocket ブロードキャスト）
3. **クライアント通信層刷新**: `src/client/network.ts` を Socket.IO から標準 WebSocket クライアント（JSONプロトコル・ack/タイムアウト・指数バックオフ自動再接続・`room:rejoin` 自動復帰）へ置き換え
4. **自動テスト＆ローカル検証**: 既存40テスト＋WebSocket/Durable Objectルーム同期・切断復帰テストを全件パスさせ、ビルドエラー0＆ローカル `wrangler dev` でのHTTP/WebSocketスモークチェックを実施
5. **オーナー確認・マージ＆Cloudflare本番デプロイ**: `main` マージ＆プッシュ後、Cloudflare GitHub連携（または `wrangler deploy`）で本番公開・疎通確認

### 3-5. 完了条件
- 型チェック・ビルドがエラー0で完了し、全自動テスト（全3ステージ・調理・WebSocket同期・切断復帰・iOS対策回帰テスト）が全件パスすること
- ローカル `wrangler dev` で2人WebSocket同期＆ステージ選択のスモークチェックが通ること
- オーナー承認後、`main` へマージ＆GitHubプッシュし、Cloudflare Workers 本番URLで稼働確認できること

---

## 4. 今後のバージョンアップ候補（v1.3以降）
- v1.3: PWA化（ホーム画面アイコン・全画面起動）＋効果音（SE/BGM）・ダッシュ機能・ワンタップスタンプ
- v1.4: ★1〜★3評価・Cloudflare D1 を使ったステージ別ハイスコアランキング
