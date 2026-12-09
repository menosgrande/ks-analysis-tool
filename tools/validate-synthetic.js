#!/usr/bin/env node
/* 合成グラウンドトゥルース検証ツール
 *
 * 既知の関節角度で骨格を順運動学生成し、ノイズ・スパイク・欠損を加えたうえで、
 * 本体の計算経路（calcAngle3D＋後処理候補）の誤差を測る。
 * あわせて孤立スパイク判定のしきい値（precision/recall）を評価する。
 *
 * 注意: これは計算経路とパラメータの妥当性検証であり、MediaPipe自体の
 * 推定精度を測るものではない。実データ評価（B-1）の代替にはならない。
 *
 * 使い方: node tools/validate-synthetic.js
 */
'use strict';
const path = require('path');
const pm = require(path.join(__dirname, '..', 'pose-math.js'));
const an = require(path.join(__dirname, '..', 'analysis.js'));

/* 決定的RNG（mulberry32） */
function mulberry32(seed) {
    return function () {
        seed |= 0; seed = seed + 0x6D2B79F5 | 0;
        let t = Math.imul(seed ^ seed >>> 15, 1 | seed);
        t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
        return ((t ^ t >>> 14) >>> 0) / 4294967296;
    };
}
function gauss(rng) {
    let u = 0, v = 0;
    while (u === 0) u = rng();
    while (v === 0) v = rng();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

const D2R = Math.PI / 180;

/* 順運動学: 報告角度（アプリ表示値）から world ランドマークを構成する。
   肘・膝・股関節は「内角θに対して |180-θ|」が報告値になるよう配置する。 */
function buildFrame(gt) {
    const w = Array.from({ length: 33 }, () => ({ x: 0, y: 0, z: 0 }));
    // 体幹: 腰中点(0,0) → 肩中点は体幹傾斜ぶん傾く（上向き基準）
    const lean = gt.seg_trunk * D2R;
    const shMid = { x: Math.sin(lean) * 0.5, y: -Math.cos(lean) * 0.5, z: 0 };
    w[23] = { x: -0.1, y: 0, z: 0 }; w[24] = { x: 0.1, y: 0, z: 0 };
    w[11] = { x: shMid.x - 0.1, y: shMid.y, z: 0 };
    w[12] = { x: shMid.x + 0.1, y: shMid.y, z: 0 };
    // 左腕: 肩→肘は下向き固定、肘→手首は肘報告角ぶん回転
    const elbow = gt.elbow_l * D2R;
    w[13] = { x: w[11].x, y: w[11].y + 0.3, z: 0 };
    w[15] = { x: w[13].x + 0.28 * Math.sin(elbow), y: w[13].y + 0.28 * Math.cos(elbow), z: 0 };
    // 左脚: 股関節報告角 = 大腿回転 + 体幹傾斜（内角の定義から）になるよう配置
    const hip = (gt.hip_l - gt.seg_trunk) * D2R, knee = gt.knee_l * D2R;
    w[25] = { x: w[23].x + 0.42 * Math.sin(hip), y: w[23].y + 0.42 * Math.cos(hip), z: 0 };
    const shankDir = hip - knee;
    w[27] = { x: w[25].x + 0.42 * Math.sin(shankDir), y: w[25].y + 0.42 * Math.cos(shankDir), z: 0 };
    // 右側は静止（対照）
    w[14] = { x: w[12].x, y: w[12].y + 0.3, z: 0 };
    w[16] = { x: w[14].x, y: w[14].y + 0.28, z: 0 };
    w[26] = { x: w[24].x, y: w[24].y + 0.42, z: 0 };
    w[28] = { x: w[26].x, y: w[26].y + 0.42, z: 0 };
    return w;
}

function groundTruthSeries(n, fps, freqScale) {
    const fs = freqScale || 1;
    const gt = [];
    for (let i = 0; i < n; i++) {
        const t = i / fps;
        gt.push({
            t,
            elbow_l: 70 + 50 * Math.sin(2 * Math.PI * 0.5 * fs * t),
            knee_l: 40 + 35 * Math.sin(2 * Math.PI * 0.4 * fs * t + 1),
            hip_l: 30 + 25 * Math.sin(2 * Math.PI * 0.4 * fs * t + 0.5),
            seg_trunk: 10 + 8 * Math.sin(2 * Math.PI * 0.25 * fs * t),
        });
    }
    return gt;
}

function addNoise(w, sigma, rng) {
    return w.map(p => ({
        x: p.x + gauss(rng) * sigma,
        y: p.y + gauss(rng) * sigma,
        z: p.z + gauss(rng) * sigma,
    }));
}

function angleFromWorld(w, id) {
    const J = { elbow_l: [11, 13, 15], knee_l: [23, 25, 27], hip_l: [11, 23, 25] };
    if (id === 'seg_trunk') {
        return pm.segmentAngleDeg([w[23], w[24]], [w[11], w[12]], 'up');
    }
    const [a, b, c] = J[id];
    const th = pm.calcAngle3D(w[a], w[b], w[c]);
    return th === null ? null : Math.abs(180 - th);
}

function rmse(series, gtSeries) {
    let s = 0, n = 0;
    series.forEach((v, i) => { if (v != null) { s += (v - gtSeries[i]) ** 2; n++; } });
    return n ? Math.sqrt(s / n) : null;
}

function runScenario({ sigma, spikeRate, dropoutRate, seed, freqScale }) {
    const rng = mulberry32(seed);
    const fps = 30, n = 300;
    const gt = groundTruthSeries(n, fps, freqScale);
    const frames = [];
    const spikeFrames = new Set();
    for (let i = 0; i < n; i++) {
        let w = buildFrame(gt[i]);
        w = addNoise(w, sigma, rng);
        if (rng() < spikeRate) {
            const lm = [15, 27, 13, 25][Math.floor(rng() * 4)];
            w[lm] = { x: w[lm].x + 0.18, y: w[lm].y - 0.12, z: w[lm].z };
            spikeFrames.add(i);
        }
        const dropped = rng() < dropoutRate;
        frames.push({ t: gt[i].t, w: dropped ? null : w });
    }
    const times = frames.map(f => f.t);
    const ids = ['elbow_l', 'knee_l', 'hip_l', 'seg_trunk'];
    const raw = {};
    ids.forEach(id => {
        raw[id] = frames.map(f => f.w ? angleFromWorld(f.w, id) : null);
    });

    const variants = {
        raw: v => v.slice(),
        ema0_5: v => pm.emaSeries(v, 0.5),
        sg7: v => pm.applySavitzkyGolay(v, 7),
        oneeuro: v => pm.oneEuroSeries(v, times, an._POSTPROCESS_PARAMS.oneEuro),
    };
    // Butterworth カットオフ掃引（standard の他要素は固定）
    [4, 5, 6, 8, 10].forEach(cut => {
        variants['std_bw' + cut] = v => {
            let x = pm.interpolateGaps(v, times, an._POSTPROCESS_PARAMS.maxGapSec);
            x = pm.hampelFilter(x, 3, 3);
            return pm.butterworthZeroPhase(x, cut, fps);
        };
    });
    // One Euro beta 掃引
    [0.005, 0.01, 0.02, 0.05].forEach(beta => {
        variants['oe_b' + beta] = v => pm.oneEuroSeries(v, times, { minCutoff: 1.0, beta, dCutoff: 1.0 });
    });

    const results = {};
    Object.entries(variants).forEach(([name, fn]) => {
        if (!fn) return;
        results[name] = {};
        ids.forEach(id => { results[name][id] = rmse(fn(raw[id]), gt.map(g => g[id])); });
    });

    // スパイク判定の precision/recall（elbow_l の生系列で評価）
    const spikeEval = {};
    [[20, 8], [25, 12], [30, 12], [25, 16], [20, 12]].forEach(([jump, ret]) => {
        let tp = 0, fp = 0, fn2 = 0;
        const s = raw.elbow_l;
        for (let i = 1; i < s.length - 1; i++) {
            const v = s[i], p = s[i - 1], nx = s[i + 1];
            const flagged = v != null && p != null && nx != null &&
                Math.abs(v - p) >= jump && Math.abs(v - nx) >= jump && Math.abs(p - nx) <= ret;
            const truth = spikeFrames.has(i);
            if (flagged && truth) tp++;
            else if (flagged && !truth) fp++;
            else if (!flagged && truth) fn2++;
        }
        spikeEval[`${jump}/${ret}`] = {
            precision: tp + fp ? +(tp / (tp + fp)).toFixed(2) : null,
            recall: tp + fn2 ? +(tp / (tp + fn2)).toFixed(2) : null,
            tp, fp, fn: fn2,
        };
    });

    return { results, spikeEval, spikeCount: spikeFrames.size };
}

function main() {
    // サニティ: ノイズなしでGTと一致すること
    const gt0 = groundTruthSeries(5, 30);
    const sanity = Math.abs(angleFromWorld(buildFrame(gt0[3]), 'elbow_l') - gt0[3].elbow_l);
    console.log(`sanity (no-noise elbow error): ${sanity.toFixed(6)} deg`);

    const scenarios = [
        { name: '低ノイズ', sigma: 0.005, spikeRate: 0.01, dropoutRate: 0.01, seed: 42 },
        { name: '中ノイズ', sigma: 0.01, spikeRate: 0.02, dropoutRate: 0.02, seed: 7 },
        { name: '高ノイズ', sigma: 0.02, spikeRate: 0.03, dropoutRate: 0.03, seed: 99 },
        { name: '高速動作(4倍速)', sigma: 0.01, spikeRate: 0.02, dropoutRate: 0.02, seed: 7, freqScale: 4 },
    ];
    for (const sc of scenarios) {
        const { results, spikeEval, spikeCount } = runScenario(sc);
        console.log(`\n=== ${sc.name} (sigma=${sc.sigma}m, spikes=${spikeCount}) RMSE[deg] ===`);
        console.log('variant      elbow_l  knee_l  hip_l  seg_trunk  平均');
        Object.entries(results).forEach(([name, r]) => {
            const avg = (r.elbow_l + r.knee_l + r.hip_l + r.seg_trunk) / 4;
            console.log(name.padEnd(12),
                [r.elbow_l, r.knee_l, r.hip_l, r.seg_trunk].map(v => v.toFixed(2).padStart(7)).join(' '),
                avg.toFixed(2).padStart(7));
        });
        console.log('spike判定 (jump/return):', JSON.stringify(spikeEval));
    }
}

if (require.main === module) main();
module.exports = { buildFrame, groundTruthSeries, angleFromWorld, runScenario };
