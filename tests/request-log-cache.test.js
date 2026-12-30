'use strict';

/**
 * B5: _신청요청 요청 로그를 TextFinder + 행 번호 캐시로만 갱신하는지 확인한다.
 * 시트 전체를 읽지 않고, 4단계(started/member/schedule/committed)가
 * 같은 행 번호로 바로 쓰이는지 본다.
 */

const fs = require('fs');
const path = require('path');
const assert = require('assert');
const vm = require('vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'docs', 'apps-script-patch.gs'), 'utf8');

const HEADERS = ['requestId', 'stage', 'updatedAt', 'schedJson', 'memberRow', 'resultJson', 'lastError'];

function makeSheet(initialRows) {
  const rows = (initialRows || [HEADERS]).map(function (r) { return r.slice(); });
  const stats = { textFinders: [], reads: [], writes: [], hideSheetCalled: 0, failSetValues: 0, failMessage: '' };
  function getDisplay(r, c) {
    const row = rows[r - 1] || [];
    return row[c - 1] == null ? '' : String(row[c - 1]);
  }
  function makeRange(r, c, nr, nc) {
    return {
      getValues: function () {
        stats.reads.push({ r: r, c: c, nr: nr, nc: nc });
        const out = [];
        for (let i = 0; i < nr; i++) {
          const row = rows[r - 1 + i] || [];
          const line = [];
          for (let j = 0; j < nc; j++) line.push(row[c - 1 + j] == null ? '' : row[c - 1 + j]);
          out.push(line);
        }
        return out;
      },
      getValue: function () { return getDisplay(r, c); },
      setValues: function (vals) {
        stats.writes.push({ r: r, c: c, nr: nr, nc: nc });
        if (stats.failSetValues > 0) {
          stats.failSetValues -= 1;
          throw new Error(stats.failMessage || '스프레드시트 서비스에 오류가 발생했습니다.');
        }
        for (let i = 0; i < vals.length; i++) {
          const target = rows[r - 1 + i] || (rows[r - 1 + i] = []);
          for (let j = 0; j < vals[i].length; j++) target[c - 1 + j] = vals[i][j];
        }
      },
      createTextFinder: function (text) {
        const finderOpts = { text: String(text), entire: false, matchCase: false, found: null };
        stats.textFinders.push(finderOpts);
        const finder = {
          matchEntireCell: function (v) { finderOpts.entire = !!v; return finder; },
          matchCase: function (v) { finderOpts.matchCase = !!v; return finder; },
          useRegularExpression: function () { return finder; },
          findNext: function () {
            for (let i = r - 1; i < r - 1 + nr; i++) {
              const value = getDisplay(i + 1, c);
              const hit = finderOpts.matchCase
                ? value === finderOpts.text
                : value.toLowerCase() === finderOpts.text.toLowerCase();
              if (hit) {
                finderOpts.found = i + 1;
                return { getRow: function () { return i + 1; }, getValue: function () { return value; } };
              }
            }
            finderOpts.found = 0;
            return null;
          },
        };
        return finder;
      },
    };
  }
  const sheet = {
    stats: stats,
    rows: rows,
    hideSheet: function () { stats.hideSheetCalled += 1; },
    getLastRow: function () { return rows.length; },
    getRange: function (r, c, nr, nc) { return makeRange(r, c, nr == null ? 1 : nr, nc == null ? 1 : nc); },
  };
  return sheet;
}

function loadPatch(sheet) {
  const sleeps = [];
  const sandbox = {
    Utilities: { sleep: function (ms) { sleeps.push(ms); } },
    SpreadsheetApp: {
      getActiveSpreadsheet: function () {
        return {
          getSheetByName: function (name) { return name === '_신청요청' ? sheet : null; },
          insertSheet: function () { return sheet; },
        };
      },
    },
    sleeps: sleeps,
  };
  vm.createContext(sandbox);
  vm.runInContext(source, sandbox);
  sandbox.api = {
    yaksuFindRequestRow_: sandbox.yaksuFindRequestRow_,
    yaksuFindRequestLog_: sandbox.yaksuFindRequestLog_,
    yaksuSaveRequestLog_: sandbox.yaksuSaveRequestLog_,
    yaksuReadStatus_: sandbox.yaksuReadStatus_,
    yaksuResetRequestLogCache_: sandbox.yaksuResetRequestLogCache_,
    yaksuBackoffMs_: sandbox.yaksuBackoffMs_,
  };
  return sandbox;
}

let passed = 0;
function test(name, fn) {
  fn();
  passed += 1;
  console.log('ok', name);
}

test('있는 신청 번호는 전체 읽기 없이 TextFinder로 찾고 행 번호를 기억한다', function () {
  const sheet = makeSheet([
    HEADERS,
    ['req_old', 'committed', '2026-11-01', '{}', '', '{"result":"success"}', ''],
    ['req_target', 'started', '2026-12-30', '{"absoluteRound":38}', '', '', ''],
  ]);
  const ctx = loadPatch(sheet);
  assert.strictEqual(ctx.api.yaksuFindRequestRow_('req_target'), 3);
  assert.strictEqual(sheet.stats.textFinders.length, 1);
  assert.strictEqual(sheet.stats.textFinders[0].entire, true, '셀 전체 일치');
  assert.strictEqual(sheet.stats.textFinders[0].matchCase, true, '대소문자 구분');
  // 다시 찾아도 TextFinder 를 다시 만들지 않는다
  assert.strictEqual(ctx.api.yaksuFindRequestRow_('req_target'), 3);
  assert.strictEqual(sheet.stats.textFinders.length, 1);
  // 전체 시트(여러 행)를 읽은 적이 없다 — 머리글 1행 확인과 1행 읽기뿐
  assert.ok(sheet.stats.reads.every(function (r) { return r.nr === 1; }), '한 번에 여러 행을 읽지 않는다');
});

test('부분 일치하는 다른 번호를 같은 신청으로 착각하지 않는다', function () {
  const sheet = makeSheet([
    HEADERS,
    ['req_ab', 'committed', '', '{}', '', '{"result":"success"}', ''],
    ['req_abcd', 'started', '', '{}', '', '', ''],
  ]);
  const ctx = loadPatch(sheet);
  assert.strictEqual(ctx.api.yaksuFindRequestRow_('req_abc'), 0, '없는 번호');
  assert.strictEqual(ctx.api.yaksuFindRequestRow_('req_ab'), 2, '정확히 같은 행만');
  assert.strictEqual(ctx.api.yaksuFindRequestRow_('req_abcd'), 3);
});

test('4단계 로그는 한 번 찾은 행 번호로 바로 갱신한다', function () {
  const sheet = makeSheet([
    HEADERS,
    ['req_other', 'committed', '2026-11-01', '{}', '', '{"result":"success"}', ''],
  ]);
  const ctx = loadPatch(sheet);
  const plan = { absoluteRound: 38, steps: {} };
  const row1 = ctx.api.yaksuSaveRequestLog_('req_new', 'started', plan, null, '');
  assert.strictEqual(row1, 3, '시트 끝 다음 행에 붙인다');
  assert.strictEqual(sheet.rows.length, 3);
  const row2 = ctx.api.yaksuSaveRequestLog_('req_new', 'member', plan, null, '');
  const row3 = ctx.api.yaksuSaveRequestLog_('req_new', 'schedule', plan, null, '');
  const row4 = ctx.api.yaksuSaveRequestLog_('req_new', 'committed', plan, { result: 'success' }, '');
  assert.deepStrictEqual([row1, row2, row3, row4], [3, 3, 3, 3]);
  assert.strictEqual(sheet.rows.length, 3, '행이 늘어나지 않는다');
  assert.strictEqual(sheet.rows[2][1], 'committed');
  // 신규 번호는 TextFinder 한 번(없음 확인)만, 이후 단계는 검색 없음
  assert.strictEqual(sheet.stats.textFinders.length, 1);
  // 쓰기는 모두 3행 한 줄에 7칸씩
  assert.ok(sheet.stats.writes.every(function (w) { return w.r === 3 && w.nr === 1 && w.nc === 7; }));
});

test('저장된 신청 번호는 같은 행을 덮어쓰고 상태 조회가 committed를 돌려준다', function () {
  const sheet = makeSheet([
    HEADERS,
    ['req_saved', 'started', '', '{"absoluteRound":38}', '', '', ''],
  ]);
  const ctx = loadPatch(sheet);
  ctx.api.yaksuSaveRequestLog_('req_saved', 'committed', { absoluteRound: 38 }, { result: 'success', memberRow: 5 }, '');
  assert.strictEqual(sheet.rows.length, 2);
  assert.strictEqual(sheet.rows[1][1], 'committed');
  const status = ctx.api.yaksuReadStatus_('req_saved');
  assert.strictEqual(status.result, 'success');
  assert.strictEqual(status.memberRow, 5);
  assert.strictEqual(status.clientRequestId, 'req_saved');
  const partial = ctx.api.yaksuReadStatus_('req_unknown');
  assert.strictEqual(partial.result, 'error');
});

test('로그 시트 일시 오류는 짧은 간격으로 3회까지 다시 시도한다', function () {
  const sheet = makeSheet([HEADERS]);
  const ctx = loadPatch(sheet);
  sheet.stats.failSetValues = 1;
  const row = ctx.api.yaksuSaveRequestLog_('req_retry', 'started', {}, null, '');
  assert.strictEqual(row, 2);
  assert.deepStrictEqual(ctx.sleeps, [250], '첫 재시도는 250ms');
  // 계속 실패하면 3회 시도 후 던진다 — 0/250/800ms
  ctx.sleeps.length = 0;
  sheet.stats.failSetValues = 99;
  assert.throws(function () { ctx.api.yaksuSaveRequestLog_('req_retry2', 'started', {}, null, ''); });
  assert.deepStrictEqual(ctx.sleeps, [250, 800]);
  // 일시 오류가 아니면 기다리지 않고 바로 던진다
  ctx.sleeps.length = 0;
  sheet.stats.failSetValues = 99;
  sheet.stats.failMessage = '보호된 시트라 편집할 수 없습니다.';
  assert.throws(function () { ctx.api.yaksuSaveRequestLog_('req_retry3', 'started', {}, null, ''); });
  assert.deepStrictEqual(ctx.sleeps, []);
  assert.deepStrictEqual([0, 1, 2].map(ctx.api.yaksuBackoffMs_), [0, 400, 1200], '회원·스케줄 쓰기 간격은 그대로');
});

test('캐시를 비우면 다음 조회는 다시 찾는다', function () {
  const sheet = makeSheet([HEADERS, ['req_a', 'started', '', '{}', '', '', '']]);
  const ctx = loadPatch(sheet);
  assert.strictEqual(ctx.api.yaksuFindRequestRow_('req_a'), 2);
  assert.strictEqual(sheet.stats.textFinders.length, 1);
  ctx.api.yaksuResetRequestLogCache_();
  assert.strictEqual(ctx.api.yaksuFindRequestRow_('req_a'), 2);
  assert.strictEqual(sheet.stats.textFinders.length, 2);
});

console.log(passed + ' tests passed');
