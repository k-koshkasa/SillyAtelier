# SillyAtelier

Image orchestration for SillyTavern on a single GPU.

SillyTavern image orchestration framework for self-hosted LLM + self-hosted
ComfyUI image diffusion running off a single GPU

SillyAtelier does not bundle models, LoRAs, samplers, or any image capability
that your local backend does not already provide. It is an orchestration layer
between SillyTavern, your LLM backend, and ComfyUI. It ships one starting
workflow (a Krea 2 text-to-image graph) that you point at your own model files,
and you still provide and maintain the models, LoRAs, and local services.

- Version 1.21.0 · 459 unit tests (maintained outside this repository) · no
  runtime dependencies beyond SillyTavern itself.

---

## Contents

- [Installation and setup](#installation-and-setup)
  - [1. Install the extension](#1-install-the-extension)
  - [2. Connect ComfyUI](#2-connect-comfyui)
  - [3. Load the bundled T2I workflow](#3-load-the-bundled-t2i-workflow)
  - [4. Configure a single-GPU handoff](#4-configure-a-single-gpu-handoff-optional-highly-recommended)
  - [5. Install the relay plugin](#5-install-the-relay-plugin-recommended)
  - [6. Set up the Reference Board encoder](#6-set-up-the-reference-board-encoder-optional)
  - [7. Verify the setup](#7-verify-the-setup)
- [Introduction](#introduction)
  - [Three layers: semantic, execution, rendering](#three-layers-semantic-execution-rendering)
  - [Manual steps vs. one interface](#manual-steps-vs-one-interface)
- [Capabilities](#capabilities)
- [Requirements](#requirements)
  - [Tested configurations](#tested-configurations)
  - [Optional integrations](#optional-integrations)
- [Using the extension](#using-the-extension)
  - [Compose recipes and image-generation modes](#compose-recipes-and-image-generation-modes)
  - [Automatic image requests from the LLM](#automatic-image-requests-from-the-llm)
  - [Per-chat Reference Board](#per-chat-reference-board)
  - [Global LoRA Library and Character LoRA](#global-lora-library-and-character-lora)
  - [GPU/VRAM handoff](#gpuvram-handoff)
  - [Workflow and sampling configuration](#workflow-and-sampling-configuration)
  - [Generation progress and debugging](#generation-progress-and-debugging)
- [Interface and shortcuts](#interface-and-shortcuts)
- [Integrations](#integrations)
- [Troubleshooting](#troubleshooting)
  - [Setup](#setup)
  - [Generation](#generation)
  - [Backend restoration](#backend-restoration)
- [Limitations and technical notes](#limitations-and-technical-notes)
  - [Security considerations](#security-considerations)

---

## Installation and setup

### 1. Install the extension

Copy the folder to
`<SillyTavern>/public/scripts/extensions/third-party/SillyTavern-SillyAtelier/`,
reload the SillyTavern page, and enable **SillyAtelier** in the extensions
menu. Its settings drawer appears in SillyTavern's extensions block, and the
wand entry in the message actions opens the Atelier.

### 2. Connect ComfyUI

Open **Atelier → Settings → ComfyUI** and set:

- **ComfyUI URL** — for example `http://127.0.0.1:8188`.
- **Workflow** — pick one of the workflows saved in SillyTavern (step 3 loads
  the bundled `Krea2-T2I-ST`).
- Optionally a diffusion model override and a text encoder override; leave
  empty to keep whatever the workflow uses.

<details>
<summary>Workflow setup details</summary>

- The workflow must be in ComfyUI's API prompt format. UI-graph JSON is not
  accepted.
- Placeholders are optional. SillyAtelier passes `%prompt%`, `%width%`,
  `%height%`, `%seed%`, `%steps%`, `%sampler%`, `%scheduler%`, `%shift%`, and
  `%flow%`. Your API call can use any of these, in any combination.
  A placeholder that needs a value you did not set fails with the
  missing name; a placeholder you do not use is ignored.
- Model and encoder overrides are written only when you select them. Sampling
  settings (steps, sampler, scheduler, flow shift, flow mode) are written into
  the sampler and model-sampling nodes that declare those inputs.
- Extra custom placeholders can be defined in the settings store as
  `comfy_placeholders`, an array of `{ "find": "name", "replace": "value" }`
  objects, and used as `%name%` in the workflow.

</details>

### 3. Load the bundled T2I workflow

The repository ships `workflows/Krea2-T2I-ST.json`, the API-format text-to-image
graph SillyAtelier is built against: a Krea 2 (Flux-family) pipeline running
`UNETLoader` -> `ModelSamplingAuraFlow` -> `KSampler`, with `CLIPLoader`
(`type: krea2`), `VAELoader` and placeholders for the prompt, width, height and
seed.

1. Copy `workflows/Krea2-T2I-ST.json` into SillyTavern's saved-workflows folder:
   `<SillyTavern>/data/default-user/user/workflows/` (replace `default-user`
   with your SillyTavern user handle if it differs).
2. Reload the SillyTavern page, or press **Refresh workflow + model lists** in
   Atelier → Settings → ComfyUI.
3. Select `Krea2-T2I-ST` under **Atelier → Settings → ComfyUI → Workflow**.
4. Point its three loader nodes at files installed in your ComfyUI. The shipped
   file uses neutral placeholder names because model files are
   installation-specific:
   - `UNETLoader.unet_name` (`diffusion_model.safetensors`) — or set
     **Diffusion model override** in Settings → ComfyUI; the override replaces
     it at generation time.
   - `CLIPLoader.clip_name` (`text_encoder.safetensors`) — or set **Text
     encoder override**. Keep `type: krea2` for Krea 2's Qwen3-VL encoder.
   - `VAELoader.vae_name` (`vae.safetensors`) — edit this node to the VAE file
     your diffusion model needs; the panel has no VAE override.

<details>
<summary>What the bundled graph contains</summary>

- `UNETLoader` -> `ModelSamplingAuraFlow` (shift 4, sampling `flow`) ->
  `KSampler`.
- `CLIPLoader` (`type: krea2`) -> `CLIPTextEncode` with `text: "%prompt%"`;
  `ConditioningZeroOut` feeds the negative input, matching Krea 2's
  guidance-free setup.
- `EmptyLatentImage` (`width: "%width%"`, `height: "%height%"`,
  `batch_size: 1`) -> `KSampler` (`seed: "%seed%"`, steps 8, cfg 1, euler, beta,
  denoise 1) -> `VAEDecode` -> `SaveImage` (`filename_prefix: "SillyAtelier"`).
- The Sampling tab's short and long sides supply `%width%` and `%height%`
  according to the writer's orientation word. Steps, sampler, scheduler, flow
  shift and flow mode override the node values when set; an empty Seed is
  randomised by the extension for each draw.
- The graph is built for Krea 2 / Flux-family models. For another diffusion
  model, use your own workflow; the bundled prompt preset is written for Krea 2
  style prompts.

</details>

### 4. Configure a single-GPU handoff (optional, highly recommended)

Open **Atelier → Settings → Backends**:

- Pick the **LLM handoff engine**: `llama-swap`, `Basalt`, or `Auto`
  (`Auto` uses Basalt when only a Basalt URL is set, otherwise llama-swap).
- Enter the **llama-swap URL** and/or **Basalt URL**. An empty URL disables
  that handoff; the ComfyUI half still runs.
- For Basalt, an API key can be set if your server requires one.

 If LLM and ComfyUI already fit in VRAM together, or if they reside in different memory spaces,
 leave the handoff empty.

<details>
<summary>What each handoff engine needs</summary>

- **llama-swap** — the model entry must allow a KV slot save
  (`--slot-save-path` on the llama-server entry) for the roleplay context to be
  restored. Without it the model wakes with an empty cache and the next turn
  re-prefills.
- **Basalt** — on Windows, unloading ends the engine and its KV cache. Start
  Basalt with `--conversation-cache-disk-mib` so conversations of 8192 tokens
  or more survive on disk. Start it with `--cors-origin <your ST origin>` when
  not using the relay plugin.
- The generic **Backend URL / Backend model / Backend key** fields are for the
  untested engines listed under Requirements.

</details>

### 5. Install the relay plugin (recommended)

The relay plugin is needed whenever SillyTavern is opened through https, a LAN
address, or a phone, because the page cannot reach loopback services directly.

1. Copy `server-plugin/sillyatelier-relay/` to `<SillyTavern>/plugins/`.
2. Set `enableServerPlugins: true` in `<SillyTavern>/config.yaml`.
3. Restart SillyTavern.

The extension finds the plugin automatically. On a plain local http page with
no plugin, it falls back to direct fetches.

### 6. Set up the Reference Board encoder (optional)

1. Copy `comfy/nodes/krea2_refs/` to `<ComfyUI>/custom_nodes/krea2_refs/` and
   restart ComfyUI, or rely on auto-discovery of another encoder node that
   accepts images.
2. Make the reference folder visible to both sides: the real directory belongs
   on the **ComfyUI** side and the junction/symlink on the **SillyTavern**
   side. (The reverse fails on ComfyUI 0.48 and newer because its path check
   resolves both operands.)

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

### 7. Verify the setup

Open **Atelier → Compose** and click any recipe card, or use the free-text box.
The status line tracks the phases: saving the roleplay context, unloading the
LLM, waiting for VRAM, ComfyUI stages, attaching the image, and restoring the
LLM. The **Debug** section shows the full call log.

Expected result on a working install: the picture is attached to the latest
character reply (or added as its own message when there is no character turn),
and the next chat reply stays warm when a handoff engine is configured.

---

## Introduction

Even when everything is hosted locally and running on your desktop machine,
there's still a lot of friction between "Roleplay scene in ST" and "having an
image attached to your ST chat".

A stock SillyTavern chat has no idea what your ComfyUI setup looks like. A
prompt bridge can pass a sentence to ComfyUI, but it does not know which
characters are in frame, what they are wearing, which LoRA files exist, when
each LoRA should apply, or how to keep a location visually consistent from one
reply to the next. A single-GPU setup has the local LLM backend and ComfyUI
fighting over VRAM, making both LLM steps and diffusion steps slower unless
manual offloading is introduced.

SillyAtelier sits in that gap. It treats the chat LLM as the prompt writer and
planner, the ComfyUI workflow as the renderer, and the GPU as a resource to be
scheduled. The user concentrates on the scene; SillyAtelier coordinates the
machinery that produces its image.

The workflow it orchestrates:

1. The user requests an image in the context of an ongoing roleplay.
2. The chat LLM interprets the scene and writes a diffusion-oriented prompt.
3. It can select suitable LoRAs, adjust tunable LoRA strengths, choose image
   orientation, and request visual references from the chat's reference board.
4. SillyAtelier translates those decisions into the configured ComfyUI
   workflow.
5. If the LLM and ComfyUI cannot both fit in VRAM, it temporarily releases the
   LLM, gives the GPU to ComfyUI, and restores the LLM afterwards.
6. The resulting image is returned to the chat.

It is built for people who already run SillyTavern with a chat-completion
backend and a working ComfyUI install, most often on one Windows machine with a
single GPU.

### Three layers: semantic, execution, rendering

SillyAtelier sits between three layers that each keep one job.

| Layer | Role | Responsibilities |
| --- | --- | --- |
| **Local LLM** | Semantic | Reads the chat, picks the moment worth drawing and the framing, writes the diffusion-oriented prompt, chooses LoRAs and tunable strengths, and requests visual references by name. It never talks to ComfyUI. |
| **SillyAtelier** | Execution | Parses the LLM reply into prompt, orientation, LoRA and reference segments. Validates LoRA selections against the library and each tunable LoRA's allowed range. Rewrites character-LoRA identity tokens and applies triggers. Resolves, uploads and wires references. Fills workflow node contents (`%prompt%`, `%width%`, `%height%`, `%seed%`, sampler values, LoRA loaders, encoder nodes). Coordinates the VRAM handoff and attaches the finished image to the chat. |
| **ComfyUI** | Rendering | Loads the diffusion model, text encoder, VAE and LoRAs named in the workflow, executes the sampler graph on the GPU and returns the image. |

The LLM makes choices in words; SillyAtelier turns those choices into a valid
graph; ComfyUI renders that graph. Swap the LLM, the workflow, or the backend
and the other layers keep working.

### Manual steps vs. one interface

Drawing a single in-character picture without SillyAtelier means leaving the
chat and doing each of these by hand:

| Step | Manual route | With SillyAtelier |
| --- | --- | --- |
| 1. Pick the moment | Decide yourself which reply deserves a picture. | Click a Compose recipe, tap the POV camera button, or leave POV/Scenario every reply on to picture each new reply. |
| 2. Extract scene and character details | Copy the character card, persona and recent messages into another window. | The writer request is rebuilt from the live chat: character sheet, persona, scenario and recent turns. |
| 3. Write the prompt | Write it yourself, or prompt an assistant LLM and paste the result back. | The chat LLM writes the prompt under the bundled preset; its first word picks the orientation. |
| 4. Choose LoRAs and strengths | Remember filenames, look up triggers, edit loader nodes or the LoRA stack by hand. | The LLM picks from the LoRA Library by your usage rules; strengths are clamped to each tunable entry's range; CharacterLoRA triggers and identity tokens are applied for you. |
| 5. Set width and height | Swap pixel values in the workflow for portrait or landscape. | `%width%` and `%height%` come from the configured short/long sides according to the writer's orientation. |
| 6. Manage VRAM | Unload the LLM, wait for ComfyUI, load the diffusion stack, then unload it again and reload the LLM. | The VRAM handoff saves the chat KV slot, unloads the LLM, waits for headroom, renders, frees ComfyUI and restores the LLM, in the same request. |
| 7. Attach the image | Save the file and attach it to the chat message yourself. | The picture is saved to `user/images/SillyAtelier/` and attached to the message that asked for it. |

So the difference is not that a different process happens; it is that you stay
in **one interface**. The semantic, execution and rendering layers run in
tandem for a seamless draw instead of a sequence of window switches and manual
bookkeeping. You still choose the models, workflow, LoRAs and local services.

---

## Capabilities

Three capabilities distinguish SillyAtelier from a simple prompt forwarder.

- **Semantic LoRA selection.** A curated, global LoRA library stores what each
  LoRA does and when it should be used, in your own words. The LLM chooses by
  meaning and usage rules instead of guessing from filenames, and tunable LoRAs
  can be given a strength for the picture.
- **Persistent visual continuity.** A per-chat **Reference Board** stores
  reusable images of locations, outfits, people, props, and styles. They are
  fed back to the reference encoder, so a place or outfit can stay consistent
  without training a dedicated LoRA for it.
- **Single-GPU orchestration.** The **VRAM handoff** saves the chat's KV cache,
  unloads the LLM, waits for ComfyUI's memory, renders, and then frees ComfyUI
  and restores the LLM backend.

The user-facing entry point is **Atelier Compose**: a set of task-specific
actions (a recipe card per image intent, plus a free-text box) that turn an
intention such as "depict this scene", "draw a portrait of this character", or
"show the place alone" into an image-generation request.

### What it does

- Writes image prompts with your chat LLM from the live chat, character card,
  persona, scenario, and recent messages.
- Turns those prompts into an existing ComfyUI workflow using placeholders and
  overrides.
- Offers different generation modes, automatic every-reply drawing, multi-take 
  draws (image "swipes", in ST terms), a one-click POV shortcut, and model-requested images.
- Maintains a per-chat reference board and a global LoRA library.
- Manages per-character and always-on LoRAs (the former CharacterLoRA
  extension is bundled).
- Shares one GPU between the LLM backend and ComfyUI.
- Records every prompt request, workflow graph, response, and error in an
  in-memory debug log.

### What it does not do

- It does not install or manage SillyTavern, ComfyUI, models, samplers, or
  LoRA files.
- It does not supply an image model or train LoRAs.
- It does not write ComfyUI workflows for you; you import an API-format
  workflow and SillyAtelier fills in the parts you configured.
- Text-completion sources are not supported; the prompt writer needs
  SillyTavern's chat-completion request rebuild.

### Global configuration vs per-chat memory

Global configuration belongs to the extension's Settings and is shared by every
chat: the ComfyUI URL and workflow, model overrides, sampling values, handoff
engine and URLs, the LoRA library, CharacterLoRA settings (roots, always-on
LoRAs, per-character entries), and the Compose switches.

Per-chat visual memory belongs to the chat itself: the Reference Board and its
pinned/frozen concepts, plus chat-level scenario overrides. The Reference Board
travels with the chat, while the LoRA library and backend settings stay with the
installation.

### Feature overview

| Feature | Where | Summary |
| --- | --- | --- |
| Compose recipes and modes | Atelier → Compose | Nine ways to ask for a picture, written by the chat LLM |
| Every-reply switches | Atelier → Compose | Draw POV or Scenario automatically for each new reply |
| Echo | Atelier → Compose | Render N takes of one prompt with different seeds in one handoff |
| Model-requested images | Optional tool | The chat model asks for a picture mid-reply |
| Reference Board | Atelier → References | Per-chat reusable visual references |
| LoRA Library | Atelier → LoRA Library | Global curated LoRAs with usage rules |
| Character LoRA | Atelier → Settings → LoRA | Per-character and always-on LoRAs |
| VRAM handoff | Atelier → Settings → Backends | Shares one GPU between LLM and ComfyUI |
| Workflow and sampling | Atelier → Settings | Placeholders, model overrides, sampler values |
| Bundled workflow | `workflows/Krea2-T2I-ST.json` | Ready API-format Krea 2 text-to-image graph with placeholders |
| Status and debug log | Status line / Atelier → Debug | Live progress, full call history, Copy log |

---

## Requirements

### Required software

1. **SillyTavern** with a **chat-completion** source connected to a model.
   The prompt writer is your chat LLM; the extension rebuilds the
   chat-completion request while writing an image prompt.
2. **A running ComfyUI** with a workflow saved in SillyTavern in **API prompt
   format** (the JSON from ComfyUI's *Save (API)*, not the UI-graph format).
   The repository ships one: `workflows/Krea2-T2I-ST.json` (see step 3).
   The stock `stable-diffusion` extension does not need to be installed or
   enabled; SillyAtelier uses SillyTavern's `/api/sd/comfy/*` server routes,
   which exist either way.
3. **This extension** in
   `<SillyTavern>/public/scripts/extensions/third-party/SillyTavern-SillyAtelier/`.

Nothing is pre-filled. The ComfyUI URL, workflow, model overrides, sampling
values, and handoff engine start empty or off. A generation started without the
required two values stops with a named error instead of posting an empty
endpoint.

### Tested configurations

| Component | Tested | Notes |
| --- | --- | --- |
| ComfyUI via SillyTavern `/api/sd/comfy/*` routes | Yes | The render path |
| llama.cpp via llama-swap | Yes | Full handoff: KV slot save, unload, restore, wake |
| Basalt direct | Yes | `/v1/status`, `/v1/unload`, `/v1/load` |
| Basalt via llama-swap | Yes | Includes Basalt alias wake verification |
| Relay plugin (`server-plugin/sillyatelier-relay/`) | Yes | Needed for https, LAN, and phone pages |

### Potentially compatible — untested

These handoff engines are coded but were not exercised end to end: Strata /
PolyStrata, vLLM, KoboldCpp (admin), and a bare llama-server (slot-only, no
unload/wake routes). Select them through the generic Backend URL / Backend
model / Backend key fields. The key is sent only to the engine, never to
ComfyUI.

### Optional integrations

| Add this | For this |
| --- | --- |
| The relay plugin (`server-plugin/sillyatelier-relay/`) | Using SillyTavern over an https page, a LAN address, or a phone, where the browser cannot reach plain-http loopback services. Without it those legs fall back to direct browser fetches. |
| ComfyUI started with `--enable-cors-header` | Any leg where the browser itself talks to ComfyUI when no relay plugin answers: reference upload, sampling vocabulary, handoff VRAM polling. Without it, browser-origin `/system_stats` and `/free` calls are refused and VRAM may not free. |
| The `krea2_refs` node pack (`comfy/nodes/krea2_refs/`) | The Reference Board's dedicated encoder. Any ComfyUI node that takes clip + prompt + IMAGE inputs also works; SillyAtelier auto-discovers one via `/object_info`. |
| lora-manager on ComfyUI | LoRA discovery and metadata for the LoRA Library. Optional: add a LoRA manually in the library instead. |
| SillyTavern-GenStatus | A shared status line above the chat input. SillyAtelier falls back to toasts when it is absent. |

---

## Using the extension

### Compose recipes and image-generation modes

Open Atelier from the wand entry. Compose presents the generation modes as
recipe cards grouped into **Cast & scene** and **From the conversation**, a
free-text draw box, and the chat switches.

| Mode | Card | What it depicts |
| --- | --- | --- |
| 0 | Character | The character as this chat has built them |
| 1 | User | Your persona as this chat has built you |
| 2 | Scenario | The current scene, with everyone in it |
| 3 | Raw last message | The last reply, taken literally |
| 4 | Last message | The moment the last reply describes |
| 5 | Face close-up | Head and shoulders, closely framed |
| 7 | Background | The place alone, no people in frame |
| 8 | POV (last message) | Through the player's eyes, at their height |
| 11 | Free | The description you type in the box |

Each mode also decides what the writer sees: the character sheet, the persona
(for modes that mention the user), the scenario (Scenario mode), and how the
newest message is presented (as the picture itself, as the place, as evidence
for the framing, or through the player's eyes).

<details>
<summary>How the prompt writer works</summary>

- The bundled preset `sillyatelier.txt` occupies the system slot of the writer
  request. It contains a four-pass method (inventory the frame, walk it, set
  the text, light then close), positional phrasing, material and colour rules,
  a 300-500 word target, and guardrails: no tag lists, no negative prompt, no
  invented identity, every person is an adult. The roleplay preset is absent
  while an image prompt is written.
- The reply contract is `===SEGMENT: Enhanced prompt===` followed by prose that
  begins with `portrait, ` or `landscape, `. That word picks which of the
  configured short/long sides becomes width or height. Parsing tolerates code
  fences; if the marker is missing the whole reply is used.
- The request is rebuilt from the live chat rather than the trimmed prompt
  manager view: character sheet, persona, scenario when relevant, then recent
  turns. The history budget is derived from your chat-completion settings
  (`openai_max_context` minus `openai_max_tokens`, at roughly three characters
  per token), newest turns first.
- Full request and reply are recorded in the Debug log.
- The writer round needs a chat-completion source. Text-completion sources do
  not trigger the rebuild.

</details>

### Automatic image requests from the LLM

There are three ways an image can be requested without clicking a Compose card.

**Every-reply switches** (Atelier → Compose):

- **POV every reply** — each finished assistant message gets a first-person
  picture of that message.
- **Scenario every reply** — the same, but the picture is the chat's scenario
  (mode 2).
- These two are exclusive: turning one on turns the other off, so one reply
  gets exactly one automatic picture.

**Echo** (Atelier → Compose):

- When on, each draw renders several takes of the same prompt with different
  ComfyUI seeds, back to back, inside one VRAM handoff, and attaches all of
  them before the GPU goes back to the chat LLM.
- Set the number of takes in the **Echo takes** field under the switch (1-99,
  default 3).
- Background mode (7) always renders a single image.

**Model-requested images** (Settings → Behaviour, off by default):

- With **Let the model request images itself** enabled, the chat model receives
  a `SillyAtelierGenerateImage` tool. It supplies the moment in plain words and
  an optional framing mode; the picture lands attached to that reply once the
  reply finishes.
- Text-form calls are also handled: if a model pastes the call JSON into its
  reply instead of using the function channel, the extension picks it up,
  strips the JSON, and queues the request.
- The tool is unregistered while ComfyUI is unreachable or the extension is
  disabled.

<details>
<summary>How automatic and tool requests are scheduled</summary>

- The every-reply gate never fires from inside SillyAtelier's own quiet prompt,
  never fires while a reply is still streaming, and stands down when the model
  asked for a picture itself. It retries briefly if the chat is still
  generating when a turn ends, and records the message key (index, swipe id,
  text length) so the same reply is not drawn twice. A new reply, a swipe, or
  an edit re-arms it.
- The tool handler does not call ComfyUI during generation. It queues the
  request (up to three) and returns; after `GENERATION_ENDED` the normal
  pipeline runs. If the quiet writer round fails, the model's own description
  is drawn verbatim as a fallback.
- Echo writes the LLM prompt once. A fixed **Seed** in Settings runs
  `seed, seed+1, seed+2, ...`; an empty or negative seed produces distinct
  random seeds. The seed is applied both to `%seed%` placeholders and directly
  to sampler nodes declaring `seed` or `noise_seed`, so workflows without the
  placeholder still get distinct takes. Takes are saved under distinct file
  names and attached to the same message.

</details>

### Per-chat Reference Board

The **References** section stores reusable visual concepts for the current
chat. Each concept has a kind (location, outfit, prop, style, or person), a
label, an image, and optional aliases.

- **Bake a concept**: give it a kind and label; the LLM writes a description
  (or a local template is used) and ComfyUI renders the reference at the
  configured short side.
- **Pin** a concept to force it into the next picture. A pin is one-shot and is
  cleared after use.
- **Freeze** a concept to stop it from being re-baked or updated automatically.
- **Detail size** sets the detail resolution used when the reference is sent to
  the encoder.
- **All chats** switches the board to a read-only browser that scans every
  saved chat's boards.

Matched concepts (by label and aliases in the prompt, plus pinned ones) are
wired into the workflow through the reference encoder. The prompt gets
`Picture N` clauses naming which image is which.

<details>
<summary>Reference wiring details</summary>

- The encoder node is the `refs_node` setting, or the first candidate class
  whose `/object_info` accepts images (`Krea2RefsEncode`,
  `TextEncodeQwenImageEditPlus`, `TextEncodeQwenImageEdit`,
  `Krea2EditGroundedEncode`, then any node that fits).
- Up to `MAX_REFS` references are sent per picture. Each reference is uploaded
  from the SillyTavern side to ComfyUI's input folder under a shared name.
- Reference bakes run inside the same VRAM handoff cycle as a scene when they
  happen during a scene request; a bake started from the board opens its own
  run.
- The all-chats browser reads chat metadata through SillyTavern's own routes
  and does not open chats. Its scan runs through a small concurrency pool and
  reports progress.
- Board data is stored in chat metadata under `sillyatelier_refs`.

</details>

### Global LoRA Library and Character LoRA

**LoRA Library** (Atelier → LoRA Library) is a per-installation collection of
LoRAs with human-written usage rules:

- **Scan** the ComfyUI disk (through lora-manager when present) to collect
  installed LoRAs, or **Add a LoRA manually** with path, keyword, and description.
- Each entry can carry a **WHEN** rule ("when the scene calls for this") and
  keywords. Draft WHEN lines from the stored description when lora-manager
  metadata is available.
- Mark an entry **tunable** with a minimum and maximum strength. For each
  picture the LLM can pick library LoRAs and, for tunable ones, choose a
  strength inside the range. A library entry tagged **Identity** is treated as
  an identity LoRA.
- The writer sees the library index and can answer with a LoRAs segment. An
  optional **LoRA curation round** lets a separate tool-enabled LLM pass
  inspect the library (`SillyAtelierListLoras`) and choose LoRAs before the
  prompt is written; it costs one extra completion per picture.

**Character LoRA** is bundled into SillyAtelier and no longer exists as a
separate extension in SillyTavern's extensions menu. Its settings live in
**Atelier → Settings → LoRA**:

- LoRA root folders and the trigger word separator.
- **Always-on LoRAs**, one per line as `path | trigger word(s) | strength`.
  They are spliced into every workflow under the character stack and their
  trigger is prepended to every prompt.
- **Bulk add** for many character cards at once: paste lines as
  `name | trigger word(s) | weight | lock`, filter cards, select, and apply.

Per-character LoRA entries are edited in the character editor under **Advanced
Definitions** (the Character LoRA block). Data from the former standalone
extension (card data, settings key, character-editor UI) keeps working without
migration.

<details>
<summary>How LoRA injection works</summary>

- Each picture builds a stack in this order: always-on roots, then the active
  character's entries, then library selections from the curation round.
  Duplicates by resolved ComfyUI name are dropped; the first occurrence wins.
- LoRAs are injected into the workflow at build time into the loader nodes the
  workflow already has (`applyLoraToWorkflow`). There is no global fetch hook.
- Absolute paths are converted to names relative to the configured LoRA root
  folders; a path outside those roots is reported.
- The trigger keyword is prepended to the ComfyUI prompt when missing. Persona
  identity tokens are rewritten either before ComfyUI sees the prompt or by
  the writer, depending on **Tell the writer model the LoRA identity tokens**.
- A missing lora-manager only disables automatic discovery and metadata
  drafting; manual entries, library rules, and injection still work.

</details>

### GPU/VRAM handoff

With a handoff engine configured, every image request runs a full GPU turn:

save the chat's KV cache → unload the LLM → wait for ComfyUI VRAM → render →
deliver the picture → free ComfyUI → restore the LLM.

A 16 GB card can run a roleplay model and a diffusion stack without manual
swapping, and the next chat turn comes back warm with its roleplay state
intact when the backend supports slot restore.

<details>
<summary>Request sequence per engine</summary>

**llama-swap** (fronting llama.cpp or Basalt), per image request:

1. *Before* the writer round, `prepare()` saves the chat's KV slot: `/running`
   finds the resident model and `POST /slots/0?action=save` writes it. A `501`
   means the entry lacks `--slot-save-path`.
2. `POST /api/models/unload` puts the LLM to sleep.
3. ComfyUI `/system_stats` is polled until `vram_free` is at least 1200 MB.
4. The image is generated through SillyTavern's `/api/sd/comfy/*` routes.
5. The picture is saved and attached to the chat first; only then is the GPU
   handed back. With Echo, all takes render inside this one handoff and are
   attached before step 6.
6. ComfyUI `/free { unload_models, free_memory }` drops the checkpoints, then
   VRAM is polled again. This leg runs even when no LLM was resident, so
   ComfyUI does not keep the card occupied before the next chat turn.
7. `POST /upstream/<llm>/slots/0?action=restore` wakes the LLM and restores the
   roleplay KV. Fallback: `GET /upstream/<llm>/health` boots the model.
8. If the resident is Basalt, `/slots/0` is not available: the boot leg is
   followed by a `/v1/status` probe and, when `loaded` is false, a
   `POST /v1/load` naming the model Basalt was actually serving (its alias, not
   the llama-swap entry name).

**Basalt directly**: `GET /v1/status` → `POST /v1/unload` per loaded target
(`409` while busy means a request is still running; `401` means a wrong key) →
poll ComfyUI VRAM → generate → deliver → `/free` → `POST /v1/load` per target
(180 s timeout).

Basalt's `/sleep` and `/wake` keep KV but are Linux-only and page-scoped; on
Windows an unload ends the engine and the KV cache with it. Run Basalt with
`--conversation-cache-disk-mib` so conversations of 8192 tokens or more survive
on disk.

The loop is abort-safe: a cancelled generation still frees ComfyUI and restores
the LLM through an idempotent close on the error path. The close/wake legs run
after delivery, chained so a second image cannot start mid-handoff.

</details>

### Workflow and sampling configuration

The **Settings** folio is split into tabs: General, Prompt, LoRA, Backend,
ComfyUI, and Sampling.

- **ComfyUI tab**: URL, workflow, text encoder override, diffusion model
  override, reference encoder node, and a refresh button for the workflow and
  model lists.
- **Sampling tab**: short side, long side, seed, steps, sampler, scheduler,
  flow mode, and flow shift.
- Dropdowns for samplers and schedulers are populated from ComfyUI's
  `/object_info`; when the page cannot reach it, SillyTavern's sampler routes
  are used as a fallback.
- Every value left blank or at "Workflow value" leaves the workflow untouched;
  nothing is invented from defaults.

<details>
<summary>Placeholder and override rules</summary>

- Placeholders are replaced in the graph before sampler settings and LoRA
  injection. Known placeholders: `%prompt%`, `%width%`, `%height%`, `%seed%`,
  `%steps%`, `%sampler%`, `%scheduler%`, `%shift%`, `%flow%`; custom ones come
  from `comfy_placeholders` in the settings store as `{ "find": "...",
  "replace": "..." }` and are referenced as `%find%`.
- `%width%` and `%height%` come from the short/long sides according to the
  orientation the writer chose. An unset side is an error for a workflow that
  uses it.
- `%seed%` with an empty or negative Seed setting becomes a random seed; a
  plain empty seed never turns into seed 0.
- Sampler-class nodes receive steps, sampler, scheduler, and the other keys
  they declare, plus `seed` / `noise_seed` when an explicit seed is given.
  Inputs a node does not declare are never added.
- Loading a workflow's sampling values as dropdown defaults reads them from the
  workflow file. Placeholder values show as unset.

</details>

### Generation progress and debugging

- **Status line**: SillyAtelier reports each phase through the shared status
  line when **SillyTavern-GenStatus** is installed, and toasts otherwise.
- **ComfyUI stage progress**: while a picture renders, the status line shows
  ComfyUI's WebSocket stage (loading models, encoding the prompt, diffusion
  N/M, decoding, saving). If no socket answers, a seconds counter stands in.
- **Health gate**: when ComfyUI is unreachable, the image tool is unregistered
  and generation refuses before the writer round.
- **Debug log** (Atelier → Debug): every generation is recorded as a run with
  the writer request as the LLM received it, the parsed prompt, the reference
  selection, the full workflow graph, the response bytes, and every error.
  40 runs are kept newest-first in memory only; nothing is written to disk and
  nothing is sent anywhere.
- **Copy log** copies a JSON snapshot of the whole history (all runs, full
  payloads) to the clipboard, or downloads
  `sillyatelier-debug-log-<timestamp>.json` when the clipboard is unavailable.

<details>
<summary>Debug entry kinds</summary>

In order per run: `llm` (request and reply), `llm` (parsed prompt and tags),
`refs` (board at selection time and the wired list with `Picture N` numbers),
`comfy` (graph summary, exact prompt, full JSON, return stats), `bake` (local
or LLM prompt and saved concept; a board-drawn reference opens its own run),
`image`, and `error`. Capture can be switched off; new entries append to the
open run incrementally.

</details>

---

## Interface and shortcuts

### Atelier interface

The wand entry in the message actions opens **SillyAtelier** in one of two
layouts:

- **Unified** — a centred folio over the chat. It is a modal: the chat behind
  it is inert, page scroll is locked, Tab cycles inside, and Escape closes it
  unless a SillyTavern popup is in front.
- **Side** — a panel docked beside the chat column. Drag the header to float,
  drop against a viewport edge to dock to that side, and resize with the
  bottom-right grip.

Three skins are available and remembered in settings: **Editorial** (warm paper,
default), **Flow** (dark glass with aurora gradients), and **Adaptive** (colours
derived from the active SillyTavern theme and updated live).

Sections: **Compose**, **References**, **LoRA Library**, **Debug**, and
**Settings**. The Character LoRA block also appears inside the character editor
under Advanced Definitions.

The SillyAtelier drawer in SillyTavern's own extensions menu is a plain
SillyTavern inline drawer with **Open Atelier** and **Settings** buttons; its
header and controls are styled by the active SillyTavern theme, not by the
Atelier skins.

### Slash commands and shortcuts

- `/sillyatelier [description]` — draw in Free mode (mode 11) with the given
  description.
- `/sillyatelier mode:4 [text]` — draw in a chosen mode.
- `/sillyatelier_cancel` — cancel the picture being made.
- Pre-release aliases `/gen_krea2` and `/gen_krea2_cancel` still work.
- **POV shortcut** — the last message's actions submenu carries a camera
  button that draws that message's scene through the player's eyes and attaches
  it to that message. It can be switched off in Settings.
- **POV every reply** / **Scenario every reply** — the Compose switches
  described above.
- **Echo** — the multi-take Compose switch described above.
- **No-thinking image rounds** — Compose switch: sends `enable_thinking: false`
  with the writer and curation rounds (through `custom_include_body`), so a
  reasoning backend answers the picture prompt directly. Ordinary chat is
  untouched.

---

## Integrations

| Component | Role | Required? |
| --- | --- | --- |
| SillyTavern | Host: chat-completion events, settings, chat metadata, server routes | Yes |
| ComfyUI | Renderer, reached through SillyTavern's `/api/sd/comfy/*` routes | Yes |
| llama-swap | Tested handoff backend fronting llama.cpp or Basalt | For GPU sharing |
| Basalt | Tested handoff backend, direct or behind llama-swap | For GPU sharing |
| Relay plugin (`server-plugin/sillyatelier-relay/`) | Server-side proxy to loopback services for https/LAN/phone pages, plus the one-time legacy data migration | Recommended for non-local pages |
| `krea2_refs` node pack (`comfy/nodes/krea2_refs/`) | Dedicated reference encoder; any compatible clip + prompt + IMAGE node can substitute | No |
| lora-manager (ComfyUI) | LoRA discovery and metadata for the LoRA Library | No; manual entries work |
| SillyTavern-GenStatus | Shared status line for pipeline messages | No; toasts otherwise |
| Strata / PolyStrata, vLLM, KoboldCpp, bare llama-server | Coded handoff paths, untested | No |
| Stock `stable-diffusion` extension | Not required; SillyAtelier uses the server routes directly | No |

Retired companions `SillyTavern-CharacterLoRA` (machinery absorbed) and
`SillyTavern-Krea2Prompts` (replaced) should remain disabled. Re-enabling
CharacterLoRA duplicates its UI blocks.

---

## Troubleshooting

### Setup

| Symptom | Likely cause and fix |
| --- | --- |
| Generation refuses with "not configured yet" | Set the ComfyUI URL and Workflow in Settings → ComfyUI. |
| "ComfyUI is unreachable" and the image tool disappears | ComfyUI is not running or the URL is wrong. Start ComfyUI, check the URL, and refresh the workflow/model lists. |
| Workflow fails naming a missing placeholder | The workflow uses `%width%`, `%height%`, `%steps%`, etc., and the corresponding setting is blank. Fill it in or remove the placeholder. |
| Workflow rejected as invalid JSON | Export the workflow from ComfyUI with *Save (API)*, not the UI-graph export. |
| Reference upload or sampling lists fail | Start ComfyUI with `--enable-cors-header`, or install the relay plugin. |
| Reference bake fails with "Invalid image file" | The reference folder junction/symlink is on the wrong side. Keep the real folder under ComfyUI `input/` and the link under SillyTavern `user/images/`. |

### Generation

| Symptom | Likely cause and fix |
| --- | --- |
| "A SillyAtelier generation is already running" | One picture owns the pipeline. Wait for it, press Cancel in Compose, or run `/sillyatelier_cancel` from the chat. |
| A generation is cancelled by itself | The chat changed while the picture was rendering. Runs belong to the chat they started in; start again in the intended chat. |
| No image appears after a reply with every-reply on | ComfyUI was unreachable when the reply ended, the extension is disabled, or the model asked for a picture itself (the tool call wins). Check the Debug log. |
| Model never calls the image tool | The chat backend does not advertise tool calling, or the tool switch is off. Enable tools/function calling in the chat-completion settings and enable the tool in SillyAtelier. |
| Prompt missing a LoRA trigger | The LoRA path is outside the configured root folders, or its entry has no trigger keyword. Check the LoRA entry in the character editor or the always-on list. |
| LoRA curation round not using library entries | The library is empty. Scan the disk or add a LoRA manually, then try again. |
| Reference board does not pick up concepts | Label or aliases are not mentioned in the prompt, or the board switch is off. Pin the concept to force it into the next picture. |

### Backend restoration

| Symptom | Likely cause and fix |
| --- | --- |
| The LLM comes back cold and re-prefills after an image | The KV slot was not saved. For llama-swap, the entry needs `--slot-save-path` and a writable slot directory; a `501` on slot save is the tell. For Basalt on Windows, pass `--conversation-cache-disk-mib`. |
| llama-swap unload failed | The backend URL or engine selection is wrong, or the service is unreachable from SillyTavern's server. Check the relay plugin and the handoff status line. |
| Basalt load fails with 401 | The Basalt API key in Settings → Backends is wrong. |
| Basalt says 409 during unload | A request is still running or queued. Basalt refuses to unload while busy; the image then shares the card. Try again after the reply finishes. |
| The next chat turn is slow or the model is asleep | Check the status line for "LLM asleep" / "wake failed". Restart the LLM backend or send a chat message; the next request cold-loads it. |
| VRAM is not freed after the picture | ComfyUI's `/free` call was refused (usually missing `--enable-cors-header` without the relay plugin). Install the relay plugin or start ComfyUI with the flag. |

---

## Limitations and technical notes

- **Chat-completion sources only.** Text-completion sources do not trigger the
  SillyTavern request rebuild.
- **One GPU, tested paths only.** The handoff was verified with llama.cpp via
  llama-swap, Basalt direct, and Basalt via llama-swap. Strata / PolyStrata,
  vLLM, KoboldCpp admin, and bare llama-server are coded but untested.
- **Windows Basalt KV loss.** Unloading Basalt ends its engine on Windows; use
  `--conversation-cache-disk-mib` for conversations of 8192 tokens or more.
- **Extra LLM calls.** Every picture takes a writer round; reference bakes take
  a description pass by default; the LoRA curation round is one more
  completion; Echo renders N images for one prompt.
- **Reference bakes cost renders.** Baking a concept is a separate ComfyUI run
  at the configured short side.
- **No image models included.** LoRAs, checkpoints, text encoders, and VAE come
  from your own setup and remain your responsibility. The bundled workflow is a
  starting graph whose loader filenames you replace.
- **Krea 2 oriented defaults.** The bundled prompt preset (`sillyatelier.txt`)
  and `workflows/Krea2-T2I-ST.json` target Krea 2 / Flux-family models. Other
  models work through your own workflow, possibly with an adapted preset.
- **SillyTavern version drift.** The extension relies on SillyTavern's
  chat-completion request rebuild, extension settings, chat metadata, and
  `/api/sd/comfy/*` routes.
- **Runtime-only pre-release names.** Some DOM ids and event names still say
  `krea2` (for example `#krea2_gen_*`, `krea2lora:*` events); ComfyUI's
  `CLIPLoader` `type: krea2` is ComfyUI's own value. These are not persisted
  paths. Data migration on legacy installs is handled by the relay plugin's
  one-time `/migrate` route and read aliases.

### Security considerations

- The relay plugin accepts loopback targets only (`127.0.0.1`, `localhost`,
  `::1`), `GET` and `POST` only, does not follow redirects, and caps timeouts at
  five minutes. All routes sit behind SillyTavern's normal login and CSRF
  middleware.
- Backend API keys are sent only to the selected handoff engine, never to
  ComfyUI.
- The Debug log stays in memory in the page; Copy log puts it on the clipboard
  or downloads it. Treat that snapshot as sensitive if it contains private chat
  or prompts.
- Reference images and generated pictures are stored in SillyTavern's user
  folders and, for references, mirrored to ComfyUI's input folder.

<details>
<summary>Development and repository layout</summary>

- Unit tests are maintained outside this repository (`test/` is not tracked or
  shipped): 459 cases, Node 20+, no test dependencies. Run them with
  `node --test *.test.mjs` from the separate tests folder.
- UI harness: `node build-ui-harness.mjs --st-public=<SillyTavern>/public`
  (from the same tests folder) writes `ui-harness.html` there, loading the
  real modules and styles against a stub SillyTavern page.
- Layout: `index.js` (pipeline and wiring), `prompt.js` (writer request
  building), `graph.js` (workflow placeholders, reference wiring, seed logic),
  `sampling.js` (sampler overrides), `vram.js` (VRAM handoff), `auto.js`
  (every-reply gates), `refs.js` (reference board), `charlora.js` +
  `charlora-editor-ui.js` + `lora-library.js` + `lora-tools.js` (LoRA
  machinery), `atelier.js` + `compose-ui.js` + `*-ui.js` (shell and sections),
  `server-plugin/sillyatelier-relay/` (optional SillyTavern plugin),
  `comfy/nodes/krea2_refs/` (optional ComfyUI node pack),
  `workflows/Krea2-T2I-ST.json` (bundled Krea 2 text-to-image workflow).
- Legacy pre-release names (`Krea2Gen`, `krea2_gen`, `krea2refs`, and others)
  keep working through read aliases and the relay plugin's one-time migration.
- License: GPL-3.0 (see `LICENSE`).

</details>
