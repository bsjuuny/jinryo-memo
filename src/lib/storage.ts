import type { VisitMemo } from "@/types/visitMemo";
import { decryptText, deriveLockKey, encryptText, parseEnvelope, type LockKey } from "./lockCrypto.ts";

const STORAGE_KEY = "jinryo-memo.records";
// 잠금을 켜면 평문 키는 없애고 이 키에 암호문만 둔다(옛 화면이 암호문을 덮어쓰지 않게 이름을 나눈다).
const ENC_KEY = "jinryo-memo.records.enc";
// 읽지 못한 원본 보관용. 뒤에 번호를 붙여 덮어쓰지 않는다.
const BACKUP_KEY = "jinryo-memo.records.bak";
// 잠금 중에는 보관본도 암호화해 이 꼬리표를 붙인다.
const SEALED = ".enc";
const RETENTION_KEY = "jinryo-memo.retention";

function migrateMemo(raw: Record<string, unknown>): VisitMemo {
  const temp = raw.temperatureRecords;
  if (typeof temp === "string") {
    return {
      ...(raw as Omit<VisitMemo, "temperatureRecords">),
      temperatureRecords: temp.trim()
        ? [{ id: crypto.randomUUID(), time: "", temp: temp.trim() }]
        : [],
    } as VisitMemo;
  }
  if (!Array.isArray(temp)) {
    return { ...(raw as Omit<VisitMemo, "temperatureRecords">), temperatureRecords: [] } as VisitMemo;
  }
  return raw as VisitMemo;
}

const NO_RECORDS: VisitMemo[] = [];
const listeners = new Set<() => void>();
let cachedRaw: string | null = null;
let cachedRecords = NO_RECORDS;
let lock: LockKey | null = null;
let unlockedRecords = NO_RECORDS;
let queue: Promise<unknown> = Promise.resolve();
let pending = 0;

function notifyListeners() {
  listeners.forEach((listener) => listener());
}

// 암호화는 비동기라 읽고-쓰기가 섞이지 않게 한 줄로 처리한다.
function enqueue<T>(task: () => T | Promise<T>): Promise<T> {
  pending += 1;
  const run = queue.then(task).finally(() => {
    pending -= 1;
  });
  queue = run.catch(() => undefined);
  return run;
}

function parseRecords(raw: string): VisitMemo[] {
  const parsed = JSON.parse(raw);
  if (!Array.isArray(parsed)) throw new Error("not a list");
  return parsed.map(migrateMemo);
}

function backupKeys(): string[] {
  const keys: string[] = [];
  for (let i = 0; i < window.localStorage.length; i += 1) {
    const key = window.localStorage.key(i);
    if (key?.startsWith(BACKUP_KEY)) keys.push(key);
  }
  return keys;
}

function freeBackupKey(suffix = "") {
  let index = 1;
  while (window.localStorage.getItem(`${BACKUP_KEY}.${index}${suffix}`) !== null) index += 1;
  return `${BACKUP_KEY}.${index}${suffix}`;
}

// 평문 보관본의 암호문을 만든다. commit 전에는 평문을 지우지 않는다.
async function sealBackups(key: LockKey) {
  const plain = backupKeys().filter((name) => !name.endsWith(SEALED));
  const made: string[] = [];
  const undo = () => made.forEach((name) => window.localStorage.removeItem(name));
  try {
    for (const name of plain) {
      const raw = window.localStorage.getItem(name) ?? "";
      const target = freeBackupKey(SEALED);
      made.push(target);
      window.localStorage.setItem(target, await encryptText(key, raw));
      if ((await decryptText(key, window.localStorage.getItem(target) ?? "")) !== raw) {
        throw new Error("encrypt verification failed");
      }
    }
  } catch (error) {
    undo();
    throw error;
  }
  return { undo, commit: () => plain.forEach((name) => window.localStorage.removeItem(name)) };
}

// 덮어쓰기 전에 읽는다. 읽지 못하는 값은 원본을 따로 옮겨 둔다(옮기지 못하면 예외가 나서 덮어쓰지 않는다).
function readPlainForWrite(): VisitMemo[] {
  const raw = window.localStorage.getItem(STORAGE_KEY);
  if (!raw) return [];
  try {
    return parseRecords(raw);
  } catch {
    if (!backupKeys().some((key) => window.localStorage.getItem(key) === raw)) {
      window.localStorage.setItem(freeBackupKey(), raw);
    }
    window.localStorage.removeItem(STORAGE_KEY);
    return [];
  }
}

// 암호문을 쓰고 다시 풀어 확인한다. 확인되기 전에는 평문을 지우지 않는다.
async function writeEncrypted(key: LockKey, records: VisitMemo[]) {
  const previous = window.localStorage.getItem(ENC_KEY);
  const json = JSON.stringify(records);
  window.localStorage.setItem(ENC_KEY, await encryptText(key, json));
  if ((await decryptText(key, window.localStorage.getItem(ENC_KEY) ?? "")) !== json) {
    if (previous === null) window.localStorage.removeItem(ENC_KEY);
    else window.localStorage.setItem(ENC_KEY, previous);
    throw new Error("encrypt verification failed");
  }
}

const OLD_COPY_MARK = "[잠금 전 수정본]";

// 비교용. 옛 형식 체온은 읽을 때마다 새 id 가 붙으므로 뺀다.
function contentOf(memo: VisitMemo) {
  const entries = Object.entries(memo).filter(([key]) => key !== "id").sort(([a], [b]) => a.localeCompare(b));
  return JSON.stringify(entries, (key, value) => (key === "id" ? undefined : value));
}

// 잠금이 켜진 상태에서 옛 화면이 남긴 평문 기록은 암호화 기록에 합친다(잃지 않게).
// 같은 id 인데 내용이 다르면 둘 다 남긴다.
function mergePlain(records: VisitMemo[]): VisitMemo[] {
  const merged = [...records];
  const added: VisitMemo[] = [];
  for (const memo of readPlainForWrite()) {
    const same = merged.find((item) => item.id === memo.id);
    if (!same) {
      added.push(memo);
      merged.push(memo);
      continue;
    }
    if (contentOf(same) === contentOf(memo)) continue;
    const copy = { ...memo, notes: `${OLD_COPY_MARK} ${memo.notes ?? ""}`.trim() };
    if (merged.some((item) => contentOf(item) === contentOf(copy))) continue;
    let id = `${memo.id}-before-lock`;
    for (let n = 2; merged.some((item) => item.id === id); n += 1) id = `${memo.id}-before-lock-${n}`;
    added.push({ ...copy, id });
    merged.push({ ...copy, id });
  }
  return [...added, ...records];
}

async function openEncrypted(password: string) {
  const raw = window.localStorage.getItem(ENC_KEY);
  if (raw === null) throw new Error("not locked");
  const { salt, iter } = parseEnvelope(raw);
  const key = await deriveLockKey(password, salt, iter);
  try {
    return { key, records: parseRecords(await decryptText(key, raw)) };
  } catch {
    return null;
  }
}

export type LockState = "off" | "locked" | "unlocked";

export function getLockState(): LockState {
  if (typeof window === "undefined" || window.localStorage.getItem(ENC_KEY) === null) return "off";
  return lock ? "unlocked" : "locked";
}

export function canUseLock() {
  return typeof crypto !== "undefined" && Boolean(crypto.subtle);
}

/** 잠금을 열었는데 예전 화면이 남긴 평문 기록을 아직 합치지 못한 상태 */
export function hasUnmergedData(): boolean {
  return getLockState() === "unlocked" && window.localStorage.getItem(STORAGE_KEY) !== null;
}

export function hasDamagedData(): boolean {
  if (typeof window === "undefined") return false;
  if (backupKeys().length > 0) return true;
  const raw = window.localStorage.getItem(STORAGE_KEY);
  if (!raw) return false;
  loadVisitMemos();
  return raw === cachedRaw && cachedRecords === NO_RECORDS && raw.trim() !== "[]";
}

/** 비밀번호가 맞으면 true */
export function unlockVisitMemos(password: string): Promise<boolean> {
  return enqueue(async () => {
    const opened = await openEncrypted(password);
    if (!opened) return false;
    let { records } = opened;
    if (window.localStorage.getItem(STORAGE_KEY) !== null) {
      // 저장 공간이 없어 합치지 못해도 암호화 기록은 연다. 평문 키는 남겨 다음에 합친다.
      try {
        const merged = mergePlain(records);
        await writeEncrypted(opened.key, merged);
        window.localStorage.removeItem(STORAGE_KEY);
        records = merged;
      } catch (error) {
        console.error("Failed to merge visit memos:", error instanceof Error ? error.name : "unknown");
      }
    }
    // 보관본 암호화에 실패해도 기록은 열 수 있게 한다(다음에 다시 시도).
    await sealBackups(opened.key).then((sealed) => sealed.commit(), () => undefined);
    lock = opened.key;
    unlockedRecords = records;
    notifyListeners();
    return true;
  });
}

export function enableLock(password: string): Promise<void> {
  return enqueue(async () => {
    if (window.localStorage.getItem(ENC_KEY) !== null) throw new Error("already locked");
    const key = await deriveLockKey(password);
    const records = readPlainForWrite();
    const sealed = await sealBackups(key);
    try {
      await writeEncrypted(key, records);
    } catch (error) {
      sealed.undo();
      throw error;
    }
    sealed.commit();
    window.localStorage.removeItem(STORAGE_KEY);
    lock = key;
    unlockedRecords = records;
    notifyListeners();
  });
}

/** 잠금을 끄고 평문 저장으로 되돌린다. 비밀번호가 틀리면 false */
export function disableLock(password: string): Promise<boolean> {
  return enqueue(async () => {
    const opened = await openEncrypted(password);
    if (!opened) return false;
    const records = mergePlain(opened.records);
    // 보관본을 원래 꼴로 되돌린 뒤에 암호문을 지운다.
    const restored: string[] = [];
    const sealedDone: string[] = [];
    try {
      for (const name of backupKeys().filter((item) => item.endsWith(SEALED))) {
        let raw: string;
        try {
          raw = await decryptText(opened.key, window.localStorage.getItem(name) ?? "");
        } catch {
          continue; // 풀 수 없는 것은 그대로 둔다
        }
        const target = freeBackupKey();
        window.localStorage.setItem(target, raw);
        restored.push(target);
        sealedDone.push(name);
      }
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(records));
    } catch (error) {
      restored.forEach((name) => window.localStorage.removeItem(name));
      throw error;
    }
    [ENC_KEY, ...sealedDone].forEach((name) => window.localStorage.removeItem(name));
    lock = null;
    unlockedRecords = NO_RECORDS;
    notifyListeners();
    return true;
  });
}

export function lockVisitMemos() {
  lock = null;
  unlockedRecords = NO_RECORDS;
  notifyListeners();
}

export function deleteAllVisitMemos(): Promise<void> {
  const remove = () => {
    [STORAGE_KEY, ENC_KEY, RETENTION_KEY, ...backupKeys()].forEach((key) => window.localStorage.removeItem(key));
    lock = null;
    unlockedRecords = NO_RECORDS;
    notifyListeners();
  };
  if (pending === 0) {
    remove();
    return Promise.resolve();
  }
  return enqueue(remove);
}

// 다른 탭에서 암호화 기록이 바뀌면 다시 푼다.
async function refreshUnlocked() {
  const raw = window.localStorage.getItem(ENC_KEY);
  if (!lock) return;
  try {
    if (raw === null) throw new Error("removed");
    unlockedRecords = parseRecords(await decryptText(lock, raw));
  } catch {
    lock = null;
    unlockedRecords = NO_RECORDS;
  }
  notifyListeners();
}

export function subscribeVisitMemos(listener: () => void) {
  listeners.add(listener);
  const onStorage = () => {
    listener();
    if (lock) void enqueue(refreshUnlocked);
  };
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
}

// 서버 렌더링과 첫 hydration에서 쓰는 스냅샷 (localStorage 접근 불가)
export function getServerVisitMemos(): VisitMemo[] {
  return NO_RECORDS;
}

// useSyncExternalStore 스냅샷으로도 쓰이므로, 저장 내용이 같으면 같은 배열을 반환한다.
export function loadVisitMemos(): VisitMemo[] {
  if (typeof window === "undefined") return NO_RECORDS;
  if (window.localStorage.getItem(ENC_KEY) !== null) return unlockedRecords;

  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw === cachedRaw) return cachedRecords;
    cachedRaw = raw;
    cachedRecords = raw ? parseRecords(raw) : NO_RECORDS;
  } catch (error) {
    // 오류 객체에는 저장된 내용 일부가 섞일 수 있어 종류만 남긴다.
    console.error("Failed to load visit memos from localStorage:", error instanceof Error ? error.name : "unknown");
    cachedRecords = NO_RECORDS;
  }
  return cachedRecords;
}

function writeRecords(change: (records: VisitMemo[]) => VisitMemo[]): Promise<VisitMemo[]> {
  const writePlain = () => {
    const next = change(readPlainForWrite());
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    notifyListeners();
    return next;
  };
  // 평문이고 대기 중인 작업이 없으면 바로 쓴다.
  if (pending === 0 && window.localStorage.getItem(ENC_KEY) === null) {
    try {
      return Promise.resolve(writePlain());
    } catch (error) {
      return Promise.reject(error);
    }
  }
  return enqueue(async () => {
    const raw = window.localStorage.getItem(ENC_KEY);
    if (raw === null) return writePlain();
    if (!lock || parseEnvelope(raw).salt !== lock.salt) throw new Error("locked");
    const next = change(parseRecords(await decryptText(lock, raw)));
    await writeEncrypted(lock, next);
    unlockedRecords = next;
    notifyListeners();
    return next;
  });
}

export function saveVisitMemo(memo: VisitMemo): Promise<VisitMemo[]> {
  const savedMemo: VisitMemo = {
    ...memo,
    id: memo.id || crypto.randomUUID(),
    createdAt: memo.createdAt || new Date().toISOString(),
  };
  return writeRecords((records) => [savedMemo, ...records.filter((item) => item.id !== savedMemo.id)]);
}

export function deleteVisitMemo(id: string): Promise<VisitMemo[]> {
  return writeRecords((records) => records.filter((memo) => memo.id !== id));
}

/** 기록을 파일로 내려받는다(잠겨 있으면 빈 목록이라 잠금을 연 뒤에 쓴다). 파일은 암호화하지 않는다. */
export function exportVisitMemos(records: VisitMemo[]) {
  const payload = { format: "jinryo-memo-export", version: 1, exportedAt: new Date().toISOString(), records };
  const url = URL.createObjectURL(new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" }));
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = `jinryo-memo-${new Date().toISOString().slice(0, 10)}.json`;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export const RETENTION_MONTHS = [0, 6, 12, 36] as const;
/** months 0 은 지우지 않음(기본). confirmed 는 이 기간으로 지우는 것을 한 번 확인받았는지. */
export type Retention = { months: (typeof RETENTION_MONTHS)[number]; confirmed: boolean };

export function getRetention(): Retention {
  const off: Retention = { months: 0, confirmed: false };
  if (typeof window === "undefined") return off;
  try {
    const value = JSON.parse(window.localStorage.getItem(RETENTION_KEY) ?? "null") as Retention | null;
    const months = RETENTION_MONTHS.find((item) => item === value?.months);
    return months ? { months, confirmed: value?.confirmed === true } : off;
  } catch {
    return off;
  }
}

function setRetention(value: Retention) {
  if (value.months === 0) window.localStorage.removeItem(RETENTION_KEY);
  else window.localStorage.setItem(RETENTION_KEY, JSON.stringify(value));
  notifyListeners();
}

/** 만든 날짜가 months 개월보다 더 지났는지. 날짜를 알 수 없는 기록은 지우지 않는다. */
export function isExpired(memo: VisitMemo, months: number, now: Date): boolean {
  if (months <= 0) return false;
  const limit = new Date(now);
  limit.setDate(1);
  limit.setMonth(limit.getMonth() - months);
  const lastDay = new Date(limit.getFullYear(), limit.getMonth() + 1, 0).getDate();
  limit.setDate(Math.min(now.getDate(), lastDay));
  return Date.parse(memo.createdAt) < limit.getTime();
}

async function removeExpired(months: number, now: Date) {
  await writeRecords((records) => records.filter((memo) => !isExpired(memo, months, now)));
}

/** 시작할 때 부른다. 처음 지우기 전에는 건수를 보여 주고 확인받는다. 지운 건수를 돌려준다. */
export async function applyRetention(confirm: (count: number) => boolean, now = new Date()): Promise<number> {
  const { months, confirmed } = getRetention();
  const count = loadVisitMemos().filter((memo) => isExpired(memo, months, now)).length;
  if (count === 0 || (!confirmed && !confirm(count))) return 0;
  await removeExpired(months, now);
  setRetention({ months, confirmed: true });
  return count;
}

/** 기간을 고른다. 지울 것이 있는데 취소하면 설정을 바꾸지 않고 null. */
export async function chooseRetention(
  months: Retention["months"],
  confirm: (count: number) => boolean,
  now = new Date(),
): Promise<number | null> {
  const count = loadVisitMemos().filter((memo) => isExpired(memo, months, now)).length;
  if (count > 0) {
    if (!confirm(count)) return null;
    await removeExpired(months, now);
  }
  setRetention({ months, confirmed: count > 0 });
  return count;
}
