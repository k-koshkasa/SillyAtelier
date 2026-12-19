"""Pure text/geometry helpers for Krea 2 reference encoding.

No torch, no comfy import: this module is importable by a plain interpreter so
the template and the token arithmetic can be unit-tested without a GPU.
"""

VISION_BLOCK = "<|vision_start|><|image_pad|><|vision_end|>"

# The exact system line Krea 2 was conditioned with (comfy/text_encoders/krea2.py
# KREA2_TEMPLATE). Keeping it identical is the whole reason this node exists:
# Qwen3-VL's default image template swaps in a different system prompt.
KREA2_SYSTEM = (
    "Describe the image by detailing the color, shape, size, texture, "
    "quantity, text, spatial relationships of the objects and background:"
)

IM_START = "<|im_start|>"
IM_END = "<|im_end|>"

# Qwen3-VL: 16 px patch, 2x2 merge -> one token per 32 px cell.
PATCH_PX = 32


def build_llama_text(n_images: int, prompt: str, system_prompt: str = "") -> str:
    """Assemble the full chat string, N vision blocks first, then the prompt.

    The result starts with <|im_start|>, which makes ComfyUI's tokenizer skip
    its own template (and its str.format call), so a prompt containing braces
    is safe.
    """
    system = (system_prompt or "").strip() or KREA2_SYSTEM
    blocks = VISION_BLOCK * max(0, int(n_images))
    return (
        f"{IM_START}system\n{system}{IM_END}\n"
        f"{IM_START}user\n{blocks}{prompt}{IM_END}\n"
        f"{IM_START}assistant\n"
    )


def fit_size(width: int, height: int, cap: int) -> tuple[int, int]:
    """Longest side <= cap, aspect preserved, both sides a multiple of 32.

    Never upscales: the Qwen3-VL preprocessor only ever shrinks as well, and an
    upscaled reference buys zero extra vision tokens.
    """
    w, h = int(width), int(height)
    if w <= 0 or h <= 0:
        raise ValueError(f"image has no area: {width}x{height}")
    cap = int(cap or 0)
    if cap > 0 and max(w, h) > cap:
        s = cap / max(w, h)
        w, h = round(w * s), round(h * s)
    w = max(PATCH_PX, (w // PATCH_PX) * PATCH_PX)
    h = max(PATCH_PX, (h // PATCH_PX) * PATCH_PX)
    return w, h


def vision_tokens(width: int, height: int) -> int:
    """How many tokens this image contributes at 32 px per token."""
    return max(1, width // PATCH_PX) * max(1, height // PATCH_PX)


def token_report(sizes: list[tuple[int, int]]) -> tuple[str, int]:
    """Human line for the console plus the total."""
    parts = [
        f"Pic{i + 1} {w}x{h}={vision_tokens(w, h)}"
        for i, (w, h) in enumerate(sizes)
    ]
    total = sum(vision_tokens(w, h) for w, h in sizes)
    return ", ".join(parts), total
