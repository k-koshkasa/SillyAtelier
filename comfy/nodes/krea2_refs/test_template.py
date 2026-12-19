"""Offline tests for the pure half of the node (no torch, no ComfyUI).

    python test_template.py

Covers the two things that silently break a reference encode: the template
string (wrong system prompt, wrong number of vision blocks, brace-eating on
str.format) and the pixel->token arithmetic (upscaling, off-by-32 rounding).
"""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from template import (  # noqa: E402
    KREA2_SYSTEM,
    VISION_BLOCK,
    build_llama_text,
    fit_size,
    token_report,
    vision_tokens,
)

CASES = []


def check(name, fn):
    CASES.append((name, fn))


# ---------------------------------------------------------------- template

def t_structure():
    text = build_llama_text(2, "a room")
    assert text.startswith("<|im_start|>system\n"), text[:40]
    assert KREA2_SYSTEM in text
    assert text.count(VISION_BLOCK) == 2, text.count(VISION_BLOCK)
    assert text.index(VISION_BLOCK) < text.index("a room"), "blocks must precede the prompt"
    assert text.endswith("<|im_start|>assistant\n"), repr(text[-40:])


def t_no_refs():
    text = build_llama_text(0, "a room")
    assert VISION_BLOCK not in text
    assert "a room" in text


def t_braces_survive():
    # str.format would raise KeyError or eat {braces}; we never call it
    p = "a sign reading {OPEN} and {0} and {\"x\": 1}"
    text = build_llama_text(1, p)
    assert p in text


def t_prompt_order_and_count():
    for n in range(5):
        text = build_llama_text(n, "x")
        assert text.count(VISION_BLOCK) == n


def t_system_override():
    text = build_llama_text(1, "x", system_prompt="  custom system  ")
    assert "custom system" in text
    assert KREA2_SYSTEM not in text


# ---------------------------------------------------------------- geometry

def t_never_upscales():
    assert fit_size(200, 300, 1024) == (192, 288)


def t_caps_longest_side():
    assert fit_size(1024, 1024, 512) == (512, 512)
    assert fit_size(1600, 900, 1024) == (1024, 576)


def t_keeps_aspect_within_one_cell():
    w, h = fit_size(1024, 768, 768)
    assert (w, h) == (768, 576)
    assert abs((w / h) - (1024 / 768)) < 1e-9


def t_multiple_of_32():
    for src in [(1000, 700), (513, 513), (1281, 719)]:
        w, h = fit_size(*src, 768)
        assert w % 32 == 0 and h % 32 == 0, (src, w, h)
        assert max(w, h) <= 768


def t_token_math():
    assert vision_tokens(512, 512) == 256
    assert vision_tokens(768, 576) == 432      # 24 x 18
    assert vision_tokens(1024, 1024) == 1024
    assert vision_tokens(32, 32) == 1


def t_report():
    line, total = token_report([(1024, 1024), (768, 576)])
    assert total == 1024 + 432
    assert "Pic1 1024x1024=1024" in line and "Pic2 768x576=432" in line


def t_thumbnail_floor():
    # a 200x300 chat thumbnail must not report 1024 tokens just because the cap is high
    w, h = fit_size(200, 300, 1024)
    assert vision_tokens(w, h) == 54


for name, fn in list(globals().items()):
    if name.startswith("t_"):
        check(name[2:], fn)


def main():
    failed = 0
    for name, fn in CASES:
        try:
            fn()
            print(f"ok   {name}")
        except AssertionError as exc:
            failed += 1
            print(f"FAIL {name}: {exc}")
    print(f"\n{len(CASES) - failed}/{len(CASES)} passed")
    return 1 if failed else 0


if __name__ == "__main__":
    raise SystemExit(main())
