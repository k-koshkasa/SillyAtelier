# SillyAtelier

**Image orchestration for SillyTavern on a single GPU.**

SillyTavern image orchestration framework for a self-hosted LLM + self-hosted
ComfyUI image diffusion running off a single GPU. The chat LLM interprets the
scene and writes the diffusion prompt, SillyAtelier turns those decisions into
the configured ComfyUI workflow, ComfyUI renders, and a VRAM handoff swaps the
GPU between the LLM and the diffusion stack and back. You spin up your backends,
then stay in one interface.

SillyAtelier does not bundle models, LoRAs, samplers, or image capability your
local backend lacks. It ships one starting Krea 2 workflow that you point at
your own model files.

![SillyAtelier Compose panel and the generated image attached to the chat reply](assets/SA-img-1.png)

## Contents

[Install](#install) ·
[How it works](#how-it-works) ·
[Using the extension](#using-the-extension) ·
[Requirements](#requirements) ·
[Troubleshooting](#troubleshooting) ·
[Limitations](#limitations)

---

## Install

1. **Extension.** Copy this folder to
   `<SillyTavern>/public/scripts/extensions/third-party/SillyTavern-SillyAtelier/`,
   reload SillyTavern, and enable **SillyAtelier**.
2. **Bundled workflow.** Copy `workflows/Krea2-T2I-ST.json` to
   `<SillyTavern>/data/default-user/user/workflows/` and reload the page. Point
   its three loader nodes at files installed in your ComfyUI:
   `UNETLoader.unet_name` and `CLIPLoader.clip_name` (or set **Diffusion model
   override** / **Text encoder override** in Settings → ComfyUI), and
   `VAELoader.vae_name` (edit the node directly).
3. **Connect.** In **Atelier → Settings → ComfyUI** set the **ComfyUI URL**
   (e.g. `http://127.0.0.1:8188`) and pick **Workflow** → `Krea2-T2I-ST`.
4. **One GPU.** In **Settings → Backends** choose `llama-swap` or `Basalt` and
   set its URL. For llama-swap the model entry needs `--slot-save-path`; for
   Basalt on Windows pass `--conversation-cache-disk-mib` so the chat KV
   survives an unload. Leave both empty if LLM and ComfyUI already fit together.
5. **Verify.** Open **Atelier → Compose**, click a recipe card. The status line
   shows each phase and the image lands on the latest character reply.

Optional add-ons:

- **Relay plugin** for https/LAN/phone pages: copy `server-plugin/sillyatelier-relay/`
  to `<SillyTavern>/plugins/` and set `enableServerPlugins: true` in
  `<SillyTavern>/config.yaml`; restart SillyTavern.
- **Reference encoder pack**: copy `comfy/nodes/krea2_refs/` to
  `<ComfyUI>/custom_nodes/krea2_refs/`, or rely on auto-discovery of another
  node that accepts clip + prompt + IMAGE inputs. The reference folder must be
  one real directory both sides can see: real folder on the ComfyUI side
  (`<ComfyUI>/input/SillyAtelier-refs`), junction or symlink on the
  SillyTavern side (`<SillyTavern>/data/default-user/user/images/SillyAtelier-refs`).
- **SillyTavern-GenStatus** for the shared status line; **lora-manager** for
  LoRA discovery and metadata. Both are optional.

<details>
<summary>Workflow placeholders and overrides</summary>

The bundled graph is an API-format Krea 2 (Flux-family) text-to-image pipeline:
`UNETLoader` → `ModelSamplingAuraFlow` → `KSampler`, `CLIPLoader` (`type: krea2`)
→ `CLIPTextEncode` (`%prompt%`), `EmptyLatentImage` (`%width%`/`%height%`),
`KSampler` (`%seed%`, steps 8, cfg 1, euler, beta) → `VAEDecode` → `SaveImage`.
Any API-format workflow works. Optional placeholders: `%prompt%`, `%width%`,
`%height%`, `%seed%`, `%steps%`, `%sampler%`, `%scheduler%`, `%shift%`,
`%flow%`. An unset required placeholder fails with its name. Steps, sampler,
scheduler, flow shift and flow mode are written into the nodes that declare
them; model/encoder overrides are scoped to the prompt encoder and sampler
model chain. Extra placeholders live in the settings store as
`comfy_placeholders` (`{ "find": "name", "replace": "value" }`, used as
`%name%`).

</details>

---

## How it works

### Three layers

| Layer | Role | What it does |
| --- | --- | --- |
| **Local LLM** | Semantic | Reads the chat, picks the moment and framing, writes the diffusion prompt, selects LoRAs with strengths and requests references by name. It never talks to ComfyUI. |
| **SillyAtelier** | Execution | Parses the LLM reply into prompt, orientation, LoRA and reference segments; validates LoRAs against the library and strength ranges; rewrites character-LoRA identity tokens; resolves, uploads and wires references; fills workflow node contents; runs the VRAM handoff and attaches the image. |
| **ComfyUI** | Rendering | Loads the diffusion model, text encoder, VAE and LoRAs named in the workflow, runs the sampler graph on the GPU and returns the image. |

### Manual steps vs. one interface

Drawing by hand means leaving the chat for every step:

| Step | By hand | With SillyAtelier |
| --- | --- | --- |
| Pick the moment | Decide which reply to draw. | Click a Compose recipe, tap the POV camera, or leave POV/Scenario every reply on. |
| Extract details | Copy character, persona and recent messages to another window. | The writer request is rebuilt from the live chat. |
| Write the prompt | Write it yourself or prompt another LLM and paste it. | The chat LLM writes it under the bundled preset. |
| LoRAs and strengths | Look up filenames and triggers; edit loader nodes. | The LLM picks from the LoRA library; strengths clamp to each entry's range; triggers and identity tokens are applied. |
| Width and height | Swap pixel values for portrait/landscape. | `%width%`/`%height%` come from the configured sides and the chosen orientation. |
| VRAM | Unload the LLM, load diffusion, then unload it and reload the LLM. | The VRAM handoff does the full turn and restores the LLM's KV cache. |
| Attach | Save the file and attach it to the message. | Saved and attached to the reply that asked for it. |

The difference is that you stay in one interface: the three layers run in
tandem instead of a sequence of window switches.

---

## Using the extension

Open SillyAtelier from the wand entry in the message actions. The shell has two
layouts (centred folio or docked side panel), three skins (Editorial, Flow,
Adaptive from your SillyTavern theme), and sections **Compose**, **References**,
**LoRA Library**, **Debug**, **Settings**.

### Compose

Compose is the entry point: one recipe card per image intent, a free-text box,
and the chat switches.

| Card | Depicts |
| --- | --- |
| Character | The character as this chat has built them |
| User | Your persona as this chat has built you |
| Scenario | The current scene, with everyone in it |
| Raw last message | The last reply, taken literally |
| Last message | The moment the last reply describes |
| Face close-up | Head and shoulders, closely framed |
| Background | The place alone, no people in frame |
| POV (last message) | Through the player's eyes, at their height |
| Free | The description you type in the box |

The chat switches:

- **POV every reply** / **Scenario every reply** — draw each finished reply
  automatically (exclusive: one reply gets one picture).
- **Echo** — N takes of the same prompt with different seeds, back to back in
  one VRAM handoff, attached together before the GPU returns to the LLM. The
  count is the **Echo takes** field (1–99, default 3). A fixed Seed renders
  `seed, seed+1, …`; an empty or negative Seed draws distinct random seeds.
  Background mode stays one image.
- **No-thinking image rounds** — sends `enable_thinking: false` with the writer
  and curation rounds.

Model-requested images: with **Let the model request images itself** on, the
chat model receives a `SillyAtelierGenerateImage` tool and can ask for pictures
mid-reply; text-form calls pasted into the reply are picked up too. The tool is
unregistered while ComfyUI is down or the extension is disabled.

Slash commands: `/sillyatelier [description]`, `/sillyatelier mode:4 [text]`,
`/sillyatelier_cancel` (aliases `/gen_krea2`, `/gen_krea2_cancel`). The camera
button on the last message is the POV shortcut.

### Reference board (per chat)

The **References** section stores reusable visual concepts for the current chat
— locations, outfits, props, styles and people — and feeds them to the
reference encoder, so a place, prop or outfit stays consistent across pictures
without training a LoRA.

![Reference board: a prop reference is drawn, shown on the board, wired into the next image, and appears in the result](assets/SA-img-2.png)

- **Bake** a concept (kind, label, optional description): the LLM describes it
  and ComfyUI renders it at the configured short side.
- **Pin** forces a concept into the next picture (one-shot); **freeze** stops a
  concept from being re-baked; **detail size** sets the tokens sent per
  reference.
- **All chats** browses every chat's board read-only.
- Concepts matched by label, aliases or pins are wired in automatically; the
  prompt gets `Picture N` clauses naming each image.
- The encoder node is auto-discovered (`Krea2RefsEncode`,
  `TextEncodeQwenImageEditPlus`, `TextEncodeQwenImageEdit`,
  `Krea2EditGroundedEncode`, or any node taking clip + prompt + IMAGE) or set
  through the **Reference encoder node** setting.

### LoRA library and Character LoRA

**LoRA Library** (global, in Atelier → LoRA Library) holds LoRAs with
human-written usage rules:

- **Scan** ComfyUI's disk through lora-manager, or **Add a LoRA manually**
  (path, keyword, description).
- Each entry carries a **WHEN** rule and keywords; descriptions can be drafted
  from lora-manager metadata.
- Mark entries **tunable** with a min/max strength; the LLM picks library LoRAs
  per picture and a strength inside the range. An optional **LoRA curation
  round** lets a tool-enabled LLM pass (`SillyAtelierListLoras`) choose LoRAs
  before the prompt is written (one extra completion).

**Character LoRA** Settings are in **Atelier → Settings → LoRA**: root folders, trigger separator,
**Always-on LoRAs** (`path | trigger | strength`) and **Bulk add**
(`name | trigger | weight | lock`). Per-character entries live in the character
editor under Advanced Definitions. The stack is always-on roots → character
entries → library picks, injected at build time into the workflow's loader
nodes.

### GPU/VRAM handoff

With `llama-swap` or `Basalt` configured, each image request saves the chat's KV
slot, unloads the LLM, waits for ComfyUI VRAM, renders, delivers the image, then
frees ComfyUI and restores the LLM (slot restore for llama-swap; `/v1/load` for
Basalt). The free/wake legs run after delivery, chained, and a cancelled run
still frees ComfyUI and restores the LLM.

### Workflow, sampling and debugging

- **Settings** tabs: General, Prompt, LoRA, Backend, ComfyUI, Sampling. Short
  and long side, seed, steps, sampler, scheduler, flow mode and flow shift;
  sampler lists come from ComfyUI's `/object_info` (with ST's sampler routes as
  fallback). Blank values leave the workflow untouched.
- **Status line**: ComfyUI stage progress over its WebSocket (or a seconds
  counter) goes to SillyTavern-GenStatus when installed, toasts otherwise.
- **Debug log** (Atelier → Debug): every run records the writer request and
  reply, parsed prompt, reference selection, full graph JSON, return bytes and
  errors — in memory, 40 runs, nothing sent anywhere. **Copy log** copies a
  JSON snapshot or downloads `sillyatelier-debug-log-<timestamp>.json`.

---

## Requirements

- **SillyTavern** with a **chat-completion** source.
- **ComfyUI** with an API-format workflow (the bundled `workflows/Krea2-T2I-ST.json`
  is one).
- This extension in `third-party/SillyTavern-SillyAtelier/`.

### Tested configurations

| Component | Tested | Notes |
| --- | --- | --- |
| ComfyUI via SillyTavern `/api/sd/comfy/*` routes | Yes | Render path |
| llama.cpp via llama-swap | Yes | Full handoff: KV slot save, unload, restore, wake |
| Basalt direct | Yes | `/v1/status`, `/v1/unload`, `/v1/load` |
| Basalt via llama-swap | Yes | Includes Basalt alias wake verification |
| Relay plugin (`server-plugin/sillyatelier-relay/`) | Yes | For https, LAN, phone pages |

### Potentially compatible — untested

Strata / PolyStrata, vLLM, KoboldCpp (admin) and bare llama-server have coded
handoff paths that were not exercised end to end. Select them through the
generic Backend URL / model / key fields; the key goes only to the engine,
never to ComfyUI.

---

## Troubleshooting

- **“not configured yet”** — set the ComfyUI URL and Workflow in Settings → ComfyUI.
- **ComfyUI unreachable / tool missing** — start ComfyUI, check the URL and
  refresh the workflow + model lists.
- **Missing placeholder error** — fill the corresponding setting (width, height,
  steps, …) or remove the placeholder from the workflow.
- **CORS errors, reference upload or sampling lists fail** — start ComfyUI with
  `--enable-cors-header`, or install the relay plugin.
- **LLM comes back cold after an image** — llama-swap entry lacks
  `--slot-save-path`; Basalt on Windows needs `--conversation-cache-disk-mib`.
- **Basalt 401 / 409** — wrong API key / a request is still running; retry when idle.
- **“generation is already running”** — wait, press Cancel in Compose, or run
  `/sillyatelier_cancel`.
- **Reference bake “Invalid image file”** — junction/symlink is on the wrong
  side; the real folder belongs under ComfyUI `input/`, the link under
  SillyTavern `user/images/`.

---

## Limitations

- Chat-completion sources only.
- Handoff tested with llama.cpp via llama-swap, Basalt direct, and Basalt via
  llama-swap; other engines are untested.
- Windows Basalt unload loses the chat KV unless started with
  `--conversation-cache-disk-mib`.
- Extra LLM calls: writer round per picture, reference description pass, optional
  LoRA curation round; Echo renders N images per prompt.
- The bundled prompt preset (`sillyatelier.txt`) and `workflows/Krea2-T2I-ST.json`
  target Krea 2 / Flux-family models; other models need your own workflow (and
  possibly an adapted preset).
- Some runtime DOM ids and events still say `krea2`; they are not persisted paths.

---

## Development

- Unit tests and the UI harness are maintained outside this repository.
- Source layout: `index.js` (pipeline and wiring), `prompt.js` (writer
  requests), `graph.js` (placeholders, refs wiring, seed logic), `sampling.js`,
  `vram.js` (handoff), `auto.js` (every-reply gates), `refs.js` (reference
  board), `charlora.js` + `charlora-editor-ui.js` + `lora-library.js` +
  `lora-tools.js` (LoRA machinery), `atelier.js` + `*-ui.js` (shell and
  sections), `server-plugin/sillyatelier-relay/` (optional ST plugin),
  `comfy/nodes/krea2_refs/` (optional ComfyUI node pack),
  `workflows/Krea2-T2I-ST.json` (bundled workflow).
- **Security:** the relay plugin is loopback-only, GET/POST only, no redirects,
  behind SillyTavern's login and CSRF middleware. Engine keys go only to the
  selected backend. The Debug log stays in memory; Copy log snapshots can
  contain private chat and prompts.
- License: GPL-3.0 (see `LICENSE`).
- Legal: The extension wires your backends together so `your` models produce output based on `your` provided context. You assume absolute responsibility over what is drawn or written.
- **AI Notice.** At different stages of development, Qwen 3.8 FN, 
  Qwen 4 35B A3B, Deepseek 4.1 Flash (cloud) were used in coding, reviewing 
  and conducting security audits via Hermes. Design direction, 
  reviewing, testing, and some of the code was human, 
  most of the executive code was machine-generated and machine-reviewed
  with limited human review post-pipeline. Without AI tool
  assistance, the idea would probably have never reached a
  finalized artifact state. WYSIWYG. 