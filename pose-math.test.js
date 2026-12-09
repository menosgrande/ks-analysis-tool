/* ============================================================
   pose-math.test.js — pose-math.js の純粋関数に対する回帰テスト

   実行方法: node --test pose-math.test.js
   (Node.js 18+ 標準の node:test を使用。外部フレームワーク不要)

   M-1の開発サイクル方針に従い、「設計してから網羅的にテストを書く」
   のではなく、既存の既知の挙動（境界値・エッジケース）を先にテストとして
   固定するところから始める。
============================================================ */
const test = require('node:test');
const assert = require('node:assert/strict');
const { calcAngle3D, _diffSeries, _MAX_DT_GAP, clampEmaAlpha, hasFreshWorld, poseDetectionRate } = require('./pose-math.js');

// isReliablePoint は state.visibilityThreshold をグローバル参照するため、
// テスト実行時は最小限の state をグローバルに用意する。
global.state = { visibilityThreshold: 0.75 };
const { isReliablePoint } = require('./pose-math.js');

test('calcAngle3D: 直角 (90度)', () => {
    const a = { x: 1, y: 0, z: 0 };
    const b = { x: 0, y: 0, z: 0 };
    const c = { x: 0, y: 1, z: 0 };
    assert.ok(Math.abs(calcAngle3D(a, b, c) - 90) < 1e-9);
});

test('calcAngle3D: 直線 (180度)', () => {
    const a = { x: -1, y: 0, z: 0 };
    const b = { x: 0, y: 0, z: 0 };
    const c = { x: 1, y: 0, z: 0 };
    assert.ok(Math.abs(calcAngle3D(a, b, c) - 180) < 1e-9);
});

test('calcAngle3D: 完全に重なった点 (0度)', () => {
    const a = { x: 1, y: 0, z: 0 };
    const b = { x: 0, y: 0, z: 0 };
    const c = { x: 1, y: 0, z: 0 };
    assert.ok(Math.abs(calcAngle3D(a, b, c) - 0) < 1e-9);
});

test('calcAngle3D: null入力はnullを返す', () => {
    assert.equal(calcAngle3D(null, { x: 0, y: 0, z: 0 }, { x: 1, y: 0, z: 0 }), null);
    assert.equal(calcAngle3D({ x: 0, y: 0, z: 0 }, null, { x: 1, y: 0, z: 0 }), null);
    assert.equal(calcAngle3D({ x: 0, y: 0, z: 0 }, { x: 1, y: 0, z: 0 }, null), null);
});

test('calcAngle3D: a===b (ゼロベクトル) はnullを返す (ゼロ除算ガード)', () => {
    const same = { x: 1, y: 1, z: 1 };
    assert.equal(calcAngle3D(same, same, { x: 0, y: 0, z: 0 }), null);
});

test('calcAngle3D: 浮動小数点誤差でcosが1をわずかに超えてもNaNにならない', () => {
    // 数値誤差ガード (Math.max/min) の回帰テスト
    const a = { x: 1e-10, y: 0, z: 0 };
    const b = { x: 0, y: 0, z: 0 };
    const c = { x: 1, y: 0, z: 0 };
    const result = calcAngle3D(a, b, c);
    assert.ok(!Number.isNaN(result));
});

test('isReliablePoint: visibility閾値未満はfalse', () => {
    assert.equal(isReliablePoint({ x: 0.5, y: 0.5, visibility: 0.5 }, null), false);
});

test('isReliablePoint: visibility閾値以上はtrue', () => {
    assert.equal(isReliablePoint({ x: 0.5, y: 0.5, visibility: 0.9 }, null), true);
});

test('isReliablePoint: visibility未定義は1として扱われtrue', () => {
    assert.equal(isReliablePoint({ x: 0.5, y: 0.5 }, null), true);
});

test('isReliablePoint: 画面端(マージン内)はfalse', () => {
    assert.equal(isReliablePoint({ x: 0.005, y: 0.5, visibility: 1 }, null), false);
    assert.equal(isReliablePoint({ x: 0.5, y: 0.995, visibility: 1 }, null), false);
});

test('isReliablePoint: 前フレームからの急激なジャンプはfalse', () => {
    const prev = { x: 0.1, y: 0.1 };
    const p = { x: 0.9, y: 0.9, visibility: 1 };
    assert.equal(isReliablePoint(p, prev), false);
});

test('isReliablePoint: 前フレームがnull(最初のフレーム)はジャンプチェックをスキップ', () => {
    const p = { x: 0.9, y: 0.9, visibility: 1 };
    assert.equal(isReliablePoint(p, null), true);
});

test('_diffSeries: 等間隔の単純な差分 (30fps相当、_MAX_DT_GAP以内)', () => {
    const values = [0, 10, 20, 30];
    const times = [0, 1 / 30, 2 / 30, 3 / 30]; // 実際の動画フレーム間隔を想定
    const result = _diffSeries(values, times);
    assert.equal(result[0], null);
    for (let i = 1; i < result.length; i++) {
        assert.ok(Math.abs(result[i] - 300) < 1e-6); // (10-0)/(1/30) = 300
    }
});

test('_diffSeries: null値を含む区間はnullのまま', () => {
    const values = [0, null, 20];
    const times = [0, 1, 2];
    assert.deepEqual(_diffSeries(values, times), [null, null, null]);
});

test('_diffSeries: dtが不連続(_MAX_DT_GAP超)ならnull (AB/シーク直後の想定)', () => {
    const values = [0, 10];
    const times = [0, _MAX_DT_GAP + 0.1];
    assert.deepEqual(_diffSeries(values, times), [null, null]);
});

test('_diffSeries: dtが0以下(逆行)ならnull', () => {
    const values = [0, 10];
    const times = [1, 1]; // dt = 0
    assert.deepEqual(_diffSeries(values, times), [null, null]);

    const valuesRev = [0, 10];
    const timesRev = [1, 0]; // dt < 0 (逆行シーク相当)
    assert.deepEqual(_diffSeries(valuesRev, timesRev), [null, null]);
});

test('_diffSeries: 空配列', () => {
    assert.deepEqual(_diffSeries([], []), []);
});

/* --- Batch 1: EMA凍結防止・world新鮮さ・検出率 --- */

test('clampEmaAlpha: 0は下限0.05に丸められる（凍結防止）', () => {
    assert.equal(clampEmaAlpha(0), 0.05);
    assert.equal(clampEmaAlpha(-1), 0.05);
});

test('clampEmaAlpha: 範囲内はそのまま、上限は0.95', () => {
    assert.equal(clampEmaAlpha(0.5), 0.5);
    assert.equal(clampEmaAlpha(0.05), 0.05);
    assert.equal(clampEmaAlpha(1), 0.95);
});

test('clampEmaAlpha: 不正値は既定値0.5', () => {
    assert.equal(clampEmaAlpha(NaN), 0.5);
    assert.equal(clampEmaAlpha(undefined), 0.5);
    assert.equal(clampEmaAlpha('abc'), 0.5);
});

test('hasFreshWorld: 有限な座標を持つ点があればtrue', () => {
    assert.equal(hasFreshWorld([{ x: 0, y: 0, z: 0 }]), true);
    assert.equal(hasFreshWorld([null, { x: 0.1, y: 0, z: 0 }]), true);
});

test('hasFreshWorld: null・空・全点null・非有限はfalse', () => {
    assert.equal(hasFreshWorld(null), false);
    assert.equal(hasFreshWorld([]), false);
    assert.equal(hasFreshWorld([null, null]), false);
    assert.equal(hasFreshWorld([{ x: NaN, y: 0, z: 0 }]), false);
    assert.equal(hasFreshWorld('not-array'), false);
});

test('poseDetectionRate: 試行0件はnull（表示しない）', () => {
    assert.equal(poseDetectionRate(0, 0), null);
    assert.equal(poseDetectionRate(undefined, 0), null);
});

test('poseDetectionRate: 検出率を返す', () => {
    assert.equal(poseDetectionRate(100, 0), 1);
    assert.ok(Math.abs(poseDetectionRate(100, 10) - 0.9) < 1e-12);
    assert.equal(poseDetectionRate(50, 50), 0);
});

test('poseDetectionRate: dropがtotalを超えても0未満にならない', () => {
    assert.equal(poseDetectionRate(10, 20), 0);
});

test('boneSegmentLength: 3D距離を返す', () => {
    const { boneSegmentLength } = require('./pose-math.js');
    assert.equal(boneSegmentLength({ x: 0, y: 0, z: 0 }, { x: 3, y: 4, z: 0 }), 5);
    assert.equal(boneSegmentLength(null, { x: 0, y: 0 }), null);
    assert.equal(boneSegmentLength({ x: 1, y: 1, z: 0 }, { x: 1, y: 1, z: 0 }), null);
});

test('medianValue: 奇数・偶数・空', () => {
    const { medianValue } = require('./pose-math.js');
    assert.equal(medianValue([3, 1, 2]), 2);
    assert.equal(medianValue([1, 2, 3, 4]), 2.5);
    assert.equal(medianValue([]), null);
});

test('isBoneConsistent: 基準未確立はtrue、偏差25%超はfalse', () => {
    const { isBoneConsistent } = require('./pose-math.js');
    assert.equal(isBoneConsistent(0.3, null), true);
    assert.equal(isBoneConsistent(0.32, 0.3), true);
    assert.equal(isBoneConsistent(0.45, 0.3), false);
    assert.equal(isBoneConsistent(null, 0.3), true);
});

test('applySavitzkyGolay: 直線は保存され、ノイズは減る', () => {
    const { applySavitzkyGolay, jitterRms } = require('./pose-math.js');
    const ramp = Array.from({ length: 20 }, (_, i) => i * 2);
    const smoothed = applySavitzkyGolay(ramp, 7);
    assert.ok(Math.abs(smoothed[10] - 20) < 1e-9);
    // 決定的な疑似ノイズ（sin合成）でジッタが下がること
    const noisy = ramp.map((v, i) => v + Math.sin(i * 12.9898) * 3);
    assert.ok(jitterRms(applySavitzkyGolay(noisy, 7)) < jitterRms(noisy));
});

test('applySavitzkyGolay: nullを含む窓は元の値を残す', () => {
    const { applySavitzkyGolay } = require('./pose-math.js');
    const s = [1, 2, 3, null, 5, 6, 7, 8, 9];
    const out = applySavitzkyGolay(s, 5);
    assert.equal(out[3], null);
    assert.equal(out[2], 3);
});

test('emaSeries: nullで途切れ、次値から再開する', () => {
    const { emaSeries } = require('./pose-math.js');
    const out = emaSeries([10, 20, null, 40], 0.5);
    assert.deepEqual(out, [10, 15, null, 40]);
});

test('jitterRms: 定数系列は0、不足時はnull', () => {
    const { jitterRms } = require('./pose-math.js');
    assert.equal(jitterRms([5, 5, 5, 5]), 0);
    assert.equal(jitterRms([5, null, 5]), null);
});

test('formatTime: mm:ss形式', () => {
    const { formatTime } = require('./pose-math.js');
    assert.equal(formatTime(0), '00:00');
    assert.equal(formatTime(65), '01:05');
    assert.equal(formatTime(600), '10:00');
});

test('interpolateGaps: 短い欠損だけ線形補間し、長い欠損は残す', () => {
    const { interpolateGaps } = require('./pose-math.js');
    const times = [0, 0.1, 0.2, 0.3, 0.4, 0.5, 1.5, 1.6];
    const out = interpolateGaps([0, null, null, 30, 40, null, null, 80], times, 0.2);
    assert.ok(Math.abs(out[1] - 10) < 1e-9);
    assert.ok(Math.abs(out[2] - 20) < 1e-9);
    assert.equal(out[5], null); // 0.5→1.5 の区間は0.2秒超なので補間しない
    assert.equal(out[6], null);
});

test('hampelFilter: 孤立スパイクを中央値に置換する', () => {
    const { hampelFilter } = require('./pose-math.js');
    const out = hampelFilter([10, 10, 10, 50, 10, 10, 10], 3, 3);
    assert.equal(out[3], 10);
    assert.equal(out[0], 10);
});

test('butterworthZeroPhase: 高周波ノイズを抑え、位相遅れを作らない', () => {
    const { butterworthZeroPhase } = require('./pose-math.js');
    const sr = 30;
    const clean = Array.from({ length: 90 }, (_, i) => 50 + 40 * Math.sin(2 * Math.PI * i / 30));
    const noisy = clean.map((v, i) => v + (i % 2 === 0 ? 3 : -3));
    const out = butterworthZeroPhase(noisy, 6, sr);
    const err = (a) => Math.sqrt(a.reduce((s, v, i) => s + (v - clean[i]) ** 2, 0) / a.length);
    assert.ok(err(out) < err(noisy) / 2, 'ノイズが半分以下に');
    const peakIdx = out.indexOf(Math.max(...out));
    assert.ok(Math.abs(peakIdx - 7) <= 1 || Math.abs(peakIdx - 37) <= 1 || Math.abs(peakIdx - 67) <= 1, 'ピーク位置がずれない');
});

test('oneEuroSeries: 静止時のジッタを抑え、ステップには速く追従する', () => {
    const { oneEuroSeries, jitterRms } = require('./pose-math.js');
    const times = Array.from({ length: 60 }, (_, i) => i / 30);
    const still = times.map((_, i) => 50 + (i % 2 === 0 ? 1.5 : -1.5));
    const outStill = oneEuroSeries(still, times, { minCutoff: 1.0, beta: 0.01, dCutoff: 1.0 });
    assert.ok(jitterRms(outStill) < jitterRms(still) / 3);
    const step = times.map((_, i) => (i < 30 ? 0 : 90));
    const outStep = oneEuroSeries(step, times, { minCutoff: 1.0, beta: 0.01, dCutoff: 1.0 });
    assert.ok(outStep[35] > 80, 'ステップ後5フレームで90%近くまで追従');
});

test('segmentAngleDeg: 鉛直基準の傾き（上向き/下向き・中点）', () => {
    const { segmentAngleDeg } = require('./pose-math.js');
    // y下向き座標: 真下方向のセグメントは down 基準で0°
    assert.ok(Math.abs(segmentAngleDeg({ x: 0, y: 0, z: 0 }, { x: 0, y: 1, z: 0 }, 'down')) < 1e-9);
    // 水平は90°
    assert.ok(Math.abs(segmentAngleDeg({ x: 0, y: 0, z: 0 }, { x: 1, y: 0, z: 0 }, 'down') - 90) < 1e-9);
    // 体幹: 腰中点→肩中点が真上なら up 基準で0°、45°傾けば45°
    const hipMid = [{ x: -0.1, y: 0, z: 0 }, { x: 0.1, y: 0, z: 0 }];
    const shMid = [{ x: -0.1, y: -0.5, z: 0 }, { x: 0.1, y: -0.5, z: 0 }];
    assert.ok(Math.abs(segmentAngleDeg(hipMid, shMid, 'up')) < 1e-9);
    const shLean = [{ x: 0.4, y: -0.5, z: 0 }, { x: 0.6, y: -0.5, z: 0 }];
    assert.ok(Math.abs(segmentAngleDeg(hipMid, shLean, 'up') - 45) < 1e-9);
    assert.equal(segmentAngleDeg({ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 0 }, 'down'), null);
});

test('pickTrackedPoseIndex: 初回は最大人物、以降は腰中心の近さで追跡', () => {
    const { pickTrackedPoseIndex, poseHipCenter } = require('./pose-math.js');
    const mk = (cx, cy, s) => Array.from({ length: 33 }, () => ({ x: cx, y: cy })).map((p, i) =>
        i === 23 ? { x: cx - 0.05 * s, y: cy } : i === 24 ? { x: cx + 0.05 * s, y: cy } :
        i === 11 ? { x: cx - 0.1 * s, y: cy - 0.3 * s } : i === 27 ? { x: cx, y: cy + 0.4 * s } : p);
    const small = mk(0.2, 0.5, 0.5);
    const big = mk(0.7, 0.5, 1.5);
    assert.equal(pickTrackedPoseIndex([small, big], null), 1);
    assert.equal(pickTrackedPoseIndex([big, small], poseHipCenter(small)), 1);
    assert.equal(pickTrackedPoseIndex([], null), -1);
    assert.equal(pickTrackedPoseIndex([small], { x: 0.9, y: 0.9 }), 0);
});
