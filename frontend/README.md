# BizArc Frontend Console

React 19 + TypeScript + Vite + Wagmi web interface for the BizArc Autonomous Treasury Platform.

## Prerequisites

- Node.js (v20+ recommended)
- Running BizArc backend API on `http://localhost:3000` (Vite proxies `/api` requests automatically via `frontend/vite.config.ts`)

## Local Development

```bash
npm install
npm run dev
```

Opens at `http://localhost:5173`.

## Type-Check & Production Build

```bash
npx tsc --noEmit
npm run build
```

Outputs the production static bundle to `frontend/dist/`.

## End-to-End Tests

Playwright smoke specs live under `frontend/e2e/`:

```bash
npx playwright test
```
