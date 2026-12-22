# ACE Liberty for Godot

Turns an ACE Liberty document (`game.json`) into a Godot 4 project that plays it.

## Requirements
- [Node.js](https://nodejs.org) 18 or later (runs the exporter)
- [Godot](https://godotengine.org) 4.3 or later (to open and run the exported project)

## Usage
```
node export/aceGodot.js <document.json> <output directory> [options]
```
Then open the output folder in Godot and press play.

Options:

| Option | Meaning |
|---|---|
| `--name <title>` | Project name (default: the document's) |
| `--no-assets` | Do not fetch assets; locations are left as they are |
| `--root <dir>` | Read the game's own files from this folder instead of copying them |
| `--keep-js` | Leave JavaScript scripts as they are |
| `--force` | Overwrite an output directory that is not empty |
| `--timeout <ms>` | Per-asset download timeout (default 30000) |

## Dependencies
Fetched automatically with `npm install` the first time the exporter runs (needs network access):

| Package | Used for | Licence |
|---|---|---|
| [acorn](https://github.com/acornjs/acorn) | Reading the document's JavaScript scripts | MIT |
| [ffmpeg-static](https://github.com/eugeneware/ffmpeg-static) | Converting video to Theora, which Godot plays (an `ffmpeg` on your path also works) | GPL-3.0-or-later |

The exported project has no dependencies beyond Godot itself.
