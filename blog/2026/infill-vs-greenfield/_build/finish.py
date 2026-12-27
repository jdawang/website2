"""Add the headline type to the R figures in VectorCraft and export the PNGs.

R draws every shape to scale; this step only adds text. Run after rendering:

    python3 _build/finish.py
"""

import json
import subprocess
from pathlib import Path

POST = Path(__file__).resolve().parent.parent
FONT = "Source Sans 3"
INK = "#2b1b3d"
MUTED = "#6b5b7b"

FIGURES = {
    "lots": {
        "out": "lots-vs-sprawl.png",
        "title": "The same homes, two footprints",
        "subtitle": "Edmonton's extra infill homes since 2024, and the greenfield land they would need",
        "source": "Jacob Dawang. City of Edmonton Open Data and neighbourhood structure plans",
    },
    "growth-map": {
        "out": "growth-map.png",
        "title": "The land we would need without the extra infill",
        "subtitle": "Greenfield land added every three years, to scale. The location is illustrative",
        "source": "Jacob Dawang. City of Edmonton Open Data and neighbourhood structure plans. Map: OpenStreetMap contributors",
    },
    "growth-map-yearly": {
        "out": "growth-map-yearly.png",
        "title": "The land we would need without the extra infill",
        "subtitle": "Greenfield land added each year, to scale. 2027 onward is projected, and the location is illustrative",
        "source": "Jacob Dawang. City of Edmonton Open Data and neighbourhood structure plans. Map: OpenStreetMap contributors",
    },
    "growth-map-yearly-all": {
        "out": "growth-map-yearly-all.png",
        "title": "The land we would need without infill",
        "subtitle": "Greenfield land each year, apartments included, to scale. 2027 onward is projected. Location is illustrative",
        "source": "Jacob Dawang. City of Edmonton Open Data and neighbourhood structure plans. Map: OpenStreetMap contributors",
    },
}

# Page heights in points, matching the ggsave() sizes in index.qmd
HEIGHTS = {"lots": 453.6, "growth-map": 849.6, "growth-map-yearly": 748.8, "growth-map-yearly-all": 748.8}


def text(x, y, content, size, color, style="Regular"):
    return {
        "command": "text.create",
        "params": {"x": x, "y": y, "text": content, "size": size, "color": color,
                   "font": FONT, "style": style},
    }


def main():
    for name, fig in FIGURES.items():
        source = POST / "_build" / "figs" / f"{name}.svg"
        height = HEIGHTS[name]
        steps = [
            text(30, 42, fig["title"], 28, INK, "Bold"),
            text(30, 66, fig["subtitle"], 15, MUTED),
            text(30, height - 14, fig["source"], 10, MUTED),
        ]
        # The sandbox only sees the post folder, for this run
        subprocess.run(
            ["flatpak", "run", f"--filesystem={POST}", "--command=vectorcraft-cli",
             "ai.storyteller.vectorcraft", "run", "--in", str(source),
             "--commands", "-", "--export", str(POST / fig["out"]), "--width", "2400"],
            input=json.dumps(steps), text=True, check=True,
        )


if __name__ == "__main__":
    main()
