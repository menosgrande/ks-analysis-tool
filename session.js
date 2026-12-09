/* ============================================================
   session.js — セッション保存/復元（meta v2）と import 検証の純粋関数
   (M-1 第4切り出し)

   旧形式（v14.1）は history しか保存しておらず、設定・A/B・区間・
   キャリブレーション・検出統計が再読込で消えていた。meta v2 では
   それらを保存し、import 時に検証・正規化して復元する。
   旧形式JSONも引き続き読み込める（meta が無い項目は現行値を維持）。

   import 検証の方針（M-2）: 「検証 → 正規化 → 一括代入」。
   history 本体の異常は全体を弾き、meta の異常は項目単位で落として
   history の読み込み自体は妨げない（meta は補助情報のため）。
============================================================ */

const _SESSION_FORMAT_VERSION = 2;
const _IMPORT_MAX_FRAMES = 50000;          // 安全弁。maxHistory(18000)より余裕を持たせた絶対上限
const _IMPORT_MAX_BYTES = 64 * 1024 * 1024; // JSON.parse 前のサイズ上限（64MB）
const _LANDMARK_COUNT = 33;                 // MediaPipe Pose の点数

function _isFiniteNum(v) {
    return typeof v === 'number' && Number.isFinite(v);
}

/* --- export 用 meta v2 の構築 ---
   src: { videoFile, duration, settings..., } を受け取り、保存形式に整える。
   state そのものではなく必要な値だけを渡す（テスト可能にするため）。 */
function buildSessionMeta(src) {
    return {
        appName: 'KANSETSU-SCOPE',
        version: 'v15i',
        formatVersion: _SESSION_FORMAT_VERSION,
        videoFile: src.videoFile || 'unknown',
        exportedAt: src.exportedAt || null,
        duration: _isFiniteNum(src.duration) && src.duration > 0 ? src.duration : null,
        settings: {
            emaAlpha: src.emaAlpha,
            visibilityThreshold: src.visibilityThreshold,
            trailLength: src.trailLength,
            showDots: !!src.showDots,
            relativeOriginMode: !!src.relativeOriginMode,
            graphMode: src.graphMode || 'angle',
            graphJoints: Array.isArray(src.graphJoints) ? [...src.graphJoints] : [],
            visibleJoints: Array.isArray(src.visibleJoints) ? [...src.visibleJoints] : [],
            modelComplexity: src.modelComplexity || null,
            numPoses: src.numPoses || null,
            maxHistory: src.maxHistory || null,
            postProcessMode: src.postProcessMode || 'none',
        },
        ab: (src.repeatA != null && src.repeatB != null)
            ? { a: src.repeatA, b: src.repeatB } : null,
        segments: Array.isArray(src.segments) ? src.segments.map(s => ({ ...s })) : [],
        calibration: src.calibration ? { ...src.calibration } : null,
        poseStats: {
            total: src.poseTotalCount || 0,
            drop: src.poseDropCount || 0,
        },
        // ★ Batch4: 履歴上限で削除済みの範囲（無言削除の明示）
        historyTrimmed: src.historyTrimmed ? { ...src.historyTrimmed } : null,
    };
}

/* --- meta の正規化（import 用） ---
   不正な項目は落として null/既定に倒す。旧形式（formatVersion なし）は
   videoFile のみ引き継ぎ、他は null（=現行値を維持）を返す。 */
function _sanitizeSegments(arr) {
    if (!Array.isArray(arr)) return [];
    const out = [];
    for (const s of arr) {
        if (!s || typeof s !== 'object') continue;
        if (!_isFiniteNum(s.a) || !_isFiniteNum(s.b) || s.a < 0 || s.b <= s.a) continue;
        out.push({
            id: _isFiniteNum(s.id) ? s.id : out.length + 1,
            name: typeof s.name === 'string' && s.name ? s.name.slice(0, 40) : `区間${out.length + 1}`,
            a: s.a,
            b: s.b,
            color: typeof s.color === 'string' ? s.color : '#58a6ff',
        });
        if (out.length >= 100) break;
    }
    return out;
}

function _sanitizeCalibration(c) {
    if (!c || typeof c !== 'object') return null;
    const nums = ['realCm', 'pxDistance', 'pxPerCm', 'videoWidth', 'videoHeight'];
    for (const k of nums) {
        if (!_isFiniteNum(c[k]) || c[k] <= 0) return null;
    }
    const pt = (p) => (p && _isFiniteNum(p.x) && _isFiniteNum(p.y)) ? { x: p.x, y: p.y } : null;
    const p1 = pt(c.p1), p2 = pt(c.p2);
    if (!p1 || !p2) return null;
    return {
        p1, p2,
        realCm: c.realCm, pxDistance: c.pxDistance, pxPerCm: c.pxPerCm,
        videoWidth: c.videoWidth, videoHeight: c.videoHeight,
        calibratedAt: _isFiniteNum(c.calibratedAt) ? c.calibratedAt : null,
    };
}

function normalizeSessionMeta(data, validJointIds) {
    const valid = new Set(validJointIds || []);
    const meta = {
        videoFile: (data && typeof data.videoFile === 'string') ? data.videoFile : null,
        duration: null,
        settings: null,
        ab: null,
        segments: [],
        calibration: null,
        poseStats: null,
        historyTrimmed: null,
    };
    if (!data || typeof data !== 'object') return meta;

    if (_isFiniteNum(data.duration) && data.duration > 0) meta.duration = data.duration;

    const s = data.settings;
    if (s && typeof s === 'object') {
        meta.settings = {
            emaAlpha: _isFiniteNum(s.emaAlpha) ? s.emaAlpha : null,
            visibilityThreshold: _isFiniteNum(s.visibilityThreshold)
                ? Math.min(1, Math.max(0, s.visibilityThreshold)) : null,
            trailLength: _isFiniteNum(s.trailLength)
                ? Math.min(150, Math.max(5, Math.round(s.trailLength))) : null,
            showDots: typeof s.showDots === 'boolean' ? s.showDots : null,
            relativeOriginMode: typeof s.relativeOriginMode === 'boolean' ? s.relativeOriginMode : null,
            graphMode: ['angle', 'velocity', 'accel', 'angleangle'].includes(s.graphMode) ? s.graphMode : null,
            graphJoints: Array.isArray(s.graphJoints)
                ? s.graphJoints.filter(id => valid.has(id)) : null,
            visibleJoints: Array.isArray(s.visibleJoints)
                ? s.visibleJoints.filter(id => valid.has(id)) : null,
            modelComplexity: typeof s.modelComplexity === 'string' ? s.modelComplexity : null,
            numPoses: [1, 2, 3].includes(s.numPoses) ? s.numPoses : null,
            maxHistory: [18000, 36000, 54000].includes(s.maxHistory) ? s.maxHistory : null,
            postProcessMode: ['none', 'standard', 'oneeuro'].includes(s.postProcessMode) ? s.postProcessMode : null,
        };
    }

    if (data.ab && _isFiniteNum(data.ab.a) && _isFiniteNum(data.ab.b) &&
        data.ab.a >= 0 && data.ab.b > data.ab.a) {
        meta.ab = { a: data.ab.a, b: data.ab.b };
    }

    meta.segments = _sanitizeSegments(data.segments);
    meta.calibration = _sanitizeCalibration(data.calibration);

    const ht = data.historyTrimmed;
    if (ht && _isFiniteNum(ht.fromT) && _isFiniteNum(ht.toT) && ht.toT >= ht.fromT) {
        meta.historyTrimmed = {
            fromT: ht.fromT, toT: ht.toT,
            count: _isFiniteNum(ht.count) ? Math.floor(ht.count) : 0,
        };
    }

    const ps = data.poseStats;
    if (ps && _isFiniteNum(ps.total) && _isFiniteNum(ps.drop) && ps.total >= 0 && ps.drop >= 0) {
        meta.poseStats = { total: Math.floor(ps.total), drop: Math.floor(ps.drop) };
    }
    return meta;
}

/* --- import 検証（history 本体） --- */

// landmarks/world 配列の検証: 空配列か33点、各要素は null か {x,y,(z,)visibility}
function _validateLandmarkArray(arr, requireZ) {
    if (!Array.isArray(arr)) return false;
    if (arr.length !== 0 && arr.length !== _LANDMARK_COUNT) return false;
    for (const p of arr) {
        if (p === null || p === undefined) continue;
        if (typeof p !== 'object') return false;
        if (!_isFiniteNum(p.x) || !_isFiniteNum(p.y)) return false;
        if (requireZ && !_isFiniteNum(p.z)) return false;
        if (p.visibility !== undefined &&
            (!_isFiniteNum(p.visibility) || p.visibility < -0.01 || p.visibility > 1.01)) return false;
    }
    return true;
}

function _validateAngles(angles) {
    if (angles === null || typeof angles !== 'object' || Array.isArray(angles)) return false;
    for (const key in angles) {
        const v = angles[key];
        if (v !== null && v !== undefined && !_isFiniteNum(v)) return false;
    }
    return true;
}

// r（点単位reliability）: boolean 配列（最大33点）
function _validateReliability(r) {
    if (!Array.isArray(r) || r.length > _LANDMARK_COUNT) return false;
    return r.every(v => typeof v === 'boolean');
}

// データ全体を検証し { ok, errors } を返す。state には一切触れない（副作用なし）
function validateImportedData(data) {
    const errors = [];
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
        errors.push('JSONのルートがオブジェクトではありません');
        return { ok: false, errors };
    }
    if (!Array.isArray(data.history)) {
        errors.push('history が配列ではありません');
        return { ok: false, errors };
    }
    if (data.history.length === 0) {
        errors.push('history が空です');
        return { ok: false, errors };
    }
    if (data.history.length > _IMPORT_MAX_FRAMES) {
        errors.push(`フレーム数が多すぎます（${data.history.length}件 / 上限${_IMPORT_MAX_FRAMES}件）`);
        return { ok: false, errors };
    }

    // 全フレームを検証（最初の異常で打ち切り、詳細をエラーに含める）
    for (let i = 0; i < data.history.length; i++) {
        const h = data.history[i];
        if (h === null || typeof h !== 'object') {
            errors.push(`フレーム${i}: オブジェクトではありません`);
            break;
        }
        const t = h.t ?? h.time;
        if (!_isFiniteNum(t) || t < 0) {
            errors.push(`フレーム${i}: t（時刻）が不正な数値です`);
            break;
        }
        const l = h.l ?? h.landmarks ?? [];
        const w = h.w ?? h.world ?? [];
        const a = h.a ?? h.angles ?? {};
        if (!_validateLandmarkArray(l, false)) {
            errors.push(`フレーム${i}: l(landmarks) の座標が不正です`);
            break;
        }
        if (!_validateLandmarkArray(w, true)) {
            errors.push(`フレーム${i}: w(world) の座標が不正です`);
            break;
        }
        if (!_validateAngles(a)) {
            errors.push(`フレーム${i}: a(angles) の値が不正です`);
            break;
        }
        // ★ Batch3: r / a0 も検証する（従来は無検証でコピーされていた）
        if ('r' in h && !_validateReliability(h.r)) {
            errors.push(`フレーム${i}: r(reliability) が不正です`);
            break;
        }
        if ('a0' in h && !_validateAngles(h.a0)) {
            errors.push(`フレーム${i}: a0(生角度) の値が不正です`);
            break;
        }
    }

    return { ok: errors.length === 0, errors };
}

/* --- 正規化: t昇順ソート＋重複時刻の統合 ---
   history の不変条件「t昇順・重複なし（1ms未満は同一時刻）」を
   import 後も保つ。重複時は後勝ち（_insertHistoryFrame と同じ扱い）。 */
function normalizeImportedData(data) {
    const frames = data.history.map(h => {
        const frame = {
            t: h.t ?? h.time ?? 0,
            l: h.l ?? h.landmarks ?? [],
            w: h.w ?? h.world ?? [],
            a: h.a ?? h.angles ?? {}
        };
        // ★ M-1: r(点単位reliability) / a0(生角度) は新フィールドのため、
        //   古い形式のエクスポートJSONには存在しない。存在する場合のみ引き継ぐ
        if ('r' in h) frame.r = h.r;
        if ('a0' in h) frame.a0 = h.a0;
        return frame;
    });
    frames.sort((a, b) => a.t - b.t);
    const deduped = [];
    for (const f of frames) {
        const last = deduped[deduped.length - 1];
        if (last && Math.abs(f.t - last.t) < 0.001) {
            deduped[deduped.length - 1] = f; // 後勝ちで置換
        } else {
            deduped.push(f);
        }
    }
    return deduped;
}

/* --- 角度CSV構築（M-1第5切り出し） ---
   frames: compactFrame 配列、joints: [{id, name, pts}]、ab: {a, b} | null。
   列構成は従来どおり（Time, 関節角度..., AB_Marker, 関節_reliable...）。
   BOM付与とダウンロードは呼び出し側（app.js）が担う。 */
function buildAngleCsv(frames, joints, ab) {
    const lines = [];
    lines.push("Time(s)," + joints.map(j => j.name).join(",") + ",AB_Marker," +
        joints.map(j => j.name + "_reliable").join(","));
    const hasAB = !!ab;
    frames.forEach(frame => {
        const t = frame.t ?? frame.time ?? 0;
        const row = [t.toFixed(3)];
        joints.forEach(j => {
            const val = (frame.a && frame.a[j.id] !== undefined)
                ? frame.a[j.id]
                : (frame.angles ? frame.angles[j.id] : null);
            row.push(val !== null && val !== undefined ? val.toFixed(2) : "");
        });
        let marker = "";
        if (hasAB) {
            if (Math.abs(t - ab.a) < 0.02) marker = "A";
            else if (Math.abs(t - ab.b) < 0.02) marker = "B";
            else if (t > ab.a && t < ab.b) marker = "loop";
        }
        row.push(marker);
        // 関節reliable = 点単位rが全点true かつ worldが存在する。rが無い旧データは空欄
        const hasWorld = Array.isArray(frame.w) && frame.w.length > 0;
        joints.forEach(j => {
            if (!Array.isArray(frame.r)) { row.push(""); return; }
            const rel = hasWorld && j.pts.every(i => frame.r[i] === true);
            row.push(rel ? "1" : "0");
        });
        lines.push(row.join(","));
    });
    return lines.join("\n");
}

/* --- TRC書き出し（OpenSim互換、M-1第5の続き／標準出力形式） ---
   world座標（メートル、腰中心原点）を TRC 形式に変換する。
   座標変換: MediaPipe world（x右・y下・z手前が負方向）→ TRC/OpenSim系
   （X右・Y上・Z前方）として X=x, Y=-y, Z=-z を適用する。
   w を持たないフレームは除外し、Frame# は1から振り直す。Time は先頭フレーム基準。 */
const TRC_MARKER_NAMES = [
    'nose', 'left_eye_inner', 'left_eye', 'left_eye_outer',
    'right_eye_inner', 'right_eye', 'right_eye_outer',
    'left_ear', 'right_ear', 'mouth_left', 'mouth_right',
    'left_shoulder', 'right_shoulder', 'left_elbow', 'right_elbow',
    'left_wrist', 'right_wrist', 'left_pinky', 'right_pinky',
    'left_index', 'right_index', 'left_thumb', 'right_thumb',
    'left_hip', 'right_hip', 'left_knee', 'right_knee',
    'left_ankle', 'right_ankle', 'left_heel', 'right_heel',
    'left_foot_index', 'right_foot_index',
];

function buildTrc(frames, filename) {
    const valid = frames.filter(f => f && Array.isArray(f.w) && f.w.length === 33);
    if (!valid.length) return null;
    const times = valid.map(f => f.t ?? 0);
    let rate = 30;
    if (times.length > 1) {
        const dts = [];
        for (let i = 1; i < times.length; i++) {
            const d = times[i] - times[i - 1];
            if (d > 0 && d <= 0.5) dts.push(d);
        }
        if (dts.length) {
            dts.sort((a, b) => a - b);
            rate = Math.round(1 / dts[Math.floor(dts.length / 2)]);
        }
    }
    const t0 = times[0];
    const lines = [];
    lines.push(`PathFileType\t4\t(X/Y/Z)\t${filename || 'ks_analysis.trc'}`);
    lines.push('DataRate\tCameraRate\tNumFrames\tNumMarkers\tUnits\tOrigDataRate\tOrigDataStartFrame\tOrigNumFrames');
    lines.push(`${rate}\t${rate}\t${valid.length}\t33\tm\t${rate}\t1\t${valid.length}`);
    lines.push('Frame#\tTime\t' + TRC_MARKER_NAMES.join('\t\t\t'));
    lines.push('\t\t' + TRC_MARKER_NAMES.map((_, i) => `X${i + 1}\tY${i + 1}\tZ${i + 1}`).join('\t'));
    valid.forEach((f, idx) => {
        const cells = [String(idx + 1), (times[idx] - t0).toFixed(4)];
        f.w.forEach(pt => {
            cells.push(pt.x.toFixed(6), (-pt.y).toFixed(6), (-pt.z).toFixed(6));
        });
        lines.push(cells.join('\t'));
    });
    return lines.join('\n') + '\n';
}

if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
        _SESSION_FORMAT_VERSION, _IMPORT_MAX_FRAMES, _IMPORT_MAX_BYTES, _LANDMARK_COUNT,
        buildSessionMeta, normalizeSessionMeta, _sanitizeSegments, _sanitizeCalibration,
        _validateLandmarkArray, _validateAngles, _validateReliability,
        validateImportedData, normalizeImportedData,
        buildAngleCsv, buildTrc, TRC_MARKER_NAMES,
    };
}
