# KANSETSU-SCOPE（関節スコープ）

> **ブラウザで動く、動画ベースの関節角度解析ツール**  
> MediaPipe PoseLandmarker + Three.js による 2D/3D 姿勢解析

---

## 概要

ローカル動画をブラウザに読み込むだけで、骨格の 2D/3D 描画・関節角度のグラフ表示・軌跡トレース・可動域(ROM)集計・解析データのエクスポートが行える Web アプリ。

- **インストール不要** — `index.html` をブラウザで開くだけ
- **サーバー不要** — すべての処理はクライアントサイドで完結
- **外部依存は CDN のみ** — Three.js / MediaPipe Tasks API / Font Awesome
- **ビルド不要の素の HTML / CSS / JS 構成**（`index.html` / `style.css` / `app.js` + 純粋ロジックの切り出しモジュール `pose-math.js` / `history.js` / `analysis.js` / `session.js`）。すべて同一フォルダに置けば `index.html` のダブルクリック（`file://`）だけで動作する（ローカルスクリプトは classic script のまま。`<script src>` と `<link>` は CORS 制限を受けないため）

---

## 機能一覧

| 機能 | 説明 |
|---|---|
| 2D 骨格描画 | 動画フレームに骨格・関節ドット・角度ラベルを重ね描き |
| 3D 骨格表示 | world 座標を腰中心ローカル座標に変換して Three.js で描画 |
| 角度グラフ | 最大 3 関節の角度時系列をリアルタイム表示（graph-overlay） |
| 軌跡（Trail） | 指定した関節の 2D/3D 軌跡を描画 |
| A/B リピート | A〜B 点のループ再生。シークバーのハイライト帯をドラッグで編集 |
| 区間保存 | A/B 区間に色を付けて複数保存・クリックで切り替え |
| 解析データ保存 | JSON（骨格・角度データ全体＋設定・A/B・区間・キャリブレーション等のセッション情報） / CSV（角度＋関節ごとの信頼性列） |
| セッション復元 | 保存した JSON を読み込むと、履歴だけでなく設定・区間・キャリブレーションも復元される（モデル選択は表示のみ復元し自動適用はしない） |
| 動画録画 | 2D 合成 / 3D 独立を MP4 または WebM で録画 |
| GIF 出力 | A/B 区間のスケルトンアニメを gif.js で書き出し |
| PNG 保存 | 現在フレームの 2D 合成画面を PNG で保存 |
| モデル切替 | Lite / Full / Heavy を実行時に切替可能 |
| EMA スムージング | 2D・3D 座標それぞれに独立した指数移動平均フィルタ |
| ROM レポート | 関節ごとの最小・最大・可動域(ROM)・平均角度・発生時刻に加え、有効率・中央値・p5–p95 の頑健ROM・孤立スパイク疑い注記を集計。全体 / A-B 区間 / 保存済み区間から範囲選択、CSV 出力可 |
| グラフタップ選択 | 角度グラフをタップすると最寄りの線の関節を選択し、その時刻へシーク |
| キーボード操作 | メニュー・モーダルはボタン化され Tab / Enter / Space / Esc で操作可能。ピンチズームも許可 |
| 角速度・角加速度グラフ | 角度グラフを「角度／角速度／角加速度」に切替表示。隣接フレーム差分（有限差分）で算出、AB ジャンプ等の不連続点は自動でスキップ。表示窓は直近5秒の時刻基準、微分グラフは p98 頑健スケール＋範囲外マーカー付き |
| 実寸(cm)キャリブレーション | 動画上の2点をクリックし実測cmを入力 → px/cm 比を保持 |
| 距離計測(cm) | キャリブレーション後、任意の2点間を実寸cmに換算して表示 |

---

## 使い方

### 基本ワークフロー

```
1. ブラウザで index.html を開く（推奨：ローカルサーバー経由）
2. 「動画を開く」でローカル動画ファイルを選択
3. MediaPipe が自動初期化され、最初のフレームを解析
4. ▶ 再生ボタン → 骨格が動画に追従して描画される
5. サイドバーの 👁 ボタン → グラフにその関節を追加
6. サイドバーの 〜 ボタン → その関節の軌跡を描画
```

### A/B リピート

```
A ボタン → 現在位置を A 点にセット（シークバーに黄色マーカー）
B ボタン → 現在位置を B 点にセット（シークバーに青色マーカー）

シークバーのハイライト帯：
  左端ドラッグ → A 点を移動
  右端ドラッグ → B 点を移動
  中央ドラッグ → 区間ごと移動

🔖 ボタン → 現在の A/B 区間をチップとして保存
```

### データの活用

```
データ ▾ → 解析データを保存 (.json)
  骨格・角度データを一括保存。
  次回「解析データを読み込む」で動画がなくても 3D・グラフを再現できる。

データ ▾ → 角度データを CSV で保存
  各フレームの関節角度を Excel / スプレッドシートで開ける形式で出力。

データ ▾ → 可動域(ROM)レポート
  対象範囲（全体 / 現在の A-B 区間 / 保存済み区間）を選択すると、
  関節ごとの 最小・最大・ROM・平均・最小/最大発生時刻 をテーブル表示。
  「CSVでダウンロード」で rom_report_xxx.csv として出力可能。

データ ▾ → 実寸(cm)キャリブレーション
  動画上の基準となる2点をクリック → 実際の距離(cm)を入力。
  以後、距離計測ツールで実寸換算ができるようになる。

データ ▾ → 距離を計測(cm)
  キャリブレーション済みの場合、動画上の任意の2点間を
  実寸cmに換算して表示（要事前キャリブレーション）。
```

### 角度グラフの表示切替

```
グラフ右上のタブ「角度 / 角速度 / 角加速度」で切替可能。
角速度・角加速度は隣接フレームの有限差分（dθ/dt, d²θ/dt²）で算出。
AB ジャンプ・シーク直後など時刻が不連続な箇所は自動的に線を切って表示する。
```

---

## アーキテクチャ

```
動画ファイル
    ↓ URL.createObjectURL
<video> 要素
    ↓ detectForVideo（startRenderLoop / seekAndDetect）
MediaPipe PoseLandmarker
    ↓                            ↓
result.landmarks[0]      result.worldLandmarks[0]
smoothLandmarks (EMA)    convertWorldToLocal → smoothWorldLandmarks (EMA)
    ↓                            ↓
lm（2D 正規化座標）        worldLocal（腰中心ローカル座標）
    ↓                            ↓
draw2D (canvas-2d)         draw3D (Three.js)
update2DTrail              update3DTrail（シングルトン Line）
    ↓                            ↓
drawGraph (graph-overlay)  animate (OrbitControls)
  ├─ _drawAngleGraph        （angle モード）
  └─ _drawDerivativeGraph   （velocity / accel モード、_diffSeries で有限差分）
    ↓
state.history ← _insertHistoryFrame(compactFrame)  ← 最大 18,000 フレーム（≈10 分 @ 30fps）
                （二分探索挿入・t昇順を維持。単純push ではない ※C-1対応）
```

### 角度計算の流れ

```
worldLocal[pts[0]], worldLocal[pts[1]], worldLocal[pts[2]]
    ↓ calcAngle3D()
3 点から余弦定理で 0〜180°
    ↓ 関節種別補正
肘・膝・股関節: abs(180 - θ)  ← 屈曲角を返す
足首: θ - 90
その他: θ そのまま
```

---

## 技術スタック

| ライブラリ | バージョン | 用途 |
|---|---|---|
| MediaPipe Tasks Vision | 0.10.14 | 姿勢推定（PoseLandmarker） |
| Three.js | r128 | 3D レンダリング |
| OrbitControls | r128 | 3D カメラ操作 |
| Font Awesome | 6.0.0 | アイコン |
| gif.js | 0.2.0 | GIF 書き出し（動的ロード） |

> **Three.js r128 について**: `examples/js/` グローバルスクリプト方式の最後の安定世代。r152 以降は ES Modules 専用のため、ビルドステップなしの単一ファイル構成では r128 または r150 が上限。

---

## プロジェクト構成

```
ks-analysis-tool/
├── index.html          # HTML 構造のみ（<link>/<script src> で分離ファイルを参照）
├── style.css           # 全スタイル
├── app.js              # UI・描画・イベント等の本体ロジック
├── pose-math.js        # 純粋ロジック: 角度計算・EMA・信頼性判定（Nodeテスト対象）
├── history.js          # 純粋ロジック: 履歴の二分探索挿入（Nodeテスト対象）
├── analysis.js         # 純粋ロジック: ROM集計・頑健統計・グラフ補助（Nodeテスト対象）
├── session.js          # 純粋ロジック: セッション保存/復元・import検証（Nodeテスト対象）
├── *.test.js           # Node 標準テストランナーのテスト（上記4モジュール分）
├── README.md           # このファイル
└── STATE.md            # state オブジェクト完全リファレンス＋調査・実装ログ
```

スクリプトの読み込み順は `pose-math.js` → `history.js` → `analysis.js` → `session.js` → `app.js`。
切り出しモジュールはブラウザではグローバル関数として、Node では `module.exports` として同じコードが動く二重方式で、ビルドは不要。

### テスト

```bash
node --test pose-math.test.js history.test.js analysis.test.js session.test.js
```

GitHub Actions でも push / PR ごとに同じテストと構文チェックが走る（`.github/workflows/test.yml`）。

> **分離の経緯**: 元は単一 `index.html`（5000 行超）にすべて内包していたが、
> 差分管理・レビュー容易性のため HTML/CSS/JS の 3 ファイルに分離した。
>
> **`file://` 互換性についての正確な説明（外部レビュー指摘により訂正）**:
> 「このアプリは ES Modules を使っていないので `file://` で動く」という説明は不正確。
> 実際には MediaPipe の読み込みだけ `<script type="module">` で ES Modules を使っている。
> `file://` で問題にならない理由は、その `import` 元が **ローカルファイルではなく
> 外部 CDN の絶対 URL**（`https://cdn.jsdelivr.net/...`）だから。ブラウザが `file://`
> ページ上で拒否するのは「ローカルの相対パスにあるモジュールを `fetch` すること」であり、
> リモート URL への ES Modules import はページの読み込み元（`file://`）に関係なく可能。
> 一方、`app.js` 自体は `<script src="app.js">`（classic script、`type="module"` ではない）
> で読み込んでおり、これは **ローカルファイルの読み込み**なので、もし ES Modules
> （`type="module"`）にしていたら `file://` では動かなかった。ここが本当に守っている境界線。
>
> まとめると：
> - `app.js`（ローカルファイル）→ classic script → `file://` でも読み込める（★ここが肝）
> - MediaPipe（外部 CDN）→ ES Modules → `file://` でも読み込める（ローカル読み込みではないため）
> - つまり「完全にサーバー不要」ではあるが「完全にオフラインで動く」わけではない
>   （MediaPipe / Three.js / Font Awesome / gif.js は起動時にネットワーク接続が必要）

---

## ブラウザ互換性

| ブラウザ | 対応 |
|---|---|
| Chrome 110+ | ✅ 完全対応（推奨） |
| Edge 110+ | ✅ 完全対応 |
| Firefox 120+ | ✅ 対応（MP4 録画は WebM にフォールバック） |
| Safari 16+ (macOS) | ⚠️ 部分対応（captureStream 制限あり） |
| iOS Safari 16+ | ⚠️ 部分対応（再生・解析は動作、録画は制限あり） |

---

## ローカルで開く

```bash
# Python 3
python3 -m http.server 8080

# Node.js
npx serve .
```

`file://` 直接開き（`index.html` ダブルクリック）でも動作する。全ファイルを同一フォルダに置くこと。
ただし完全なオフライン動作ではない点に注意（下記「外部依存について」参照）。

### 外部依存について

このツールは「サーバー不要」だが「完全オフライン」ではない。起動時に以下へのネットワーク接続が必要：

| ライブラリ | 用途 | 読み込み方式 |
|---|---|---|
| MediaPipe Tasks Vision | 骨格推定 | `type="module"` (CDN, jsdelivr) |
| Three.js r128 | 3D描画 | classic script (CDN, cdnjs) |
| OrbitControls | 3Dカメラ操作 | classic script (CDN, jsdelivr) |
| Font Awesome | アイコン | CSS (CDN, cdnjs) |
| gif.js | GIFエクスポート | 実行時に動的読み込み |
| MediaPipe モデルファイル(.task) | 姿勢推定モデル本体 | Google Cloud Storage |

完全オフライン環境で使う場合は、これらすべてをローカルにミラーしてパスを書き換える必要がある。

---

## 既知の制限・注意点

- **history 肥大化**: 18,000 フレーム（≈10 分）を超えると古いデータを削除する。削除済み範囲は ROM レポートと書き出し JSON に明示されるが、長時間解析では注意
- **Three.js 読込失敗時**: CDN に届かない場合は 3D 表示だけが無効化され、2D・グラフ・解析・書き出しはそのまま使える
- **MediaPipe GPU**: 環境によって GPU delegate が失敗する場合あり。その場合 `"CPU"` にフォールバック
- **録画 API**: `captureStream()` は Safari で未対応または制限あり
- **ファイル構成**: `index.html` / `style.css` / `app.js` / `pose-math.js` / `history.js` / `analysis.js` / `session.js` は必ず同一フォルダに置く。1 つだけ移動・共有すると動作しない
- **実寸キャリブレーション**: カメラ距離・角度が変わると再キャリブレーションが必要。正面から撮影していない映像では誤差が大きくなる
- **角速度・角加速度**: 隣接フレーム差分による近似値。フレームレートが低い動画やノイズの多い区間ではEMAスムージング後でも振動しやすい

---

## 開発で知っておくべき実装の決定事項

| 事項 | 内容 |
|---|---|
| `isEmaResetTriggered` のリセットタイミング | `onPoseResults` の最後にまとめてリセット。`convertWorldToLocal` 内でリセットすると `smoothWorldLandmarks` がズレる（Bug-A） |
| Trail シングルトン | `_trailLine` は初期化時に 1 度だけ追加。毎フレーム `Float32Array` を書き換え `setDrawRange` で制御。`clearGroupChildren + new Geometry` は GC カクつきの原因 |
| `seekAndDetect` | `video.currentTime = t` は非同期。`onseeked` を待ってから `detectForVideo` を呼ぶ |
| `abJumping` フラグ | `true` の間は `history.push` のみスキップ。描画は継続する（以前は全体 `return` で骨格が消えていた） |
| `lastVideoTime` との比較 | `renderLoop` 内で同一フレームへの重複検出を防ぐ。MediaPipe は同じタイムスタンプに `landmarks:[]` を返す |
