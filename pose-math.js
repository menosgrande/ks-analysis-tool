/* ============================================================
   pose-math.js — Pose座標・角度・時系列に関する純粋関数群

   M-1（app.js責務分離）の最初の切り出し単位。
   ここに置く関数の選定基準：
     - DOM / Canvas / Three.js に一切触れない
     - state を「読む」ことはあっても、書き換えない
     - 入力が同じなら出力も同じ（テスト可能）

   classic script として index.html から app.js より前に読み込む
   （ES Modules化はしない。file:// 直接オープンでの動作を維持するため。
   README.md の file:// 互換性に関する説明を参照）。

   state はここでは定義しない。isReliablePoint() は実行時に
   グローバルスコープの state.visibilityThreshold を参照するが、
   これは関数「呼び出し時」に評価されるため、app.js と pose-math.js の
   読み込み順序には依存しない（state の宣言は app.js 内にある）。

   将来のReliability/quality情報のデータモデル拡張は、まずこのファイルに
   置く関数群の入出力を「品質メタデータ付き」に拡張することから始める想定。
   ただし今回のM-1初回コミットでは、既存の挙動を一切変えていない
   （関数の中身は app.js からの単純な移動のみ）。
============================================================ */

/* ============================================================
10-b. calcAngle3D (LOCAL ONLY)
ローカル座標の3点から角度を求める
============================================================ */
function calcAngle3D(a, b, c) {
    if (!a || !b || !c) return null;

    // worldLocal 座標は visibility を持たない場合があるため、
    // 呼び出し側の isReliablePoint でフィルタ済みとして visibility チェックは省略
    const ab = { x: a.x - b.x, y: a.y - b.y, z: a.z - b.z };
    const cb = { x: c.x - b.x, y: c.y - b.y, z: c.z - b.z };

    const dot = ab.x * cb.x + ab.y * cb.y + ab.z * cb.z;
    const magAB = Math.sqrt(ab.x**2 + ab.y**2 + ab.z**2);
    const magCB = Math.sqrt(cb.x**2 + cb.y**2 + cb.z**2);

    if (magAB === 0 || magCB === 0) return null;

    // ★ 数値誤差ガード（必須）
    let cos = dot / (magAB * magCB);
    cos = Math.max(-1, Math.min(1, cos));

    return Math.acos(cos) * (180 / Math.PI);
}

function isReliablePoint(p, prev) {
    if (!p) return false;

    const vis = (p.visibility !== undefined && p.visibility !== null)
        ? p.visibility : 1;

    if (vis < state.visibilityThreshold) return false;

    // 画面端ノイズ除去（マージン0.01 = 1%に緩和）
    const margin = 0.01;
    if (p.x < margin || p.x > 1 - margin ||
        p.y < margin || p.y > 1 - margin) return false;

    // 前フレームとの速度チェック（prev が null = 最初のフレームはスキップ）
    if (prev && prev.x !== undefined && prev.y !== undefined) {
        const dx = p.x - prev.x;
        const dy = p.y - prev.y;
        if (dx * dx + dy * dy > 0.25 * 0.25) return false;
    }

    return true;
}

/* --- EMA係数の安全範囲 ---
   EMAは dst = src*a + dst*(1-a) で更新するため、a=0 では初回フレームから
   一切更新されず骨格が凍結する。aが大きいほど生データ寄り（応答が速く
   ブレも拾う）、小さいほど平滑化が強い（ブレは少ないが遅れる）。
   スライダー下限と合わせて、ここで [0.05, 0.95] に丸めて凍結と
   「平滑化なし」の両端を防ぐ。不正値は既定値 0.5 に倒す。 */
const _EMA_ALPHA_MIN = 0.05;
const _EMA_ALPHA_MAX = 0.95;

function clampEmaAlpha(v) {
    const n = Number(v);
    if (!Number.isFinite(n)) return 0.5;
    return Math.min(_EMA_ALPHA_MAX, Math.max(_EMA_ALPHA_MIN, n));
}

/* --- world座標の新鮮さ判定 ---
   world欠落フレームで前回のworld（lastWorldLocal）から角度を再計算して
   記録すると、角度の平坦区間＋復帰時の段差が混入する。記録に使ってよい
   のは「このフレームで得たworld」だけであり、その判定をここに置く。
   3D表示のフォールバックとは分離する（表示は従来通り前回worldでよい）。 */
function hasFreshWorld(world) {
    if (!Array.isArray(world) || world.length === 0) return false;
    return world.some(p => p &&
        Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.z));
}

/* --- completeness: 検出率 ---
   poseTotalCount（検出試行数）と poseDropCount（landmarksが得られなかった
   回数）から検出率を返す。試行0件（import直後等）は null（表示しない）。
   visibilityが高い＝安定ではない（A-3）ため、これは「検出できた割合」
   であって解析値の信頼度そのものではない。 */
function poseDetectionRate(total, drop) {
    const t = Number(total), d = Number(drop);
    if (!Number.isFinite(t) || t <= 0) return null;
    const rate = 1 - (Number.isFinite(d) ? d : 0) / t;
    return Math.min(1, Math.max(0, rate));
}

/* --- 角速度・角加速度: 隣接フレーム差分による有限差分近似 ---
   AB ジャンプ・シーク直後などで時刻が不連続に飛ぶ場合、
   dt が異常値になるためその区間は null にして線を切る。 */
const _MAX_DT_GAP = 0.5; // 秒。これを超える dt は不連続とみなしスキップ

function _diffSeries(values, times) {
    const n = values.length;
    const result = new Array(n).fill(null);
    for (let k = 1; k < n; k++) {
        const v0 = values[k - 1], v1 = values[k];
        if (v0 == null || v1 == null) continue;
        const dt = times[k] - times[k - 1];
        if (dt <= 0 || dt > _MAX_DT_GAP) continue;
        result[k] = (v1 - v0) / dt;
    }
    return result;
}

// Node.js (テスト実行用)・ブラウザ(classic script)の両方で動くようにする。
// ブラウザでは module が未定義なので何もしない。
/* --- 骨長一貫性チェック（world座標側の信頼性補強） ---
   角度は world 座標で計算するが、信頼性判定は 2D ランドマーク側だけだった。
   world 座標では骨の長さ（肩〜肘など）がほぼ一定のはずなので、基準長（中央値）
   から大きく外れたフレームはランドマーク位置自体が崩れているとみなす。
   visibility が高くても world 側が乱れるケース（A-3）を拾うための判定。 */
function boneSegmentLength(p, q) {
    if (!p || !q) return null;
    const dx = p.x - q.x, dy = p.y - q.y, dz = (p.z || 0) - (q.z || 0);
    const len = Math.sqrt(dx * dx + dy * dy + dz * dz);
    return Number.isFinite(len) && len > 0 ? len : null;
}

function medianValue(arr) {
    if (!arr || arr.length === 0) return null;
    const sorted = [...arr].sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/* 基準長が未確立（null）の間は判定しない＝一貫しているとみなす（ブートストラップ期間）。
   基準がある場合は偏差率が threshold を超えたら不整合。 */
function isBoneConsistent(len, refMedian, threshold = 0.25) {
    if (len == null || refMedian == null || refMedian <= 0) return true;
    return Math.abs(len - refMedian) / refMedian <= threshold;
}

/* --- フィルタ候補（B-1再測定用。本体の解析経路には未配線） ---
   STATE方針: フィルタ刷新は実データで評価してから採用する。ここでは評価に
   使う候補フィルタを純粋関数として用意し、tools/filter-eval.js が実セッション
   データに対して現行EMAと比較する。採用時は生値と切替可能にすること。 */

/* Savitzky-Golay 平滑化係数（2次多項式、窓5/7/9）。係数和は1。 */
const _SG_COEFFS = {
    5: [-3, 12, 17, 12, -3].map(v => v / 35),
    7: [-2, 3, 6, 7, 6, 3, -2].map(v => v / 21),
    9: [-21, 14, 39, 54, 59, 54, 39, 14, -21].map(v => v / 231),
};

/* null を含む窓は平滑化せず元の値を残す（欠損区間を跨いで混ぜない）。 */
function applySavitzkyGolay(series, windowSize = 7) {
    const coeffs = _SG_COEFFS[windowSize];
    if (!coeffs) throw new Error(`unsupported SG window: ${windowSize}`);
    const half = Math.floor(windowSize / 2);
    return series.map((v, i) => {
        if (v == null) return null;
        let sum = 0;
        for (let k = -half; k <= half; k++) {
            const x = series[i + k];
            if (x == null) return v; // 窓内に欠損があれば元の値
            sum += coeffs[k + half] * x;
        }
        return sum;
    });
}

/* 系列へのEMA（null は直前値を保持せず null のまま。次に値が来たらそこから再開）。 */
function emaSeries(series, alpha) {
    const a = clampEmaAlpha(alpha);
    let prev = null;
    return series.map(v => {
        if (v == null) { prev = null; return null; }
        prev = prev == null ? v : prev + a * (v - prev);
        return prev;
    });
}

/* ジッタ指標: 2階差分の二乗平均平方根（小さいほど滑らか）。null を跨ぐ箇所は除外。 */
function jitterRms(series) {
    let sum = 0, n = 0;
    for (let i = 1; i < series.length - 1; i++) {
        const a = series[i - 1], b = series[i], c = series[i + 1];
        if (a == null || b == null || c == null) continue;
        const d2 = c - 2 * b + a;
        sum += d2 * d2; n++;
    }
    return n ? Math.sqrt(sum / n) : null;
}

/* --- 時刻表示（M-1第5切り出し: app.js から移動） --- */
function formatTime(s) {
    const m = Math.floor(s / 60);
    const sec = Math.floor(s % 60);
    return `${m.toString().padStart(2, '0')}:${sec.toString().padStart(2, '0')}`;
}

/* --- 標準後処理パイプライン（競合比較で確認した業界標準手法） ---
   研究系ツール（Sports2D/Pose2Sim）の標準は「補間 → フィルタ → 外れ値除去」。
   ブラウザ系では速度適応型の One Euro Filter が定番。ここでは純粋関数として
   実装し、適用は analysis.js の postProcessAngleSeries が担う。
   いずれも null（欠損）を保持し、推測で埋めるのは interpolateGaps の
   明示的な短ギャップ補間のみ。 */

function interpolateGaps(series, times, maxGapSec) {
    const out = series.slice();
    const n = series.length;
    let i = 0;
    while (i < n) {
        if (out[i] != null) { i++; continue; }
        let j = i;
        while (j < n && out[j] == null) j++;
        // [i, j) が null 区間。前後に値があり、欠損時間（区間幅−通常の1フレーム分）が
        // maxGapSec 以下なら線形補間する
        const dt = medianDt(times) || 0;
        if (i > 0 && j < n && (times[j] - times[i - 1] - dt) <= maxGapSec) {
            const v0 = out[i - 1], v1 = out[j];
            const t0 = times[i - 1], t1 = times[j];
            for (let k = i; k < j; k++) {
                out[k] = v0 + (v1 - v0) * ((times[k] - t0) / (t1 - t0));
            }
        }
        i = j;
    }
    return out;
}

function hampelFilter(series, halfWindow, nSigma) {
    const hw = halfWindow ?? 3;
    const ns = nSigma ?? 3;
    const out = series.slice();
    const n = series.length;
    for (let i = 0; i < n; i++) {
        if (series[i] == null) continue;
        const win = [];
        for (let k = Math.max(0, i - hw); k <= Math.min(n - 1, i + hw); k++) {
            if (series[k] != null) win.push(series[k]);
        }
        if (win.length < 3) continue;
        const med = medianValue(win);
        const mad = medianValue(win.map(v => Math.abs(v - med)));
        const sigma = 1.4826 * mad;
        // MAD=0（窓内がほぼ一定）のときは中央値からの逸脱自体を外れ値とみなす
        const threshold = sigma > 0 ? ns * sigma : 0;
        if (Math.abs(series[i] - med) > threshold) out[i] = med;
    }
    return out;
}

/* 2次Butterworth低域通過のゼロ位相適用（前後方向に通す filtfilt 相当）。
   null区間で分割し、連続区間ごとに反射パディングで端効果を抑える。
   短い区間（5点未満）はそのまま返す。 */
function _butterworthCoeffs(cutoffHz, sampleRate) {
    const w = Math.tan(Math.PI * cutoffHz / sampleRate);
    const w2 = w * w;
    const d = 1 + Math.SQRT2 * w + w2;
    return {
        b0: w2 / d, b1: 2 * w2 / d, b2: w2 / d,
        a1: 2 * (w2 - 1) / d, a2: (w2 - Math.SQRT2 * w + 1) / d,
    };
}

function _butterworthPass(x, c) {
    const y = new Array(x.length);
    let x1 = x[0], x2 = x[0], y1 = x[0], y2 = x[0];
    for (let i = 0; i < x.length; i++) {
        const xi = x[i];
        const yi = c.b0 * xi + c.b1 * x1 + c.b2 * x2 - c.a1 * y1 - c.a2 * y2;
        y[i] = yi;
        x2 = x1; x1 = xi; y2 = y1; y1 = yi;
    }
    return y;
}

function butterworthZeroPhase(series, cutoffHz, sampleRate) {
    if (!(sampleRate > 0) || !(cutoffHz > 0) || cutoffHz >= sampleRate / 2) return series.slice();
    const c = _butterworthCoeffs(cutoffHz, sampleRate);
    const out = series.slice();
    const n = series.length;
    let i = 0;
    while (i < n) {
        if (series[i] == null) { i++; continue; }
        let j = i;
        while (j < n && series[j] != null) j++;
        const seg = series.slice(i, j);
        if (seg.length >= 5) {
            const pad = Math.min(10, seg.length - 1);
            const left = [];
            for (let k = pad; k >= 1; k--) left.push(2 * seg[0] - seg[k]);
            const right = [];
            for (let k = 1; k <= pad; k++) right.push(2 * seg[seg.length - 1] - seg[seg.length - 1 - k]);
            const ext = left.concat(seg, right);
            let y = _butterworthPass(ext, c);
            y = _butterworthPass(y.slice().reverse(), c).reverse();
            for (let k = 0; k < seg.length; k++) out[i + k] = y[pad + k];
        }
        i = j;
    }
    return out;
}

/* One Euro Filter（Casiez et al., CHI 2012）: 速度適応型低域通過。
   静止時は強く平滑化し、高速動作時はカットオフを上げて遅れを避ける。
   nullで状態をリセットし、次の有効値から再開する。 */
function oneEuroSeries(series, times, opts) {
    const minCutoff = (opts && opts.minCutoff) ?? 1.0;
    const beta = (opts && opts.beta) ?? 0.01;
    const dCutoff = (opts && opts.dCutoff) ?? 1.0;
    const alpha = (dt, cutoff) => {
        const r = 2 * Math.PI * cutoff * dt;
        return r / (r + 1);
    };
    const out = new Array(series.length).fill(null);
    let xPrev = null, dxPrev = 0, tPrev = null;
    for (let i = 0; i < series.length; i++) {
        const v = series[i];
        if (v == null) { xPrev = null; dxPrev = 0; tPrev = null; continue; }
        if (xPrev === null) { out[i] = v; xPrev = v; tPrev = times[i]; continue; }
        const dt = Math.max(times[i] - tPrev, 1e-6);
        const dx = (v - xPrev) / dt;
        const aD = alpha(dt, dCutoff);
        const dxHat = aD * dx + (1 - aD) * dxPrev;
        const cutoff = minCutoff + beta * Math.abs(dxHat);
        const a = alpha(dt, cutoff);
        const xHat = a * v + (1 - a) * xPrev;
        out[i] = xHat;
        xPrev = xHat; dxPrev = dxHat; tPrev = times[i];
    }
    return out;
}

function medianDt(times) {
    const dts = [];
    for (let i = 1; i < times.length; i++) {
        const d = times[i] - times[i - 1];
        if (d > 0 && d <= _MAX_DT_GAP) dts.push(d);
    }
    return dts.length ? medianValue(dts) : null;
}

/* --- セグメント角度（Sports2D等で標準の、体節の傾き） ---
   from/to は点 {x,y,z} または点の配列（中点として平均する）。
   ref: 'up'（鉛直上向き基準。体幹傾斜など）| 'down'（鉛直下向き基準。四肢など）。
   MediaPipe world座標は y が下向きのため、上向きベクトルは (0,-1,0)。 */
function _avgPoint(p) {
    if (!Array.isArray(p)) return p;
    const n = p.length;
    return {
        x: p.reduce((s, q) => s + q.x, 0) / n,
        y: p.reduce((s, q) => s + q.y, 0) / n,
        z: p.reduce((s, q) => s + q.z, 0) / n,
    };
}

function segmentAngleDeg(from, to, ref) {
    const a = _avgPoint(from), b = _avgPoint(to);
    if (!a || !b) return null;
    const vx = b.x - a.x, vy = b.y - a.y, vz = b.z - a.z;
    const len = Math.sqrt(vx * vx + vy * vy + vz * vz);
    if (!(len > 1e-9)) return null;
    const ry = ref === 'up' ? -1 : 1;
    const cos = Math.max(-1, Math.min(1, (vy * ry) / len));
    return Math.acos(cos) * 180 / Math.PI;
}

/* --- 複数人物の追跡選択 ---
   MediaPipe の複数人物検出では人物の並び順がフレームごとに変わりうるため、
   腰中心の近さで同一人物を追跡する。初回は最も大きい人物（面積最大）を選ぶ。 */
function poseHipCenter(lm) {
    if (!lm || !lm[23] || !lm[24]) return null;
    return { x: (lm[23].x + lm[24].x) / 2, y: (lm[23].y + lm[24].y) / 2 };
}

function poseBBoxArea(lm) {
    if (!lm) return 0;
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    lm.forEach(p => {
        if (!p) return;
        if (p.x < minX) minX = p.x;
        if (p.x > maxX) maxX = p.x;
        if (p.y < minY) minY = p.y;
        if (p.y > maxY) maxY = p.y;
    });
    if (!Number.isFinite(minX)) return 0;
    return (maxX - minX) * (maxY - minY);
}

function pickTrackedPoseIndex(poses, lastHip) {
    if (!poses || !poses.length) return -1;
    if (!lastHip) {
        let best = 0, bestArea = -1;
        poses.forEach((p, i) => {
            const a = poseBBoxArea(p);
            if (a > bestArea) { bestArea = a; best = i; }
        });
        return best;
    }
    let best = -1, bestD = Infinity;
    poses.forEach((p, i) => {
        const h = poseHipCenter(p);
        if (!h) return;
        const d = (h.x - lastHip.x) ** 2 + (h.y - lastHip.y) ** 2;
        if (d < bestD) { bestD = d; best = i; }
    });
    return best === -1 ? 0 : best;
}

if (typeof module !== 'undefined' && module.exports) {
    module.exports = { calcAngle3D, isReliablePoint, _diffSeries, _MAX_DT_GAP,
        clampEmaAlpha, _EMA_ALPHA_MIN, _EMA_ALPHA_MAX, hasFreshWorld, poseDetectionRate,
        boneSegmentLength, medianValue, isBoneConsistent, applySavitzkyGolay, emaSeries, jitterRms, formatTime,
        interpolateGaps, hampelFilter, butterworthZeroPhase, oneEuroSeries, medianDt, segmentAngleDeg,
        poseHipCenter, poseBBoxArea, pickTrackedPoseIndex,
    };
}
