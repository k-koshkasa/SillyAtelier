# SillyAtelier

SillyAtelier draws images inside SillyTavern roleplay. The chat LLM writes the
image prompt from the live scene, ComfyUI renders it, and an in-extension
**VRAM handoff** lets the language model and the image model take turns on one
GPU: the chat's KV cache is saved before the render and restored after, so the
conversation survives the handoff and the next chat turn comes back warm.

Character LoRAs, a per-chat reference board of images, model-requested pictures
and a curated LoRA library with human-written "when to use" rules are built in.

- Version 1.20.0 · 454 unit tests (`node --test test/*.test.mjs`) · no external
  runtime dependencies beyond SillyTavern itself.

---

## Install

### What you need

**Required**

1. **SillyTavern with a chat-completion source connected to a model.** The
   prompt writer *is* your chat LLM — it rebuilds the chat-completion request
   while writing the image prompt. Text-completion sources do not trigger the
   rebuild, so the extension does nothing useful there.
2. **A running ComfyUI** plus a workflow saved in SillyTavern in **API prompt
   format** (the JSON you export from ComfyUI's *Save (API)*, not the UI-graph
   format). The stock `stable-diffusion` extension does **not** need to be
   installed or enabled — SillyAtelier calls SillyTavern's server-side
   `/api/sd/comfy/*` routes, which exist either way.
3. **This folder** copied to
   `<SillyTavern>/public/scripts/extensions/third-party/SillyTavern-SillyAtelier/`,
   then reload the page and enable **SillyAtelier** in the extension menu.

**Optional — each one unlocks a feature**

| Add this | For this |
| --- | --- |
| The **relay plugin** (`server-plugin/sillyatelier-relay/`, steps below) | Using SillyTavern over an **https page, a LAN address or a phone**, where the browser cannot reach plain-http loopback services (ComfyUI, llama-swap, Basalt). Without it those legs degrade to direct browser fetches. |
| ComfyUI started with **`--enable-cors-header`** | Any leg where the *browser itself* talks to ComfyUI (reference upload, sampling vocabulary, handoff VRAM polling when no relay answers). Without the flag ComfyUI's origin middleware 403s browser-origin `/system_stats` and `/free` calls and VRAM never actually frees. |
| The **`krea2_refs` node pack** (`comfy/nodes/krea2_refs/`) | The reference board's dedicated encoder. Any ComfyUI node taking clip + prompt + IMAGE inputs also works — the extension auto-discovers one via `/object_info`. |
| **lora-manager** on ComfyUI | LoRA discovery and metadata (disk scan, Civitai keywords, descriptions) for the LoRA library. A convenience, not a requirement — add one manually in the library instead. |
| **SillyTavern-GenStatus** | Routing status lines into the shared status bar instead of toasts. Falls back automatically. |

Nothing is pre-filled: ComfyUI URL, workflow, handoff engine, model overrides
and every sampling value start empty or off. A generation started without the
two required values stops with a named error instead of posting an empty
endpoint.

### Steps

1. Copy the folder into `third-party/`, reload SillyTavern, enable the
   extension. A settings card appears in the normal extensions-settings block;
   the wand button in the message actions opens the Atelier.
2. **Settings → ComfyUI**: set **ComfyUI URL** and pick the **Workflow**
   (the dropdown lists workflows saved in SillyTavern). Optionally pick the
   diffusion model and text encoder overrides.
3. **For one-GPU sharing — Settings → Backends**: pick the **LLM handoff
   engine** (`llama-swap` or `Basalt`; `Auto` = Basalt when only a Basalt URL
   is set) and its URL. An empty URL disables the handoff; the ComfyUI half
   still runs.
4. **Relay plugin (recommended for anything but a local http page):** copy
   `server-plugin/sillyatelier-relay/` to `<SillyTavern>/plugins/`, set
   `enableServerPlugins: true` in `<SillyTavern>/config.yaml`, restart
   SillyTavern. The extension finds it automatically; no further configuration.
5. **Reference board (optional):** copy `comfy/nodes/krea2_refs/` to
   `<ComfyUI>/custom_nodes/krea2_refs/` and restart ComfyUI (or rely on
   auto-discovery of another encoder node). Then make the reference folder one
   real directory both sides can see — the real directory lives on the
   **ComfyUI** side, the junction on the SillyTavern side (the other way
   around fails on ComfyUI ≥ 0.48, whose path-containment check realpaths both
   operands):

   ```bat
   :: Windows (cmd). Replace the angle-bracket paths.
   mkdir  <ComfyUI>\input\SillyAtelier-refs
   mklink /J <SillyTavern>\data\default-user\user\images\SillyAtelier-refs ^
             <ComfyUI>\input\SillyAtelier-refs
   ```

   ```bash
   # Linux / macOS
   ln -s <ComfyUI>/input/SillyAtelier-refs \
         <SillyTavern>/data/default-user/user/images/SillyAtelier-refs
   ```

6. **Smoke test:** Compose → any recipe card. The status line above the chat
   input tracks every phase; the Debug section shows the full call log.

---

## Features

### LLM-written image prompts

One click — a Compose recipe card, a slash command, the POV shortcut, an
every-reply switch, or the model's own tool call — and the chat LLM writes a
complete image prompt from the live scene. SillyAtelier packs it into your
ComfyUI workflow, renders it, and attaches the picture to the chat. Modes
decide *what* the picture is about:

- **Character** (0) · **User** (1) · **Scenario** (2) · **Raw last message** (3)
- **Last message** (4) · **Face close-up** (5) · **Background** (7)
- **POV (last message)** (8) · **Free** (11, your own description)

<details>
<summary>How it works</summary>

- The bundled preset `sillyatelier.txt` is the only thing in the system slot
  of the generation request: a four-pass method (inventory the frame, walk it,
  set the text, light-then-close), positional phrasing, material/colour rules,
  a 300–500 word target and dialect guardrails (no tags, no negative prompt, no
  invented identity). The roleplay preset is absent while an image prompt is
  written.
- Reply contract: `===SEGMENT: Enhanced prompt===` followed by prose that
  begins `portrait, ` or `landscape, ` (the word picks the request's short/long
  sides). Parsing is fence-tolerant; the whole reply is the fallback if the
  marker is missing.
- The writer request is rebuilt from the live chat: character sheet, persona
  (only for modes whose brief names `{{user}}`), scenario (Scenario mode),
  recent turns trimmed to a budget derived from your chat-completion context
  size (`openai_max_context` − `openai_max_tokens`), then the brief. Full
  request and reply are recorded in the Debug log.
</details>

### Atelier Compose

The wand button opens **SillyAtelier** as a centred folio or a docked side
panel, with three skins (Editorial, Flow, Adaptive). **Compose** holds the
recipe cards, the free-text draw box and the chat switches:

- **POV every reply** — every finished assistant message gets a first-person
  picture of that message, attached as it lands.
- **Scenario every reply** — the same, but the picture is the chat's scenario
  (mode 2). It is **exclusive with POV every reply**: turning one on turns the
  other off, so one reply gets exactly one automatic picture.
- **Echo** — each draw renders **N takes of the same prompt with different
  ComfyUI seeds** back to back, inside a single VRAM handoff, and attaches all
  of them to the message before the GPU goes back to the chat LLM. The number
  of takes is set in the **Echo takes** field under the switch (1–99, default
  3).
- **No-thinking image rounds** — the writer's quiet call and the curation
  round send `enable_thinking: false` (via `custom_include_body`), so a
  reasoning backend answers the picture prompt directly. Ordinary chat is
  untouched.
- **Reference board** and **Debug log** links open those sections.

Echo details: the LLM prompt is written once; only the seed changes between
takes. A fixed **Seed** in Settings runs `seed, seed+1, seed+2, …`
(reproducible); an empty or negative seed draws distinct random seeds. The
seed is written both into `%seed%` placeholders and directly into sampler
nodes that declare `seed` / `noise_seed`, so workflows without the placeholder
still get distinct takes. Background mode (7) always renders a single image.
All takes are saved under distinct file names and attached to the same message
before the handoff's free/wake legs run.

### One-GPU sharing — the VRAM handoff

With a handoff engine configured, every image request runs a full GPU turn:
save the chat's KV cache → unload the LLM → wait for ComfyUI VRAM → render →
deliver the picture → free ComfyUI → load the LLM back. A 16 GB card runs both
the roleplay model and the image model with no manual swapping, and the next
chat turn is warm *with its roleplay state intact*.

<details>
<summary>How it works</summary>

The loop lives in `vram.js` (`createVramHandoff`), DOM-free and
dependency-injected, so its exact request sequence is unit-tested
(`test/vram.test.mjs` drives a scripted llama-swap/Basalt/ComfyUI through
every path). Engine selection only changes which routes do offload and
restore; a backend that cannot offload still runs the ComfyUI half and says so.

**llama-swap** (fronting llama.cpp or Basalt), per image request:

1. *Before* the writer round, `prepare()` saves the chat's KV slot:
   `/running` finds the resident model, `POST /slots/0?action=save` writes it.
   Order is the whole point — the writer round prefills the image prompt into
   slot 0, so a save made after it captures a conversation no chat turn can
   ever match. A `501` means the entry lacks `--slot-save-path`.
2. `POST /api/models/unload` puts the LLM to sleep.
3. ComfyUI `/system_stats` is polled until `vram_free` ≥ 1200 MB.
4. The image is generated through ST's `/api/sd/comfy/*` routes.
5. The picture is saved and attached to the chat **first**; only then does the
   GPU get handed back (chained, so a second image can never start mid-handoff).
   With Echo, all three takes render inside this one handoff and all three are
   attached before step 6.
6. ComfyUI `/free {unload_models, free_memory}` drops the checkpoints, then
   VRAM is polled again (`/free` returns immediately; flags apply after the
   job drains). This leg runs **even when no LLM was resident** — it is what
   stops ComfyUI from sitting on ~14 GB and blocking the next chat turn.
7. `POST /upstream/<llm>/slots/0?action=restore` wakes the LLM *and* puts the
   roleplay KV back (restore == wake). Fallback: `GET /upstream/<llm>/health`
   boots the model.
8. Wake verification for a Basalt resident: Basalt 404s `/slots/0`, so the
   boot leg is followed by a probe (`/v1/status`) and, when `loaded:false`,
   `POST /v1/load` with the 180 s timeout — naming the model Basalt was
   *actually serving* (its `model` field captured while warm), not the swap
   entry name, because aliases are separate models in Basalt's registry.

**Basalt** directly: `GET /v1/status` lists models → `POST /v1/unload` per
loaded target (409 while busy = warn and share the card; 401 = wrong key) →
poll ComfyUI VRAM → generate → deliver → `/free` → `POST /v1/load` per target
(180 s timeout). Basalt's `/sleep`/`/wake` keeps KV but is Linux-only and
page-scoped; on Windows an unload ends the engine and the KV cache with it —
run Basalt with `--conversation-cache-disk-mib` so conversations ≥ 8192 tokens
survive on disk, and start it with `--cors-origin <your ST origin>` (unless
requests go through the relay plugin).

Abort-safe: a cancelled generation still frees ComfyUI and restores the LLM
(idempotent close on the error path).
</details>

### Reference board — images as references

A per-chat board of places, outfits, props, styles and people. Draw a concept
from the board (an LLM pass describes it, ComfyUI bakes it), pin a concept to
force it into the next picture, freeze one so it stops being re-baked, or pick
its detail size. The all-chats browser scans every chat's boards read-only
through a pool of four and reports progress. Matched concepts are wired into
the workflow through the reference encoder, with `Picture N` clauses in the
prompt naming which image is which.

### LoRA injection and library

Always-on root LoRAs, per-character entries and the curated library stack are
injected into the workflow at build time (`charlora.js`, absorbed from the
retired CharacterLoRA extension; its data still works). The CharacterLoRA
extension is bundled and no longer exists as a separate extension: there is no
separate drawer in SillyTavern's extensions menu, and its settings (LoRA root
folders, trigger separator, always-on LoRAs, bulk add) live in **SillyAtelier →
Settings → LoRA**. Per-character LoRAs stay in the character editor → Advanced
Definitions. The LoRA library scans ComfyUI for installed LoRAs, keeps
human-written *when to use* rules and keywords, and can optionally run a
tool-enabled curation round per picture. No lora-manager? **Add a LoRA
manually** in the library form (path, keyword, description).

### Model-requested images

With *Let the model request images itself* enabled, the chat model gets a
`SillyAtelierGenerateImage` tool: it supplies the moment in plain words (plus
an optional framing mode), the picture lands attached to that reply once the
reply finishes. Text-form calls — models that paste the JSON into the reply
instead of using the function channel — are picked up too. The tool handler
only queues the request; the normal pipeline runs after `GENERATION_ENDED`,
and the tool is unregistered while ComfyUI is down or the extension is
disabled.

### Workflow and sampling control

- Workflows are API-format JSON with optional `%prompt%`, `%width%`,
  `%height%`, `%seed%`, `%steps%`, `%sampler%`, `%scheduler%`, `%shift%`,
  `%flow%` placeholders. Values you leave empty in the panel are never
  invented; a workflow that needs a placeholder you did not set fails with
  the missing name.
- Extra placeholders: `comfy_placeholders` (settings key only) is an array of
  `{ "find": "name", "replace": "value" }` objects, swapped as
  `%name%` in the workflow.
- Steps, sampler, scheduler, flow shift and sampling mode are written into
  the nodes that declare them (sampler and ModelSampling classes), and the
  dropdowns are filled from ComfyUI's `/object_info` with ST's sampler routes
  as a fallback.
- Reference encoder node: `refs_node` setting, or the first candidate node
  that accepts images.

### Progress, status and the health gate

ComfyUI stage progress (text encoder, sampler steps, VAE) arrives over its
WebSocket; until it does, the status line shows a seconds counter. When
ComfyUI is unreachable, the image tool is unregistered and generation refuses
before the writer round.

### Debug log

Every generation is recorded as a run: the writer request exactly as the LLM
received it, the parsed prompt, the reference selection, the full graph JSON,
the bytes that came back, and every error. In memory only — nothing touches
disk, nothing is sent anywhere. 40 runs are kept, newest-first. **Copy log**
copies a JSON snapshot of the entire history (all runs, full payloads) to the
clipboard, or downloads `sillyatelier-debug-log-<timestamp>.json` when the
clipboard is unavailable.

### Slash commands and shortcuts

- `/sillyatelier [description]`, `/sillyatelier mode:4 [text]`,
  `/sillyatelier_cancel` (pre-release aliases `/gen_krea2`,
  `/gen_krea2_cancel` still work).
- **POV shortcut:** the last message's actions submenu carries a camera
  button — one tap draws that message's scene from the player's own eyes
  (mode 8 pipeline, attached to that message). Switchable off in settings.
- **Every-reply switches** (Compose card): POV or Scenario, exclusive, as
  described above.
- **Echo** (Compose card): N takes per draw (set the count under the switch), one handoff.

---

## Tested configurations

| Component | Tested | Notes |
| --- | --- | --- |
| ComfyUI + SillyTavern `/api/sd/comfy/*` routes | Yes | The render path |
| llama.cpp via llama-swap | Yes | Full VRAM handoff: KV slot save, unload, restore, wake |
| Basalt direct | Yes | `/v1/status`, `/v1/unload`, `/v1/load` |
| Basalt via llama-swap | Yes | Including the Basalt alias wake verification |
| Relay plugin (`server-plugin/sillyatelier-relay/`) | Yes | Needed for https/LAN/phone pages |

## Potentially compatible — untested

These handoff engines are coded but were not exercised end to end: Strata /
PolyStrata, vLLM, KoboldCpp (admin), and a bare llama-server (slot-only, no
unload/wake routes). Select them through the generic Backend URL / Backend
model / Backend key fields; the key is sent only to the engine, never to
ComfyUI.

---

## Current limitations

- Chat-completion sources only; text-completion sources do not trigger the
  prompt rewrite.
- On Windows, Basalt's unload ends the engine and the chat KV with it; without
  `--conversation-cache-disk-mib` the next turn re-prefills.
- Reference bakes are extra ComfyUI runs and (by default) an extra LLM
  description pass.
- The `krea2` CLIP loader type is ComfyUI's own value and is unchanged.
- Runtime-only ids from the pre-release name still say `krea2` in a few places
  (DOM ids, event names); they are not persisted paths.

---

## Development

- Unit tests: `node --test test/*.test.mjs` (Node 20+; 454 tests, no test
  dependencies).
- UI harness: `node test/build-ui-harness.mjs --st-public=<SillyTavern>/public`
  writes `test/ui-harness.html`, which loads the real modules and style
  against a stub SillyTavern page.
- Layout: `index.js` (pipeline and wiring), `prompt.js` (request building),
  `graph.js` (workflow placeholders, refs wiring, seed logic), `sampling.js`
  (sampler overrides), `vram.js` (VRAM handoff), `auto.js` (every-reply
  gates), `refs.js` (reference board), `charlora.js` + `lora-library.js`
  (LoRA machinery), `atelier.js` + `compose-ui.js` + `*-ui.js` (shell and
  sections), `server-plugin/sillyatelier-relay/` (optional ST plugin),
  `comfy/nodes/krea2_refs/` (optional ComfyUI node pack).
- Legacy pre-release names (`Krea2Gen`, `krea2_gen`, `krea2refs`, …) keep
  working through read aliases and the relay plugin's one-time migration.
