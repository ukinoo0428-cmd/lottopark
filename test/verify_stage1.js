'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert');

const rootDir = path.join(__dirname, '..');
const html = fs.readFileSync(path.join(rootDir, 'index.html'), 'utf8');
const guideHtml = fs.readFileSync(path.join(rootDir, 'guide.html'), 'utf8');

const scriptMatch = html.match(/<script>([\s\S]*?)<\/script>/);
assert.ok(scriptMatch, 'index.html <script> 태그가 존재해야 함');

const elements = {};
const canvasDrawnTexts = [];
let lastDownload = null;
let sharedPayload = null;
let clipboardText = null;
let mockFetchImpl = async () => ({ ok: false, status: 404 });

function makeElem(id = '', tag = 'div') {
  const el = {
    id,
    tagName: tag.toUpperCase(),
    textContent: '',
    innerHTML: '',
    value: '',
    placeholder: '',
    checked: false,
    disabled: false,
    open: false,
    style: {},
    dataset: {},
    children: [],
    attributes: {},
    classList: {
      _set: new Set(),
      add(c) { this._set.add(c); },
      remove(c) { this._set.delete(c); },
      toggle(c, force) {
        if (force === undefined) {
          if (this._set.has(c)) this._set.delete(c);
          else this._set.add(c);
        } else if (force) this._set.add(c);
        else this._set.delete(c);
      },
      contains(c) { return this._set.has(c); }
    },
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
    replaceChildren(...nodes) { this.children = [...nodes]; },
    focus() {},
    select() {},
    scrollIntoView() {},
    click() {
      if (this.tagName === 'A' && this.download) {
        lastDownload = { filename: this.download, href: this.href };
      }
    },
    getContext(type) {
      if (type !== '2d') return null;
      return {
        fillStyle: '',
        font: '',
        fillRect() {},
        fillText(text) { canvasDrawnTexts.push(String(text)); },
        beginPath() {},
        arc() {},
        fill() {}
      };
    },
    toDataURL() { return 'data:image/png;base64,MOCK'; }
  };
  return el;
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
  Intl,
  Uint32Array,
  Promise,
  encodeURIComponent,
  unescape,
  setTimeout: () => 0,
  clearTimeout: () => {},
  crypto: {
    getRandomValues(arr) {
      for (let i = 0; i < arr.length; i++) arr[i] = Math.floor(Math.random() * 0xffffffff);
      return arr;
    }
  },
  localStorage: {
    getItem: k => (storageMap.has(k) ? storageMap.get(k) : null),
    setItem: (k, v) => { storageMap.set(k, String(v)); },
    removeItem: k => { storageMap.delete(k); }
  },
  navigator: {
    clipboard: {
      async writeText(t) { clipboardText = t; }
    },
    async share(payload) { sharedPayload = payload; }
  },
  window: {
    matchMedia: () => ({ matches: false })
  },
  document: {
    documentElement: makeElem('html', 'html'),
    getElementById(id) {
      if (!elements[id]) elements[id] = makeElem(id);
      return elements[id];
    },
    createElement(tag) { return makeElem('', tag); },
    createTextNode(text) { return { nodeType: 3, textContent: String(text) }; }
  },
  fetch: (...args) => mockFetchImpl(...args)
};
sandbox.document.getElementById('hero-quip-text').nextElementSibling = makeElem('cursor', 'span');

vm.createContext(sandbox);
vm.runInContext(scriptMatch[1], sandbox);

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

  await runCheck('1. 번호 직접 입력 파서(parseManualNumbers) 유효성 검증', () => {
    const ok1 = sandbox.parseManualNumbers('45, 4, 14, 16, 23, 31');
    assert.strictEqual(ok1.ok, true);
    assert.deepStrictEqual(Array.from(ok1.numbers), [4, 14, 16, 23, 31, 45]);

    const ok2 = sandbox.parseManualNumbers('1 2 3-4/5,6');
    assert.strictEqual(ok2.ok, true);
    assert.deepStrictEqual(Array.from(ok2.numbers), [1, 2, 3, 4, 5, 6]);

    assert.strictEqual(sandbox.parseManualNumbers('').ok, false);
    assert.strictEqual(sandbox.parseManualNumbers('1, 2, 3, 4, 5').ok, false);
    assert.strictEqual(sandbox.parseManualNumbers('1, 2, 3, 4, 5, 6, 7').ok, false);
    assert.strictEqual(sandbox.parseManualNumbers('0, 2, 3, 4, 5, 6').ok, false);
    assert.strictEqual(sandbox.parseManualNumbers('1, 2, 3, 4, 5, 46').ok, false);
    assert.strictEqual(sandbox.parseManualNumbers('1, 2, 3, 4, 5, 5').ok, false);
    assert.strictEqual(sandbox.parseManualNumbers('1, 2, a, 4, 5, 6').ok, false);
    return '정상 정렬(쉼표·공백·하이픈 구분) 및 범위·중복·개수·문자 오류 차단 확인';
  });

  await runCheck('2. 회차·번호 직접 대조(fetchDrawByRound 및 폼 제출) — 1·2등 당첨, 404/네트워크 오류 시 미당첨 오표시 방지', async () => {
    mockFetchImpl = async () => ({
      ok: true,
      status: 200,
      async json() {
        return {
          draw_no: 1255,
          date: '2026-12-19T00:00:00Z',
          numbers: [4, 14, 16, 23, 31, 45],
          bonus_no: 27,
          divisions: [
            { prize: 2038660849, winners: 14 },
            { prize: 65162676, winners: 73 },
            { prize: 1456484, winners: 3266 },
            { prize: 50000, winners: 165982 },
            { prize: 5000, winners: 2604574 }
          ]
        };
      }
    });

    // 2등 당첨 대조
    sandbox.document.getElementById('manual-round').value = '1255';
    sandbox.document.getElementById('manual-numbers').value = '4, 14, 16, 23, 31, 27';
    await sandbox.document.getElementById('manual-check-form').dispatchEvent({ type: 'submit', preventDefault() {} });
    const resText2nd = collectText(sandbox.document.getElementById('manual-check-result'));
    assert.ok(resText2nd.includes('제1255회'), '회차 표시 확인');
    assert.ok(resText2nd.includes('2등 당첨'), '2등 당첨 판정 확인');
    assert.ok(resText2nd.includes('65,162,676원'), '2등 당첨금 표시 확인');

    // 404 미추첨 회차
    mockFetchImpl = async () => ({ ok: false, status: 404 });
    sandbox.document.getElementById('manual-round').value = '9999';
    sandbox.document.getElementById('manual-numbers').value = '1, 2, 3, 4, 5, 6';
    await sandbox.document.getElementById('manual-check-form').dispatchEvent({ type: 'submit', preventDefault() {} });
    assert.strictEqual(sandbox.document.getElementById('manual-check-error').style.display, 'block');
    assert.ok(!sandbox.document.getElementById('manual-check-error').textContent.includes('미당첨'), '404에서 미당첨 오표시 금지');

    // 네트워크 오류
    mockFetchImpl = async () => { throw new Error('network down'); };
    sandbox.document.getElementById('manual-round').value = '9998';
    await sandbox.document.getElementById('manual-check-form').dispatchEvent({ type: 'submit', preventDefault() {} });
    assert.strictEqual(sandbox.document.getElementById('manual-check-error').style.display, 'block');
    assert.ok(sandbox.document.getElementById('manual-check-error').textContent.includes('네트워크 오류'));
    assert.ok(!sandbox.document.getElementById('manual-check-error').textContent.includes('미당첨'), '네트워크 오류에서 미당첨 오표시 금지');

    // 응답 회차 불일치
    mockFetchImpl = async () => ({
      ok: true,
      status: 200,
      async json() { return { draw_no: 1200, date: '2026-12-19', numbers: [1,2,3,4,5,6], bonus_no: 7 }; }
    });
    sandbox.document.getElementById('manual-round').value = '1201';
    await sandbox.document.getElementById('manual-check-form').dispatchEvent({ type: 'submit', preventDefault() {} });
    assert.strictEqual(sandbox.document.getElementById('manual-check-error').style.display, 'block');

    return '1255회 2등 판정·404·네트워크 오류·회차 불일치 방어 모두 정상';
  });

  await runCheck('3. 공유하기 및 이미지 저장 — 사주 모드에서도 출생 정보·선택 날짜·시드 비포함 검증', async () => {
    sandbox.generatePersonalSets(
      { solarYear: 1990, solarMonth: 5, solarDay: 15, timeKnown: true, hour: 14, minute: 30, cityCode: 'SEOUL', gender: 'M' },
      '2026-12-26',
      'O',
      '11:00 ~ 13:00 오시'
    );
    assert.strictEqual(elements['share-numbers'].disabled, false);
    assert.strictEqual(elements['save-image'].disabled, false);

    // 공유하기 (navigator.share)
    sharedPayload = null;
    await elements['share-numbers'].dispatchEvent({ type: 'click' });
    assert.ok(sharedPayload && sharedPayload.text, 'navigator.share 호출 확인');
    assert.ok(sharedPayload.text.includes('A: '), '추천 번호 포함');
    assert.ok(!sharedPayload.text.includes('1990'), '출생 연도 비포함');
    assert.ok(!sharedPayload.text.includes('2026-12-26'), '선택 날짜 비포함');
    assert.ok(!sharedPayload.text.includes('SEOUL'), '출생 도시 비포함');
    assert.ok(!sharedPayload.text.includes('calc='), '시드 비포함');

    // 공유하기 폴백 (navigator.share 미지원 → 클립보드 복사)
    const origShare = sandbox.navigator.share;
    sandbox.navigator.share = undefined;
    clipboardText = null;
    await elements['share-numbers'].dispatchEvent({ type: 'click' });
    assert.ok(clipboardText && clipboardText.includes('A: '), '클립보드 폴백 확인');
    sandbox.navigator.share = origShare;

    // 이미지 저장
    canvasDrawnTexts.length = 0;
    lastDownload = null;
    await elements['save-image'].dispatchEvent({ type: 'click' });
    assert.ok(lastDownload && lastDownload.filename === 'lotto-numbers.png', 'PNG 파일 다운로드 확인');
    const joinedCanvas = canvasDrawnTexts.join(' ');
    assert.ok(joinedCanvas.includes('로또 추천 번호 5세트'), '이미지 제목 확인');
    assert.ok(!joinedCanvas.includes('1990'), '이미지에 출생 연도 비포함');
    assert.ok(!joinedCanvas.includes('2026-12-26'), '이미지에 선택 날짜 비포함');
    assert.ok(!joinedCanvas.includes('SEOUL'), '이미지에 출생 도시 비포함');
    assert.ok(!joinedCanvas.includes('calc='), '이미지에 시드 비포함');

    // 입력 변경 시 버튼 비활성화 확인
    sandbox.invalidateSajuResults();
    assert.strictEqual(elements['share-numbers'].disabled, true);
    assert.strictEqual(elements['save-image'].disabled, true);

    return '공유(Web Share + 클립보드 폴백)·PNG 이미지 저장 및 개인정보 비포함 검증 완료';
  });

  await runCheck('4. 가이드 페이지(guide.html) 및 메인 푸터 책임 있는 구매 고지 검증', () => {
    assert.ok(html.includes('href="./guide.html"'), 'index.html에 guide.html 링크 존재');
    assert.ok(html.includes('만 19세 이상'), 'index.html 푸터에 만 19세 이상 안내 포함');
    assert.ok(html.includes('1336'), 'index.html 푸터에 1336 상담 안내 포함');
    assert.ok(html.includes('동행복권 및 복권위원회와 무관한 개인 운영'), 'index.html 푸터에 비제휴 고지 포함');

    assert.ok(guideHtml.includes('href="./index.html"'), 'guide.html에 메인 복귀 링크 존재');
    assert.ok(guideHtml.includes('8,145,060'), 'guide.html에 1등 확률 포함');
    assert.ok(guideHtml.includes('NH농협은행 본점'), 'guide.html에 1등 수령 장소 포함');
    assert.ok(guideHtml.includes('200만 원 이하'), 'guide.html에 비과세 기준 포함');
    assert.ok(guideHtml.includes('22%'), 'guide.html에 22% 세율 포함');
    assert.ok(guideHtml.includes('33%'), 'guide.html에 33% 세율 포함');
    assert.ok(guideHtml.includes('1336'), 'guide.html에 1336 상담 안내 포함');
    assert.ok(guideHtml.includes('lotto-theme'), 'guide.html에 다크모드 테마 연동 포함');

    return 'guide.html(확률·수령·세금·다크모드) 및 index.html 책임 있는 구매 푸터 검증 완료';
  });

  let pass = 0, fail = 0;
  console.log('================================================================================');
  console.log('1단계 신규 기능 검증 보고서 (가이드 · 직접 대조 · 공유/이미지 · 책임 구매 안내)');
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
