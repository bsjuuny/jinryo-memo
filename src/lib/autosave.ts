import type { VisitMemo } from "@/types/visitMemo";
import { lockVisitMemos } from "./storage.ts";

type AutosaveOptions = {
  save: (memo: VisitMemo) => Promise<VisitMemo[]>;
  /** 자동 저장할 만큼 내용이 있는지 */
  worthSaving: (memo: VisitMemo) => boolean;
  onSaved: (saved: VisitMemo) => void;
  onError: () => void;
  delay?: number;
};

const TEXT_FIELDS = [
  "age", "startedAt", "mainSymptoms", "medications", "additionalSymptoms", "eatingDrinking", "sleep", "questions", "notes",
] as const;

function hasText(memo: VisitMemo) {
  return memo.temperatureRecords.length > 0 || TEXT_FIELDS.some((field) => memo[field].trim() !== "");
}

/** 입력 중인 초안의 지연 저장. flush 는 기다리지 않고 지금 저장한다. */
export function createAutosave({ save, worthSaving, onSaved, onError, delay = 2000 }: AutosaveOptions) {
  let draft: VisitMemo | null = null;
  let newId: string | undefined;
  let paused = false;
  let generation = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let chain: Promise<unknown> = Promise.resolve();

  function write(): Promise<boolean> {
    const item = draft;
    if (!item) return Promise.resolve(true);
    draft = null;
    const form = generation;
    const id = item.id || newId;
    const run = chain.then(async () => {
      try {
        const memo = { ...item, id: id || (newId ??= crypto.randomUUID()) };
        const records = await save(memo);
        if (form === generation) onSaved(records.find((record) => record.id === memo.id) ?? records[0]);
        return true;
      } catch {
        // 다른 메모로 넘어간 뒤의 실패는 현재 화면에 알리지 않는다.
        if (form === generation) {
          draft ??= item;
          onError();
        }
        return false;
      }
    });
    chain = run;
    return run;
  }

  function schedule() {
    clearTimeout(timer);
    if (!paused && draft && worthSaving(draft)) timer = setTimeout(() => void write(), delay);
  }

  return {
    update(memo: VisitMemo) {
      draft = memo;
      schedule();
    },
    setPaused(value: boolean) {
      paused = value;
      schedule();
    },
    async flush(): Promise<boolean> {
      clearTimeout(timer);
      await chain;
      while (!paused && draft && hasText(draft)) {
        if (!(await write())) return false;
      }
      return true;
    },
    reset() {
      clearTimeout(timer);
      generation += 1;
      draft = null;
      newId = undefined;
    },
    dispose() {
      clearTimeout(timer);
    },
  };
}

/** 초안을 먼저 저장하고 잠근다. 저장에 실패하면 잠그지 않고 false. */
export async function lockAfterSave(flush: () => Promise<boolean>): Promise<boolean> {
  if (!(await flush())) return false;
  lockVisitMemos();
  return true;
}
