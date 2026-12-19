# Changelog

## 1.19.0

### Added
- **Scenario every reply** (Compose panel): every new assistant reply gets a
  Scenario picture (mode 2) attached to it. It is exclusive with **POV every
  reply** — turning one on turns the other off, and one reply gets exactly one
  automatic picture. A settings store with both flags set resolves to POV.
- **Echo** (Compose panel): draws three takes of the same LLM-written prompt
  with three distinct ComfyUI seeds, back to back inside a single VRAM handoff,
  and attaches all three to the message before the GPU is handed back to the
  chat LLM. A fixed Seed renders `seed, seed+1, seed+2`; an empty or negative
  seed draws three distinct random seeds. Seeds are written both to `%seed%`
  placeholders and to sampler nodes that declare `seed` / `noise_seed`, so
  workflows without the placeholder still get distinct takes. Background mode
  stays one image.

### Changed
- Release README rewritten for GitHub (install, features, tested
  configurations, limitations, development). The previous 1.18.1 README is
  kept outside the repository as an archive.
- `manifest.json`: version 1.19.0, short description.
- Unit tests grew to 451 cases (auto gate, seed helpers, v1.19 feature
  contracts, plus the restored README contract tests).

## 1.18.1 and earlier
See the archived README (`README-archive-v1.18.1.md` in the workspace) and the
Open-issues register for the history of the pre-release `Krea2Gen` line:
VRAM handoff, reference board, LoRA library/curation, Atelier shell and skins,
debug log, security and design audits.
