import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { beforeEach, test } from 'node:test';
import { addCsp } from '../scripts/csp.mjs';
import { deploy, SERVER_DIR } from '../scripts/deploy.mjs';

const store = new Map();
const localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => store.set(k, String(v)),
  removeItem: (k) => store.delete(k),
  key: (i) => [...store.keys()][i] ?? null,
  get length() { return store.size; },
};
globalThis.window = { localStorage, addEventListener() {}, removeEventListener() {}, setTimeout };
const s = await import('../src/lib/storage.ts');
const { createAutosave, lockAfterSave } = await import('../src/lib/autosave.ts');

const KEY = 'jinryo-memo.records';
const ENC = 'jinryo-memo.records.enc';
const MARK = '합성증상표식';
const PW = 'synthetic-pass';
const memo = (id, extra = {}) => ({
  id, createdAt: '2026-05-01T00:00:00.000Z', subjectType: '아이', age: '', startedAt: '', mainSymptoms: `${MARK} ${id}`,
  temperatureRecords: [], medications: '', additionalSymptoms: '', eatingDrinking: '', sleep: '', hasPhotoMemo: false,
  questions: '', notes: '', ...extra,
});
const dump = () => [...store.values()].join('\n');

beforeEach(async () => { await s.deleteAllVisitMemos(); store.clear(); });

test('옛 형식(문자열 체온) 기록을 그대로 읽는다', () => {
  store.set(KEY, JSON.stringify([memo('a', { temperatureRecords: '38.1' })]));
  assert.equal(s.loadVisitMemos()[0].temperatureRecords[0].temp, '38.1');
});

test('모두 지우면 어떤 키도 남지 않는다', async () => {
  await s.saveVisitMemo(memo('a'));
  await s.saveVisitMemo(memo('b'));
  store.set('jinryo-memo.records.bak.1', 'x');
  await s.deleteAllVisitMemos();
  assert.equal(store.size, 0);
});

test('읽지 못하는 값은 따로 보관하고 덮어쓰지 않는다', async () => {
  store.set(KEY, '[{"broken"');
  assert.deepEqual(s.loadVisitMemos(), []);
  assert.equal(s.hasDamagedData(), true);
  await s.saveVisitMemo(memo('new'));
  assert.equal(store.get('jinryo-memo.records.bak.1'), '[{"broken"');
  assert.equal(s.loadVisitMemos().length, 1);
  store.set(KEY, '{"other":1}');
  await s.saveVisitMemo(memo('next'));
  assert.equal(store.get('jinryo-memo.records.bak.2'), '{"other":1}');
});

test('보관할 공간이 없으면 원본을 그대로 둔다', async () => {
  store.set(KEY, 'broken');
  const original = localStorage.setItem;
  localStorage.setItem = () => { throw new Error('quota'); };
  try {
    await assert.rejects(s.saveVisitMemo(memo('new')));
  } finally {
    localStorage.setItem = original;
  }
  assert.equal(store.get(KEY), 'broken');
});

test('잠금: 암호화 왕복, 평문 제거, 틀린 비밀번호, 되돌리기', async () => {
  await s.saveVisitMemo(memo('a'));
  await s.enableLock(PW);
  assert.equal(store.has(KEY), false);
  assert.ok(!dump().includes(MARK) && !dump().includes(PW));
  assert.equal(s.getLockState(), 'unlocked');

  await s.saveVisitMemo(memo('b'));
  assert.ok(!dump().includes(MARK));
  assert.deepEqual(s.loadVisitMemos().map((m) => m.id), ['b', 'a']);

  s.lockVisitMemos();
  assert.equal(s.getLockState(), 'locked');
  assert.deepEqual(s.loadVisitMemos(), []);
  await assert.rejects(s.saveVisitMemo(memo('c')));
  assert.ok(!dump().includes(MARK), '잠긴 상태에서 평문을 쓰면 안 된다');

  assert.equal(await s.unlockVisitMemos('wrong-password'), false);
  assert.equal(await s.disableLock('wrong-password'), false);
  assert.equal(await s.unlockVisitMemos(PW), true);
  assert.equal(s.loadVisitMemos().length, 2);
  await s.deleteVisitMemo('a');
  assert.deepEqual(s.loadVisitMemos().map((m) => m.id), ['b']);

  assert.equal(await s.disableLock(PW), true);
  assert.equal(store.has(ENC), false);
  assert.equal(JSON.parse(store.get(KEY))[0].id, 'b');
});

test('잠금 중에 옛 화면이 남긴 평문 기록은 합친다', async () => {
  await s.saveVisitMemo(memo('a'));
  await s.enableLock(PW);
  s.lockVisitMemos();
  store.set(KEY, JSON.stringify([memo('old-tab')]));
  assert.equal(await s.unlockVisitMemos(PW), true);
  assert.deepEqual(s.loadVisitMemos().map((m) => m.id), ['old-tab', 'a']);
  assert.equal(store.has(KEY), false);
});

test('같은 id 의 평문 수정분은 잠금 전 수정본으로 함께 남긴다', async () => {
  await s.saveVisitMemo(memo('a'));
  await s.saveVisitMemo(memo('b', { temperatureRecords: '38.1' }));
  await s.enableLock(PW);
  s.lockVisitMemos();
  const old = [memo('a', { notes: '옛 화면에서 고침' }), memo('b', { temperatureRecords: '38.1' })];
  store.set(KEY, JSON.stringify(old));
  assert.equal(await s.unlockVisitMemos(PW), true);
  let list = s.loadVisitMemos();
  assert.equal(list.length, 3);
  assert.equal(list.find((m) => m.id === 'a').notes, '');
  assert.equal(list.find((m) => m.id === 'a-before-lock').notes, '[잠금 전 수정본] 옛 화면에서 고침');
  // 같은 평문이 다시 와도 늘지 않고, 또 다른 수정분은 따로 남는다
  s.lockVisitMemos();
  store.set(KEY, JSON.stringify([old[0], memo('a', { notes: '다시 고침' })]));
  assert.equal(await s.unlockVisitMemos(PW), true);
  list = s.loadVisitMemos();
  assert.equal(list.length, 4);
  assert.equal(list.find((m) => m.id === 'a-before-lock-2').notes, '[잠금 전 수정본] 다시 고침');
  assert.equal(store.has(KEY), false);
});

test('잠금을 켜는 중에 들어온 저장도 잃지 않는다', async () => {
  await s.saveVisitMemo(memo('a'));
  await Promise.all([s.enableLock(PW), s.saveVisitMemo(memo('b'))]);
  assert.equal(store.has(KEY), false);
  assert.equal(s.loadVisitMemos().length, 2);
});

const draftSaver = (save = s.saveVisitMemo) => createAutosave({ save, worthSaving: () => true, onSaved() {}, onError() {} });

test('지금 잠그기: 2초가 지나기 전의 입력도 저장한 뒤 잠근다', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  await s.enableLock(PW);
  const autosave = draftSaver();
  autosave.update(memo('', { mainSymptoms: `${MARK} 방금 입력` }));
  t.mock.timers.tick(500);
  assert.equal(await lockAfterSave(autosave.flush), true);
  t.mock.timers.tick(5000);
  assert.equal(s.getLockState(), 'locked');
  assert.ok(!dump().includes(MARK));
  await s.unlockVisitMemos(PW);
  assert.deepEqual(s.loadVisitMemos().map((m) => m.mainSymptoms), [`${MARK} 방금 입력`]);
});

test('저장이 실패하면 잠그지 않고 초안을 남긴다', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  await s.enableLock(PW);
  let fail = true;
  const autosave = draftSaver((m) => (fail ? Promise.reject(new Error('full')) : s.saveVisitMemo(m)));
  autosave.update(memo('d'));
  t.mock.timers.tick(2000);
  assert.equal(await lockAfterSave(autosave.flush), false);
  assert.equal(s.getLockState(), 'unlocked');
  fail = false;
  assert.equal(await lockAfterSave(autosave.flush), true);
  await s.unlockVisitMemos(PW);
  assert.equal(s.loadVisitMemos()[0].id, 'd');
});

test('새 메모를 연달아 저장해도 하나만 생기고, 저장 안 함이면 쓰지 않는다', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  await s.enableLock(PW);
  const autosave = draftSaver();
  autosave.update(memo(''));
  t.mock.timers.tick(2000);
  autosave.update(memo('', { notes: '이어서' }));
  await autosave.flush();
  assert.equal(s.loadVisitMemos().length, 1);
  autosave.reset();
  autosave.setPaused(true);
  autosave.update(memo(''));
  t.mock.timers.tick(5000);
  assert.equal(await autosave.flush(), true);
  assert.equal(s.loadVisitMemos().length, 1);
});

test('잠금을 켜면 손상 보관본도 암호화하고, 끄면 원래 꼴로 되돌린다', async () => {
  const broken = `[{"${MARK}`;
  store.set(KEY, broken);
  await s.saveVisitMemo(memo('a'));
  assert.equal(store.get(`${KEY}.bak.1`), broken);
  await s.enableLock(PW);
  const recordValues = () => [...store].filter(([k]) => k.startsWith(KEY)).map(([, v]) => v).join('\n');
  assert.ok(!recordValues().includes(MARK));
  assert.equal(store.has(`${KEY}.bak.1`), false);
  // 옛 화면이 남긴 읽지 못하는 값도 열 때 암호화한다
  s.lockVisitMemos();
  store.set(KEY, `${broken} 2`);
  assert.equal(await s.unlockVisitMemos(PW), true);
  assert.ok(!recordValues().includes(MARK));
  assert.equal(await s.disableLock(PW), true);
  const restored = [...store].filter(([k]) => k.includes('.bak.')).map(([k, v]) => [k.endsWith('.enc'), v]);
  assert.deepEqual(restored.sort(), [[false, broken], [false, `${broken} 2`]].sort());
});

test('잠금을 켜다 실패하면 보관본이 그대로 남는다', async () => {
  store.set(`${KEY}.bak.1`, 'broken');
  const setItem = localStorage.setItem;
  localStorage.setItem = (k, v) => { if (k === ENC) throw new Error('quota'); setItem(k, v); };
  try { await assert.rejects(s.enableLock(PW)); } finally { localStorage.setItem = setItem; }
  assert.deepEqual([...store], [[`${KEY}.bak.1`, 'broken']]);
});

test('보유 기간: 경계, 기본은 지우지 않음, 처음에는 확인', async () => {
  const now = new Date('2026-12-28T12:00:00.000Z');
  const at = (createdAt) => memo('x', { createdAt });
  assert.equal(s.isExpired(at('2026-06-28T12:00:00.000Z'), 6, now), false);
  assert.equal(s.isExpired(at('2026-06-28T11:59:59.000Z'), 6, now), true);
  assert.equal(s.isExpired(at('2000-01-01T00:00:00.000Z'), 0, now), false);
  assert.equal(s.isExpired(at(''), 6, now), false);
  // 말일: 8/31 의 6개월 전은 2월 말일
  assert.equal(s.isExpired(at('2026-02-28T12:00:00.000Z'), 6, new Date('2026-08-31T12:00:00.000Z')), false);

  await s.saveVisitMemo(memo('old', { createdAt: '2025-01-01T00:00:00.000Z' }));
  await s.saveVisitMemo(memo('new', { createdAt: '2026-12-01T00:00:00.000Z' }));
  const never = () => assert.fail('묻지 않아야 한다');
  assert.equal(await s.applyRetention(never, now), 0);
  assert.equal(await s.chooseRetention(12, () => false, now), null);
  assert.deepEqual(s.getRetention(), { months: 0, confirmed: false });
  let asked;
  assert.equal(await s.chooseRetention(36, never, now), 0);
  const later = new Date('2028-06-01T00:00:00.000Z');
  assert.equal(await s.applyRetention((n) => { asked = n; return false; }, later), 0);
  assert.equal(asked, 1);
  assert.equal(s.loadVisitMemos().length, 2);
  assert.equal(await s.applyRetention(() => true, later), 1);
  assert.deepEqual(s.loadVisitMemos().map((m) => m.id), ['new']);
  // 확인한 뒤에는 시작 때 바로 지운다
  assert.equal(await s.applyRetention(never, new Date('2030-01-01T00:00:00.000Z')), 1);
  assert.equal(s.loadVisitMemos().length, 0);
});

test('합칠 공간이 없어도 잠금은 열리고 평문 기록은 남는다', async () => {
  await s.saveVisitMemo(memo('a'));
  await s.enableLock(PW);
  s.lockVisitMemos();
  store.set(KEY, JSON.stringify([memo('old-tab')]));
  const setItem = localStorage.setItem;
  localStorage.setItem = (k, v) => { if (k === ENC) throw new Error('quota'); setItem(k, v); };
  try {
    assert.equal(await s.unlockVisitMemos(PW), true);
  } finally {
    localStorage.setItem = setItem;
  }
  assert.deepEqual(s.loadVisitMemos().map((m) => m.id), ['a']);
  assert.equal(s.hasUnmergedData(), true);
  assert.ok(store.get(KEY).includes('old-tab'));
  s.lockVisitMemos();
  await s.unlockVisitMemos(PW);
  assert.equal(s.loadVisitMemos().length, 2);
  assert.equal(s.hasUnmergedData(), false);
});

test('CSP: 인라인 스크립트는 해시로만 허용한다', () => {
  const html = '<html><head><meta charSet="utf-8"/><script src="/a.js"></script></head><body><script>var a=1</script></body></html>';
  const out = addCsp(html);
  assert.ok(out.includes(`'sha256-${createHash('sha256').update('var a=1').digest('base64')}'`));
  assert.ok(out.indexOf('Content-Security-Policy') < out.indexOf('<script'));
  assert.ok(!/script-src[^;]*unsafe/.test(out));
  assert.equal(addCsp(out), out);
});

test('배포는 SFTP 전용 호출이고 평문 FTP 코드가 없다', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'jm-deploy-'));
  writeFileSync(path.join(dir, 'index.html'), '<html></html>');
  const calls = [];
  const upload = async (o) => calls.push(o);
  await assert.rejects(deploy({ upload, env: {}, localDir: dir }));
  await deploy({ upload, env: { CAFE24_FTP_HOST: 'h', CAFE24_FTP_USER: 'u', CAFE24_FTP_PASS: 'p' }, localDir: dir });
  assert.equal(calls[0].serverDir, SERVER_DIR);
  assert.equal(SERVER_DIR, '/www/jinryo-memo');
  assert.ok(calls[0].exclude.length > 0);
  assert.ok(!/secure:\s*false|basic-ftp/.test(readFileSync(new URL('../scripts/deploy.mjs', import.meta.url), 'utf8')));
});
