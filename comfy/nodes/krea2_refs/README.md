# Krea 2 Refs Encode (`Krea2RefsEncode`)

Conditioning for Krea 2 with up to **four reference images**, delivered as
native Qwen3-VL vision tokens — the "the character from Picture 1" trick, with
no LoRA, no img2img and no reference latent.

Krea 2's text encoder is Qwen3-VL-4B, and the DiT conditions on 12 tapped
hidden states of it. An image placed in that token stream (as
`<|vision_start|><|image_pad|><|vision_end|>`) is read as part of the prompt, so
the model keeps an appearance without being trained for it. That is the whole
mechanism; everything else here is bookkeeping.

This pack is part of the SillyAtelier repository (`comfy/nodes/krea2_refs/`) and
is what the extension's reference board wires by default (`Krea2RefsEncode` is
the first candidate in its encoder search; any node accepting a clip, a prompt
and IMAGE inputs works too).

## Install

Copy this folder to `<ComfyUI>/custom_nodes/krea2_refs/` and restart ComfyUI —
nothing else to install, no Python deps beyond what ComfyUI already has.

## Wire

```
LoadImage (ref 1) ─┐
LoadImage (ref 2) ─┼─ Krea2RefsEncode ── KSampler.positive
CLIPLoader  ───────┘        ▲
                            └── prompt: "…the room from Picture 1, a woman in the coat from Picture 2…"
```

The CLIP must be a **Qwen3-VL-4B checkpoint with its vision tower**, loaded with
`CLIPLoader` type `krea2`. A full bf16 checkpoint keeps the whole vision tower;
4-bit quantized variants exist too, with quality unmeasured.

## Inputs

| input | notes |
|---|---|
| `clip` | Krea 2 CLIP (`type: krea2`) |
| `prompt` | scene prose; address images as Picture 1..4 |
| `image1..4` | optional references, consumed left to right |
| `detail1..4` | longest side fed to the encoder, default 768 |
| `system_prompt` | empty = Krea 2's own descriptor prompt |
| `print_prompt` | dump the assembled Qwen3-VL chat string to the console |

`detail` is a hard cap, not a request: the encoder **never upscales**, so a
1024 detail on a 512 px reference still costs 256 tokens. Tokens are
`(w/32) × (h/32)` after the cap, and the node prints them per image.

| detail | square ref | tokens |
|---|---|---|
| 256 | 256×256 | 64 |
| 512 | 512×512 | 256 |
| 768 | 768×768 | 576 |
| 1024 | 1024×1024 | 1024 |
| 1280 | 1280×1280 | 1600 |

## Numbering contract

Images are consumed in slot order — `image1` is "Picture 1". The caller owns
both the wiring order and the prose numbering, so generate them from one list;
a prompt that says "Picture 2" while the room is wired third is the classic bug
this contract exists to prevent.

## What it does not do

- **No pixel geometry.** The encoder hands the DiT meaning, not layout. Same
  room language, not the same chair placement. For geometry use
  `ReferenceLatent` + `FluxKontextMultiReferenceLatentMethod`
  (`index_timestep_zero`), which costs 4× the tokens per 1024² reference and is
  untrained without an edit LoRA.
- **No masks.** Cropping a reference to a mask bbox before encoding is left to
  other packs; this node does not (yet).
- **No style/character role split.** Roles live in the prose ("the garment in
  Picture 2"), and every reference is treated as content. The 4-reference
  LoRA-trained addressing (`characterN` / `styleN`) belongs to a pack that is
  not part of this one.
- **No layout_split.** Text-only-first steps are a sampler-stage concern:
  run two `KSamplerAdvanced` ranges with and without this conditioning.

## Tests

Pure template/token arithmetic, no GPU and no ComfyUI import:

```
python test_template.py
```
