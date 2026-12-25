# ACE Liberty for Unreal Engine

Plays an ACE Liberty document (`game.json`) in Unreal Engine 5. `plugin/AceLiberty` is a runtime C++ plugin; `export/aceUnreal.mjs` makes a project containing it, builds it with UnrealBuildTool, and runs the game, all from the command line.

## Requirements
- Windows
- Unreal Engine 5.x (default location `C:/Users/<you>/Epic Games/UE_5.9`; use `--engine <root>` if yours differs)
- Visual Studio 2022 Build Tools with the C++ toolchain and a Windows 10/11 SDK
- [Node.js](https://nodejs.org) 18 or later (runs the exporter)

## Usage
`<gameDir>` is a folder with `game.json` and the files it refers to (e.g. `assets/...`).

```
node export/aceUnreal.mjs build <gameDir> <outDir> [--engine <UE root>]
node export/aceUnreal.mjs run   <outDir> [--windowed] [--seconds <n>] [--engine <UE root>]
```

`build` writes a code project to `<outDir>/project` (with the plugin copied in) and compiles it; `run` starts the game, windowless by default or in a window with `--windowed`.
The game can be pointed elsewhere with the command-line arguments `-ace-game=<path to game.json>` and `-ace-storage=<folder for saved data>`.

To use the plugin in your own project, copy `plugin/AceLiberty` into its `Plugins` folder, enable it, and start the game with `-ace-game=...`. It also needs the engine's ProceduralMeshComponent plugin.

## Dependencies
Fetched and built automatically the first time `build` runs (needs network access, CMake and the Visual Studio build tools), into `plugin/AceLiberty/Source/ThirdParty/quickjs`:

| Library | Version | Used for | Licence |
|---|---|---|---|
| [QuickJS-ng](https://github.com/quickjs-ng/quickjs) | 0.18.0 | Running the document's JavaScript scripts | MIT |

The exporter also fetches [glTFRuntime](https://github.com/rdeioris/glTFRuntime) (MIT, a fixed revision) into `plugin/AceLiberty/Source/ThirdParty/glTFRuntime` and installs it into the generated project beside AceLiberty. It reads glTF/GLB models (`mesh` with `source`) and their animation. If it is not beside AceLiberty the plugin still builds, but models are not shown.

It also uses [ffmpeg-static](https://www.npmjs.com/package/ffmpeg-static) (installed with `npm install` into this folder when it is needed) to write a WAV beside each MP3/OGG/FLAC and an MP4 beside each WebM in the exported game; the plugin reads the WAV (audio) and plays the MP4 through the engine's Media Framework (the WmfMedia plugin, Windows) onto the material that names the video. Pictures named by a material's `maps.base` are made into textures at run time (colour x picture, with `tiling`). Particles are drawn as instanced spheres; speech is reported as not supported.

If you use the plugin without the exporter, put `include/quickjs.h` and `lib/Win64/qjs.lib` (static, Release, `/MD`) in that folder yourself.

Places the document names on the web (a model, a picture, a sound) are fetched when the game is built, into `assets/remote`, and `assets/remote.json` maps each location to its file; the engine never goes to the network.

## Skies and environment pictures
A cube texture (`cube: true`) may name six faces (`_px _py _pz _nx _ny _nz`), a Radiance `.hdr` panorama, or a Babylon `.env`. The exporter makes the last two into six PNG faces (`export/envFaces.mjs`; the faces are 8-bit, the range beyond the screen's rolled off), so Unreal reads pictures only. The sky is a box of six unlit faces round the view, which does not turn with it.
The background is pure black (`#000000`) when the document gives none.
