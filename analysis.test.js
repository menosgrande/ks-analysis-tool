/* ============================================================
   analysis.test.js — analysis.js の純粋関数に対する回帰テスト
   実行方法: node --test analysis.test.js
============================================================ */
const test = require('node:test');
const assert = require('node:assert/strict');
const {
    _percentile, _isIsolatedSpike, summarizeJoint, computeRomSummary,
    robustAbsScale, _timeWindowStart,
} = require('./analysis.js');

test('_percentile: 中央値・p5・p95（線形補間）', () => {
    const s = [0, 10, 20, 30, 40];
    assert.equal(_percentile(s, 50), 20);
    assert.equal(_percentile(s, 5), 2);
    assert.equal(_percentile(s, 95), 38);
    assert.equal(_percentile(s, 0), 0);
    assert.equal(_percentile(s, 100), 40);
});

test('_percentile: 空配列はnull、1件はその値', () => {
    assert.equal(_percentile([], 50), null);
    assert.equal(_percentile([7], 95), 7);
});

test('_isIsolatedSpike: 飛んで戻る単独点はtrue', () => {
    assert.equal(_isIsolatedSpike([10, 80, 12], 1), true);
});

test('_isIsolatedSpike: 滑らかな山はfalse', () => {
    // 隣接差が小さい通常のピーク（数フレームかけて上がって戻る）
    assert.equal(_isIsolatedSpike([10, 30, 45, 55, 60, 55, 45, 30, 10], 4), false);
    // 段差が大きい対称ピークは単独スパイクと区別できないため疑いになる（注記のみで値は保持）
    assert.equal(_isIsolatedSpike([10, 40, 80, 40, 10], 2), true);
});

test('_isIsolatedSpike: 前後が欠損・境界はfalse', () => {
    assert.equal(_isIsolatedSpike([null, 80, 12], 1), false);
    assert.equal(_isIsolatedSpike([80, 10, 12], 0), false);
    assert.equal(_isIsolatedSpike([10, 12, 80], 2), false);
});

function framesOf(values) {
    return values.map((v, i) => ({ t: i / 30, a: { elbow_r: v } }));
}

test('summarizeJoint: 有効率・中央値・頑健ROM', () => {
    const frames = framesOf([0, 10, 20, 30, 40, null, null, null, null, null]);
    const r = summarizeJoint(frames, 'elbow_r');
    assert.equal(r.count, 5);
    assert.equal(r.coverage, 0.5);
    assert.equal(r.min, 0);
    assert.equal(r.max, 40);
    assert.equal(r.rom, 40);
    assert.equal(r.median, 20);
    assert.equal(r.p5, 2);
    assert.equal(r.p95, 38);
    assert.equal(r.robustRom, 36);
    assert.equal(r.minSpike, false);
    assert.equal(r.maxSpike, false);
});

test('summarizeJoint: スパイクがmaxを決める場合はmaxSpike=true、頑健ROMは膨らまない', () => {
    // 実セッション相当のフレーム数（100件）に単独スパイク1件
    const values = Array.from({ length: 100 }, (_, i) => 10 + (i % 3));
    values[50] = 150;
    const frames = framesOf(values);
    const r = summarizeJoint(frames, 'elbow_r');
    assert.equal(r.max, 150);
    assert.equal(r.maxSpike, true);
    assert.ok(r.robustRom < 20, `robustRom=${r.robustRom}`);
    assert.ok(r.rom > 130, `rom=${r.rom}`);
});

test('summarizeJoint: 全欠損はcount=0で各値null', () => {
    const r = summarizeJoint(framesOf([null, null]), 'elbow_r');
    assert.equal(r.count, 0);
    assert.equal(r.coverage, 0);
    assert.equal(r.min, null);
    assert.equal(r.robustRom, null);
});

test('summarizeJoint: aが無いフレームも欠損として数える', () => {
    const r = summarizeJoint([{ t: 0 }, { t: 0.03, a: { elbow_r: 30 } }], 'elbow_r');
    assert.equal(r.count, 1);
    assert.equal(r.coverage, 0.5);
});

test('computeRomSummary: 関節ごとに要約を返す', () => {
    const frames = [
        { t: 0, a: { elbow_r: 10, knee_r: 20 } },
        { t: 0.03, a: { elbow_r: 30, knee_r: null } },
    ];
    const rows = computeRomSummary(frames, [
        { id: 'elbow_r', name: '右肘' }, { id: 'knee_r', name: '右膝' },
    ]);
    assert.equal(rows[0].name, '右肘');
    assert.equal(rows[0].rom, 20);
    assert.equal(rows[1].coverage, 0.5);
});

test('robustAbsScale: スパイク1点でスケールが潰れない', () => {
    const values = Array.from({ length: 100 }, () => 10).concat([10000]);
    const scale = robustAbsScale(values);
    assert.ok(scale < 100, `scale=${scale}`);
});

test('robustAbsScale: データなしは1、全ゼロは1', () => {
    assert.equal(robustAbsScale([]), 1);
    assert.equal(robustAbsScale([0, 0, null]), 1);
});

test('_timeWindowStart: 直近N秒の開始位置を返す', () => {
    const frames = Array.from({ length: 301 }, (_, i) => ({ t: i / 30 })); // 0..10s
    assert.equal(_timeWindowStart(frames, 301, 10, 5), 150);
    assert.equal(_timeWindowStart(frames, 301, 10, 20), 0);
    assert.equal(_timeWindowStart(frames, 31, 1, 5), 0);
});

test('pickNearestByY: 最も近い系列を選ぶ', () => {
    const { pickNearestByY } = require('./analysis.js');
    const c = [{ id: 'a', y: 10 }, { id: 'b', y: 100 }, { id: 'c', y: 55 }];
    assert.equal(pickNearestByY(c, 52), 'c');
    assert.equal(pickNearestByY(c, 12), 'a');
});

test('pickNearestByY: 閾値外はnull', () => {
    const { pickNearestByY } = require('./analysis.js');
    assert.equal(pickNearestByY([{ id: 'a', y: 10 }], 100), null);
    assert.equal(pickNearestByY([], 50), null);
});

test('buildDerivativeSeries: velocityは角度の微分、accelは2階微分', () => {
    const { buildDerivativeSeries } = require('./analysis.js');
    const frames = [0, 10, 30, 60].map((a, i) => ({ t: i * 0.1, a: { elbow_l: a } }));
    const vel = buildDerivativeSeries(frames, ['elbow_l'], 0, 4, 'velocity');
    assert.deepEqual(vel.times, frames.map(f => f.t));
    assert.equal(vel.seriesByJoint.elbow_l[1], 100);
    assert.equal(vel.seriesByJoint.elbow_l[2], 200);
    const acc = buildDerivativeSeries(frames, ['elbow_l'], 0, 4, 'accel');
    assert.equal(acc.seriesByJoint.elbow_l[2], 1000);
    assert.ok(vel.scale > 0);
});

test('buildDerivativeSeries: 欠損はnullのまま伝播する', () => {
    const { buildDerivativeSeries } = require('./analysis.js');
    const frames = [{ t: 0, a: { elbow_l: 10 } }, { t: 0.1, a: { elbow_l: null } }, { t: 0.2, a: { elbow_l: 30 } }];
    const vel = buildDerivativeSeries(frames, ['elbow_l'], 0, 3, 'velocity');
    assert.deepEqual(vel.seriesByJoint.elbow_l, [null, null, null]);
});

test('angleToGraphY / derivativeToGraphY: 既存の描画式と一致', () => {
    const { angleToGraphY, derivativeToGraphY } = require('./analysis.js');
    assert.equal(angleToGraphY(90, 100), 100 - (90 / 180) * 80 - 10);
    assert.equal(derivativeToGraphY(0, 200, 100), 50);
    assert.equal(derivativeToGraphY(200, 200, 100), 50 - 45);
});

test('postProcessAngleSeries standard: 補間＋スパイク除去＋平滑化', () => {
    const { postProcessAngleSeries } = require('./analysis.js');
    const times = Array.from({ length: 31 }, (_, i) => i / 30);
    const values = times.map((_, i) => 50 + 20 * Math.sin(i / 5));
    values[10] = null; values[11] = null; // 短い欠損
    values[20] += 60; // 孤立スパイク
    const out = postProcessAngleSeries(values, times, 'standard');
    assert.ok(out[10] != null && out[11] != null, '短い欠損が補間される');
    assert.ok(Math.abs(out[20] - (50 + 20 * Math.sin(20 / 5))) < 5, 'スパイクが除去される');
});

test('applyPostProcessing: noneでは元の配列を返し、standardではaだけ差し替える', () => {
    const { applyPostProcessing } = require('./analysis.js');
    const frames = Array.from({ length: 10 }, (_, i) => ({ t: i / 30, a: { elbow_l: 50 }, a0: { elbow_l: 50 } }));
    assert.equal(applyPostProcessing(frames, ['elbow_l'], 'none'), frames);
    const out = applyPostProcessing(frames, ['elbow_l'], 'standard');
    assert.notEqual(out, frames);
    assert.equal(out[0].a0.elbow_l, 50);
    assert.equal(frames[0].a.elbow_l, 50);
});

test('合成検証: ノイズなしでGT一致、標準パイプラインが生値より正確', () => {
    const { buildFrame, groundTruthSeries, angleFromWorld, runScenario } = require('./tools/validate-synthetic.js');
    const gt = groundTruthSeries(5, 30);
    assert.ok(Math.abs(angleFromWorld(buildFrame(gt[3]), 'elbow_l') - gt[3].elbow_l) < 1e-6);
    assert.ok(Math.abs(angleFromWorld(buildFrame(gt[3]), 'seg_trunk') - gt[3].seg_trunk) < 1e-6);
    const { results } = runScenario({ sigma: 0.01, spikeRate: 0.02, dropoutRate: 0.02, seed: 7 });
    assert.ok(results.std_bw5.elbow_l < results.raw.elbow_l);
    assert.ok(results.std_bw5.knee_l < results.raw.knee_l);
});
