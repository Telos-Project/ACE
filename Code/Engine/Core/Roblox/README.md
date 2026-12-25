# ACE Liberty for Roblox

Turns an ACE Liberty document (`game.json`) into a [Rojo](https://rojo.space) project that plays it in Roblox Studio. The runtime (`roblox/src/ace`) is written in Luau; the exporter is a Node.js script.

## Requirements
- [Node.js](https://nodejs.org) 18 or later (runs the exporter)
- [Rojo](https://rojo.space) and its Roblox Studio plugin (to sync the exported project into Studio)
- [Roblox Studio](https://create.roblox.com)
- [Tarmac](https://github.com/Roblox/tarmac), and a Roblox account with permission to upload assets (only if the game uses meshes, textures or sounds)

## Usage
Install the exporter's dependency once, then export:

```
npm install
node export/aceRoblox.js <document.json> <output directory> [options]
```

Then, in the output directory:

```
rojo serve
```

Connect the Rojo plugin in Roblox Studio to it (or run `rojo build -o game.rbxlx` and open the file) and press play.

Options:

| Option | Meaning |
|---|---|
| `--name <title>` | Project name (default: the document's) |
| `--assets <mode>` | `manifest` (default): fetch every asset locally in a layout Tarmac can upload. `live`: fetch nothing and leave the runtime to resolve sources itself |
| `--force` | Overwrite an output directory that is not empty |
| `--timeout <ms>` | Per-asset download timeout (default 30000) |

### Assets
Roblox has no way to refer to a local mesh, image or sound file: every asset must be uploaded to Roblox and referred to by an asset id. The exporter cannot do this for you, since it needs your own credentials. After exporting with `--assets manifest`, run in the output directory:

```
tarmac sync --target roblox
```

The exported project's own `README.md` lists the files to upload.

### Scripts
Roblox does not allow code to be compiled from text at runtime, so the exporter translates each JavaScript script component into a Luau `ModuleScript` at export time. The translator accepts a subset of JavaScript and reports any script it cannot translate; those scripts will not run.

## Dependencies
| Package | Used for | Licence | Installed by |
|---|---|---|---|
| [acorn](https://github.com/acornjs/acorn) | Reading the document's JavaScript scripts (exporter only) | MIT | `npm install` |

Rojo and Tarmac are separate tools you install yourself; the exported project has no other dependencies.

## Skies and environment pictures
A cube texture (`cube: true`) may name six faces (`_px _py _pz _nx _ny _nz`), a Radiance `.hdr` panorama, or a Babylon `.env`. The exporter makes the last two into six PNG faces (`export/envFaces.mjs`; the faces are 8-bit, the range beyond the screen's rolled off), so Roblox reads pictures only. A world's background that names a cube becomes a `Sky`; Roblox takes its six faces by asset id, so each face is a file for Tarmac to upload, named in the manifest as the source with the face's suffix (`<source>_px.png`). Not yet tried in Studio.
Roblox has no clear colour to set, so a world with no sky shows the engine default there.
