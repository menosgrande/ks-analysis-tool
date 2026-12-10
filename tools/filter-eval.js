#!/usr/bin/env node
/* B-1 フィルタ再評価ツール
 *
 * 書き出したセッションJSON（history に w を含むもの）に対して、
 * ランドマーク平滑化の候補（現行EMA / EMA各α / Savitzky-Golay）を
 * 座標レベルで適用し、関節角度の安定性を比較する。
 *
 * 使い方:
 *   node tools/filter-eval.js <session.json> [--joint elbow_l]
 *
 * 指標（関節ごと・候補ごと）:
 *   jitterRMS : 角度系列の2階差分RMS（小さいほど滑らか）
 *   spikes    : 孤立スパイク疑いの件数（analysis.js の判定）
 *   ROM       : 可動域（度）。生値との差が大きい候補は動きを潰している疑い
 *   lag       : 生値系列との相互相関で推定した遅れ（フレーム）
 *
 * 判定の目安: jitter と spikes が下がり、ROM の減少と lag が小さい候補が良い。
 * 採用判断は実データの結果を見て行うこと（STATE方針）。このツール自体は
 * 本体の解析経路を変更しない。
 */
'use strict';
const fs = require('fs');
const path = require('path');
const { calcAngle3D, applySavitzkyGolay, emaSeries, jitterRms,
    interpolateGaps, hampelFilter, butterworthZeroPhase, oneEuroSeries, medianDt } = require(path.join(__dirname, '..', 'pose-math.js'));
const { _isIsolatedSpike, _POSTPROCESS_PARAMS } = require(path.join(__dirname, '..', 'analysis.js'));

// app.js の allJoints と同じ定義（id と pts のみ）
const JOINTS = [
    ['neck', 0, 11, 12], ['spine', 0, 11, 23],
    ['shoulder_l', 13, 11, 23], ['shoulder_r', 14, 12, 24],
    ['elbow_l', 11, 13, 15], ['elbow_r', 12, 14, 16], ['wrist_l', 13, 15, 17], ['wrist_r', 14, 16, 18],
    ['hip_l', 11, 23, 25], ['hip_r', 12, 24, 26], ['knee_l', 23, 25, 27], ['knee_r', 24, 26, 28],
    ['ankle_l', 25, 27, 31], ['ankle_r', 26, 28, 32],
];

function correctAngle(id, a) {
    if (a === null) return null;
    if (id.includes('elbow') || id.includes('knee') || id.includes('hip')) a = Math.abs(180 - a);
    if (id.includes('ankle')) a = a - 90;
    return a;
}

/* 座標系列（ランドマーク×軸）に候補フィルタを適用して角度系列を作る */
function anglesForVariant(frames, variant) {
    const T = frames.length;
    // 座標を [landmark][axis] の系列に展開
    const coords = [];
    for (let lm = 0; lm < 33; lm++) {
        coords.push(['x', 'y', 'z'].map(axis =>
            frames.map(f => (f.w && f.w[lm]) ? f.w[lm][axis] : null)));
    }
    const times = frames.map(f => f.t ?? 0);
    const dt = medianDt(times);
    const smooth = (series) => {
        switch (variant) {
            case 'raw': return series;
            case 'ema0.3': return emaSeries(series, 0.3);
            case 'ema0.5': return emaSeries(series, 0.5);
            case 'ema0.7': return emaSeries(series, 0.7);
            case 'sg5': return applySavitzkyGolay(series, 5);
            case 'sg7': return applySavitzkyGolay(series, 7);
            case 'sg9': return applySavitzkyGolay(series, 9);
            case 'oneeuro': return oneEuroSeries(series, times, { minCutoff: 1.0, beta: 5, dCutoff: 1.0 }); // 座標(m)スケール用。本体の角度レベル適用とはbetaが異なる
            case 'bw5': return dt ? butterworthZeroPhase(series, _POSTPROCESS_PARAMS.butterworthCutoffHz, 1 / dt) : series.slice();
            case 'std': {
                let x = interpolateGaps(series, times, _POSTPROCESS_PARAMS.maxGapSec);
                x = hampelFilter(x, _POSTPROCESS_PARAMS.hampelHalfWindow, _POSTPROCESS_PARAMS.hampelSigma);
                return dt ? butterworthZeroPhase(x, _POSTPROCESS_PARAMS.butterworthCutoffHz, 1 / dt) : x;
            }
            default: throw new Error('unknown variant: ' + variant);
        }
    };
    const smoothed = coords.map(axes => axes.map(smooth));
    const point = (lm, t) => {
        const [x, y, z] = [smoothed[lm][0][t], smoothed[lm][1][t], smoothed[lm][2][t]];
        return (x == null || y == null || z == null) ? null : { x, y, z };
    };
    const out = {};
    for (const [id, a, b, c] of JOINTS) {
        out[id] = Array.from({ length: T }, (_, t) => {
            const p1 = point(a, t), p2 = point(b, t), p3 = point(c, t);
            if (!p1 || !p2 || !p3) return null;
            return correctAngle(id, calcAngle3D(p1, p2, p3));
        });
    }
    return out;
}

function countSpikes(series) {
    let n = 0;
    for (let i = 1; i < series.length - 1; i++) {
        if (_isIsolatedSpike(series, i)) n++;
    }
    return n;
}

function romOf(series) {
    const vals = series.filter(v => v != null);
    if (!vals.length) return null;
    return Math.max(...vals) - Math.min(...vals);
}

/* 生値との相互相関による遅れ推定（-5..+5フレーム、微分系列で比較） */
function estimateLag(raw, variant) {
    const diff = s => s.slice(1).map((v, i) => (v == null || s[i] == null) ? null : v - s[i]);
    const dr = diff(raw), dv = diff(variant);
    let best = null, bestScore = -Infinity;
    for (let lag = -5; lag <= 5; lag++) {
        let sum = 0, n = 0;
        for (let i = 0; i < dr.length; i++) {
            const j = i + lag;
            if (j < 0 || j >= dv.length) continue;
            if (dr[i] == null || dv[j] == null) continue;
            sum += dr[i] * dv[j]; n++;
        }
        if (n > 20 && sum > bestScore) { bestScore = sum; best = lag; }
    }
    return best;
}

function main() {
    const args = process.argv.slice(2);
    const file = args.find(a => !a.startsWith('--'));
    const jointArg = args.includes('--joint') ? args[args.indexOf('--joint') + 1] : null;
    if (!file) {
        console.error('usage: node tools/filter-eval.js <session.json> [--joint elbow_l]');
        process.exit(1);
    }
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    const frames = (data.history || []).filter(f => f && Array.isArray(f.w) && f.w.length === 33);
    if (frames.length < 30) {
        console.error(`world座標を持つフレームが不足しています（${frames.length}件）。動画解析後のセッションJSONを指定してください。`);
        process.exit(1);
    }
    const variants = ['raw', 'ema0.3', 'ema0.5', 'ema0.7', 'sg5', 'sg7', 'sg9', 'oneeuro', 'bw5', 'std'];
    const byVariant = {};
    for (const v of variants) byVariant[v] = anglesForVariant(frames, v);

    const joints = jointArg ? JOINTS.filter(j => j[0] === jointArg) : JOINTS;
    console.log(`frames: ${frames.length} (world座標あり)`);
    for (const [id] of joints) {
        const raw = byVariant.raw[id];
        console.log(`\n== ${id} ==`);
        console.log('variant   jitterRMS  spikes   ROM     ROM差    lag');
        for (const v of variants) {
            const s = byVariant[v][id];
            const jr = jitterRms(s);
            const rom = romOf(s);
            const romRaw = romOf(raw);
            const lag = v === 'raw' ? 0 : estimateLag(raw, s);
            console.log(
                v.padEnd(9),
                (jr == null ? '  -   ' : jr.toFixed(3)).padStart(8),
                String(countSpikes(s)).padStart(7),
                (rom == null ? '  -  ' : rom.toFixed(1)).padStart(7),
                (rom == null || romRaw == null ? '  -  ' : (rom - romRaw).toFixed(1)).padStart(8),
                String(lag == null ? '-' : lag).padStart(5),
            );
        }
    }
    console.log('\n判定の目安: jitterRMSとspikesが下がり、ROM差の減少とlagが小さい候補が良い。');
}

if (require.main === module) main();
module.exports = { anglesForVariant, countSpikes, romOf, estimateLag };
