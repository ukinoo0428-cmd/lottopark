'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert');

const rootDir = path.join(__dirname, '..');
const statsHtml = fs.readFileSync(path.join(rootDir, 'stats.html'), 'utf8');
const indexHtml = fs.readFileSync(path.join(rootDir, 'index.html'), 'utf8');
const guideHtml = fs.readFileSync(path.join(rootDir, 'guide.html'), 'utf8');

const scriptMatch = statsHtml.match(/<script>([\s\S]*?)<\/script>/);
assert.ok(scriptMatch, 'stats.html <script> 태그가 존재해야 함');

function makeSandbox(mockFetchImpl) {
  const elements = {};
  function makeElem(id = '', tag = 'div') {
    return {
      id,
      tagName: tag.toUpperCase(),
      className: '',
      textContent: '',
      value: '',
      disabled: false,
      style: {},
      dataset: {},
      children: [],
      attributes: {},
      setAttribute(k, v) { this.attributes[k] = String(v); },
      getAttribute(k) { return this.attributes[k] ?? null; },
      addEventListener(ev, fn) {
        this._listeners = this._listeners || {};
        this._listeners[ev] = this._listeners[ev] || [];
        this._listeners[ev].push(fn);
      },
      async dispatchEvent(evObj) {
        const list = (this._listeners && this._listeners[evObj.type]) || [];
        for (const fn of list) await fn(evObj);
      },
      append(...nodes) { this.children.push(...nodes); },
      appendChild(node) { this.children.push(node); return node; },
      replaceChildren(...nodes) { this.children = [...nodes]; }
    };
  }
  const storageMap = new Map();
  const sandbox = {
    console,
    Math,
    Date,
    Number,
    String,
    Array,
    Object,
    Set,
    Map,
    JSON,
    Promise,
    localStorage: {
      getItem: k => (storageMap.has(k) ? storageMap.get(k) : null),
      setItem: (k, v) => { storageMap.set(k, String(v)); },
      removeItem: k => { storageMap.delete(k); }
    },
    window: { matchMedia: () => ({ matches: false }) },
    document: {
      documentElement: makeElem('html', 'html'),
      getElementById(id) {
        if (!elements[id]) elements[id] = makeElem(id);
        return elements[id];
      },
      createElement(tag) { return makeElem('', tag); },
      createTextNode(text) { return { nodeType: 3, textContent: String(text) }; }
    },
    fetch: mockFetchImpl
  };
  vm.createContext(sandbox);
  vm.runInContext(scriptMatch[1], sandbox);
  return { sandbox, elements };
}

function collectText(node) {
  if (!node) return '';
  let out = node.textContent || '';
  if (Array.isArray(node.children)) {
    for (const c of node.children) out += ' ' + collectText(c);
  }
  return out;
}

(async () => {
  const results = [];
  async function runCheck(name, fn) {
    try {
      const detail = await fn();
      results.push({ status: '통과', name, detail });
    } catch (err) {
      results.push({ status: '실패', name, detail: err.message });
    }
  }

  // 테스트용 120회차 데이터 생성
  const sampleRawDraws = [];
  for (let r = 1136; r <= 1255; r++) {
    // 의도적으로 최근 100회(1156~1255)에서 7번과 14번이 많이 나오도록 구성
    const base = r >= 1156 ? [7, 14, 21, 28, 35, 42] : [1, 2, 3, 4, 5, 6];
    const nums = r === 1255
      ? [4, 14, 15, 23, 31, 45]
      : r === 1254
        ? [4, 10, 14, 22, 33, 44]
        : base.map((n, idx) => ((n + (r % 5) * (idx === 5 ? 1 : 0) - 1) % 45) + 1);
    // 중복 방지 보정
    const uniq = Array.from(new Set(nums));
    let fill = 1;
    while (uniq.length < 6) {
      if (!uniq.includes(fill)) uniq.push(fill);
      fill++;
    }
    let bonus = 45;
    while (uniq.includes(bonus)) bonus--;
    sampleRawDraws.push({
      draw_no: r,
      date: '2026-12-19T00:00:00Z',
      numbers: uniq.sort((a, b) => a - b),
      bonus_no: bonus,
      divisions: [{ prize: 2038660849, winners: 14 }],
      winners_combination: { auto: 10, manual: 4 }
    });
  }

  await runCheck('1. 출현 횟수 및 TOP 15 집계(computeFrequencyStats) — 보너스 제외 본번호 6개 기준 검증', async () => {
    const { sandbox, elements } = makeSandbox(async () => ({
      ok: true,
      status: 200,
      async json() { return sampleRawDraws; }
    }));
    await new Promise(r => setTimeout(r, 20));

    const normalized = sampleRawDraws.map(d => sandbox.normalizeDrawRecord(d));
    const stats100 = sandbox.computeFrequencyStats(normalized, 100);
    assert.strictEqual(stats100.drawCount, 100);
    assert.strictEqual(stats100.fromRound, 1156);
    assert.strictEqual(stats100.toRound, 1255);
    assert.strictEqual(stats100.top15.length, 15);
    assert.strictEqual(stats100.counts.length, 45);
    const totalCountSum = stats100.counts.reduce((acc, c) => acc + c.count, 0);
    assert.strictEqual(totalCountSum, 100 * 6, '보너스 제외 본번호 6개 기준 전체 출현 합은 drawCount * 6이어야 함');

    // UI에 TOP 15 카드 15개, 전체 출현 행 45개 렌더링 확인
    assert.strictEqual(elements['top15-grid'].children.length, 15);
    assert.strictEqual(elements['freq-grid'].children.length, 45);
    return `제${stats100.fromRound}회~제${stats100.toRound}회(100회) 본번호 총 ${totalCountSum}회 집계 및 TOP 15 · 45개 번호 렌더링 확인`;
  });

  await runCheck('2. 회차별 합계·홀짝·저고·연속번호·구간·이월수 분석(analyzeSingleDraw) 검증', async () => {
    const { sandbox, elements } = makeSandbox(async () => ({
      ok: true,
      status: 200,
      async json() { return sampleRawDraws; }
    }));
    await new Promise(r => setTimeout(r, 20));

    const d1254 = sandbox.normalizeDrawRecord(sampleRawDraws.find(d => d.draw_no === 1254));
    const d1255 = sandbox.normalizeDrawRecord(sampleRawDraws.find(d => d.draw_no === 1255));
    const a = sandbox.analyzeSingleDraw(d1255, d1254);

    // 1255회: [4, 14, 15, 23, 31, 45]
    assert.strictEqual(a.sum, 132);
    assert.strictEqual(a.odd, 4);
    assert.strictEqual(a.even, 2);
    assert.strictEqual(a.low, 3);  // 4, 14, 15
    assert.strictEqual(a.high, 3); // 23, 31, 45
    assert.deepStrictEqual(Array.from(a.consecutivePairs), ['14-15']);
    assert.deepStrictEqual(Array.from(a.buckets), [1, 2, 1, 1, 1]);
    assert.deepStrictEqual(Array.from(a.carryOver), [4, 14]);

    const detailText = collectText(elements['draw-detail-card']);
    assert.ok(detailText.includes('제1255회'));
    assert.ok(detailText.includes('132'));
    assert.ok(detailText.includes('14-15'));
    assert.strictEqual(elements['recent-draws-tbody'].children.length, 20, '최근 20회 추이 표 확인');
    return '1255회 합계(132)·홀짝(4:2)·저고(3:3)·연속번호(14-15)·구간(1,2,1,1,1)·이월수(4,14) 및 최근 20회 표 확인';
  });

  await runCheck('3. 데이터 로드 실패 시 오류 안내 및 통계 기반 번호 생성 기능 제외 확인', async () => {
    const { elements } = makeSandbox(async () => { throw new Error('offline'); });
    await new Promise(r => setTimeout(r, 20));
    assert.ok(elements['stats-status'].className.includes('is-error'));
    assert.strictEqual(elements['stats-content'].style.display, 'none');

    // 제외 요구사항 확인: 통계 기반 번호 생성 버튼 없음, 판매점 조회 없음, 확률 동일 고지 포함
    assert.ok(!statsHtml.includes('이 번호들로 추천 조합 받기'), '통계 기반 번호 생성 기능 제외 확인');
    assert.ok(!statsHtml.includes('배출점'), '판매점 조회 기능 제외 확인');
    assert.ok(statsHtml.includes('8,145,060'), '확률 동일 고지 포함 확인');
    return '오프라인 오류 처리 및 제외 항목(통계 번호 생성·판매점 조회) 미포함 확인';
  });

  await runCheck('4. 페이지 간 상호 링크(index ↔ stats ↔ guide) 및 다크모드 연동 확인', () => {
    assert.ok(indexHtml.includes('href="./stats.html"'), 'index.html → stats.html 링크 존재');
    assert.ok(guideHtml.includes('href="./stats.html"'), 'guide.html → stats.html 링크 존재');
    assert.ok(statsHtml.includes('href="./index.html"'), 'stats.html → index.html 링크 존재');
    assert.ok(statsHtml.includes('href="./guide.html"'), 'stats.html → guide.html 링크 존재');
    assert.ok(statsHtml.includes('lotto-theme'), 'stats.html 다크모드 테마 연동 존재');
    assert.ok(statsHtml.includes('만 19세 이상') && statsHtml.includes('1336'), 'stats.html 책임 구매 푸터 포함');
    return 'index.html · stats.html · guide.html 상호 이동 링크 및 다크모드·푸터 일치 확인';
  });

  let pass = 0, fail = 0;
  console.log('================================================================================');
  console.log('2단계 신규 기능 검증 보고서 (로또 통계 분석 페이지 stats.html)');
  console.log('================================================================================');
  for (const r of results) {
    if (r.status === '통과') pass++; else fail++;
    console.log(`[${r.status}] ${r.name}`);
    console.log(`       ↳ ${r.detail}`);
  }
  console.log('--------------------------------------------------------------------------------');
  console.log(`총 ${results.length}건 검증: 통과 ${pass}건 · 실패 ${fail}건`);
  console.log('================================================================================');
  if (fail > 0) process.exit(1);
})();
