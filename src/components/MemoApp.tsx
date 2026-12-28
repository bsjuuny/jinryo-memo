"use client";

import { useState, useSyncExternalStore, type FormEvent } from "react";
import { deleteAllVisitMemos, getLockState, subscribeVisitMemos, unlockVisitMemos } from "@/lib/storage";
import { SymptomForm } from "./SymptomForm";

// 잠겨 있으면 입력 화면을 아예 만들지 않는다(화면 상태에 기록이 남지 않게).
export function MemoApp() {
  const lockState = useSyncExternalStore(subscribeVisitMemos, getLockState, () => "off" as const);
  return lockState === "locked" ? <LockScreen /> : <SymptomForm />;
}

function LockScreen() {
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      if (!(await unlockVisitMemos(password))) setError("비밀번호가 맞지 않습니다.");
    } catch {
      setError("기록을 열지 못했습니다. 이 브라우저와 접속 주소(https)를 확인해 주세요.");
    } finally {
      setBusy(false);
    }
  }

  function handleDeleteAll() {
    if (window.confirm("저장된 진료메모를 모두 지울까요? 지우면 되살릴 수 없습니다.")) {
      void deleteAllVisitMemos();
    }
  }

  return (
    <section className="mx-auto mt-10 max-w-md rounded-lg border border-teal-100 bg-white p-5 shadow-sm">
      <h1 className="text-2xl font-black text-slate-950">진료메모</h1>
      <p className="mt-2 text-sm leading-6 text-slate-600">기록이 잠겨 있습니다. 비밀번호를 입력해 주세요.</p>
      <form className="mt-4 grid gap-3" onSubmit={handleSubmit}>
        <label className="grid gap-1.5">
          <span className="text-sm font-bold text-slate-700">비밀번호</span>
          <input
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            className="min-h-11 rounded-lg border border-slate-200 px-3 text-sm outline-none focus:border-teal-500 focus:ring-4 focus:ring-teal-100"
          />
        </label>
        {error && <p role="alert" className="text-sm text-rose-700">{error}</p>}
        <button
          type="submit"
          disabled={busy || !password}
          className="min-h-11 rounded-lg bg-teal-700 px-4 text-sm font-bold text-white disabled:opacity-50"
        >
          {busy ? "여는 중..." : "잠금 열기"}
        </button>
      </form>
      <p className="mt-4 text-xs leading-5 text-slate-500">
        비밀번호를 잊으면 기록을 되살릴 방법이 없습니다. 처음부터 다시 쓰려면 모두 지워야 합니다.
      </p>
      <button type="button" onClick={handleDeleteAll} className="mt-2 text-xs font-bold text-rose-700">
        저장된 기록 모두 지우기
      </button>
    </section>
  );
}
