/* ============================================================
   analysis.js — ROM集計とグラフ用スケールの純粋関数 (M-1 第3切り出し)

   A-3診断で角度スパイクと欠損が支配的であることが実測されているため、
   集計は「素の min/max を隠さず残しつつ、有効率・中央値・p5–p95 の
   頑健ROMと孤立スパイク疑いを併記する」形にする。値を黙って除去は
   しない（疑いは注記として見せるだけ）。

   classic script として読み込まれる前提で、ブラウザではグローバル関数、
   Node（テスト）では module.exports で公開する（pose-math.js と同じ方式）。
============================================================ */

/* --- パーセンタイル（線形補間、numpy の既定と同じ type 7） --- */
function _percentile(sortedValues, p) {
    if (!Array.isArray(sortedValues) || sortedValues.length === 0) return null;
    if (sortedValues.length === 1) return sortedValues[0];
    const rank = (p / 100) * (sortedValues.length - 1);
    const lo = Math.floor(rank);
    const hi = Math.ceil(rank);
    if (lo === hi) return sortedValues[lo];
    return sortedValues[lo] + (sortedValues[hi] - sortedValues[lo]) * (rank - lo);
}

/* --- 孤立スパイク疑いの判定 ---
   values はフレーム列に整列した角度配列（欠損は null）。
   対象点が前後フレームの両方から大きく外れ、かつ前後同士は近い場合に
   「単独で飛んで戻った」孤立スパイク疑いとみなす。
   高速動作の実ピークは複数フレームかけて戻るため、この条件には
   当たりにくい。境界フレームは前後が揃わないので疑いにしない。
   あくまで注記用ヒューリスティックであり、値の除去には使わない。 */
const _SPIKE_JUMP_DEG = 25;   // 前後それぞれとの差がこれ以上
const _SPIKE_RETURN_DEG = 12; // 前後同士の差がこれ以下（戻っている）

function _isIsolatedSpike(values, idx) {
    const v = values[idx];
    if (v == null || !Number.isFinite(v)) return false;
    const prev = values[idx - 1];
    const next = values[idx + 1];
    if (prev == null || next == null) return false;
    if (!Number.isFinite(prev) || !Number.isFinite(next)) return false;
    return Math.abs(v - prev) >= _SPIKE_JUMP_DEG &&
           Math.abs(v - next) >= _SPIKE_JUMP_DEG &&
           Math.abs(prev - next) <= _SPIKE_RETURN_DEG;
}

/* --- 1関節分のROM要約 ---
   frames: compactFrame 配列（t と a を持つ）
   戻り値: 有効率・素の min/max/ROM/平均に加え、中央値・p5/p95・頑健ROM・
   min/max の孤立スパイク疑いフラグと発生時刻を含む。 */
function summarizeJoint(frames, jointId) {
    const total = frames.length;
    const aligned = new Array(total); // フレーム整列（スパイク判定用）
    const valid = [];
    let min = Infinity, max = -Infinity, tMin = null, tMax = null;
    let minIdx = -1, maxIdx = -1, sum = 0;

    for (let i = 0; i < total; i++) {
        const frame = frames[i];
        const v = frame && frame.a ? frame.a[jointId] : null;
        if (v == null || !Number.isFinite(v)) { aligned[i] = null; continue; }
        aligned[i] = v;
        valid.push(v);
        sum += v;
        if (v < min) { min = v; tMin = frame.t; minIdx = i; }
        if (v > max) { max = v; tMax = frame.t; maxIdx = i; }
    }

    const count = valid.length;
    if (count === 0) {
        return {
            count: 0, coverage: total > 0 ? 0 : null,
            min: null, max: null, rom: null, mean: null, median: null,
            p5: null, p95: null, robustRom: null,
            tMin: null, tMax: null, minSpike: false, maxSpike: false,
        };
    }

    const sorted = [...valid].sort((a, b) => a - b);
    const p5 = _percentile(sorted, 5);
    const p95 = _percentile(sorted, 95);
    return {
        count,
        coverage: total > 0 ? count / total : null,
        min, max, rom: max - min,
        mean: sum / count,
        median: _percentile(sorted, 50),
        p5, p95, robustRom: p95 - p5,
        tMin, tMax,
        minSpike: _isIsolatedSpike(aligned, minIdx),
        maxSpike: _isIsolatedSpike(aligned, maxIdx),
    };
}

/* --- 全関節のROM要約（computeROM の実体） --- */
function computeRomSummary(frames, joints) {
    return joints.map(j => ({ id: j.id, name: j.name, ...summarizeJoint(frames, j.id) }));
}

/* --- 微分グラフ用の頑健スケール ---
   窓内最大値でスケールを決めるとスパイク1点で波形が潰れるため、
   絶対値の p98 を基準にする。範囲外の点は描画側でクリップ表示する。
   p98 が 0（ほぼ静止）の場合は最大値、それも無ければ 1 に倒す。 */
function robustAbsScale(values, p = 98) {
    const abs = [];
    let max = 0;
    for (const v of values) {
        if (v == null || !Number.isFinite(v)) continue;
        const a = Math.abs(v);
        abs.push(a);
        if (a > max) max = a;
    }
    if (abs.length === 0) return 1;
    abs.sort((a, b) => a - b);
    const base = _percentile(abs, p);
    if (base > 0) return base * 1.15;
    return max > 0 ? max * 1.15 : 1;
}

/* --- 時刻基準グラフ窓の開始インデックス ---
   frames は t 昇順（history の不変条件）。endIdx（排他）より前で、
   t >= endTime - windowSec を満たす最初のインデックスを二分探索で返す。
   フレーム番号基準の窓は欠損・VFRで時間軸が歪むため、時刻で切る。 */
function _timeWindowStart(frames, endIdx, endTime, windowSec) {
    const t0 = endTime - windowSec;
    let lo = 0, hi = endIdx;
    while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (frames[mid].t < t0) lo = mid + 1; else hi = mid;
    }
    return lo;
}

/* --- グラフタップ: 最寄り系列の選択 ---
   candidates: [{id, y}]（描画座標系のy）。tapY から thresholdPx 以内で
   最も近い系列の id を返す。範囲外なら null（選択なしでシークのみ）。 */
function pickNearestByY(candidates, tapY, thresholdPx = 28) {
    let best = null, bestDist = Infinity;
    for (const c of candidates) {
        if (!c || !Number.isFinite(c.y)) continue;
        const d = Math.abs(c.y - tapY);
        if (d < bestDist) { bestDist = d; best = c.id; }
    }
    return bestDist <= thresholdPx ? best : null;
}

/* --- グラフ系列構築（M-1第5切り出し） ---
   微分グラフ描画とグラフタップ選択で重複していた系列計算を一本化する。
   _diffSeries は pose-math.js（ブラウザでは先行読み込みのグローバル、
   Node では require）から参照する。 */
const _diffSeriesRef = (typeof _diffSeries !== 'undefined')
    ? _diffSeries
    : require('./pose-math.js')._diffSeries;

function buildDerivativeSeries(frames, jointIds, start, pos, mode) {
    const times = [];
    for (let i = start; i < pos; i++) times.push(frames[i].t);
    const seriesByJoint = {};
    const allValues = [];
    jointIds.forEach(jointId => {
        const angleSeries = [];
        for (let i = start; i < pos; i++) {
            const frame = frames[i];
            angleSeries.push(frame.a ? (frame.a[jointId] ?? null) : null);
        }
        const velocitySeries = _diffSeriesRef(angleSeries, times);
        const series = (mode === 'velocity') ? velocitySeries : _diffSeriesRef(velocitySeries, times);
        seriesByJoint[jointId] = series;
        series.forEach(v => { if (v != null) allValues.push(v); });
    });
    return { times, seriesByJoint, allValues, scale: robustAbsScale(allValues) };
}

/* グラフ座標変換（描画とタップ選択で同じ式を使うための一本化） */
function angleToGraphY(angle, H) {
    return H - (angle / 180) * (H * 0.8) - (H * 0.1);
}

function derivativeToGraphY(v, scale, H) {
    return H / 2 - (v / scale) * (H * 0.45);
}

/* --- 後処理パイプライン（標準手法の組み込み） ---
   mode: 'none'（現行）| 'standard'（補間→Hampel→ゼロ位相Butterworth）
         | 'oneeuro'（One Euro Filter）
   パラメータは合成グラウンドトゥルース検証（tools/validate-synthetic.js）で
   調整した値。実データ評価（B-1）で再調整する前提で、生値は history の a0 に
   保持されるためいつでも戻せる。
   検証結果（2026-12-09）: 標準パイプラインが全シナリオで最良。カットオフは
   4Hzが通常動作で最良だが高速動作で5Hzが上回るため5Hzを採用。One Euroは
   因果フィルタのため高速動作で遅れが大きく、解析用途では標準を推奨する。 */
const _POSTPROCESS_PARAMS = {
    maxGapSec: 0.2,        // これ以下の欠損だけ線形補間（約6フレーム@30fps）
    hampelHalfWindow: 3,
    hampelSigma: 3,
    butterworthCutoffHz: 5,
    oneEuro: { minCutoff: 1.0, beta: 0.05, dCutoff: 1.0 },
};

const _pmRef = (typeof interpolateGaps !== 'undefined')
    ? { interpolateGaps, hampelFilter, butterworthZeroPhase, oneEuroSeries, medianDt }
    : require('./pose-math.js');

function postProcessAngleSeries(values, times, mode) {
    if (mode === 'standard') {
        let v = _pmRef.interpolateGaps(values, times, _POSTPROCESS_PARAMS.maxGapSec);
        v = _pmRef.hampelFilter(v, _POSTPROCESS_PARAMS.hampelHalfWindow, _POSTPROCESS_PARAMS.hampelSigma);
        const dt = _pmRef.medianDt(times);
        if (dt) v = _pmRef.butterworthZeroPhase(v, _POSTPROCESS_PARAMS.butterworthCutoffHz, 1 / dt);
        return v;
    }
    if (mode === 'oneeuro') {
        return _pmRef.oneEuroSeries(values, times, _POSTPROCESS_PARAMS.oneEuro);
    }
    return values.slice();
}

/* frames の a（角度）だけを後処理した新しい配列を返す（他フィールドは共有）。
   グラフ・ROM・CSV の表示系がこれを通す。生データ自体は書き換えない。 */
function applyPostProcessing(frames, jointIds, mode) {
    if (!mode || mode === 'none' || frames.length === 0) return frames;
    const times = frames.map(f => f.t ?? f.time ?? 0);
    const processed = {};
    jointIds.forEach(id => {
        const values = frames.map(f => (f.a && f.a[id] !== undefined) ? f.a[id] : null);
        processed[id] = postProcessAngleSeries(values, times, mode);
    });
    return frames.map((f, i) => {
        const a = Object.assign({}, f.a);
        jointIds.forEach(id => { a[id] = processed[id][i]; });
        return Object.assign({}, f, { a });
    });
}

if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
        _percentile, _isIsolatedSpike, _SPIKE_JUMP_DEG, _SPIKE_RETURN_DEG,
        summarizeJoint, computeRomSummary, robustAbsScale, _timeWindowStart, pickNearestByY, buildDerivativeSeries, angleToGraphY, derivativeToGraphY, postProcessAngleSeries, applyPostProcessing, _POSTPROCESS_PARAMS,
    };
}
