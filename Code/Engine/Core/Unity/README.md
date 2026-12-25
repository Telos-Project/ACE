# ACE Liberty for Unity

Plays an ACE Liberty document (`game.json`) in Unity 6. The `package` folder is a Unity package; `export/aceUnity.mjs` makes a project from a game folder and builds a Windows player from it without opening the editor.

## Requirements
- Unity 6 (6000.x) with the Windows Mono build support module
- [Node.js](https://nodejs.org) 18 or later (runs the exporter)
- Windows

## Usage
`<gameDir>` is a folder with `game.json` and the files it refers to (e.g. `assets/...`).

```
node export/aceUnity.mjs build <gameDir> <outDir> [--editor <path to Unity.exe>]
node export/aceUnity.mjs run   <outDir> [--windowed] [--seconds <n>]
```

`build` creates a Unity project in `<outDir>/project` and a player in `<outDir>`; `run` starts the player. The editor path defaults to `C:/Program Files/Unity/Hub/Editor/6000.7.1f1/Editor/Unity.exe`; pass `--editor` if yours differs.
A built player can read another game with `-ace-game <path to game.json>`.

To use the runtime in your own project instead, copy `package` into it (e.g. `Assets/Ace`); it starts itself when a game is given.

`node tools/compile-check.mjs [Unity editor folder]` compiles the runtime quickly, without starting Unity.

## Dependencies
Fetched automatically from nuget.org the first time `build` (or the compile check) runs, into `package/Runtime/Plugins`:

| Library | Version | Used for | Licence |
|---|---|---|---|
| [Jint](https://github.com/sebastienros/jint) | 4.2.2 | Running the document's JavaScript scripts | BSD-2-Clause |
| [Acornima](https://github.com/adams85/acornima) | 1.1.1 | JavaScript parser used by Jint | BSD-3-Clause |

The exporter also adds [glTFast](https://github.com/atteneder/glTFast) 6.0.0 (`com.unity.cloud.gltfast`, Apache-2.0) to the project's package manifest; Unity downloads it from its own registry. It reads glTF/GLB models (`mesh` with `source`, `scatter`) and their animation. Without it the package still builds, but models are not shown.

If you use the package without the exporter, place `Jint.dll` and `Acornima.dll` (netstandard2.0 builds) in that folder yourself.

Places the document names on the web (a model, a picture, a sound) are fetched when the game is built, into `assets/remote`, and `assets/remote.json` maps each location to its file; the player never goes to the network.

## Skies and environment pictures
A cube texture (`cube: true`) may name six faces (`_px _py _pz _nx _ny _nz`), a Radiance `.hdr` panorama, or a Babylon `.env`. The exporter makes the last two into six PNG faces (`export/envFaces.mjs`; the faces are 8-bit, the range beyond the screen's rolled off), so Unity reads pictures only. The sky is the built-in `Skybox/Cubemap` material (kept in every build).
The background is pure black (`#000000`) when the document gives none.
