# Changelog

Engineering log of what changed in each release and audit round, newest first.

## 1.21.1

### Fixed
- Character LoRA block: the character editor popup is a fixed-height flex
  column; the block's `overflow: hidden` (rounded corners) zeroed its
  automatic minimum size, so the column crushed it to a ~0px slit and the
  drawer never expanded. `flex-shrink: 0` pins it. Broken since the v1.19.0
  folio restyle; verified live in the character editor. Regression test in
  the style contract (test count: 460).

## 1.21.0

### Added
- Bundled `workflows/Krea2-T2I-ST.json`: API-format Krea 2 text-to-image graph
  with `%prompt%`, `%width%`, `%height%` and `%seed%` placeholders and neutral
  loader placeholder names (`diffusion_model.safetensors`,
  `text_encoder.safetensors`, `vae.safetensors`).
- README: bundled-workflow setup section; "Three layers" table (LLM semantic,
  SillyAtelier execution, ComfyUI rendering); "Manual steps vs. one interface"
  comparison.
- Tests: workflow bundle contracts, release-hygiene scan.

### Changed
- Source comments, test workflow fixture and UI placeholders carry no
  installation-specific model names, local filenames or dated development notes.
- Manifest author and description updated.
- Test suite moved out of the repository to a sibling `../SillyAtelier-tests/`
  folder; `test/` is untracked and removed from release history.
- Test count: 459.

### Fixed
- Adaptive skin: closed the `text-shadow` rule after removing the launcher-card
  selectors. The `:root` token block had merged into the descendant selector
  list and overrode Adaptive and Flow token overrides with the fixed Editorial
  tokens.

## 1.20.0

### Added
- Echo takes field under the Echo switch in Compose (1-99, default 3): number
  of takes per draw, rendered inside one VRAM handoff and attached before the
  GPU is returned to the LLM.

### Changed
- SillyAtelier's block in SillyTavern's extensions menu is a plain ST inline
  drawer (ST header, chevron, `menu_button` controls); the custom launcher
  card and its skin styles were removed.
- CharacterLoRA settings drawer removed from SillyTavern's extensions menu;
  its controls (LoRA roots, trigger separator, always-on LoRAs, bulk add) moved
  to SillyAtelier -> Settings -> LoRA. Standalone `SillyTavern-CharacterLoRA`
  extension retired.
- Test count: 454.

## 1.19.0

### Added
- Scenario every reply switch (Compose): every new assistant reply gets a
  Scenario picture (mode 2) attached. Exclusive with POV every reply: enabling
  one disables the other, and a settings store with both flags resolves to POV.
- Echo switch (Compose): N takes of one LLM-written prompt with distinct
  ComfyUI seeds, back to back in a single VRAM handoff, attached to the same
  message. A fixed Seed renders `seed, seed+1, seed+2, ...`; an empty or
  negative Seed draws distinct random seeds. Seeds are written to `%seed%`
  placeholders and to sampler nodes declaring `seed` / `noise_seed`. Background
  mode stays one image.
- Tests for the every-reply gate, seed helpers and v1.19 feature contracts.

### Changed
- README rewritten for GitHub release (install, features, tested
  configurations, limitations, development); the 1.18.1 README archived outside
  the repository.
- `manifest.json` version and description.
- Test count: 451.

## Audit and hardening rounds - 2026-12-18

### Design audit (2026-12-18)
- Audited: v1.18.1 (30 JS modules, 3 CSS sheets, 20,049 source lines) plus the
  staged SillyAtelier rebrand; 380 unit tests passing.
- Verdict: not release-ready; blockers at integration seams, not in the engine.
- Findings: undeclared dependency on a patched SillyTavern core route
  (`/api/sd/relay`); concurrency/lifecycle holes in `index.js` (module-level
  rebuild flags, no chat-switch guard, no cancel path, tool fallback outside
  the busy flag); `Enabled` not gating the image tool; blank Seed resolving to
  seed 0 for `%seed%` workflows; UI coverage by source-string contracts and a
  manual harness instead of DOM tests.
- Defect catalogue: 28 items, D1-D28 (1 P0, 11 P1, 16 P2).
- Work packages defined: WP-A host seam/relay, WP-B correctness, WP-C
  lifecycle/concurrency, WP-D transport/budgets, WP-E diagnostics, WP-F
  repository/documentation hygiene.

### Fix round 1 - stages 3-4 (2026-12-18)
- Rebrand: user-facing strings and folder renamed `Krea2Gen` -> SillyAtelier;
  internal keys, paths and read aliases retained.
- Relay moved from the patched core route to a bundled SillyTavern server
  plugin (`server-plugin/sillyatelier-relay/`, routes under
  `/api/plugins/sillyatelier-relay/`, `enableServerPlugins: true`); the core
  patch was reverted. Plugin: loopback-only targets, GET/POST only, redirects
  not followed, timeout capped at 300 s, headers sanitized.
- Reference wiring generalized: encoder profile read from `/object_info`;
  candidates `Krea2RefsEncode`, `TextEncodeQwenImageEditPlus`,
  `TextEncodeQwenImageEdit`, `Krea2EditGroundedEncode`; `refs_node` setting.
- Hardcoded paths and host assumptions removed: legacy `:8190 -> :8188`
  migration, `ws://127.0.0.1:8188` fallback, `127.0.0.1:8000` CORS hint,
  installation path placeholders, machine workflow path in tests, env-driven
  `live-handoff-check`.
- Data migration: `server-plugin/sillyatelier-relay/migrate.mjs`,
  `POST /api/plugins/sillyatelier-relay/migrate`, `tools/migrate-legacy.mjs`,
  read aliases.
- WP-B correctness: blank or negative Seed resolves to random (`resolveSeed`);
  `enabled` gates tool registration and generation (`DisabledError`);
  `CancelledError` path without an error toast; one toast per failure
  (`toastError`); encoder whitelist extended (`CLIPTextEncodeFlux`,
  `T5TextEncode`, generic text/clip nodes); model and encoder overrides scoped
  to the prompt encoder and sampler model chains; text-form tool pickup recorded
  against the run; fresh array defaults per settings instance.
- WP-C lifecycle/concurrency: `activeRun` object with `AbortController`
  replaces the busy flag; Cancel button and `/gen_krea2_cancel`; 10-minute
  ComfyUI timeout; chat-switch guard on delivery and board writes; single-flight
  prompt round; FIFO tool queue (cap 3, dedupe); tool fallback runs as a normal
  run; curation round skipped while a reply generates.
- Tests: 380 -> 390 (stage 3) -> 399 (stage 4).

### Defects round - D10-D28 (2026-12-18)
- D10 peer reads (LoRA scan, WHEN draft, CLIPLoader list, `/object_info`
  sampling) through relay-first `comfyPeerFetch`.
- D16 writer request budget derived from ST chat-completion settings
  (`openai_max_context` minus `openai_max_tokens`); `promptBudget()` and
  `truncateMiddle()`.
- D17 launcher mounts in `#extensions_settings` (fallback
  `#extensions_settings2`), no `#sd_container` dependency.
- D18 all-chats reference scan: concurrency pool of 4, progress, per-open cache,
  forced rescan.
- D21 dead `window_pos` key removed; `comfy_placeholders` documented.
- D22 Escape guard for ST popups; D23 unified layout modal (`inert`, scroll
  lock, focus trap, `aria-modal`); D24 section error message escaped.
- D26 README drift corrected.
- D28 section handles closed before replacement (board, global board, debug,
  LoRA board).
- Manual LoRA add without lora-manager: form, `manualEntryFrom()`,
  `sanitizeLoraPath()`.
- Debug log: incremental append for new entries; Copy log (clipboard JSON
  snapshot, download fallback).
- Tests: 438 passing. Open defects from the Stage 1 catalogue: none.

### Security audit (2026-12-18)
- Scope: shipped code, staged copy identical to live; 438/438 tests passing.
- Verdict: no P0, no P1.
- Verified: relay loopback-only allowlist, http/https only, GET/POST only,
  `redirect: 'manual'`, timeout cap (5 s default, 300 s max), CR/LF-stripped
  headers, client-disconnect abort; plugin routes mount after ST login and CSRF
  middleware; HTML sinks escaped; no `eval` or `new Function`; text-form tool
  calls parsed with `JSON.parse` only; slugified file names; two LLM-facing
  tools whose handlers write nothing; keys sent only to configured loopback URLs
  and absent from the debug log; no `localStorage` or `sessionStorage`.
- Open P2 findings (3): relay buffers the whole upstream response (timeout caps
  time, not size); `/migrate` is synchronous and reads whole files;
  `concept.image` accepts external URLs.
- Not verified: live-server runtime; ComfyUI and lora-manager runtime
  end-to-end; character-card import path (static review only).

### Security best-practices audit (2026-12-18)
- Result: no Critical or High; 1 Medium, 3 Low, plus informational notes.
- Medium (deferred, ST-core decision): JS-CSP-001, host page renders untrusted
  content with CSP disabled.
- Lows fixed: relay streams upstream responses with a 32 MiB cap; relay and
  migrate 5xx responses return static messages; `uploadConcept` rejects
  `concept.image` outside `/user/images/` (`isUserImagesPath` in `refs.js`).
- Tests: 441/441 passing.

## 1.18.1
- Adaptive skin: Compose recipe cards use a flat surface tinted by the card's
  accent instead of a hardcoded cream fade; primary button orb and card
  highlights derive from the theme paper and ink.

## 1.18.0
- Atelier skin cycle includes Adaptive (theme-derived colours, opt-in).
- Side panel resizable from a bottom-right grip (`atelier_size`); dockable to
  the left or right margin (`atelier_side`: top-bar button, header
  double-click, drag-to-edge).
- Header button clicks landing on an SVG glyph are handled by the button
  instead of the drag handler.
- Debug log and console name modes in words ("POV mode", "Last message mode").

## 1.17.0
- Reference bakes use a dedicated LLM description pass by default: kind, label
  and optional notes are sent as a rebuilt [system, user] request with no chat
  history or scene preset, normalized to the kind's orientation.
- Local template remains the fallback on failure, empty reply, or when
  "Describe references with the LLM" (`krea2_gen_bake_llm`, default on) is off.
- Debug log records the LLM request, reply, prompt and fallback reason.

## 1.16.0
- Person reference kind.

## 1.15.0
- Editorial and Flow Atelier skins.

## 1.14.0
- Atelier shell.

## 1.13.0
- `SillyTavern-CharacterLoRA` disabled; its machinery is absorbed in
  `charlora.js`.
