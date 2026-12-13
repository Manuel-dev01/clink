# AI USAGE (draft: facts; the owner completes and rewrites this)

Tool: Claude Code (Anthropic). TODO(owner): model(s) and plan used; whether the $20 AI allowance was claimed.

## What the record shows

| Area | What AI did | Where it shows |
|---|---|---|
| Build sessions | The build ran in Claude Code sessions started from a written brief (`MASTER_PROMPT.md`, kept out of the public repo) that set constraints: pinned versions, testnet only, small reviewable steps, explain every payment change, no AI co-author lines in commits, docs as fact drafts for the owner to rewrite | `README.md` (folder index), `.gitignore` |
| Day 0 spikes S1–S4 | Wrote and ran the spike scripts locally (hub fnn on the laptop, browser nodes in headless Chrome via puppeteer-core), recorded measured numbers and raw output | `scripts/spikes/*.ts`, `spikes/SPIKES.md`, `spikes/results/*.jsonl`, DECISIONS.md (Dec 13, "Run the Day 0 spikes locally") |
| Reading Fiber's source | Traced the reserve and auto-accept behaviour to fnn source lines | SPIKES.md S3 + follow-up, ARCHITECTURE.md §4–5 |
| Code | Player app, show server, scripts, nginx/systemd/VPS setup were written in these sessions | commit `6be4c08` (74 files, first cut) |
| Debugging on the VPS | Fixes after the first live run: hub redial (`keepHubLink`), reconnect after a show ends, parking funded opens | DECISIONS.md (redial row), commit `4f243b0` |
| Recommendations | Proposed options with evidence; the owner decided (e.g. Gate G0 option A "chosen by the owner") | DECISIONS.md, SPIKES.md "Gate G0" |
| Docs | Drafted fact sheets headed "draft: facts; rewrite the prose yourself": PAYMENTS, RUNBOOK, PROJECT_DETAILS notes, and (Dec 13) ARCHITECTURE, LIVE-VS-MOCKED, this file, and the VALIDATION / MARKET-GTM / ROADMAP skeletons | `docs/*.md` headers |

## Decisions recorded as the owner's

From DECISIONS.md: build Clink! as the entry; Gate G0 option A; solo team; VPS choice (Vultr, budget); sslip.io domains.

## Limits of this record

- Git history has 2 commits (both 2026-12-13); the first contains the whole first cut, so the history does not separate AI-written from hand-written lines.
- Both commits are authored by the owner, with no AI co-author lines (by the owner's rule).

## TODO(owner)

- TODO(owner): how you reviewed AI-written code, especially payouts (`server/src/payouts.ts`), onboarding (`server/src/onboarding.ts`) and invoice checks (`server/src/invoices.ts`).
- TODO(owner): which parts you wrote or changed by hand.
- TODO(owner): whether AI was used for the planning/research documents (PLAN.md, RESEARCH.md) and the idea scoring.
- TODO(owner): where AI got things wrong and how you caught it (issues the record shows were caught by testing: 101 CKB grant too small, auto-accept threshold set to the channel size, no redial after the single bootnode dial).
- TODO(owner): AI use in the video, pitch or submission text (if any).
