# Changelog

## 1.21.0

### Added
- Bundled `workflows/Krea2-T2I-ST.json`: the API-format Krea 2 text-to-image
  graph with `%prompt%`, `%width%`, `%height%` and `%seed%` placeholders,
  neutral loader placeholder names, and setup instructions in the README.
- README sections on the three layers (LLM semantic, SillyAtelier execution,
  ComfyUI rendering) and on the manual-steps versus one-interface workflow.

### Changed
- Removed personal model names, local filenames and dated dev notes from
  shipped source comments, the test workflow fixture and UI placeholders.
- Manifest author and description refreshed.

## 1.20.0

### Added
- **Echo takes** field under the Echo switch in Compose (1–99, default 3): an
  arbitrary number of takes per draw, all inside one VRAM handoff and attached
  before the GPU returns to the chat LLM.

### Changed
- SillyAtelier's block in SillyTavern's extensions menu is a plain ST inline
  drawer (ST header, chevron and `menu_button` controls); it no longer carries
  the custom launcher card, and the Atelier skins no longer style it.
- Character LoRA is fully bundled: its old settings drawer was removed from
  SillyTavern's extensions menu and its controls (LoRA roots, trigger
  separator, always-on LoRAs, bulk add) now live in SillyAtelier → Settings →
  LoRA. The standalone `SillyTavern-CharacterLoRA` extension is retired.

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
