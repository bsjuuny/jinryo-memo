# jinryo-memo (진료메모)

Frontend-only MVP that helps a user organize symptoms/questions before a hospital visit
into a summary they can hand (or read) to a doctor. No backend, no accounts — all data
stays in `localStorage`.

## Tech stack

Next.js 16 (App Router, static export — `output: 'export'` in `next.config.ts`), React
19, TypeScript, Tailwind CSS 4. `@playwright/test` present as a dev dependency (no
visible spec files found at time of writing — verify before assuming test coverage
exists).

## Commands

```bash
npm install
npm run dev       # http://localhost:3000
npm run build      # static export -> out/
npm run lint
npm run deploy      # build + node scripts/deploy.mjs (FTP upload of out/ to Cafe24)
```

## Key files

- `src/types/visitMemo.ts` — `VisitMemo` / `VisitSummary` types, the single source of
  truth for the record shape.
- `src/lib/summary.ts` — pure rule-based summary builder (`buildVisitSummary`) and
  safety-keyword detector (`hasSafetyKeyword`, `SAFETY_KEYWORDS`: 고열/호흡곤란/의식저하/
  경련/탈수 등). No AI/LLM involved anywhere in this project.
- `src/lib/storage.ts` — `localStorage`-backed CRUD for saved records.
- `src/components/SymptomForm.tsx`, `VisitSummaryCard.tsx`, `SafetyNotice.tsx`,
  `RecordList.tsx`, `CopySummaryButton.tsx` — input form, generated summary card, safety
  banner, history list, clipboard copy.
- `scripts/deploy.mjs` — FTP-uploads `out/` to Cafe24 after `npm run build`.

## Gotchas

- `next.config.ts` sets `basePath`/`assetPrefix: '/jinryo-memo'` and static `output:
  'export'` — this app is served from a subpath on shared hosting, not the domain root;
  don't add server-only Next.js features (API routes, middleware, ISR) since the export
  target can't run them.
- Explicit safety boundaries (see README "안전 원칙" and enforced by
  `hasSafetyKeyword`): the app must never diagnose, suggest medication, guess a disease
  name, or assert emergency status — it only flags that certain described symptoms
  warrant prompt medical contact and otherwise produces a neutral rule-based summary.
  Do not add anything that infers a diagnosis or treatment.
- All persistence is client-side `localStorage`; there is no server to sync/back up
  records, and clearing browser storage deletes history permanently.
