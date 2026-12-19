"""Krea 2 Refs Encode — up to four reference images through Qwen3-VL's vision path.

Why this node exists instead of a stock text encode: Krea 2's text encoder is
Qwen3-VL-4B, a vision-language model, and the DiT reads 12 tapped hidden states
of it. An image put into that token stream as <|vision_start|><|image_pad|>
<|vision_end|> therefore conditions the generation semantically — the
"ChatGPT trick" of saying "the character from Picture 1" — with no LoRA, no
img2img and no reference latent.

Differences from the installed comfyui-krea2edit grounded encode, which this
borrows its template from:
  * up to 4 images (that node takes image + image_b)
  * per-image detail cap in pixels, so each reference costs a known number of
    vision tokens
  * keeps Krea 2's own descriptor system prompt for every image count
  * prints the token cost, because that is what predicts whether a reference
    will be visible to the model at all

Picture numbering: images are consumed left to right, image1 -> "Picture 1".
The caller writes "Picture 1" / "Picture 2" in the prompt against that order.
"""

from __future__ import annotations

import comfy.utils

from .template import build_llama_text, fit_size, token_report, vision_tokens

MAX_REFS = 4
DEFAULT_DETAIL = 768


class Krea2RefsEncode:
    @classmethod
    def INPUT_TYPES(cls):
        optional = {}
        for i in range(1, MAX_REFS + 1):
            optional[f"image{i}"] = ("IMAGE",)
        for i in range(1, MAX_REFS + 1):
            optional[f"detail{i}"] = ("INT", {
                "default": DEFAULT_DETAIL,
                "min": 256,
                "max": 2048,
                "step": 32,
                "tooltip": ("Longest side fed to Qwen3-VL. 512 -> 256 vision tokens, "
                            "768 -> 576, 1024 -> 1024. The encoder never upscales, so "
                            "this cannot exceed the source image's size."),
            })
        optional["system_prompt"] = ("STRING", {
            "multiline": True,
            "default": "",
            "tooltip": "Leave empty for Krea 2's own descriptor prompt.",
        })
        optional["print_prompt"] = ("BOOLEAN", {"default": False})
        return {
            "required": {
                "clip": ("CLIP",),
                "prompt": ("STRING", {"multiline": True, "default": ""}),
            },
            "optional": optional,
        }

    RETURN_TYPES = ("CONDITIONING",)
    FUNCTION = "encode"
    CATEGORY = "krea2"
    DESCRIPTION = ("Krea 2 conditioning with up to 4 reference images through the "
                   "Qwen3-VL vision path; per-image detail cap, Krea 2 template.")

    @staticmethod
    def _prep(image, cap: int):
        samples = image.movedim(-1, 1)[:, :3]          # B,H,W,C -> B,C,H,W
        if samples.shape[0] > 1:
            print(f"[krea2_refs] a reference is a batch of {samples.shape[0]}; using the first",
                  flush=True)
            samples = samples[:1]
        h, w = int(samples.shape[2]), int(samples.shape[3])
        w2, h2 = fit_size(w, h, cap)
        if (w2, h2) != (w, h):
            samples = comfy.utils.common_upscale(samples, w2, h2, "area", "disabled")
        return samples.movedim(1, -1), (w2, h2)

    def encode(self, clip, prompt, image1=None, image2=None, image3=None, image4=None,
               detail1=DEFAULT_DETAIL, detail2=DEFAULT_DETAIL,
               detail3=DEFAULT_DETAIL, detail4=DEFAULT_DETAIL,
               system_prompt="", print_prompt=False, **_future):
        if _future:
            print(f"[krea2_refs] ignoring unknown inputs: {', '.join(sorted(_future))}",
                  flush=True)

        imgs, sizes = [], []
        for idx, (img, cap) in enumerate(
                [(image1, detail1), (image2, detail2), (image3, detail3), (image4, detail4)], 1):
            if img is None:
                continue
            tensor, size = self._prep(img, cap)
            imgs.append(tensor)
            sizes.append(size)

        if not imgs:                                   # text-only, same as a stock encode
            return (clip.encode_from_tokens_scheduled(clip.tokenize(prompt)),)

        text = build_llama_text(len(imgs), prompt, system_prompt)
        if print_prompt:
            print(f"[krea2_refs] llama text: {text}", flush=True)

        tokens = clip.tokenize(text, images=imgs)
        conditioning = clip.encode_from_tokens_scheduled(tokens)

        detail, total = token_report(sizes)
        print(f"[krea2_refs] {len(imgs)} ref(s), {total} vision tokens ({detail})",
              flush=True)
        return (conditioning,)


NODE_CLASS_MAPPINGS = {"Krea2RefsEncode": Krea2RefsEncode}
NODE_DISPLAY_NAME_MAPPINGS = {"Krea2RefsEncode": "Krea 2 Refs Encode"}
