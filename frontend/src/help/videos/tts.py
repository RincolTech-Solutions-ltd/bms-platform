#!/usr/bin/env python3
"""The voice of the how-to videos (issue #1098, ADR-183): Kokoro, a free open-source neural voice (the Kokoro-82M model,
Apache-2.0) that runs offline through kokoro-onnx (MIT), voice af_heart at speed 0.95.

usage: python3 tts.py <model-dir> < sentences.json

sentences.json is a JSON list of {"text": ..., "file": ...}; each sentence is spoken into its own WAV file (mono, 24 kHz, 16-bit
PCM). <model-dir> holds kokoro-v1.0.onnx and voices-v1.0.bin, which record.mjs downloads once and checks by their SHA-256.
Prints a JSON list of each file's length in seconds. Needs Python 3.10 to 3.13 and
`pip install -r tts-requirements.txt` (docs/runbooks/help-videos.md).
"""
import json
import os
import sys

VOICE = os.environ.get("HELP_VIDEO_VOICE", "af_heart")
SPEED = float(os.environ.get("HELP_VIDEO_SPEED", "0.95"))


def main():
    from kokoro_onnx import Kokoro
    import soundfile as sf

    model_dir = sys.argv[1]
    kokoro = Kokoro(os.path.join(model_dir, "kokoro-v1.0.onnx"), os.path.join(model_dir, "voices-v1.0.bin"))
    # An af_ or am_ voice is American English, a bf_ or bm_ voice British.
    lang = "en-gb" if VOICE.startswith("b") else "en-us"
    lengths = []
    for item in json.load(sys.stdin):
        samples, rate = kokoro.create(item["text"], voice=VOICE, speed=SPEED, lang=lang)
        sf.write(item["file"], samples, rate, subtype="PCM_16")
        lengths.append(len(samples) / rate)
    json.dump(lengths, sys.stdout)


if __name__ == "__main__":
    main()
