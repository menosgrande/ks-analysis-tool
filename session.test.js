/* ============================================================
   session.test.js — session.js の純粋関数に対する回帰テスト
   実行方法: node --test session.test.js
============================================================ */
const test = require('node:test');
const assert = require('node:assert/strict');
const {
    buildSessionMeta, normalizeSessionMeta, validateImportedData, normalizeImportedData,
} = require('./session.js');

const JOINTS = ['elbow_r', 'knee_r'];
const lm33 = () => Array.from({ length: 33 }, () => ({ x: 0.5, y: 0.5, visibility: 0.9 }));

test('buildSessionMeta: v2形式で設定・区間・統計を含む', () => {
    const meta = buildSessionMeta({
        videoFile: 'a.mp4', duration: 12.5, exportedAt: '2026-12-09T00:00:00Z',
        emaAlpha: 0.3, visibilityThreshold: 0.8, trailLength: 40, showDots: false,
        relativeOriginMode: true, graphMode: 'velocity', graphJoints: ['elbow_r'],
        visibleJoints: ['elbow_r', 'knee_r'], modelComplexity: 'full',
        repeatA: 1, repeatB: 2, segments: [{ id: 1, name: '区間1', a: 1, b: 2, color: '#fff' }],
        calibration: null, poseTotalCount: 100, poseDropCount: 5,
    });
    assert.equal(meta.formatVersion, 2);
    assert.equal(meta.duration, 12.5);
    assert.equal(meta.settings.emaAlpha, 0.3);
    assert.deepEqual(meta.ab, { a: 1, b: 2 });
    assert.equal(meta.segments.length, 1);
    assert.deepEqual(meta.poseStats, { total: 100, drop: 5 });
});

test('buildSessionMeta: AB未設定はab=null、不正なdurationはnull', () => {
    const meta = buildSessionMeta({ repeatA: 1, repeatB: null, duration: -3 });
    assert.equal(meta.ab, null);
    assert.equal(meta.duration, null);
});

test('normalizeSessionMeta: v2を復元用に正規化する', () => {
    const data = {
        videoFile: 'a.mp4', duration: 10,
        settings: { emaAlpha: 0.3, visibilityThreshold: 2, trailLength: 999, showDots: false,
            graphMode: 'bogus', graphJoints: ['elbow_r', 'unknown'], visibleJoints: ['knee_r'] },
        ab: { a: 2, b: 1 },
        segments: [{ id: 1, name: 'x', a: 0, b: 1 }, { a: 5, b: 5 }, 'junk'],
        calibration: { p1: { x: 0, y: 0 }, p2: { x: 1, y: 1 }, realCm: 10, pxDistance: 100, pxPerCm: 10, videoWidth: 720, videoHeight: 1280 },
        poseStats: { total: 100.7, drop: 5 },
    };
    const m = normalizeSessionMeta(data, JOINTS);
    assert.equal(m.duration, 10);
    assert.equal(m.settings.visibilityThreshold, 1); // 0..1に丸め
    assert.equal(m.settings.trailLength, 150);       // 上限に丸め
    assert.equal(m.settings.graphMode, null);        // 不正値は落とす
    assert.deepEqual(m.settings.graphJoints, ['elbow_r']);
    assert.equal(m.ab, null);                        // a>=b は落とす
    assert.equal(m.segments.length, 1);
    assert.equal(m.calibration.pxPerCm, 10);
    assert.deepEqual(m.poseStats, { total: 100, drop: 5 });
});

test('normalizeSessionMeta: 旧形式（metaなし）はvideoFileのみ', () => {
    const m = normalizeSessionMeta({ appName: 'KANSETSU-SCOPE', version: 'v14.1', videoFile: 'old.mp4', history: [] }, JOINTS);
    assert.equal(m.videoFile, 'old.mp4');
    assert.equal(m.settings, null);
    assert.equal(m.duration, null);
    assert.deepEqual(m.segments, []);
});

test('normalizeSessionMeta: 不正なcalibrationはnull', () => {
    const m = normalizeSessionMeta({ calibration: { p1: { x: 0, y: 0 }, pxPerCm: -1 } }, JOINTS);
    assert.equal(m.calibration, null);
});

test('validateImportedData: 正常なフレームはok（w:null含む）', () => {
    const data = { history: [{ t: 0, l: lm33(), w: null, a: { elbow_r: 10 }, r: Array(33).fill(true), a0: { elbow_r: 12 } }] };
    assert.equal(validateImportedData(data).ok, true);
});

test('validateImportedData: rがboolean配列でなければNG', () => {
    const data = { history: [{ t: 0, l: lm33(), w: [], a: {}, r: [1, 0, 'x'] }] };
    const r = validateImportedData(data);
    assert.equal(r.ok, false);
    assert.match(r.errors[0], /r\(reliability\)/);
});

test('validateImportedData: a0の不正値はNG', () => {
    const data = { history: [{ t: 0, l: lm33(), w: [], a: {}, a0: { elbow_r: 'bad' } }] };
    assert.equal(validateImportedData(data).ok, false);
});

test('validateImportedData: ランドマーク数が33でなければNG', () => {
    const data = { history: [{ t: 0, l: [{ x: 0, y: 0 }], w: [], a: {} }] };
    assert.equal(validateImportedData(data).ok, false);
});

test('validateImportedData: visibility範囲外はNG', () => {
    const l = lm33(); l[0].visibility = 1.5;
    const data = { history: [{ t: 0, l, w: [], a: {} }] };
    assert.equal(validateImportedData(data).ok, false);
});

test('normalizeImportedData: 重複時刻を統合し昇順にする', () => {
    const data = { history: [
        { t: 0.1, l: [], w: [], a: { elbow_r: 1 } },
        { t: 0.0, l: [], w: [], a: { elbow_r: 2 } },
        { t: 0.1, l: [], w: [], a: { elbow_r: 3 } },
        { t: 0.1005, l: [], w: [], a: { elbow_r: 4 } },
    ] };
    const frames = normalizeImportedData(data);
    assert.equal(frames.length, 2);
    assert.equal(frames[0].a.elbow_r, 2);
    assert.equal(frames[1].a.elbow_r, 4); // 1ms未満は後勝ち
});

test('normalizeImportedData: r/a0は存在する場合のみ引き継ぐ', () => {
    const frames = normalizeImportedData({ history: [{ t: 0, l: [], w: [], a: {} }] });
    assert.equal('r' in frames[0], false);
    assert.equal('a0' in frames[0], false);
});

test('historyTrimmed: meta往復で保持され、不正値は落とされる', () => {
    const meta = buildSessionMeta({ historyTrimmed: { fromT: 0, toT: 12.5, count: 1800 } });
    assert.deepEqual(meta.historyTrimmed, { fromT: 0, toT: 12.5, count: 1800 });
    const m = normalizeSessionMeta(meta, JOINTS);
    assert.deepEqual(m.historyTrimmed, { fromT: 0, toT: 12.5, count: 1800 });
    const bad = normalizeSessionMeta({ historyTrimmed: { fromT: 5, toT: 1 } }, JOINTS);
    assert.equal(bad.historyTrimmed, null);
});

test('maxHistory: 許容値のみ復元される', () => {
    const meta = buildSessionMeta({ maxHistory: 36000 });
    assert.equal(meta.settings.maxHistory, 36000);
    assert.equal(normalizeSessionMeta(meta, JOINTS).settings.maxHistory, 36000);
    const bad = normalizeSessionMeta({ settings: { maxHistory: 12345 } }, JOINTS);
    assert.equal(bad.settings.maxHistory, null);
});

test('buildAngleCsv: ヘッダー・ABマーカー・reliable列', () => {
    const { buildAngleCsv } = require('./session.js');
    const joints = [{ id: 'elbow_l', name: '左肘', pts: [11, 13, 15] }];
    const frames = [
        { t: 0, a: { elbow_l: 10 }, w: [{}], r: Array(33).fill(true) },
        { t: 0.5, a: { elbow_l: null }, w: null, r: Array(33).fill(true) },
        { t: 1, a: { elbow_l: 30 } },
    ];
    const csv = buildAngleCsv(frames, joints, { a: 0, b: 1 });
    const lines = csv.split('\n');
    assert.equal(lines[0], 'Time(s),左肘,AB_Marker,左肘_reliable');
    assert.equal(lines[1], '0.000,10.00,A,1');
    assert.equal(lines[2], '0.500,,loop,0');
    assert.equal(lines[3], '1.000,30.00,B,');
});

test('buildAngleCsv: ABなしではマーカー空欄', () => {
    const { buildAngleCsv } = require('./session.js');
    const csv = buildAngleCsv([{ t: 0, a: { x: 1 } }], [{ id: 'x', name: 'X', pts: [0] }], null);
    assert.equal(csv.split('\n')[1], '0.000,1.00,,');
});

test('buildTrc: ヘッダー・座標変換・w無しフレーム除外', () => {
    const { buildTrc } = require('./session.js');
    const w = Array.from({ length: 33 }, () => ({ x: 0.1, y: -0.2, z: 0.3 }));
    const frames = [
        { t: 1.0, w },
        { t: 1.033, w: null },
        { t: 1.066, w },
    ];
    const trc = buildTrc(frames, 'test.trc');
    const lines = trc.split('\n');
    assert.ok(lines[0].startsWith('PathFileType\t4\t(X/Y/Z)\ttest.trc'));
    assert.ok(lines[2].includes('\t2\t33\tm\t'));
    assert.ok(lines[3].includes('left_shoulder'));
    const row1 = lines[5].split('\t');
    assert.equal(row1[0], '1');
    assert.equal(row1[1], '0.0000');
    assert.equal(row1[2], '0.100000');
    assert.equal(row1[3], '0.200000'); // Y = -y
    assert.equal(row1[4], '-0.300000'); // Z = -z
    assert.equal(lines[6].split('\t')[0], '2');
    assert.equal(buildTrc([{ t: 0, w: null }], 'x.trc'), null);
});
