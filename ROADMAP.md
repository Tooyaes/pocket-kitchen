# ROADMAP — Pocket Kitchen（スマホ版オーバークック）

## 1. 最終ゴール
- スマホ2台・2人協力で遊べるリアルタイム2Dクッキングゲーム（スマホ版オーバークック）を、**Cloudflare Workers + Durable Objects** 上でスリープなし・超低遅延に常時稼働させ、スマホのホーム画面から全画面アプリのように遊べる体験を提供する。
- GitHub（Publicリポジトリ：`pocket-kitchen`）と Cloudflare を連携し、`main` へのプッシュだけで数十秒で自動デプロイ・バージョンアップできる体制を維持する。

## 2. 完了済みマイルストーン
- **v1.0**: MVP（ハンバーガー3種・4桁ルームコード・スマホ横持ち・iOS Safariズーム/メモリ対策・切断猶予＆自動再復帰）
- **v1.1**: 全3ステージ（クラシックバーガー／分断カウンター寿司／役割分担ピザ）・1人練習通路・ロビーでのステージ選択同期
- **v1.2**: Cloudflare Workers + SQLite-backed Durable Objects + Workers Static Assets へ完全移行・本番公開（https://pocket-kitchen.na-to-ko-yu-1899.workers.dev/）

---

## 3. v1.3 計画：PWA対応（ホーム画面アイコン・全画面アプリ起動）

### 3-1. 最終ゴール＆方針
- iPhone（Safari）および Android（Chrome）の両方で「ホーム画面に追加 / アプリをインストール」に対応させ、アプリアイコンからURLバーなしの全画面・横向き優先で快適に起動できるようにする。
- 既存のリアルタイム WebSocket 通信や将来のアップデート反映を絶対に阻害しない、安全で軽量な PWA 構成（追加ライブラリ不要）にする。

### 3-2. 必須機能（標準セット）
1. **Web App Manifest（`public/manifest.webmanifest`）**
   - `name`: `"Pocket Kitchen"`、`short_name`: `"PocketKitchen"`
   - `display`: `"standalone"`、`orientation`: `"landscape"`
   - `start_url`: `"/"`、`scope`: `"/"`、アプリに合わせた `theme_color` / `background_color`
   - `icons`: 192x192 / 512x512（`any` および `maskable`）
2. **オリジナルアプリアイコン一式（`public/icons/`）**
   - バーガー／シェフモチーフの視認性の高いオリジナルアイコンを生成・配置（PNG: 192x192, 512x512, maskable 512x512, iOS用 `apple-touch-icon.png` 180x180、SVGファビコン）
3. **HTML メタタグ対応（`index.html`）**
   - `<link rel="manifest" href="/manifest.webmanifest">`
   - iOS Safari 対応：`apple-mobile-web-app-capable`, `apple-mobile-web-app-status-bar-style`, `apple-mobile-web-app-title`, `apple-touch-icon`, `theme-color`
4. **軽量・安全な Service Worker（`public/sw.js`）＆登録ロジック**
   - `/api/*` や WebSocket Upgrade、非GETリクエストは一切キャッシュせずそのままネットワークへ通す。
   - ナビゲーション（HTML）はネットワーク優先（オフライン時のみフォールバック）＋ `skipWaiting` / `clients.claim` で、デプロイ後の最新版がキャッシュ詰まりせず即座に反映される設計にする。
5. **ロビーの「ホーム画面に追加」小ガイドUI**
   - すでにスタンドアロン（PWA）起動済みのときは自動非表示。
   - ブラウザ通常表示時のみ、ロビー隅にコンパクトな「アプリとして追加」ボタン／案内を表示（Android Chrome で `beforeinstallprompt` が利用可能ならワンタップインストール発火、iOS Safari 等では「共有ボタン → ホーム画面に追加」の短い手順モーダル/パネルを表示）。
   - 横持ちロビーの邪魔にならない省スペース設計。

### 3-3. 技術スタック＆進行計画（独立ブランチ `v1.3-pwa`）
- 既存構成のまま（Vite `public/` 静的アセット＋Cloudflare Workers Static Assets、新規外部依存なし）。
- 実装ステップ：
  1. アイコン生成・`manifest.webmanifest`・`sw.js` 作成と `index.html` メタタグ追加
  2. Service Worker 登録＆ロビーの「アプリとして追加」小ガイド実装（`src/client/pwa.ts` + `main.ts` + `styles.css`）
  3. 自動テスト拡充（manifest 検証・アイコン存在＆サイズ検証・PWA判定/ガイド表示ロジック・`sw.js` の `/api/` 非キャッシュ検証）＋既存43テスト全件パス
  4. `npm run typecheck`, `npm run build`, `npx wrangler deploy --dry-run` および `wrangler dev` での `/manifest.webmanifest` / `/sw.js` / アイコン配信スモークチェック
  5. オーナー承認後 `main` マージ＆GitHubプッシュ（Cloudflare 自動反映）→ スマホ実機でホーム画面追加＆全画面起動確認

### 3-4. 完了条件
- 型チェック・ビルド・`wrangler deploy --dry-run` がエラー0で、既存＋新規PWA自動テストが全件パスすること
- `wrangler dev` スモークチェックで manifest / sw.js / アイコンが正しく配信され、`/api/health` や WebSocket 同期に影響がないこと
- オーナー承認後、`main` へマージ＆GitHubプッシュし、Cloudflare 本番環境でスマホからホーム画面追加＆全画面起動できること

---

## 4. 今後のバージョンアップ候補（v1.4以降）
- v1.4: 効果音（SE/BGM）・ダッシュ機能・連続コンボ・ワンタップスタンプ
- v1.5: ★1〜★3評価・Cloudflare D1 を使ったステージ別ハイスコアランキング
