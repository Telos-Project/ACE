# Telos ACE

[Telos ACE](https://github.com/Telos-Project/ACE), or ACE for short, is a JSON-based cross-engine
game development format. The standard feature set for Telos ACE is [ACE Liberty](https://github.com/Telos-Project/ACE/blob/main/Documents/Components/Liberty/ACE%20Liberty.md).

This utility build an ACE Liberty game (a `game.json` and the files it names) for an engine, and runs it.

```
npx telos-ace ENGINE SOURCE TARGET [flags]
npx telos-ace ENGINE -run TARGET [flags]
npx telos-ace ENGINE -edit TARGET [flags]
```

| Part | Meaning |
|---|---|
| `ENGINE` | `babylon`, `godot`, `roblox`, `unity` or `unreal` |
| `SOURCE` | The main file of the game (any name; `game.json` is the usual one), or a folder that holds a `game.json` (a folder must, since it is found by that name), or the web address of a main file. The game's root is the folder (the file's own folder, for a file): the files the document names sit beside it. A game given by address has nothing beside it, so it should name its resources by address |
| `TARGET` | The folder to build into |
| `-run` | In place of `SOURCE`: run what was built in `TARGET` instead of building |
| `-edit` | In place of `SOURCE`: open what was built in `TARGET` in the engine's editor instead of building (not for Babylon, which builds plain files) |

```
npx telos-ace babylon project/source project/build
npx telos-ace unreal project/source/game.json project/build
npx telos-ace unity project/source project/build
npx telos-ace unity -run project/build -headless -seconds 30
npx telos-ace unreal -edit project/build
```

Every flag starts with one dash. A flag either takes a value (`-name Title`) or stands alone (`-force`). `telos-ace ENGINE -help` lists an engine's flags.

| Flag | Meaning |
|---|---|
| `-force` | Overwrite a target that is not empty (Godot, Roblox; the others rebuild in place) |
| `-dry-run` | Say what would happen and check that the engine is there, without building |
| `-help` | Usage |

## Requirements

- [Node.js](https://nodejs.org) 18 or later.
- The engine you build for, already installed. Each build checks for it first and says what is missing.
- Network access the first time a build needs a download (see Dependencies). Downloads are kept in a per-user cache (`%LOCALAPPDATA%\telos-ace`, or `~/.cache/telos-ace`; set `TELOS_ACE_CACHE` to move it), never in the package.

## Babylon

A game that plays in a browser. Nothing is compiled: the source folder is copied to `TARGET` beside the repository's `index.html` (fetched from `github.com/Telos-Project/ACE`, with the copy bundled in this package as the fallback when it cannot be reached), which loads Babylon.js and the ACE scripts from CDNs and plays `game.json`. A document with another name is also copied as `game.json`. A source `index.html` is replaced.

| Flag | Meaning |
|---|---|
| `-ref <tag or branch>` | The repository revision to take `index.html`, and the scripts it loads, from (default `main`) |
| `-run` flags | `-port <n>` (default 8080), `-seconds <n>`; serves `TARGET` until stopped |

## Godot

Writes a Godot 4 project to `TARGET`. Open it in Godot 4.3 or later and press play. JavaScript scripts are translated to GDScript. The game's own files (its `assets/` folder, and any other local file the document names) are copied into the project at the same relative paths, so it stands alone; pass `-root <dir>` or `-no-assets` to read them from the source folder instead.

| Flag | Meaning |
|---|---|
| `-name <title>` | The project name (default: the document's) |
| `-no-assets` | Do not fetch assets; locations are left as they are |
| `-root <dir>` | Read the game's own files from this folder instead of copying them into the project |
| `-keep-js` | Leave JavaScript scripts as they are (they will not run without a bridge) |
| `-timeout <ms>` | Per-asset download timeout (default 30000) |
| `-run` flags | `-godot <executable>` (default `$GODOT`, or `godot` on the path), `-headless`, `-seconds <n>` |

Godot plays one kind of video, Ogg Theora, so each video the document names is made into an `.ogv` of its own in the project (needs an `ffmpeg` with Theora).

## Roblox

Writes a [Rojo](https://rojo.space) project to `TARGET` that plays in Roblox Studio. Roblox cannot compile code from text at run time, so each JavaScript script is translated into a Luau `ModuleScript` at build time; the translator accepts a subset of JavaScript and reports any script it cannot translate (those will not run).

| Flag | Meaning |
|---|---|
| `-name <title>` | The project name (default: the document's) |
| `-assets <mode>` | `manifest` (default): fetch every asset locally in a layout Tarmac can upload. `live`: fetch nothing and leave the runtime to resolve sources itself |
| `-timeout <ms>` | Per-asset download timeout (default 30000) |
| `-run` flags | `-rojo <executable>`; serves the project for the Rojo plugin in Studio |

Roblox has no way to refer to a local mesh, image or sound file: every asset must be uploaded and referred to by an asset id, which needs your own credentials. After building with `-assets manifest`, run `tarmac sync --target roblox` in the target; the project's own `README.md` lists the files to upload. Rojo, Tarmac and Roblox Studio are installed separately.

## Where `console` goes

A script's `console.log`, `console.warn` and `console.error` (Liberty §2.1.4.8) are written as lines starting `[script]`. Babylon: the browser's console. Godot: standard output, with warnings and errors in its warning and error log. Unity and Unreal: the engine's log (Unity's `-logFile`, Unreal's `-log`).

## Unity

Makes a Unity 6 project in `TARGET/project` and builds a Windows player from it without opening the editor (`TARGET/player/ace.exe`). Windows only; Unity needs its Windows Mono build support module. A built player can read another game with `-ace-game <path to game.json>`.

| Flag | Meaning |
|---|---|
| `-editor <Unity.exe>` | The editor to build with (default `$UNITY_EDITOR`, or the newest 6000.x under the Unity Hub) |
| `-run` flags | `-headless` (no window; stops after 120 seconds unless `-seconds` says otherwise), `-seconds <n>` (0: no limit), `-keep` (a headless run starts clean unless this is given; a run with a window always keeps saved data), `-fresh` (start clean even with a window), `-drive <drive.json>` |

`runtime/unity` is a Unity package. To use it in your own project instead, copy it into `Assets/Ace` (and put `Jint.dll` and `Acornima.dll`, netstandard2.0 builds, in `Runtime/Plugins`); it starts itself when a game is given.

## Unreal

Makes an Unreal Engine 5 code project in `TARGET/project` with the `AceLiberty` runtime plugin and builds it with UnrealBuildTool, without opening the editor. The game and its files go to `TARGET/game`. Windows only, with the Visual Studio 2022 Build Tools (C++ toolchain, Windows 10/11 SDK).

| Flag | Meaning |
|---|---|
| `-engine-path <UE root>` | The Unreal Engine folder (default `$UE_ROOT`, or the newest `UE_5.*` under `Epic Games`) |
| `-run` flags | `-headless` (no window; stops after 180 seconds unless `-seconds` says otherwise), `-seconds <n>` (0: no limit), `-keep` (a headless run starts clean unless this is given; a run with a window always keeps saved data), `-fresh` (start clean even with a window), `-drive <drive.json>` |

The game can be pointed elsewhere with the arguments `-ace-game=<path to game.json>` and `-ace-storage=<folder for saved data>`. To use the plugin in your own project, copy `runtime/unreal/AceLiberty` into its `Plugins` folder, enable it, and start the game with `-ace-game=...`; it also needs the engine's ProceduralMeshComponent plugin. The plugin needs QuickJS built into `Source/ThirdParty/quickjs` (`include/quickjs.h`, `lib/Win64/qjs.lib`, static, Release, `/MD`) when you do not use a build here.

Audio and video: a WAV is written beside each MP3/OGG/FLAC and an MP4 beside each WebM in the built game (needs `ffmpeg`); the plugin reads the WAV and plays the MP4 through the Media Framework (the WmfMedia plugin). Pictures named by a material's `maps.base` are made into textures at run time. Particles are drawn as instanced spheres; speech is reported as not supported.

## Opening a build in the engine's editor

`npx telos-ace ENGINE -edit TARGET` opens what was built in `TARGET` in the engine's own editor, and leaves it open. It takes the same engine flags as a build (`-engine-path`, `-editor`, `-godot`, `-rojo`). Babylon has no editor: what it builds is plain files.

- **Godot:** opens `TARGET` in the Godot editor. Press Play.
- **Unity:** opens `TARGET/project` in the Unity editor. Press Play in any scene, including an empty one: the runtime starts itself and plays `Assets/StreamingAssets/ace/game.json`. The first open imports the project and fetches glTFast.
- **Unreal:** opens `TARGET/project/AceDemo.uproject` in the Unreal editor. Press Play. With no `-ace-game=` argument the plugin plays `../game/game.json` (the `TARGET/game` folder a build leaves beside the project), if it is there. The editor target is built already, so it opens without a compile.
- **Roblox:** builds `TARGET/game.rbxlx` from the Rojo project and opens it in Roblox Studio.

## Names the engines use

In the ACE Liberty specification, `launch.engine` (§2.1.3) is the name the host gives its own engine, and the specification lists none. These are the names the engines here give.

- **`engine.state.launch.engine`** (the engine the game is running in): `"babylon"`, `"unity"`, `"unreal"`, `"godot"` or `"roblox"`.

## What an engine can give a document that a machine may lack

Some components reach for something a machine may not have, and the specification lets a machine say so in the state. Every engine here carries these components, and reports what it cannot do:

- **`capture`** (microphone, camera, screen): Babylon opens them in the browser (the browser asks the player), and records and takes pictures. Godot, Unity, Unreal and Roblox report `supported: false` and, when a `source` is asked for, `status: "failed"`, `error: "unsupported"`.
- **`serial`** (serial ports, Bluetooth, USB, HID, MIDI): Babylon opens them where the browser has Web Serial, Web Bluetooth, WebUSB, WebHID and Web MIDI, and the player chooses the device; the others report `available: false`, `error: "unavailable"`.
- **`listen`** (speech recognition): Babylon uses the browser's; the others report `supported: false`, `error: "unsupported"`.
- Roblox also reports `speech`, `storage`, `command` and `socket` as unavailable.

`engine.state.launch` (the engine, and the command line or the address) is written by every engine; Roblox gives only the engine.

## Dependencies

Fetched the first time a build needs them (network access required) into the per-user cache, and copied into each project:

| Needed by | Library | Used for | Licence |
|---|---|---|---|
| All | [acorn](https://github.com/acornjs/acorn) (installed with this package) | Reading the document's JavaScript scripts | MIT |
| Unity | [Jint](https://github.com/sebastienros/jint) 4.2.2, [Acornima](https://github.com/adams85/acornima) 1.1.1 (nuget.org) | Running JavaScript scripts in the player | BSD-2-Clause, BSD-3-Clause |
| Unity | [glTFast](https://github.com/atteneder/glTFast) 6.0.0 (added to the project's manifest; Unity downloads it) | glTF/GLB models and their animation | Apache-2.0 |
| Unreal | [QuickJS-ng](https://github.com/quickjs-ng/quickjs) 0.18.0 (built with CMake and the Visual Studio build tools) | Running JavaScript scripts | MIT |
| Unreal | [glTFRuntime](https://github.com/rdeioris/glTFRuntime) (a fixed revision) | glTF/GLB models and their animation | MIT |
| Godot, Unreal | `ffmpeg` (a system one is used if it will do; otherwise [ffmpeg-static](https://www.npmjs.com/package/ffmpeg-static) is installed into the cache) | Converting video, and audio for Unreal; only when the game has some | GPL-3.0-or-later (ffmpeg-static) |

Places the document names on the web (a model, a picture, a sound) are fetched when the game is built (Unity and Unreal: into `assets/remote`, with `assets/remote.json` mapping each location to its file), so the built game never goes to the network.

## Skies and environment pictures

A cube texture (`cube: true`) may name six faces (`_px _py _pz _nx _ny _nz`), a Radiance `.hdr` panorama, or a Babylon `.env`. For Godot, Roblox, Unity and Unreal the last two are made into six PNG faces (the faces are 8-bit, the range beyond the screen's rolled off), because those engines read pictures only. Where each engine puts the sky:
- **Godot:** a cube shader over the six faces.
- **Roblox:** a `Sky`; its six faces go up by asset id, so each is a file for Tarmac to upload, named in the manifest as the source with the face's suffix (`<source>_px.png`). Roblox has no clear colour to set, so a world with no sky shows the engine default.
- **Unity:** the built-in `Skybox/Cubemap` material (kept in every build).
- **Unreal:** a box of six unlit faces round the view, which does not turn with it.

The background is pure black (`#000000`) when the document gives none.
