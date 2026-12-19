"""Krea 2 reference conditioning for ComfyUI.

See README.md in this folder.
  Krea2RefsEncode - the node; up to 4 refs through Qwen3-VL's vision path
"""

from .krea2_refs_nodes import NODE_CLASS_MAPPINGS as REFS_CLASSES
from .krea2_refs_nodes import NODE_DISPLAY_NAME_MAPPINGS as REFS_NAMES

NODE_CLASS_MAPPINGS = {**REFS_CLASSES}
NODE_DISPLAY_NAME_MAPPINGS = {**REFS_NAMES}

__all__ = ["NODE_CLASS_MAPPINGS", "NODE_DISPLAY_NAME_MAPPINGS"]

print("[krea2_refs] nodes loaded", flush=True)
