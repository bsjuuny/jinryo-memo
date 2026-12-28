"use client";

import { useEffect, useRef, useState, useSyncExternalStore, type FormEvent } from "react";
import { lockAfterSave } from "@/lib/autosave";
import {
  applyRetention,
  canUseLock,
  chooseRetention,
  deleteAllVisitMemos,
  disableLock,
  enableLock,
  getLockState,
  getRetention,
  hasDamagedData,
  hasUnmergedData,
  RETENTION_MONTHS,
  subscribeVisitMemos,
  type Retention,
} from "@/lib/storage";

type PrivacyPanelProps = {
  noSave: boolean;
  onNoSaveChange: (value: boolean) => void;
  onDeletedAll: () => void;
  flushDraft: () => Promise<boolean>;
};

const confirmExpired = (count: number) =>
  window.confirm(`보유 기간이 지난 진료메모 ${count}건을 지울까요? 만든 날짜 기준이며, 지우면 되살릴 수 없습니다.`);
const retentionLabel = (months: number) =>
  months === 0 ? "지우지 않음" : months < 12 ? `${months}개월` : `${months / 12}년`;

const MIN_PASSWORD = 6;
const inputClass =
  "min-h-11 rounded-lg border border-slate-200 px-3 text-sm outline-none focus:border-teal-500 focus:ring-4 focus:ring-teal-100";
const buttonClass =
  "min-h-11 rounded-lg border border-slate-300 bg-white px-3 text-sm font-bold text-slate-700 hover:bg-slate-50 disabled:opacity-50";

export function PrivacyPanel({ noSave, onNoSaveChange, onDeletedAll, flushDraft }: PrivacyPanelProps) {
  const lockState = useSyncExternalStore(subscribeVisitMemos, getLockState, () => "off" as const);
  const damaged = useSyncExternalStore(subscribeVisitMemos, hasDamagedData, () => false);
  const unmerged = useSyncExternalStore(subscribeVisitMemos, hasUnmergedData, () => false);
  const lockSupported = useSyncExternalStore(subscribeVisitMemos, canUseLock, () => true);
  const [password, setPassword] = useState("");
  const [again, setAgain] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const months = useSyncExternalStore(subscribeVisitMemos, () => getRetention().months, () => 0 as const);
  const checkedRef = useRef(false);

  // 화면을 열 때 한 번, 고른 보유 기간이 지난 기록을 지운다.
  useEffect(() => {
    if (checkedRef.current) return;
    checkedRef.current = true;
    applyRetention(confirmExpired).then(
      (count) => count > 0 && setMessage(`보유 기간이 지난 진료메모 ${count}건을 지웠습니다.`),
      () => setMessage("보유 기간이 지난 기록을 지우지 못했습니다."),
    );
  }, []);

  function handleRetention(next: Retention["months"]) {
    void run(async () => {
      if (!(await flushDraft())) return "입력한 내용을 저장하지 못해 보유 기간을 바꾸지 않았습니다.";
      const removed = await chooseRetention(next, confirmExpired);
      if (removed === null) return "보유 기간을 바꾸지 않았습니다.";
      if (removed > 0) onDeletedAll();
      return removed > 0 ? `진료메모 ${removed}건을 지웠습니다.` : "보유 기간을 저장했습니다.";
    });
  }

  async function handleLockNow() {
    if (noSave && !window.confirm("저장하지 않는 중이라 지금 입력한 내용은 사라집니다. 잠글까요?")) return;
    if (!(await lockAfterSave(flushDraft))) {
      setMessage("입력한 내용을 저장하지 못해 잠그지 않았습니다. 내용을 복사한 뒤 다시 시도해 주세요.");
    }
  }

  async function run(task: () => Promise<string>) {
    setBusy(true);
    setMessage("");
    try {
      setMessage(await task());
      setPassword("");
      setAgain("");
    } catch {
      setMessage("처리하지 못했습니다. 기록은 그대로입니다.");
    } finally {
      setBusy(false);
    }
  }

  function handleLockSubmit(event: FormEvent) {
    event.preventDefault();
    if (lockState === "unlocked") {
      void run(async () => ((await disableLock(password)) ? "잠금을 껐습니다." : "비밀번호가 맞지 않습니다."));
      return;
    }
    if (password.length < MIN_PASSWORD || password !== again) {
      setMessage(`비밀번호는 ${MIN_PASSWORD}자 이상으로, 두 칸에 똑같이 입력해 주세요.`);
      return;
    }
    void run(async () => {
      await enableLock(password);
      return "잠금을 켰습니다. 다음에 열 때 비밀번호를 입력합니다.";
    });
  }

  function handleDeleteAll() {
    if (!window.confirm("저장된 진료메모를 모두 지울까요? 지우면 되살릴 수 없습니다.")) return;
    onDeletedAll();
    void run(async () => {
      await deleteAllVisitMemos();
      return "이 기기의 진료메모를 모두 지웠습니다.";
    });
  }

  return (
    <section className="no-print rounded-lg border border-slate-200 bg-white p-4 text-sm leading-6 text-slate-600 shadow-sm">
      <p>
        입력한 내용은 이 기기의 브라우저에만 저장되고 서버로 보내지 않습니다. 지우기 전까지 남으므로 여럿이 쓰는
        기기에서는 사용 후 지워 주세요. 건강에 관한 정보이니 복사·인쇄한 내용도 주의해 주세요.{" "}
        <a href="/privacy.html" className="font-bold text-teal-700 underline">
          개인정보처리방침
        </a>
      </p>
      {damaged && (
        <p role="alert" className="mt-2 text-amber-800">
          읽지 못한 이전 기록이 있습니다. 원본은 덮어쓰지 않고 이 기기에{" "}
          {lockState === "unlocked" ? "암호화해" : "암호화 없이"} 보관합니다. 모두 지우기를 누르면 함께 지워집니다.
        </p>
      )}
      {unmerged && (
        <p role="alert" className="mt-2 text-amber-800">
          예전 화면에서 저장한 기록을 아직 합치지 못했습니다. 지우지 말고, 이 브라우저의 저장 공간을 비운 뒤 다시 잠그고
          열어 주세요.
        </p>
      )}
      <label className="mt-2 flex items-center gap-2">
        <input type="checkbox" checked={noSave} onChange={(e) => onNoSaveChange(e.target.checked)} />
        이번에는 저장하지 않기 (이미 저장된 메모는 그대로 남습니다)
      </label>
      {noSave && <p className="mt-1 text-slate-500">체크를 풀면 지금 입력해 둔 내용이 저장됩니다.</p>}
      <details className="mt-2">
        <summary className="cursor-pointer font-bold text-slate-700">
          {lockState === "unlocked" ? "잠금 사용 중" : "비밀번호 잠금 (선택)"} · 기록 지우기
        </summary>
        <div className="mt-3 grid gap-3">
          {lockSupported ? (
            <form className="grid gap-2" onSubmit={handleLockSubmit}>
              <p>
                {lockState === "unlocked"
                  ? "잠금을 끄면 기록이 다시 암호화 없이 저장됩니다. 비밀번호를 입력해 주세요."
                  : "잠금을 켜면 저장된 기록을 암호화합니다. 비밀번호를 잊으면 기록을 되살릴 수 없습니다."}
              </p>
              <input
                type="password"
                aria-label="잠금 비밀번호"
                placeholder="비밀번호"
                autoComplete={lockState === "unlocked" ? "current-password" : "new-password"}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className={inputClass}
              />
              {lockState !== "unlocked" && (
                <input
                  type="password"
                  aria-label="잠금 비밀번호 확인"
                  placeholder="비밀번호 다시 입력"
                  autoComplete="new-password"
                  value={again}
                  onChange={(e) => setAgain(e.target.value)}
                  className={inputClass}
                />
              )}
              <button type="submit" disabled={busy || !password} className={buttonClass}>
                {lockState === "unlocked" ? "잠금 끄기" : "잠금 켜기"}
              </button>
              {lockState === "unlocked" && (
                <button type="button" onClick={() => void handleLockNow()} className={buttonClass}>
                  지금 잠그기
                </button>
              )}
              {lockState === "unlocked" && <p>지금 잠그기는 이 탭만 잠급니다. 다른 탭은 닫아 주세요.</p>}
            </form>
          ) : (
            <p>잠금은 https 주소로 접속했을 때 쓸 수 있습니다.</p>
          )}
          <label className="grid gap-1.5">
            <span>보유 기간 (만든 날짜 기준, 화면을 열 때 지난 기록을 지웁니다)</span>
            <select
              value={months}
              disabled={busy}
              onChange={(e) => handleRetention(Number(e.target.value) as Retention["months"])}
              className={inputClass}
            >
              {RETENTION_MONTHS.map((item) => (
                <option key={item} value={item}>
                  {retentionLabel(item)}
                </option>
              ))}
            </select>
          </label>
          <button
            type="button"
            onClick={handleDeleteAll}
            disabled={busy}
            className="min-h-11 rounded-lg border border-rose-200 bg-white px-3 text-sm font-bold text-rose-700 hover:bg-rose-50"
          >
            저장된 기록 모두 지우기
          </button>
        </div>
      </details>
      {message && <p role="status" className="mt-2 font-bold text-teal-800">{message}</p>}
    </section>
  );
}
