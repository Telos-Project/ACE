# ACE Liberty

## 1 - Abstract

ACE Liberty is an ACE component protocol: a codified standard for a set of ACE components that ACE
adapters support. It says what a component looks like in a document, which fields it has, what each
field means, and what the player sees and the document can read back as a result.

A document is an APInt document in the form of G-Scene, in which entities stand for packages and
components for utilities, as ACE defines. A game written to this protocol is written once and
rendered by an adapter for any engine: ACE's *write once, render anywhere*. A *host* is whatever an
adapter runs in or on (an engine, a browser, a player's machine), and an *adapter* is what makes a
host play a document.

This document is arranged from the ground up: the foundations (§2.1), the core components (§2.2),
storage, the network and devices (§2.3), the larger features of an environment (§2.4), the optional
folder convention (§2.5), and examples (§2.6).

## 2 - Contents

### 2.1 - Foundations

What the rest rests on: how a document is written, what an entity is and how a frame runs, the one
entity that the runtime keeps for itself, the scripts that give a document its behaviour, how a
world is spread over several documents, how a game keeps the shaders it draws with, and what a
platform around the game may add to it.

#### 2.1.1 - Conventions

All ACE component utilities shall have the tag "telos-ace", and their primary tag (index 0 of the
tags list, per APInt §2.2.4) shall determine the type of component they represent. Further tags
may say on which kind of host a thing is acknowledged, or that the host added it (§2.1.7.1).

##### 2.1.1.1 - Components and Content

A utility without the tag is not a component and is ignored by the game entirely. It remains part
of the document, and is therefore readable by scripts, which is how a document carries the things a
scene is made *from* rather than made *of*: maps, tables of monsters and items, quest definitions,
dialogue, saved progress, and any part of a world that outlives the moment being played.

A package containing no component anywhere beneath it is not part of the scene: it is a filing
system, not a place.

The distinction is the document's own: the tag marks a utility as part of the scene, and everything
untagged is data that happens to be kept in the same file.

A component whose type the host does not know (one newer than the host, or one that belongs to
another host) is ignored in the same way: it has no effect and stays in the document as data, and
its `state` says `supported: false`, so that a script can tell a component that is not acknowledged
from one that is at rest.

##### 2.1.1.2 - Property Layout

A component utility's properties field contains up to two data objects:

- **data** — authored data points. Written by document authors and by scripts.
- **state** — reported data points. Written by the runtime, read by scripts. Never authored.

This division is normative and is referred to as the **authority rule**: the runtime writes to a
data object only for consumable fields (§2.1.2.4), and no author or script writes to a state object.
Anything a script writes to state is discarded.

A change to the game is a change to a component's `data`, `source` or `content`, or to an entity's
`meta.data`. A change to state alone is not a change.

A state field that does not apply is absent rather than null.

#### 2.1.2 - Entities

##### 2.1.2.1 - Structure and Tags

Per G-Scene, an entity is a package and its components are its utilities. Entity-level properties
are placed in the `meta` field of the entity's properties (APInt §2.2.3), so that they apply to the
entity itself and do not bubble to its components.

    {
    	"properties": {
    		"meta": {
    			"tags": ["enemy"],
    			"data": { "position": [0, 1, 0] },
    			"state": { }
    		}
    	},
    	"utilities": { }
    }

##### 2.1.2.2 - Data, State and Spaces

Entity `meta.data`:

| Field | Type | Default | Meaning |
|---|---|---|---|
| position | vec3 | [0,0,0] | Translation, relative to parent entity |
| rotation | vec3 \| vec4 | [0,0,0] | Length 3 = angles in radians `[x, y, z]`: x tilts about X (pitch), y turns about Y (yaw), z rolls about Z, applied yaw first, then pitch, then roll, each about the axes the previous has already turned, so `[0, yaw, 0]` turns on the spot and `[pitch, yaw, 0]` looks up or down along the heading. Length 4 = quaternion XYZW |
| scale | vec3 \| number | [1,1,1] | A single number scales uniformly |
| space | string | "parent" | "parent", "world", "screen", or "camera" |
| enabled | boolean | true | If false, the entity and its descendants are inert and not drawn. See below |
| visible | boolean | true | If false, the entity and its descendants are not drawn but remain simulated |
| anchor | boolean | false | XR only. `true` requests a persistent spatial anchor at this pose. Any other value (an entity may keep a point called `anchor` of its own) is ordinary data and requests nothing |

An entity's `meta.data` may carry any other fields. They have no effect on the scene and are the
document's own: scripts read and write them freely (health, kind, speed, a heading, whatever else
the game keeps). A name in the table above is reserved.

Entity `meta.state`:

| Field | Type | Meaning |
|---|---|---|
| position | vec3 | Resolved world-space translation |
| rotation | vec4 | Resolved world-space orientation, quaternion |
| scale | vec3 | Resolved world-space scale |
| anchored | boolean | XR only. Whether an anchor was successfully established |

An entity whose `enabled` is false is asleep, along with everything under it: it is not drawn,
nothing in it is simulated, and nothing in it answers a query. Switching it back on wakes it. What a
component has built in a sleeping entity (a great many instances, a large surface) is let go of, and
costs nothing until it is woken. One switch therefore removes an island, or the inside of a
building, from the world.

Entities with `space: "screen"` interpret position as normalized viewport coordinates, with
[0,0] at the lower-left and [1,1] at the upper-right, and z as sort order. Entities with
`space: "camera"` are positioned in the active camera's frame, in metres, so an entity at
[0, -0.34, -1] sits one metre ahead of the view and slightly below its centre. Both are the
mechanism by which 2D interfaces and heads-up displays are expressed; there is no separate
interface component family.

A camera-space entity is placed in the frame of the active camera's *entity*, not of the camera
itself, so it shares the document's forward axis. Its descendants follow it as they would anywhere
else.

Text and meshes in camera space are how a document presents a heads-up display. They are part of
the scene, not a layer over it.

A physically driven entity's simulated pose is reported in `meta.state`, never in `meta.data`.
Writing `meta.data.position` or `meta.data.rotation` on an entity carrying a dynamic body is a
teleport: the value is consumed and cleared (§2.1.2.4). Such a teleport preserves the body's
velocity; the `teleport` field of the body component (§2.2.3) is the form that clears it.

An entity carrying a dynamic body is simulated in world space and is detached from its parent's
transform for as long as the body exists. Its `meta.state` therefore reports the simulated pose
rather than a pose composed through the package hierarchy, and its descendants continue to follow
it.

##### 2.1.2.3 - Conventions

**Coordinates.** Right-handed, Y-up, -Z forward.

Forward is -Z for everything that has a facing: a camera looks along its entity's -Z, a
directional light shines along it, and a spot light points along it. A camera and a light on the
same entity face the same way.

Rotation about +Y follows the right-hand rule, so increasing yaw turns from -Z toward -X, which is
a turn to the left. Increasing pitch, a rotation about +X, tilts the view up.

**Units.** Distance in meters, mass in kilograms, time in seconds, angles in radians, force in
newtons.

**Colors.** Either a 3 or 4 element array of floats in [0,1] representing linear RGB(A), or a
string in "#rrggbb" or "#rrggbbaa" form representing sRGB. Both are accepted wherever a colour is.

**Sources.** Wherever a component takes a `source`, APInt 2.1.2 permits a list of locations in order
of preference. Each is tried in turn, on whether it can be reached and not on its file extension;
loading fails only when every candidate has failed, and the component's state records which
succeeded. A document that depends on third-party hosts thereby degrades rather than breaks, for
every component that loads something.

**References.** A field documented as a *reference* holds an APInt element path, expressed either
as a list of strings or as a period-delimited string (APInt §2.1.4). References resolve against the
document root. Where a reference field may alternatively hold a literal location, the reference
form is wrapped in an object with a single key naming the target kind, e.g.
`{ "texture": "props.crate.albedo" }`, so that plain strings are always literal locations.

**Capabilities.** The `world` component's `requires` field lists capabilities the document depends
upon. A game that cannot supply one of them refuses the document rather than showing it partially.

##### 2.1.2.4 - Consumable Fields

A small number of data fields express one-shot commands rather than persistent state. These are
**consumable**: the value is applied, then the field is deleted from the document. This is the
sole exception to the authority rule, and the complete set is:

| Component | Field |
|---|---|
| entity (meta) | position, rotation, scale — when the entity carries a dynamic body |
| body | impulse, torque, teleport |
| audio | play, stop, seek |
| animation | play, stop, seek |
| controller | haptic |
| display | fullscreen, capture |
| capture | record, stop, snapshot |
| query | (the whole component, when `continuous` is false) |

No other field is consumable.

##### 2.1.2.5 - Simulation Stepping

Physics advances in fixed steps of `world.data.step` seconds, never by a frame's measured duration.
Time that passes between frames is carried over and spent in whole steps, with a limit on how many
are taken in one frame so that a stall cannot compound. Each step is taken as §2.1.2.6 orders it:
the `step` scripts run first, and what they changed reaches the bodies before the step is taken.

The reason is reproducibility: the same document, given the same inputs and advanced the same number
of fixed steps, is in the same state at any frame rate, which documents driven by the Dynamic
Declarative Simulation Pipeline depend on, since an AI rewriting the simulation reference must be
able to predict the effect. This holds for physics and for `step` scripts. `update` scripts run once
per frame, so what depends on them depends on how many frames there have been.

##### 2.1.2.6 - Order of a Frame

Each frame, in this order:

1. The reserved entity (§2.1.3) is rewritten from what is currently the case.
2. `start` scripts run, then `update` scripts, each seeing the output of those before it.
3. Components that have left the document are removed, new ones are made, and changes are applied.
4. Consumable fields are applied and cleared.
5. Entity transforms are applied, and resolved poses are reported in state.
6. Components update: a `character` (§2.2.5) moves before `query` components are answered, so a
   probe sees where the body now is.
7. State is written back into the document.
8. The frame is drawn, and the simulation takes the fixed steps that the time since the last frame
   owes (§2.1.2.5), one after another. Before each, the `step` scripts run, each seeing the output
   of those before it and of the steps before; what they changed is applied and the consumables
   cleared as in steps 3 to 5, and the bodies' state is written back as in step 7, so that each
   step's scripts see the result of the last. Then the simulation advances one step.

An entity's transform is established when it is made, not at step 5, since components made at step
3 — collision bodies above all — are built from it.

#### 2.1.3 - The Reserved Entity

The root package contains an entity aliased `engine`, created and maintained by the runtime.
Documents do not define it; any authored content at that path is discarded on load.

It contains the `time` and `display` components, and one `controller` component per connected
device, aliased by device kind and index, e.g. `engine.controllers.gamepad-0`.

Only the `state` of these components is rewritten. Their `data` — the time scale, the cursor mode —
is authored, belongs to the document, and is carried across the rewrite, so that a script may set it
and have it persist.

In an XR session with the "planes" or "meshes" features, entities are additionally created under
`engine.detected`, each carrying a `mesh` component with manual geometry describing the detected
surface, and entity tags identifying its semantic label where the platform supplies one. Detected
geometry is thereby readable, queryable, and drawn by the same means as authored geometry, and
needs no component of its own.

The reserved entity itself also carries, in `properties.meta.state.references`, the state
(`loading`, `loaded` or `failed`) of every external package the document names, by location
(§2.1.5.2). Like the rest of the entity's state it is rewritten each frame, and a script's writes to
it are discarded.

It also carries, in `properties.meta.state.launch`, what the game is running in and how it was
started, as the host was given it:

| Field | Type | Meaning |
|---|---|---|
| engine | string | The engine the game is running in, by its own name in lower case. Always present |
| arguments | string[] | Where the game runs as a program on a machine: the command line it was started with, as a list of strings in the form of Node's `process.argv` (the program first, then each argument as given). Absent in a browser |
| url | string | Where the game runs in a browser: the page's address exactly as the browser holds it, as a string, in the form of `window.location.href` (query and fragment included, nothing parsed). It follows the address if the page changes it. Absent outside a browser |
| dependent | boolean | Always present. True where the platform the game runs on puts things of its own into it, such as an avatar for each player (§2.1.7); false where the game has control of everything in it |
| trustExternal | boolean | Always present. Whether what the host adds to the document may use the components that run code or reach beyond the scene (§2.1.7.2). The `trustExternal` of the document's `world` (§2.2.22) as the document was loaded, false if it has none; later changes to it are not acknowledged |

Of `arguments` and `url`, one is present, according to where the game is running; a host that has
neither (it was started with nothing to give) omits both, and `engine`, `dependent` and
`trustExternal` are still there. `arguments` and `url` are text as received: a document shall not
suppose a form for them, and shall treat what it reads from them as input from outside (§2.3.2 on
building commands from text it did not write).

Nothing in `launch` can be changed from within the game. The rest of the reserved entity is restored
after all scripts have run (§2.1.4.3); `launch` is restored as each script's output is applied, so a
script that writes to it is undone before the next script reads it, and none sees another's attempt.

#### 2.1.4 - Scripts

##### 2.1.4.1 - Blunt Scripts

A script with `mode: "blunt"` uses the blunt input and blunt output forms of OQL agnostic scripts.
The script's code is the body of a function of two named parameters:

| Parameter | Contents |
|---|---|
| state | JSON serialization of the complete document |
| path | JSON serialization of the script component's element path, as a list of strings |

The function returns a string, or nothing. Returning nothing, an empty string, null, or undefined
is equivalent to returning no change. The parameters are addressed by name.

##### 2.1.4.2 - Output Modes

`output: "override"` — the returned string is parsed as JSON and replaces the document wholesale.

`output: "patch"` — the returned string is parsed as JSON and applied to the document root as a
JSON Merge Patch (RFC 7386). Objects merge recursively; a null value deletes the field it keys;
arrays and primitives replace wholesale.

Patches are rooted at the document, not at the script's entity; the script's own path is supplied
so that it may construct a patch addressing itself.

Merge Patch cannot append to or remove from an array. Where that is required, the script must
rewrite the array in full.

##### 2.1.4.3 - Execution

Scripts of the requested phase execute once per frame (a `step` script, once for each fixed step
that the time since the last frame owes, each before that step is taken, §2.1.2.6), in ascending
`order`, then in document order among equal orders. Each script's output is applied before the next
script executes, so a script observes the results of those preceding it in the same frame.

After the scripts of a phase have executed (of the `step` phase, those of one fixed step), the
runtime:

1. Discards any content written to a `state` object or to the reserved entity (§2.1.3).
2. Applies the changes, then applies and clears all consumable fields (§2.1.2.4), in the order
   of §2.1.2.6.
3. Rewrites every `state` object and the reserved entity from what is currently the case.

This ordering makes `override` safe: a script may replace the entire authored document without
destroying input, timing, or reported state.

A script which throws has its error recorded in `state.error` and does not modify the document that
frame. A thrown error does not halt the frame or other scripts.

##### 2.1.4.4 - Agnostic Scripts

`mode: "agnostic"` is reserved for the non-blunt form of OQL agnostic scripts, in which the
function returns an OQL script that executes against the document as a DMDB, and receives the
result as a dynamic list on its next execution. It is not yet specified here.

##### 2.1.4.5 - Object Input

`input: "string"` (the default) is the form of §2.1.4.1, and every language has it. A language whose
calls can take a structure may also take `input: "object"`: the script's first parameter is the
document itself and its second the script's path, as a list, not as text. The script must not change
the document it is given; it answers with a patch (or, for `output: "override"`, a whole document),
as a structure or as text. A language that cannot take one gives `state.error` ("unsupported input")
for a script that asks, and the script does not run. A document that uses only strings runs as
always.

The document is not turned to text for such a script nor parsed by it, so a script's cost no longer
grows with the size of a document it does not read.

A script that changes the document it was given is in error, and what follows is undefined: it may
change the document at once, behind the engine's back. An engine may check for it, and the check is
not part of the standard's meaning: a script with `strict: true` (or any such script, where the
engine can be asked) is run against a copy that cannot be written to, in a form of the language that
refuses a write, if there is one; a write is then an error of that script (§2.1.4.3), recorded in
`state.error`, its patch is discarded, and the scripts after it run. Making the copy costs as much
as the document is large, every time, so it is for finding the fault, not for leaving on.

##### 2.1.4.6 - Helper Scripts

A script with `helper: true` is not run. Its code is placed before that of every other script of the
same language, in the order of the helpers (§2.2.18), as one body, so what a helper declares
(functions, constants) is in scope for the scripts after it, while each script is its own scope:
names declared in one are not seen by another. Helpers hold what scripts share (utilities for
reading and patching the document, tables) once, not in every script.

##### 2.1.4.7 - Script Merging

The scripts of a frame run *as if* each were run alone, in the order of §2.1.4.3, with the document
serialised for it, its answer parsed and the patch applied before the next. What an engine does to
make that cheaper is its own, so long as no script can tell:

- The document is serialised once for scripts that follow one another and change nothing (not at all
  for those that take objects, §2.1.4.5), and again after a script that has changed it.
- The document is resolved again (§2.1.2) only when a script's patch could have changed a script
  still to run: its existence, code, `enabled`, `order`, `input`, other data or tags, or what a
  package says of itself that its contents inherit. A patch that changes only the data of things
  that are not scripts does not, and resolution is made once, after the last.
- A script that has compiled is kept while its code, and that of the helpers before it, has not
  changed.

A script that is added, or whose code changes, during a frame runs in its new form from the next. A
script that throws has its error recorded as itself (§2.1.4.3) and the scripts after it run.

##### 2.1.4.8 - Console

A script of a language that has a console (`js` has `console`) may write lines for whoever is
running the game: `console.log` and `console.info` for what it has to say, `console.warn` and
`console.error` for what is wrong. A line is text; a value that is not text is written as its JSON,
and several values on one line are separated by a space. The lines go, in the order written, to the
host's own output for developers (the browser's console; a program's standard output, with warnings
and errors on its standard error; the engine's log), and change nothing in the document. A host with
nowhere to put them discards them.

#### 2.1.5 - External Packages

A package may be given as a string in place of an object (APInt §2.1.2). The string is a *location*;
the package it stands for is fetched, by a means the host chooses, and integrated into the document
in the string's place (APInt §2.1.2), where it stays as long as the document names it. This is how a
world is spread over several documents, with parts brought in and sent away as needed (an island is
a file), and how what several games share (the player, the interface, their scripts) is kept apart
from each game's own. This convention is everything a document and its scripts may rely on; how a
location is read (a file, a network request, a store of packages) is the host's own.

##### 2.1.5.1 - Naming and Releasing

A document names a location by having it as a package, and stops naming it by removing it (a patch
that sets the package to `null`, §2.1.4.2) or replacing it. Nothing else brings a part in or sends
it away, and no script calls anything to do either: a script that wants an island present puts its
location in the document, and one that wants it gone takes it out.

A location is requested the first time a document names it, and *released* when the document no
longer names it: the package is gone from the document (its entities and components destroyed, as
any removed are, in the same step) and so is what the host holds of its state. A location named
again after release is requested again; nothing from before is kept, so a part changed while in play
comes back as its file has it.

A location named in more than one place is requested once and stands in each of them; it is
released when the last of them goes.

##### 2.1.5.2 - State

Each location named has a state, which the reserved entity (§2.1.3) carries as
`engine.properties.meta.state.references`, an object keyed by location:

| State | Meaning |
|---|---|
| loading | requested, and not yet answered; there is nothing in the package's place |
| loaded | answered; the package is in the document's place, and takes part in the frame |
| failed | the host could not provide it, or provided something that is not a package; there is nothing in its place, and it is not asked for again until the document has stopped naming it and named it again |

A location that is not named has no entry. A script may read the state to wait for a part to
arrive (before it moves the player to it, or removes the part it replaces), to show that one is
being fetched, or to try again by releasing and naming. The state is rewritten each frame, as the
rest of the reserved entity is, and what a script writes to it is discarded.

##### 2.1.5.3 - Content

The package that arrives is a package like any other, and may carry entities, components, scripts
and further string packages (requested and released in turn, and released along with it). Its
aliases are those of the place it stands in, so two locations named in different places may hold the
same names without meeting.

A package that arrives *is* part of the document from the frame after its state becomes `loaded`:
scripts given the document as a structure see it as any other, and can read and patch it. A patch
into it changes the document's copy, which lasts as long as the package does, and is not written
back: the file is what the package is when it arrives, not changed by play, so a package released
and requested again is what its file says. What is to last past a part (taken items, defeated
creatures, an opened door) belongs in a package not named by location, or in the document the player
saves.

A path that passes through a package that arrived is a path like any other (APInt §2.1.4): a
document that names a file `midgard` at the root, and whose file has a package `player`, has
`midgard.player`, and `player` is the same element, since the aliases of a path need not be
adjacent.

##### 2.1.5.4 - Timing

A request is answered after the frame that made it, never within it. The first frame that has the
package is a later one, of a number the host decides, and a document shall not suppose a part
present before its state is `loaded`. Releasing is immediate: the frame after the document stops
naming a location, nothing of it remains. Parts should be named some distance before they are needed
and released some distance after they are not, so a player who stops at the edge of a distance does
not see a part brought in and sent away on every other frame; a script that does this keeps two
distances, one to name at and a longer to release at.

#### 2.1.6 - Shaders

Some of what a host draws is drawn by a program for the graphics hardware, a *shader*: the blend of
one picture into another by height on a `material` (§2.2.11), the grade of the whole picture
(§2.2.15), the sway of a plant in the wind. A shader is written in a language that belongs to a
graphics interface, not to ACE, so one written for one interface cannot run on another. This section
says how a game keeps its shaders *with the game*, in its assets, an implementation for every
interface it is to run on, so that one document and one folder of assets are the whole game on every
host, and what an adapter does when the shader it needs is not there.

A game may use any shader it wants. A shader has a *name*, and any number of *implementations*: one
for each graphics interface and language it is written for (§2.1.6.2). That is all a shader is
required to be, and which implementation is used is the host's to choose (§2.1.6.3). A component
that draws with a shader names it (`material.shader`, §2.2.11); the values it is given are the
component's own (`material.uniforms`).

The host has shaders of its own for what the core components draw (§2.2), each with a name. A game
that brings a shader of one of these names has it drawn in the host's place, and it then keeps to
the interface the name has (below). The names that ACE defines for the core components are:

| Name | Drawn by | Kind |
|---|---|---|
| `ace.sway` | `scatter` with `sway`: the bend of a plant in the wind | hooks |
| `ace.skin` | `scatter` with `skin`: ground paint on what stands on it | hooks |
| `ace.dither` | a `mesh` with `dither: true` (§2.2.12): faded by discarding pixels | hooks |
| `ace.mix` | a `material` with `maps.mix`: one picture into another by height | hooks |
| `ace.grade` | `world.post.finish.grade` (§2.2.15): the grade of the whole picture | post |

A component that an adapter provides beyond these has shaders of its own, whose names its entry
gives.

A shader is of one of these kinds, which says where it runs:

- A **surface** shader draws a surface whole: a vertex stage and a fragment stage, with lighting and
  fog and all.
- A **hooks** shader changes what a surface that the host's own material draws would do, at named
  points (a vertex is moved, an albedo is replaced), and so is a few lines at each.
- A **post** shader is run over the finished picture.

##### 2.1.6.1 - Where They Are

A game that brings shaders keeps them in a folder of its assets, `assets/content/resources/shaders/`
(§2.5.1; relative to the page, as every location is). In it is a file `index.json`, which lists the
*manifests*, one for each shader the game brings:

    { "shaders": [ "grade.shader.json", "mix.shader.json" ] }

A host reads the index, and each manifest it lists, before the world is shown; this is part of what
the loading cover of `boot` (§2.2.22) waits for. `boot.shaders` names another folder, or
`false` for none. A game with no `index.json` brings no shaders, and a host draws everything with
the shaders it has of its own (§2.1.6.3): the folder is only ever an addition.

##### 2.1.6.2 - A Manifest

A manifest is JSON:

    {
    	"name": "ace.grade",
    	"version": 1,
    	"kind": "post",
    	"interface": {
    		"uniforms": { "exposure": { "type": "float", "meaning": "the exposure of the whole picture" } },
    		"samplers": { "scene": { "meaning": "the picture as it is drawn so far" } },
    		"hooks": { }
    	},
    	"variants": [
    		{ "backend": "webgl", "language": "glsl", "fragment": "grade.webgl.frag", "source": "grade.glsl" },
    		{ "backend": "godot", "language": "gdshader", "shader": "grade.godot.gdshader", "source": "grade.glsl",
    			"binary": { "format": "godot-baked", "file": "grade.godot.bin", "of": "sha256:..." } }
    	],
    	"fallback": { "builtin": true }
    }

**data**

| Field | Type | Default | Meaning |
|---|---|---|---|
| name | string | — | The name of the shader the manifest is for |
| version | integer | — | For a name the host defines (above): the version of its *interface*, which grows when what a host must bind changes. A host that does not know the version of such a name does not use the manifest (§2.1.6.3). Absent from a game's own shader |
| kind | string | — | `"surface"`, `"hooks"` or `"post"` |
| interface | object | — | The contract that every implementation keeps (below) |
| variants | list | [] | The implementations of the shader, one for each pair of `backend` and `language` the game has (below) |
| fallback | object | `{ "builtin": true }` | What is done when no variant can be used (below) |
| displacement | object | — | A shader that moves the surface it draws, and means physics and queries to see it moved, gives here `{ language, file }`: the function of §2.1.6.5 |

**interface**

| Field | Type | Meaning |
|---|---|---|
| uniforms | object | Name to `{ type, meaning }`: the values the host will set. `type` is `float`, `vec2`, `vec3`, `vec4`, `mat4` or `int` |
| samplers | object | Name to `{ meaning }`: the pictures the host will bind |
| attributes | string[] | The vertex attributes the shader reads (`"position"`, `"normal"`, `"uv"`), which the host supplies |
| hooks | object | For a `"hooks"` manifest, name to `{ meaning }`: the points the variants fill (`"vertex.displace"`, `"fragment.albedo"`, and so on) |

A host binds by these names and by nothing else, so that a variant in any language reads the same
values. A variant shall not need a uniform or a sampler that the interface does not name; it may
leave one unused.

For a shader of a game's own, a host sets these by name where the interface declares them: `world`,
`view`, `projection` and `worldViewProjection` (`mat4`: the matrices of the thing drawn, of the
camera, and of both), `cameraPosition` (`vec3`, in the world) and `time` (`float`, the `elapsed` of
the `time` component, §2.2.21). Any other uniform is set from the `uniforms` of the component that
draws.

**variants**

| Field | Type | Default | Meaning |
|---|---|---|---|
| backend | string | — | The graphics interface the variant is for (below) |
| language | string | — | The language of the files: `"glsl"`, `"wgsl"` or `"gdshader"`, or another that a host declares |
| vertex, fragment | string | — | The files of a `"surface"` or a `"post"` (a post has `fragment` only), as locations relative to the manifest |
| shader | string | — | The file of a language whose shaders are one file (`"gdshader"`), in place of `vertex` and `fragment` |
| hooks | string | — | The file of a `"hooks"` shader (below) |
| source | string | — | The file the variant was *made from*, where one was: a tool may make the variants of a shader from a single shader written in a language of its own. A host ignores it; it is for authors, so that a variant that was made can be made again. A variant that a person wrote has none |
| binary | object | — | A shader already built for the hardware: `{ format, file, of }`. `of` is `"sha256:"` and the hash, in hex, of the file the variant names |

A `backend` identifies a graphics interface by a name. The names ACE gives are `"webgl"` (WebGL 2,
and WebGL 1 where a host offers it), `"webgpu"` and `"godot"` (the spatial and canvas shading
language of Godot 4); a host may declare others. A host that cannot run custom shaders at all has no
backend, and reads no variant.

A `hooks` file has sections that each begin with a line `//@hook <name>`, or `#hook <name>` where
`//` is not a comment. The name is one in `interface.hooks`, or `uniforms` (declarations that are
put before everything, as the language needs). What is between one such line and the next is the
body of that hook.

A binary is a cache and never the only copy: a host uses it only if it knows `format` and `of` is
the hash of the source file it has, and otherwise, or if the binary will not load, uses the source.

When two variants fit a host, the first in the list is the one used, so that a variant a person
wrote is put before one that was made.

**fallback**

| Field | Type | Meaning |
|---|---|---|
| builtin | boolean | Draw with the host's own shader of the name, if it has one, and otherwise as the component would without a shader. This is the default |
| material | object | Draw with an ordinary material of the host, with this data (§2.2.11), in place of the shader: a flat colour or a baked picture |
| none | boolean | Do not draw what needs the shader |

A host that has a shader of its own of the name always uses it when no implementation can be used
(`builtin`), whatever `fallback` says; `material` and `none` are for a host that has none (§2.1.6.3,
step 4).

##### 2.1.6.3 - Choosing, and Doing Without

A host has a list, in order of preference, of the pairs of `backend` and `language` it can use. For
each shader it needs, it goes down that list and takes:

1. The first variant of the manifest, in the manifest's order, for the first pair it prefers that
   the manifest has. If that variant's binary is usable, the binary.
2. If that did not load (the file is missing, or the hardware's compiler refused it, with the error
   kept), the next variant that fits, and so on.
3. When no variant fits or none loads, the manifest's `fallback`.
4. When there is no manifest for the name, or it is for a name the host defines and its `version`
   is not one the host knows, or it cannot be read, the host's own shader of the name (`builtin`),
   which a host shall have for every name it defines, as its last resort. For a shader of a game's
   own, which the host has none of, or for a host that cannot draw with shaders at all, the
   `fallback` of the manifest, and with no manifest the component is drawn as it would be without a
   shader (a surface is drawn in a flat colour).

A host may read the folder only when a shader is first needed, so long as the choice is made before
anything that uses it is shown. A host need not support every kind; one that does not use a shader
of a kind takes step 4 for it.

**state**

| Field | Type | Meaning |
|---|---|---|
| shader | object | `{ name, level, backend, language, file, error }` |

and `shader` has these:

| Field | Type | Meaning |
|---|---|---|
| name | string | The name of the shader |
| level | string | `"variant"` (a variant of the manifest was used), `"binary"` (a binary of one was), `"fallback"` or `"builtin"` |
| backend, language | string | Of the variant used, when `level` is `"variant"` or `"binary"` |
| file | string | The file that was used, when there was one |
| error | string | The first reason for a variant not being used (the compiler's words, or that the file was not found), when one was passed over. Absent when all went well |
| displaced | boolean | Whether physics and queries use the surface as the shader's `displacement` moves it (§2.1.6.5) |

##### 2.1.6.4 - Limits

A shader changes how a thing looks and never what it is: it shall not change positions that the
document's physics or queries use, and a host does not read anything back from one. A shader that
means to move a surface for them too says how, in a form the host can run itself (§2.1.6.5).

A shader runs on the hardware of whoever plays, and one that takes too long may stop a frame. A host
that finds that one does (a compile that does not end, a frame that does not) shall give it up for
the next choice and say so in `error`.

A manifest that is wrong in any way (not JSON, a variant that names
no files) is passed over and is an `error` of the component that needed it, never a failure of the
document.

##### 2.1.6.5 - Displacement That Physics Sees

A shader that moves vertices (a wave, a flag, a tree in the wind) is drawn moved, and by §2.1.6.4
nothing else sees it moved: a collider and a query meet the surface where the mesh put it. A shader
opts in to being seen by giving `displacement` in its manifest: `{ "language": "js", "file":
"wave.displace.js" }`, the file a location relative to the manifest. The language is one the host
runs as it runs a script (§2.1.4), and a host that cannot run it does not use the shader at all but
takes the choice of §2.1.6.3 without it, so that a document runs the same whichever host plays it.

The file is the body of a function of three parameters: `position`, a vec3 of a point of the surface
in the mesh's own space, before it is moved; `uniforms`, the object that the component draws with
(its `uniforms`, §2.1.6.2); and `time`, the time of the game in seconds (the `elapsed` of the `time`
component, §2.2.21). It returns the vec3 that the point is moved to. It is pure: it reads nothing
else, in particular nothing of the document, and gives the same answer for the same three values.

The function is authoritative. The shader's implementations draw what it says, and where one draws
something else the game is still played by the function. Where a collider takes its shape from the
sibling mesh geometry (§2.2.6), and where a `query` meets that mesh (§2.2.16), the geometry is the
surface as the function moves it, the whole surface made again as often as the function's answer
changes, which a host may do no oftener than each fixed step. `state.shader.displaced` (§2.1.6.3)
says whether the host did so.

#### 2.1.7 - Dependent and Independent Hosts

On an *independent* host the game has control of everything in it: what is in the scene is what the
document put there. A *dependent* host is a platform that puts things of its own into the game: the
avatar that stands for each player, other players, an interface of the platform's. These are not of
the document's writing, and a document may need to know of them, do without them, or carry parts
meant for one kind of host only. `launch.dependent` (§2.1.3) says which kind the host is.

##### 2.1.7.1 - Tags

An entity, a package or a utility (for the first two, in the tags of its `meta`) may carry one of
these, in any place of its tags after the primary tag (§2.1.1):

| Tag | Meaning |
|---|---|
| dependent | Acknowledged only on a dependent host |
| independent | Acknowledged only on an independent host |
| external | Added to the document by the host, not written in it (§2.1.7.2) |

A thing that is not acknowledged is treated as a utility without the tag `telos-ace` (§2.1.1.1): it
takes no part in the scene, and stays in the document, where scripts can read it. On an entity or a
package, a tag holds for everything beneath it. A thing tagged both `dependent` and `independent` is
acknowledged nowhere; a thing with neither is acknowledged everywhere.

##### 2.1.7.2 - External Content

What a host adds to the document, it adds as entities tagged `external`, each named by the host,
beneath a package aliased `external` in the root package. The runtime creates and maintains that
package as it does `engine` (§2.1.3): documents do not define it, and any authored content at that
path is discarded on load. An external entity carries the components that describe it as the host
knows it (its transform, its mesh, its body), and is part of the scene like any other: queries meet
it, bodies strike it, and a script can read it.

A host adds, changes and removes only what is tagged `external`, and never changes what the document
wrote. A script's writes to an external entity take effect as far as the host lets a game do what
they say (a game may move a player's character, not change who the player is), and what the host
refuses is discarded. A script cannot remove one: the host does, when what it stands for is gone.
Nor can a script add the tag `external` to a thing or take it from one: the tag is the host's alone,
and a write that does either is discarded.

What is external is not trusted. On an external entity, a `script` (§2.2.18) and every component of
§2.3 (those that reach beyond the scene: the network, the machine's store, its voice and devices)
are not acknowledged, and stay in the document as data (§2.1.1.1), unless `launch.trustExternal`
(§2.1.3) is true.

##### 2.1.7.3 - Locking

A `world` with `locked: true` (§2.2.22) asks the host to put nothing of its own into the game. A
host that can do so does, and nothing in the document is tagged `external`. A host that cannot (a
platform that gives every player an avatar whatever the game says) goes on as before, and the
document can tell by what is tagged `external` in it.

##### 2.1.7.4 - Fragments

A document that has a `world` component, where §2.2.22 puts it, is a game. One that has none is a
*fragment*: an entity, or a set of them, written to be given to another game or to a platform, not
to be run by itself. A fragment is a document like any other, with the same components and scripts.
Whether a host accepts one, where it puts it, and what it takes as its origin are for the host to
decide; what a host puts into a game it puts as external content (§2.1.7.2). A fragment meant for
hosts of both kinds can carry a part for each, by the tags of §2.1.7.1.

### 2.2 - Core Components

The components that a game is made of: the world and what looks at it, what is drawn and how (meshes
and the instances scattered of them, materials, textures, text, particles, the finish put on the
picture), what moves and what stops it, how it is asked about and made to do something, and the
engine's own components of time, display and input.

#### 2.2.1 - animation

Playback of named clips supplied by a mesh in the same entity, or by `source`.

**data**

| Field | Type | Default | Meaning |
|---|---|---|---|
| clip | string | — | Clip name; see the sibling mesh's `state.clips`. Changing it stops the clip it replaces (immediately when `blend` is 0), since two clips playing at once blend into nothing |
| speed | number | 1 | |
| loop | boolean | true | |
| autoplay | boolean | false | Play the selected clip whenever it is selected or changed |
| blend | number | 0 | Seconds over which a change of `clip` is mixed rather than switched; see below |
| weight | number | 1 | Blend weight when several animation components are active |
| range | number | 600 | Metres. The clip is paused while the entity is switched off, behind the viewer or farther than this from it, and goes on from where it was when it is seen again |
| look | object | — | `{ bone, neck, range, yaw, pitch, speed, clips }`. After the clip has set the frame's pose, the figure's head follows the camera. `bone` and `neck` are the ends of the names of the head and neck joints (`"head"`, `"neck"`). The way the figure faces is taken from its hips (across from joint `l thigh` to `r thigh`, turned a quarter, the sign chosen once from where the toes `l toe0` and `r toe0` lie from the feet `l foot` and `r foot`; a figure without thighs is read from its feet alone). Joints are brought up to date as the clip left them before they are read, and the turn is added to the clip's pose, so nothing builds up from frame to frame. The head is made to point at the viewer, not moved by an amount from the clip's pose (two clips hold the head differently, so a gaze that only added to the pose would jump when the clip changed): the direction is limited to `yaw` (sideways from the way the figure faces, radians, 1) and `pitch` (up or down, 0.5), eased at `speed` (4) per second, and 85% of the turn is made (the neck 40% of it, the head 60%), the share eased in and out as the viewer comes and goes. The axis of the head that points the way it faces is found once. A viewer farther than `range` metres (18), or nearly behind the figure, is not looked at, and the head returns to the clip's; with `clips` (a list of words), the figure looks only while the playing clip has one of them in its name (`["Idle"]`: a person who walks looks where they go) |
| segment | vec2 | — | The part of the clip that plays, `[from, to]` in seconds |
| play | boolean | — | *Consumable.* |
| stop | boolean | — | *Consumable.* |
| seek | number | — | *Consumable.* |

**state**

| Field | Type | Meaning |
|---|---|---|
| playing | boolean | |
| time | number | |
| duration | number | |
| finished | boolean | True for one frame when a non-looping clip completes |

When `blend` is above 0 and `clip` is changed, the clip being left goes on playing while the new one
is mixed in over it, and is stopped when the mix is whole, so a figure does not jump between poses.
A change made during a mix completes that one first.

Clips are looked up among those of the entity's own mesh first, since every copy of a model brings
clips with the same names. A model may start a clip of its own when it arrives; which clip plays is
the document's decision, so whatever arrived running is stopped.

#### 2.2.2 - audio

Sound, from `source` or `content`.

**data**

| Field | Type | Default | Meaning |
|---|---|---|---|
| spatial | boolean | false | Position from the containing entity |
| volume | number | 1 | |
| rate | number | 1 | Playback rate |
| loop | boolean | false | |
| autoplay | boolean | false | Play once loaded, once the player has acted (see `display.state.gesture`) |
| distance | vec2 | [1,100] | Reference and maximum distance for spatial falloff |
| cone | vec3 | — | `[inner, outer, gain]` for directional sources: the angles (degrees) of the cone in which the sound is heard whole and beyond which it is heard at `gain`, along the entity's forward direction |
| play | boolean \| number | — | *Consumable.* Begin playback, optionally at the given offset |
| stop | boolean | — | *Consumable.* |
| seek | number | — | *Consumable.* |

**state**

| Field | Type | Meaning |
|---|---|---|
| loaded | boolean | |
| playing | boolean | |
| time | number | Current playback position |
| duration | number | |
| blocked | boolean | Playback is waiting for the player to act first, or sound is unavailable |
| source | string | Which candidate location was actually loaded |
| error | string | Why nothing is playing, when nothing is playing |

#### 2.2.3 - body

Rigid-body dynamics for the containing entity. Requires the "physics" capability. An entity with a
body but no collider is simulated as a point mass.

**data**

| Field | Type | Default | Meaning |
|---|---|---|---|
| mode | string | "dynamic" | "dynamic", "kinematic", "static" |
| mass | number | 1 | Ignored for static and kinematic |
| velocity | vec3 | — | Linear velocity. A component given as null is left to the simulation |
| angular | vec3 | — | Angular velocity, on the same terms |
| damping | number | 0 | |
| angularDamping | number | 0 | |
| gravity | number | 1 | Per-body gravity scale |
| freeze | object | — | `{ position: [bool,bool,bool], rotation: [bool,bool,bool] }`. Anything standing taller than it is wide topples on the first edge it meets without this |
| sleep | boolean | true | Whether the body may be deactivated when at rest |
| impulse | vec3 | — | *Consumable.* Instantaneous impulse at the center of mass |
| torque | vec3 | — | *Consumable.* Instantaneous angular impulse |
| teleport | object | — | *Consumable.* `{ position, rotation }`, clears velocity |

Velocity is a standing instruction rather than a one-off: it is applied on every frame it is
present, since a value set once is taken back by friction and by every contact, and a document
driving a body under its own power would come to a halt. It is applied *after* the state below is
read, so a script is handed what the simulation produced and not its own request back.

A document should not take back an axis it does not mean to control. Reading the vertical out and
handing it in again puts a value that is always a frame old into the value it came from, and the two
settle into an oscillation rather than a fall. Null is how an axis is left alone.

**state**

| Field | Type | Meaning |
|---|---|---|
| velocity | vec3 | Simulated linear velocity |
| angular | vec3 | Simulated angular velocity |
| sleeping | boolean | |
| grounded | boolean | A contact exists with a surface whose normal is within 45° of up |

#### 2.2.4 - camera

Pose comes from the containing entity. A document with no enabled camera shows nothing.

**data**

| Field | Type | Default | Meaning |
|---|---|---|---|
| projection | string | "perspective" | "perspective" or "orthographic" |
| fov | number | 1.05 | Vertical field of view in radians, perspective only |
| size | number | 10 | Vertical extent in meters, orthographic only |
| near | number | 0.1 | |
| far | number | 1000 | |
| target | vec3 \| reference | — | World-space look-at point or entity. Overrides entity rotation while present |
| control | string | "none" | "none", "orbit", "fly", "first-person" — built-in navigation |
| speed | number | 1 | Movement rate for built-in navigation, m/s |
| viewport | vec4 | [0,0,1,1] | Normalized region of the display to draw into |
| order | number | 0 | Order for multi-camera setups; highest is drawn last, on top |
| clear | boolean | true | Whether to clear before drawing |
| xr | object | — | `{ mode, features, space, teleport, scale, near, far }` — see below |

`xr.mode` is "vr" or "ar". `xr.features` is a list of optional session features, e.g.
"hit-test", "anchors", "planes", "hands", "light-estimation". `xr.space` is the reference space,
default "local-floor". `xr.teleport`, absent by default, asks for the platform's own teleportation
locomotion; a document that moves its own subject leaves it absent, or the two contend for the same
thumbstick. `xr.scale` is the fraction of the device's own resolution to draw at (1 is the
device's choice). `xr.near` and `xr.far` replace the camera's `near` and `far` while presenting.
While presenting, `world.post.finish` is not applied.

Presence of `xr` is a request to present this camera in an immersive session; absence requests none.
Sessions are never started on their own: whatever entry and exit control the platform provides is
left in place. Where a session cannot be offered the request is not taken up, so the same document
runs unchanged on a device with no headset.

While presenting, the headset's pose is reported relative to the document: `pose` in world space and
`offset` relative to the camera's entity, so a document turning about the head has a value whose
frame it can rely on. The document's transform of the camera's entity is where the viewer is, and
locomotion is expressed as without a session. In a floor-relative space the headset measures eye
height itself, so a document that raises its camera for a flat view must lower it again while
presenting.

A viewer's reference space carries a position and a heading, and nothing else usefully. A document
wanting its subject to look or travel up and down should move the subject rather than tilt the
viewer's space, which also spares the horizon from tilting.

**state**

| Field | Type | Meaning |
|---|---|---|
| supported | string[] | XR modes available |
| presenting | boolean | An immersive session is active for this camera |
| pose | object | `{ position, rotation }` — head pose in world space, XR only |
| offset | vec3 | Head position relative to this camera's entity, XR only |
| views | object[] | Per-eye `{ position, rotation, fov }`, XR only |

#### 2.2.5 - character

A body that is moved by asking for a velocity, and that nothing solid lets through. It is a
capsule: it stops at, and slides along, whatever is in its way, however fast it is asked to go and
however long the frame was. Needs `world.physics`.

**data**

| Field | Type | Default | Meaning |
|---|---|---|---|
| radius | number | 0.55 | Of the capsule |
| height | number | 1.8 | Of the capsule, standing on the entity's origin (the origin is the feet) |
| slope | number | 0.2 | The cosine of the steepest slope that counts as ground; steeper is slid down |
| velocity | vec3 | [0,0,0] | The velocity asked for, in metres per second. It stays asked for until it changes |

**state**

| Field | Type | Meaning |
|---|---|---|
| available | boolean | Collision support is there. False: the document should move itself, as it would without it |
| position | vec3 | Where the body is (the feet), after this frame's movement |
| velocity | vec3 | What the movement came to, which is not what was asked where something was in the way |
| grounded | boolean | Standing on ground, as of the last movement |
| support | string | "supported", "sliding" or "unsupported" |
| normal | vec3 | Of what it is standing on |
| settled | boolean | After a teleport: the world round the body is solid and it is free to move |
| pending | integer | Pieces of the world within reach that are not yet solid |

The entity's own position is how a document *teleports* the body: put it somewhere other than where
the state says it is, and the body is taken there and held (`settled` false) until the world round
it is solid, then released. A document that writes the position every frame writes what the state
said. The body moves after the frame's scripts and before probes are answered (§2.1.2.6), so a probe
sees where the body now is.

**What is solid to it** is what the document already says is solid, near the body and only there:

- ground made of a height grid, while its entity is switched on, as the surface its heights
  describe;
- any mesh whose entity is tagged `solid` or `ground`, as its triangles in the world; one whose
  entity is also tagged `moving` is carried: its shape is made as it is before the mesh's own turn
  and place, and the body is put where the mesh is, every frame, as an `obstacle` is (so a rock that
  drifts and turns is as solid where it goes as it was where it began);
- any mesh whose entity has a `collider` (§2.2.6) that is not a trigger, as its triangles where it
  now is: a body that has been pushed is as solid where it went as it was where it began;
- a person (a mesh with a skeleton) as a capsule round their bounds, standing where they stand;
- the trunks and crowns of a scatter that has `collide`, for the instances nearest;
- anything that has an `obstacle` (§2.2.13), where it is now.

Nothing about this is authored, and an entity that is switched off is not there. After a teleport
it is all solid before the body is released; in flight it is made ahead of the body, nearest
first.

#### 2.2.6 - collider

Collision geometry. An entity may contain several colliders, forming a compound shape. A collider
without a body in the same entity is static.

**data**

| Field | Type | Default | Meaning |
|---|---|---|---|
| shape | string | "auto" | "auto", "box", "sphere", "capsule", "cylinder", "plane", "convex", "mesh", "heightmap" |
| size | vec3 \| number | — | Required unless "auto"; "auto" derives from the sibling mesh's bounds |
| offset | vec3 | [0,0,0] | Local offset from the entity origin |
| rotation | vec3 \| vec4 | [0,0,0] | Local rotation |
| trigger | boolean | false | Generates contacts but no collision response |
| layer | string | "default" | The layer this collider occupies |
| mask | string[] | — | Layers this collider interacts with; omit for all |
| friction | number | 0.5 | |
| restitution | number | 0 | |

"convex", "mesh" and "heightmap" take their shape from the sibling mesh geometry. "mesh" and
"heightmap" are valid only on static bodies. A sibling mesh with `shape: "heightmap"` makes "auto"
mean "heightmap".

**state**

| Field | Type | Meaning |
|---|---|---|
| contacts | object[] | `{ target, phase, point, normal, impulse }` |

`target` is the element path of the other entity. `phase` is "begin", "stay", or "end". The contacts
list is rewritten each simulation step; a "begin" is visible to scripts for exactly one frame, and
an "end" likewise.

#### 2.2.7 - controller

Created by the runtime, one per connected input device, when the device connects and removed when it
disconnects. Every input device — keyboard, pointer, touch point, gamepad, XR controller, XR hand —
is a controller, and is read identically.

**data**

| Field | Type | Meaning |
|---|---|---|
| haptic | object | *Consumable.* `{ intensity, duration }` |
| deadzone | number | Analog magnitude below which values are reported as zero; default 0.1 |

**state**

| Field | Type | Meaning |
|---|---|---|
| device | string | "keyboard", "pointer", "touch", "gamepad", "xr-controller", "xr-hand" |
| index | integer | Distinguishes multiple devices of the same kind |
| handedness | string | "left", "right", or "none" |
| digital | string[] | Every input currently on |
| pressed | string[] | Inputs that turned on this frame. Valid for one tick only: a script that runs less often than the game ticks may miss an edge, and should derive edges from `digital` against what it saw last time |
| released | string[] | Inputs that turned off this frame |
| analog | object | Input identifier to number |
| pose | object | `{ position, rotation, linear, angular }` for tracked devices, in world space |
| ray | object | `{ origin, direction }` — the device's pointing ray in world space, tracked devices only |
| local | object | `{ origin, direction }` — the same ray in the frame of the camera's entity, which is the frame a camera-space interface is laid out in; XR controllers only, while presenting |
| joints | object[] | `{ name, position, rotation, radius }`, XR hands only |

**Digital identifiers.**

- keyboard: the key's code, e.g. "KeyW", "Space", "ArrowLeft", "ShiftLeft".
- pointer: "button0" through "button4".
- touch: "contact".
- gamepad: "a", "b", "x", "y", "left-bumper", "right-bumper", "left-stick", "right-stick",
  "start", "select", "up", "down", "left", "right", "home".
- xr-controller: "trigger", "squeeze", "touchpad", "thumbstick", "a", "b", in that button order,
  and "select".
- xr-hand: "pinch", "grip".

**Analog identifiers.**

- pointer and touch: "x", "y" (normalized viewport position), "dx", "dy" (delta this frame),
  "wheel", "pressure".
- gamepad: "left-x", "left-y", "right-x", "right-y", "left-trigger", "right-trigger".
- xr-controller: "thumbstick-x", "thumbstick-y", "touchpad-x", "touchpad-y", "trigger", "squeeze".
- xr-hand: "pinch".

Tracked controllers are addressed by handedness rather than by index, since that is how a document
refers to them: `engine.controllers.xr-controller-left`. A device that reports no handedness is
addressed as `none`.

**select** is the one action every kind of immersive input can make: a trigger pulled on a
controller, a pinch of a tracked hand, a tap on a phone's screen. A controller reports it alongside
`trigger`, so a document binding to `select` needs no second binding for any of the three. A
controller is present whether or not a gamepad is behind it: a phone in a session has a ray and a
select and nothing else.

Analog values are in [-1,1] for axes and [0,1] for triggers and pressure. A stick pushed away from
the person reads positive on every device. Inputs the list above does not name are reported under
the device's own identifier rather than left out.

#### 2.2.8 - display

Created by the runtime. One per document.

**data**

| Field | Type | Default | Meaning |
|---|---|---|---|
| resolution | number | 1 | Render scale relative to native |
| cursor | string | "default" | "default", "hidden", "locked" |
| fullscreen | boolean | — | *Consumable.* Request or exit fullscreen |
| capture | boolean | — | *Consumable.* Request a frame capture, delivered to state.capture |

**state**

| Field | Type | Meaning |
|---|---|---|
| size | vec2 | Drawing area in pixels |
| ratio | number | Device pixel ratio |
| aspect | number | |
| focused | boolean | |
| fullscreen | boolean | |
| gesture | boolean | The player has acted (a key, a click, a tap), which allows sound and XR to begin |
| locked | boolean | The pointer is captured |
| xr | object | `{ presenting, mode, features, space }` |
| fps | number | Frames per second, averaged over the last second |
| capture | string | Data URL of the most recent requested capture |

#### 2.2.9 - joint

A constraint between the containing entity's body and another. Requires "physics".

**data**

| Field | Type | Default | Meaning |
|---|---|---|---|
| type | string | "fixed" | "fixed", "hinge", "slider", "ball", "distance", "spring" |
| target | reference | — | The other entity; omit to constrain to the world |
| anchor | vec3 | [0,0,0] | Attachment point, local to this entity |
| targetAnchor | vec3 | [0,0,0] | Attachment point, local to the target |
| axis | vec3 | [0,1,0] | Hinge or slider axis |
| limits | vec2 | — | Min and max, in radians or meters per type |
| motor | object | — | `{ target, force }` — target velocity or position and maximum force |
| stiffness | number | — | Spring only |
| damping | number | — | Spring only |
| break | number | — | Force at which the joint destroys itself |

**state**

| Field | Type | Meaning |
|---|---|---|
| force | number | Current constraint force magnitude |
| broken | boolean | |

#### 2.2.10 - light

Direction is taken from the containing entity's forward axis (-Z). Position likewise.

**data**

| Field | Type | Default | Meaning |
|---|---|---|---|
| type | string | "directional" | "directional", "point", "spot", "ambient" |
| color | color | [1,1,1] | |
| intensity | number | 1 | |
| range | number | — | Falloff distance for point and spot |
| angle | number | 0.7 | Cone half-angle in radians, spot only |
| shadow | boolean \| object | false | `{ resolution, bias, near, far }`. Every mesh whose `shadow.cast` is not false casts a shadow from this light, whichever of the two was made first |
| ground | color | — | Ambient only: the colour given to surfaces facing down |
| on | boolean | true | Switches the light itself on or off. Switching off an entity that holds a light does not do this; a room's lamps are switched with `on` |

**state**

| Field | Type | Meaning |
|---|---|---|
| estimated | object | XR light estimation, when the "light-estimation" feature is active |

#### 2.2.11 - material

Applies to the mesh component in the same entity. If an entity contains no material, a default
opaque white material is used. Materials are shared across entities by reference from
`data.maps` or by the links protocol (APInt §2.2.2).

**data**

| Field | Type | Default | Meaning |
|---|---|---|---|
| color | color | [1,1,1,1] | Base color factor |
| metallic | number | 0 | |
| roughness | number | 1 | |
| emissive | color | [0,0,0] | |
| unlit | boolean | false | Ignore lighting entirely — the common case for 2D |
| blend | string | "opaque" | "opaque", "blend", "mask" |
| alpha | string | — | `"texture"`: the transparency is the base map's own (a picture with a cut-out or a soft edge), rather than a flat colour with an alpha. Used with `blend: "blend"` |
| cutoff | number | 0.5 | Alpha threshold, mask only |
| side | string | "front" | "front", "back", "double" |
| region | vec4 | [0,0,1,1] | `[u, v, width, height]`: the window of the picture that is shown, v measured from the bottom. Atlas and sprite-sheet addressing; changing it pans and zooms the picture |
| filter | string | "linear" | `"nearest"` shows each picture exactly as drawn: the nearest sample, never a blend of two, and no smaller copies of it; the picture is clamped at its edges rather than repeated. Pixel art. Applies to the pictures named by `maps` by location; a picture named by reference keeps the filter of its own texture (§2.2.20) |
| tiling | vec2 | [1,1] | |
| offset | vec2 | [0,0] | |
| maps | object | — | `{ base, normal, metallic, roughness, emissive, occlusion, mix }`. `mix` is a second picture (a location string only) that takes the place of `base` high on a mesh and passes into it lower down, by the height of each point in the world (§ below `mixRho`) |
| mixRho | number | 10 | With `maps.mix`: the mix picture is all there is down to a quarter of `mixRho` below the height of the mesh's own origin, and has passed into `base` altogether by one and seven tenths of it below that. For the grass on the top of a floating island and the rock under it, with no line between. The pictures are laid by where each point is (the mesh's own `uvs`), so they do not stretch with the shape; the height is read in the world, not from the vertices' colours (which a mesh with alpha would draw translucent) |
| bump | number | 1 | The strength of `maps.normal`: 1 is the picture as it is, less is flatter, more is steeper |
| target | string | — | Named material slot of a loaded model to override |
| shader | string | — | The name of a shader (§2.1.6) that draws the mesh in place of the host's own material. The shader is the game's own, with an implementation for each interface it is to run on |
| uniforms | object | — | Name to value: the values the shader reads, set by the name the shader's manifest gives them (`interface.uniforms`, §2.1.6.2). The pictures of `maps` are bound as the manifest's `samplers`, by their names in `maps` |

Each value of `maps` is either a literal location string or a texture reference of the form
`{ "texture": <element path> }`.

A literal location that names a video file (`.mp4`, `.webm`, `.ogv` or `.m4v`) is a moving picture,
played without sound from the start and again whenever it ends. It is a map like any other, so a
plane with an unlit material whose base map is a video is a screen. Until the video has a picture
the surface is not shown at all (what is behind it is) and `loaded` is false; if the video cannot be
played the surface stays unshown and `loaded` becomes true, so a still picture placed behind it is
what is seen.

**state**

| Field | Type | Meaning |
|---|---|---|
| loaded | boolean | All referenced maps have resolved; a video has a picture to show, or cannot be played |

#### 2.2.12 - mesh

Geometry, from one of three sources, in precedence order: `source` (a loaded model file),
`content` (manually specified geometry), or `data.shape` (a parametric primitive).

**Manual geometry** is supplied in the utility's `content` field. As a string, it is JSON of the
form `{ positions, normals, uvs, indices, colors }`, each a flat number array. As a number array,
it is a binary buffer whose layout is declared by `data.layout`.

**Heightmap ground** is `shape: "heightmap"`, where `size` gives the horizontal extent, `elevation`
the vertical range, and `segments` the tessellation. The heights come from a greyscale image at
`source`, or from `content`: as a string, JSON of the form `{ heights, resolution }` where each
height is a number in [0,1]; as a number array, raw RGBA samples whose grid is declared by
`data.resolution`. Columns run along +X and rows along -Z in every form, so the same ground is
described whichever is used, and a document authored against a remote image can be tested against
generated heights.

Numeric heights are used at the precision given. An eight-bit image has only 256 levels, which on a
gentle grade is coarse enough to change the slope the surface reports and anything derived from it.

**data**

| Field | Type | Default | Meaning |
|---|---|---|---|
| shape | string | — | "box", "sphere", "plane", "cylinder", "capsule", "torus", "ground", "heightmap", "lathe" |
| profile | [number, number][] | — | For `"lathe"`: a line of `[radius, height]` points that begins on the axis, goes outward and down, and ends on the axis, and is turned round the vertical axis. A floating island is some twenty points; its vertices are made when it is |
| segments | integer | 16 | (as above, for `"lathe"`: the steps round the axis, 32 if not given) |
| rim | object | — | For `"lathe"`: `{ seed, amount }`. The radius at each angle is multiplied by `1 + amount × w`, w a smooth closed wobble (between -1 and 1) that comes from the seed, so that two things made from one profile do not have one edge |
| tile, drop | number | 16, 13 | For `"lathe"`: the pictures are laid by where a point is, `tile` metres to a repeat across, drawn out along the slant by `drop` metres of height to a repeat, so that they do not stretch with the shape |
| elevation | vec2 | [0, size.y] | Minimum and maximum height, heightmap only |
| resolution | vec2 | — | Sample grid dimensions when heights arrive as raw content |
| size | vec3 \| number | [1,1,1] | Dimensions, by shape. box: `[width, height, depth]` along X, Y, Z. sphere: diameters along X, Y, Z. plane: `[width, height]`, a vertical sheet in the XY plane facing +Z, visible from both sides. ground: `[width, depth]` along X and Z, a flat sheet lying face up. cylinder: `[diameter, height]`. capsule: `[diameter, height]`. torus: `[diameter, thickness]`. A single number is used for every dimension |
| segments | integer \| vec2 | 16 | Tessellation: the number of divisions round a curved shape, and along each side of a ground |
| layout | object | — | Binary content layout: `{ stride, attributes: { position: {offset, type, count}, ... } }` |
| billboard | string | "none" | "none", "y", "full" — turns toward the active camera |
| shadow | object | — | `{ cast, receive }`, both boolean, both default true |
| instances | object[] | — | Per-instance `{ position, rotation, scale }`, drawing the same mesh once for each. A tiled scene is thousands of copies of a handful of shapes, and a component apiece would be thousands of components to say the same thing |
| node | string | — | For loaded models, show only the named sub-node |
| opacity | number | 1 | How much of it can be seen; below 1 it is translucent. Changing only the opacity is cheap enough to do every frame |
| dither | boolean | false | Fade by discarding pixels instead of blending. A mesh with `dither: true` stays opaque (drawn with the opaque things, writing depth, hidden and shown by the depth test as any solid is), and `opacity` is the share of its pixels kept, in a fixed noise pattern. It needs no sorting against translucent things, so something fading in front of another translucent surface or its own far side is right from every side. Prefer it for anything that fades out (a place that is going, a body that is falling). Blending remains right for glass, haze and soft particles that are meant to be seen through, and is ordered by `order` (below) and by distance within an order |
| order | integer | 0 | Draw layer; see below |

2D sprites are expressed as `shape: "plane"` with a material carrying a `region`. Sprite sheets
animate by patching that region.

**Draw layers.** `order` is the layer of a translucent mesh or text. Within a layer, translucent
surfaces are drawn far to near, measured to the middle of each (which puts a wide panel in front of
text lying across its corner); a higher layer is drawn later, over every lower one, and only
surfaces of one layer are sorted against each other. Everything translucent in a world (by default
at 5 to 8) sits below menus (10 to 20) and the heads-up display (30 to 32). An `order` of 10 or more
makes the surface an *overlay*: drawn after everything else with its own depth, so a wall between it
and the viewer does not hide it. A heads-up display or menu is an overlay, and may be placed far
from the camera and scaled up, so small position errors far from the world's origin do not show as
shaking. The flat pieces of an overlay (planes, text) are painted in `order` and, within one order,
far to near, and are not depth-tested against one another, so pieces millimetres apart in a world
whose numbers are not that exact (a menu a long way from the middle of a large world) cannot tilt
into one another and cut across. Loaded models in an overlay keep their own depth, and are drawn
with the blended things, their depth laid down first, for the same reason; the flat pieces are drawn
with the blended things whatever their material, since a group draws everything opaque before
anything blended and would otherwise put an opaque picture under a dimming layer of a lower order.

**state**

| Field | Type | Meaning |
|---|---|---|
| loaded | boolean | |
| error | string | Present only on failure |
| bounds | object | `{ min, max }` in local space |
| nodes | string[] | Named sub-nodes of a loaded model |
| clips | string[] | Named animation clips available from a loaded model |
| materials | string[] | Named materials defined by a loaded model |

#### 2.2.13 - obstacle

A body for something that moves: a person, a fish, a monster. Meshes and ground are made solid once,
where they are; a creature is not where it was a moment ago, and an obstacle goes where its entity
goes, every frame, so that a `character` (§2.2.5) is stopped by it as by a wall and slides along it.
It is carried and not pushed: nothing the character does moves it.

It is there only while its entity is switched on and within reach of the character, and it costs
nothing otherwise. It takes the entity's rotation, but not its scale: `radius`, `height` and
`offset` are in metres.

**data**

| Field | Type | Default | Meaning |
|---|---|---|---|
| shape | string | "sphere" | `"sphere"` or `"capsule"` |
| radius | number | 0.5 | Of the sphere, or of the capsule's round ends and its length |
| height | number | 4 × radius | End to end, of a capsule |
| axis | string | "y" | The way a capsule lies, in the entity's own frame: `"x"`, `"y"` or `"z"` |
| offset | vec3 | [0,0,0] | Where the middle of it is, in the entity's own frame |
| enabled | boolean | true | False takes it away without taking the component away |

An obstacle is not a `collider` (§2.2.6): it is not part of a rigid body's physics, makes no
contacts and answers to nothing but a `character`.

#### 2.2.14 - particles

An emitter at its entity. Emission is a standing state rather than a command, so a burst is made by
raising `emitting` for a moment, and the component keeps to the data and state split.

`source` is the sprite, a list of locations.

Particles are drawn after everything of the world, translucent surfaces included (a translucent
mesh, ground fading with distance, a body fading out), and before any overlay (§2.2.12), with the
world's depth: they are hidden by what is nearer than them and by nothing that is farther.

**data**

| Field | Type | Default | Meaning |
|---|---|---|---|
| capacity | integer | 300 | Particles alive at once |
| emitting | boolean | true | Whether particles are being made |
| rate | number | 60 | Particles per second while emitting |
| size | vec2 | [0.5,1.5] | Minimum and maximum size in metres |
| life | vec2 | [0.5,1.2] | Minimum and maximum life in seconds |
| speed | vec2 | [1,3] | Minimum and maximum launch speed |
| radius | number | 0.2 | Half the side of the box particles are born in |
| spread | number | 1 | Spread of launch directions |
| direction | vec3 | — | Added to the launch directions |
| gravity | vec3 | [0,0,0] | |
| color, color2 | color | | Colour at birth, chosen between the two |
| fade | color | | Colour at death |
| blend | string | "add" | "add" or "standard" |
| timeScale | number | 0.016 | Simulation seconds per frame |
| local | boolean | false | Particles move with the entity |
| shader | string | — | The name of a shader (§2.1.6) that draws it in place of the host's own |
| uniforms | object | — | Name to value: the values the shader reads, by the names its manifest gives them (§2.1.6.2) |

**state**

| Field | Type | Meaning |
|---|---|---|
| alive | integer | Particles currently alive |

#### 2.2.15 - Post-processing

`world.post.finish` is `{ bloom: { threshold, weight, kernel, scale }, fxaa, msaa, grade: {
exposure, saturation, contrast, shadows, highlights, vignette, sharpen } }`: a glow round anything
much brighter than its surroundings and smoothed edges (`fxaa` is a filter over the finished
picture; `msaa`, samples a pixel or `true` for 4, smooths the edges of everything as it is drawn,
and is not taken on a screen of 1.5 or more pixels to a CSS pixel, where edges are fine enough
already), then one grading pass (a filmic tone curve in linear light, cool shadows and warm
highlights as RGB multipliers, a vignette, a sharpen, and a little grain). It applies to the active
camera, and not while a camera is presenting in an immersive session. `fog`, `post`, `finish` and
`sky` take effect in place when they alone change, so a document may change them every frame.

`world.post.finish.shaders` is a list of `{ shader, uniforms }`: each a post shader (§2.1.6), the
game's own, run over the finished picture in order after the grading pass. The picture drawn so far
is the sampler `scene` of its manifest (§2.1.6.2), and `uniforms` are the values it reads.

#### 2.2.16 - query

A question the document asks of the world. Scripts create or patch the data; the answer is written
to state on the same frame. If `continuous` is absent or false, the component is deleted after the
result is written.

**data**

| Field | Type | Default | Meaning |
|---|---|---|---|
| type | string | "ray" | "ray", "shape", "overlap", "pick", "hit-test" |
| origin | vec3 | — | World-space origin; defaults to the containing entity's position |
| offset | vec3 | [0,0,0] | Added to the origin, so a probe can track its entity without the document rewriting the origin each frame |
| direction | vec3 | [0,0,-1] | |
| distance | number | 1000 | |
| screen | vec2 | — | For "pick", normalized viewport coordinates instead of origin/direction |
| shape | object | — | For "shape" and "overlap": `{ shape, size }` as per collider. For an overlap sphere, `size` is the radius |
| tags | string[] | — | Restrict the answer to entities carrying any of these tags (§2.1.2.1); omit to accept anything |
| limit | integer | 1 | Maximum hits to return; 0 for unlimited |
| self | boolean | false | For `"overlap"`: also answer the entity that asks, and its descendants |
| continuous | boolean | false | Answer every frame rather than once |
| every | integer | 1 | With `continuous`: answer only every this many frames, each query on a frame of its own, and not at once when its aim is changed. For probes that need not be as fresh as the frame |
| surfaces | string | — | `"all"`: a ray aimed straight down at ground that has a height grid (a landscape drawn from heights) also tests the other ground meshes (a roof, a floor, a bridge), and the higher surface nearer the ray's start wins. Without it such a ray is answered from that ground alone, which is much cheaper. A ray started just above a head, with `"all"`, finds the floor under a roof and not the roof |
| under | boolean | false | A ray aimed straight down at ground that has a height grid, and that starts *below* the ground normally finds nothing, since the ground is behind it. With `under` it answers with the ground above it, at a negative `distance`, so a body that has ended up inside a slope can still be told where the surface is |
| (height-grid rays) | | | A single-hit ray that is not straight down, at ground that has a height grid, is answered by walking the ray along the grid (steps of about a metre, at most 256, the crossing of the ground in either direction narrowed by halving), not by the triangles of its chunks; the other meshes it may hit are tested as usual, and the nearer answers. The result has the same form (`target`, `point`, `normal`, `distance`) |

**state**

| Field | Type | Meaning |
|---|---|---|
| hits | object[] | `{ target, point, normal, distance }`, nearest first |

Only things that are drawn answer: an entity that is switched off (§2.1.2.2) answers nothing.

`normal` is the surface normal at the point struck, in world space. A document reads the gradient
along a horizontal heading **d** from it as `-(d.x * n.x + d.z * n.z) / n.y`, which is what makes a
surface-relative rate of travel expressible.

For `type: "overlap"`, every entity within the radius is answered rather than those along a line. An
overlap does not answer the entity that asks, nor any entity below it in the tree (a person tagged
`solid` would otherwise stand in themselves), unless `self` is true. `point` is the nearest point on
the other body, `distance` how far that lies from the query centre, and `normal` points from it back
toward the centre, so a document separates two bodies by moving along `normal` by
`radius - distance`. Where the centre lies inside the other body there is no surface direction to
report, so the normal points out through the nearest **side** face, with `distance` negative: how
far in the query has gone along that normal (answering zero would have a document separate by a
fixed amount however deep it was, and anything moving faster than that per frame would walk through
a step at a time).

An overlap against a mesh that does not move and is not a skinned or repeated model answers for its
triangles, so a building can be walked round, into and under; a skinned or repeated model answers
for its bounding box, which is generous for a long thin shape held at an angle. Scattered instances
answer overlaps only if they carry `collide` (§2.2.17), and answer no ray or pick.

An overlap is answered from the state of the previous frame, so a document must not move further in
one step than the body it is moving. Following the nearest face out of something thin can eject a
body through its far side; a document that knows which way it was travelling should retreat along
that. The floor of a volume a body stands inside is usually the nearest face of all, and answering
with it says the way out is downwards, which is no use to anything that walks: separating vertically
belongs to a downward probe, and an overlap answers laterally. A body that separates along the whole
normal rides up and over whatever it walks into; using only the horizontal part stops it instead,
which is usually wanted and is the document's decision.

An unrestricted query answers for the nearest surface of any kind, which is rarely what a probe
wants: a downward ground probe would report the underside of whatever the subject stands beneath.
Tagging the surfaces a probe should accept is how a document tells the ground from the things
resting on it.

Tags cannot separate a floor from a roof, because a platform is both: something to stand on from
above and to walk beneath from below. A probe cast from overhead should therefore ask for every
surface it passes, by setting `limit` to zero, and choose among the answers: the highest that is not
further above the subject than it could climb. Nothing overhead should count while the subject is
off the ground, or it is caught on a roof at the top of a jump. How far above counts as climbable is
the same decision as how far up a body's own volume begins: a body stopped by anything its shape
touches cannot rise onto a step its shape already rests against, so step height and clearance
beneath the body are set against one another or neither works.

`type: "hit-test"` requires an XR session with the "hit-test" feature and ignores origin and
direction, using the session's tracked input ray or viewer pose.

#### 2.2.17 - scatter

Many copies of a few models, read from a table.

`data.table` is a list of locations of a binary file of little-endian 32-bit floats, five to a
record: x, y, z, yaw about +Y and uniform scale, relative to the entity. The table is divided into
square chunks of `data.chunk` metres (default 256). While the viewer is within `range` of a chunk it
is drawn, and `lods` names the model for each distance band, nearest first, so a distant tree in a
forest is a few hundred triangles. A chunk beyond the last range is not drawn.

**data**

| Field | Type | Default | Meaning |
|---|---|---|---|
| table | string \| string[] | — | Locations of the instance table |
| sample | object | — | A table that is a rule, in place of `table`: `{ radius, spacing, seed, origin, inset, clear, scale }`. Over a disc of `radius` metres about `origin` ([x, y, z]), on a grid of `spacing` with each place moved by a random share of it, none within `inset` of the edge nor within `clear` (a half-width, a square hole in the middle), each turned at random and `scale[0]` plus up to `scale[1]` in size; the same every time, from `seed`. The grass of a floating island is a rule of this kind, not a file |
| chunk | number | 256 | Chunk size in metres |
| lods | object[] | — | `{ source, range, merge }` in increasing range; `source` is a list of locations as for a mesh. `merge` (a number above 1, optional): the chunks that want this level are drawn together, as one mesh for each block of `merge` x `merge` chunks, not a mesh to a chunk; for far levels, where a mesh to a chunk means more draw calls than the view needs. A block is made again when a chunk joins or leaves it |
| collide | object | — | Makes the instances solid (§2.2.16, §2.2.5). A trunk, `{ radius, height, base }`, as a cylinder in metres at unit scale about each instance's origin, and optionally a `crown`, `{ radius, base, height }`, above it. Scaled with the instance. The entity must carry a tag the query selects |
| align | number | 0 | 0 to 1: how far each instance leans from upright to the ground it stands on (1: its base lies along the slope; 0.5: half way), for things wide and flat at the foot (grass) that would otherwise pass through a slope. Needs ground that has a height grid under it (§2.2.16); where there is none an instance stands upright |
| sway | object | — | Wind. `{ amount, speed, scale }`: the tops of the instances are blown about by up to `amount` metres at `speed` radians a second, the swell varying over the ground at `scale` radians a metre. A vertex moves in proportion to the square of its height above its instance's origin (full at half a metre and over), so roots stay put. Done where vertices are placed, so it costs nothing per instance |
| skin | object | — | `{ base, tile, desaturate, shade, tint, soften, blend }`: the instances are painted, whatever their models carry, with the picture `base`, laid on in the world from three directions so that it runs on from one instance into the next and into the ground, `tile` metres to the repeat (default 8), drained of `desaturate` (0.4) of its colour and multiplied by `shade` (1) and by `tint` (a colour, white: to match what lights the ground). Their own relief and shine are dropped, and their normals are turned `soften` (0.35) of the way toward straight up, so they are lit as smoothly as the ground. As the ground's own rock does, they fade over `blend` metres (340) to the picture's average colour with distance, so rocks laid over a mountain belong to it |
| lit | string | — | `"up"`: the back of a surface is lit as its front is, as foliage that faces the sky whichever side is seen. Otherwise a surface seen from behind is lit as a back |
| shader | string | — | The name of a shader (§2.1.6) that draws it in place of the host's own |
| uniforms | object | — | Name to value: the values the shader reads, by the names its manifest gives them (§2.1.6.2) |

A chunk is built whole when the viewer comes within range of it, so a scatter of fine, dense detail
(grass) is cut into small chunks, and a scatter of large things into large ones.

Scattered instances do not answer ray or pick queries, and answer overlaps only if `collide` is
given.

**state**

| Field | Type | Meaning |
|---|---|---|
| loaded | boolean | Table and models have arrived |
| instances | integer | Records in the table |
| chunks | integer | Non-empty chunks |
| live | integer | Instances currently drawn |
| queued | integer | Chunks waiting to change model |

#### 2.2.18 - script

Code, from `content` or `source`, in the language that `language` names. The code is written as an
OQL agnostic script. See §2.1.4.

**data**

| Field | Type | Default | Meaning |
|---|---|---|---|
| language | string | "js" | The language of the code, as a string |
| mode | string | "blunt" | "blunt" or "agnostic" |
| output | string | "patch" | "patch" or "override" |
| input | string | "string" | "string" (the document as text: the form every language has) or "object" (§2.1.4.5, for the languages that can take one) |
| strict | boolean | false | With `input: "object"`: the script is held to not changing the document it is given (§2.1.4.5) |
| helper | boolean | false | A helper is not run: its code goes before that of every other script of its language (§2.1.4.6) |
| phase | string | "update" | "start", "update", or "step" (fixed timestep) |
| order | number | 0 | Execution priority; lower runs first |
| enabled | boolean | true | |

**state**

| Field | Type | Meaning |
|---|---|---|
| error | string | Message from the most recent failure |
| runs | integer | Number of successful executions |
| duration | number | Seconds consumed by the most recent execution |

#### 2.2.19 - text

The string to show is the utility's `content`.

**data**

| Field | Type | Default | Meaning |
|---|---|---|---|
| font | string \| reference | — | A font in CSS shorthand, weight then size in pixels then family, e.g. `700 54px Cinzel, sans-serif` (default `bold 72px sans-serif`); or a reference to a texture for a bitmap font. The pixel size sets how finely the glyphs are drawn and should be about 0.56 of `resolution` |
| size | number | 1 | Em height, in meters for world space, in normalized units for screen space |
| color | color | [1,1,1,1] | |
| align | string | "center" | "left", "center", "right": how lines sit in the plane |
| anchor | string | "center" | Which part of the text sits at the entity, as words: "center", or "top", "bottom", "left", "right" and pairs of them ("top left"). A billboard mirrors the horizontal part |
| width | number | content length | Width of the plane, in the same units as `size`. The glyphs are sized by `size`, so the plane's width does not stretch them |
| wrap | boolean | false | Break a long line to fit `width`. A newline always starts a line; the plane grows downward as lines are added |
| resolution | integer | 128 | Pixels in a line of the text. 64 is plenty for text shown at screen size |
| shadow | boolean | true | A soft dark shadow behind the glyphs |
| leading | number | 1.2 | Line height multiplier |
| billboard | string | "none" | As per mesh |
| order | integer | 0 | Draw layer, as for a mesh (§2.2.12) |
| shader | string | — | The name of a shader (§2.1.6) that draws it in place of the host's own |
| uniforms | object | — | Name to value: the values the shader reads, by the names its manifest gives them (§2.1.6.2) |

**state**

| Field | Type | Meaning |
|---|---|---|
| loaded | boolean | Font has resolved |
| lines | integer | Lines after wrapping |
| bounds | object | `{ min, max }` of the laid-out text |

#### 2.2.20 - texture

An image, from `source` (a location) or `content` (manual pixel data). Manual pixel data is
supplied as a number array of raw samples in the format declared by `data.format`, with dimensions
declared by `data.size`; both are required in that case.

**data**

| Field | Type | Default | Meaning |
|---|---|---|---|
| format | string | "rgba8" | "rgba8", "rgb8", "r8", "rgba32f" |
| size | vec2 | — | Required for manual content |
| filter | string | "linear" | "linear" or "nearest" |
| wrap | string | "repeat" | "repeat", "clamp", "mirror" |
| mipmaps | boolean | true | |
| srgb | boolean | true | Whether to interpret samples as sRGB |
| flip | boolean | false | Flip vertically on load |
| cube | boolean | false | Treat as a cubemap. A location in `source` is the common prefix of six face files (`_px _py _pz _nx _ny _nz`, `.jpg`), or one file that is a cube in itself: a Radiance `.hdr` (an equirectangular panorama whose middle is the way a view first looks, `-z`) or a Babylon `.env` (a prefiltered environment whose sharpest level is the cube). Each location in a list is tried in turn, and the first readable is the cube. An adapter reads the formats it can and reports (`error`) those it cannot; it may keep a high-dynamic-range picture as 8-bit colour (brighter than the screen rolled off), and a game must not depend on the range beyond. A cube made from a panorama has faces 512 pixels wide |
| faces | string[] | — | Explicit face file names, in place of the common prefix |

**state**

| Field | Type | Meaning |
|---|---|---|
| loaded | boolean | |
| size | vec2 | Actual resolved dimensions |
| error | string | Present only on failure |

#### 2.2.21 - time

Created by the runtime. See §2.1.3.

**data**

| Field | Type | Default | Meaning |
|---|---|---|---|
| scale | number | 1 | Multiplier applied to delta; 0 pauses simulation |

**state**

| Field | Type | Meaning |
|---|---|---|
| delta | number | Seconds since the previous frame, after scale |
| unscaled | number | Seconds since the previous frame, before scale |
| elapsed | number | Seconds since the document began running, after scale |
| frame | integer | Frames elapsed |
| step | number | The fixed timestep in effect |
| now | number | Wall-clock time, milliseconds since the Unix epoch |

#### 2.2.22 - world

Scene-wide settings. Exactly one per document, in the root entity or in an entity at the top of the
document (a package directly in the root). Ignored elsewhere.

**data**

| Field | Type | Default | Meaning |
|---|---|---|---|
| gravity | vec3 | [0,-9.81,0] | Set null to disable physics simulation entirely; omitted, it is the default |
| background | color \| reference | [0,0,0,1] | Pure black (`#000000`) unless the document says otherwise, in every adapter: with no sky or colour given, or where a sky could not be made, what is behind everything is black, never an engine's default colour. A color, or `{ "texture": <path> }` referencing a cube texture, which becomes the sky and the environment. It follows the document: a patch that names another (already loaded) cube texture gives the world the other sky and light at once. The sky is scenery and never answers a query. A background with alpha zero shows nothing at all, which an augmented session needs (the camera passthrough shows wherever nothing is drawn); the same document on a screen shows black |
| horizon | number | 1000 | Sky radius |
| ambient | color | [0,0,0] | Ambient light contribution |
| fog | object | — | `{ color, near, far }` for a linear fog, or `{ color, density }` for an exponential-squared haze. A fog colour is a display colour: it is mixed in after the gamma curve |
| sky | boolean | true | False hides the sky (a viewer under water), leaving the fog's colour behind everything |
| post | object | — | `{ exposure, contrast, tonemap, vignette }`, grading every material that takes part in the scene's image processing; `tonemap` is `"aces"` or absent. See also §2.2.15 for `finish` |
| step | number | 1/60 | Fixed physics timestep; see §2.1.2.5 |
| substeps | integer | 1 | Physics solver substeps per step |
| requires | string[] | [] | Required capabilities: "physics", "xr-vr", "xr-ar", "audio", "hands" |
| physics | string | — | "character" asks for the collision support that `character` components (§2.2.5) need. A document names a capability, never an engine. Where it cannot be supplied, `character.state.available` is false, and the document should move itself as it would without it |
| boot | object | — | How the game presents itself while it starts: `{ title, shaders, fonts: [{ family, src, weight }], loading: { title, status, percent, ready, background, color, muted, track, bar, titleFont, bodyFont, minimum, timeout, warm, done, start } }`. `title` is the window's title. `shaders` is the location of the game's shaders folder (§2.1.6.1), or `false` for none (default `assets/content/resources/shaders/`). `fonts` are loaded before the world is made, so text drawn in them uses them. `loading` is a cover shown until the world is made, with its own title, colours and fonts; it stays up to `warm` seconds more (6 if not given) while the shaders of everything that can be drawn are built, since otherwise each is built, with everything stopping, the first time its surface is seen. When `start` (a string) is given, the cover stays after the world is made and shows a button with that text, and goes when it is clicked (a page that has not been clicked cannot play sound, and a world that began without a click would be silent); `done` (default none) is shown over the button in place of `ready`. The status reads `status`, a colon, and `n of m.` (or, when `percent` is true, the share done as a whole number rounded down, such as `42%`) until the world is ready, then `ready` for good. When absent, the game just starts |
| locked | boolean | false | Asks the host to put nothing of its own into the game, such as an avatar for each player (§2.1.7.3) |
| trustExternal | boolean | false | Lets what the host adds to the game use the components that run code or reach beyond the scene (§2.1.7.2). Read once, as the document is loaded, and reported in `launch.trustExternal` (§2.1.3); a later change to it is not acknowledged |
| origin | reference[] | — | An entity, named as a path, that the view is measured from. Where the world is far larger than a display's numbers can hold, every entity at the top of the document is drawn at its position *minus* that entity's, so what is near the viewer is drawn precisely wherever it is. Positions in the document are unchanged and kept at full precision. Absent, nothing is moved |

A document with gravity (the default) has a physics simulation; a document with `gravity: null` has
none.

**state**

| Field | Type | Meaning |
|---|---|---|
| ready | boolean | All non-streaming assets in the document have resolved |
| capabilities | string[] | Capabilities actually available |

### 2.3 - Storage, the Network and Devices

What reaches beyond the picture: the network and the machine's own store, its voice, its microphone
and camera, and the devices that are joined to it.

These components work in the same way:

- **Beginning.** The work (a request, a command, a connection, a capture, a recognition) begins when
  the component first appears in the document, and again each time `revision` changes. A change to
  any other field does nothing by itself, so a document can prepare the work over several frames and
  start it when ready; work still under way when a new one begins is given up. `enabled: false`
  keeps the component without starting anything, and stops work that is under way.
- **Asynchrony.** It is begun after the frame that made it, never within it (§2.1.5.4), and the
  document goes on running. `state.status` says where it is, and a document shall not suppose a
  result before it says so.
- **What a machine allows is its own.** A host may refuse the work, ask the player first, or hold it
  to what the platform permits; a refusal is a failure with `error` `"refused"`. A machine shows the
  player that a microphone, camera, screen or device is in use for as long as it is.

#### 2.3.1 - capture

The machine's own microphone, camera or screen, taken into the document. Where `socket` (§2.3.6)
sends them to another machine, `capture` keeps them here: a document can show the camera on a
surface, play the microphone, read how loud it is, take a picture, or record; and a recording is
data, which it can send over `http` (to something that makes the words out, say), keep in `storage`
or play again.

The machine asks the player before it opens the device. A refusal leaves `state.status` `"failed"`
with `error` `"denied"`.

**data**

| Field | Type | Default | Meaning |
|---|---|---|---|
| source | string | — | `"microphone"`, `"camera"` or `"screen"` (what the machine offers). Without one, nothing is opened |
| device | string | — | Part of the name of the device to prefer where the machine has several; for `"camera"`, `"user"` or `"environment"` for the way it faces. If none fits, the machine opens what it has |
| size | vec2 | [640,360] | For `"camera"` and `"screen"`: pixels asked for; the machine may give less (`state.size`) |
| fps | number | 24 | For `"camera"` and `"screen"`: pictures a second asked for |
| rate | number | 16000 | For `"microphone"`: samples a second asked for, which is the rate of a recording; the machine may use another (`state.rate`) |
| echo | boolean | true | For `"microphone"`: remove what the machine itself is playing from what is heard, where it can (`state.echo`) |
| noise | boolean | true | For `"microphone"`: suppress steady background noise, where it can |
| limit | number | 30 | The most seconds one recording may last; it ends by itself there |
| record | boolean \| number | — | *Consumable.* Begin recording; a number is the seconds to record before it stops of itself (up to `limit`) |
| stop | boolean | — | *Consumable.* End the recording |
| snapshot | boolean \| string | — | *Consumable.* For `"camera"` and `"screen"`: a picture of what is seen now, delivered to `state.snapshot` as a PNG data URL (`"jpeg"` for a JPEG) |
| revision | integer | 0 | Changing it asks for the device again (after a refusal, or to change `device`) and clears `snapshot` and `clip` |
| enabled | boolean | true | False lets the device go (and the machine's in-use sign with it) and keeps the component |

**state**

| Field | Type | Meaning |
|---|---|---|
| supported | boolean | The machine can capture this `source` |
| status | string | `"asking"` while the player is asked; `"live"`; `"idle"` when `enabled` is false or there is no `source`; `"failed"` (`error` says why). Absent until the first attempt |
| error | string | Present only when `status` is `"failed"`: `"denied"` (the player or host refused), `"nodevice"`, `"unsupported"`, `"busy"` (another program has it), or the host's own words |
| size | vec2 | What the machine is giving, for `"camera"` and `"screen"` |
| fps | number | The same, pictures a second |
| rate | number | The same, for `"microphone"`: samples a second |
| echo | boolean | Whether echo is being taken out |
| level | number | For `"microphone"`: how loud it is now, 0 to 1 (the root mean square of the last tenth of a second, as a fraction of the loudest possible) |
| recording | boolean | A recording is being made |
| clip | object | The last recording: `{ mime, data, duration, bytes }`, `data` base64. For `"microphone"`, `mime` is `"audio/wav"`: 16-bit, one channel, at `state.rate`, to be sent on as it is. For `"camera"` and `"screen"` it is the machine's own coded video (`"video/webm"` or `"video/mp4"`), without sound. It stays until the next recording or a change of `revision` |
| snapshot | string | The last picture asked for, as a data URL; it stays as `clip` does |
| captured | integer | How many pictures and recordings have been made since the document began; it changes with each, so a document can tell a new one has come |

**As a location.** What a capture takes in is `stream:` followed by the path of the entity that has
the capture (`stream:player.eyes`; no `#` and no name, unlike what a `socket` receives). It is a
location of a sound or a picture wherever a component takes one: an `audio` with it as `source`
plays the microphone (from its entity, if `spatial`), a `texture` shows the camera or screen, and a
`socket` stream can send it (§2.3.6, `source`).

#### 2.3.2 - command

A command run on the machine, and what it printed. It is offered only where the game runs as a
program on a desktop; where it cannot be run (a browser), `state.available` is false and the command
fails (`status` `"failed"`, `error` `"unavailable"`) with nothing run.

A command still running when a new one is made is stopped (as the host ends a process; what it had
printed is lost) before the new one begins.

While it is `"pending"`, `result` is absent, and an earlier command's result is removed on the frame
a new one is made. A command that ran and exited with a non-zero code *completed*: `code` says so.
`"failed"` is only for a command that could not be run to an end (not found, refused by the host or
player, given up after `timeout`).

**data**

| Field | Type | Default | Meaning |
|---|---|---|---|
| command | string | — | What to run. Without `args` it is a command line, given whole to the machine's shell (`sh -c` where there is a Unix shell, `cmd /c` on Windows), so that pipes, redirection and the shell's own words work. With `args` it is the name of a program, run directly with no shell, and nothing in `args` is read by one |
| args | string[] | — | The arguments of a program run directly |
| cwd | string | — | The directory to run it in. The game's own folder if absent |
| env | object | {} | Variables (names to strings) added to the machine's, for this command only |
| stdin | string | — | Text given to the command's input, which is then closed. If absent, its input is closed at once |
| timeout | number | 60 | Seconds it may run; after that it is stopped and has failed with `error` `"timeout"`. `0` is no limit |
| encoding | string | "text" | `"text"` (what it prints is read as UTF-8) or `"base64"` (for output that is not text) |
| revision | integer | 0 | Changing it runs the command again |
| enabled | boolean | true | False keeps the component without running it; one that is running is stopped |

**state**

| Field | Type | Meaning |
|---|---|---|
| available | boolean | The machine lets a document run commands (false in a browser) |
| status | string | `"pending"` while it has been made and not ended; `"complete"` when it ended by itself, whatever it exited with; `"failed"` when it could not be run to an end. Absent until first made (`enabled` false, or no `command`) |
| revision | integer | The revision the state is of |
| result | object | Present only when `status` is `"complete"`: `{ stdout, stderr, code, signal }` (below) |
| error | string | Present only when `status` is `"failed"`: `"unavailable"`, `"refused"` (the host or the player did not allow it), `"not found"`, `"timeout"`, `"invalid"`, or the host's own words |
| elapsed | number | Seconds from the command being made to its ending. Absent while pending |

`result` is an object of these:

| Field | Type | Meaning |
|---|---|---|
| stdout | string | Everything the command printed to its standard output, read as `encoding` says |
| stderr | string | Everything it printed to its standard error |
| code | integer | Its exit code (0 is success) |
| signal | string | The name of the signal that ended it (`"SIGTERM"`), when one did and there was no exit code; absent otherwise |
| truncated | boolean | `true` when the host cut what it printed for being very long. Absent otherwise |

The output is held in full when the command has ended; a host may cut what is very long (more than a
few megabytes) and says so with `truncated: true`. A command runs with the authority of the player,
and a document that runs one is running code on that person's machine: a host shall run a command
only from a game the player has chosen to open from their own machine or has allowed to, and may ask
before each command or before the first. A document shall not build a command from text it did not
write (a name the player typed, a line from the network) without making it safe for the shell, or
shall give `args` and no shell. A refusal is a failed command with `error` `"refused"`; nothing is
run.

#### 2.3.3 - http

A request to the network, and what came back. A new request is made from the data as it is then, and
one still waiting is abandoned for it (its answer, if it comes, is thrown away). While pending (and
before the runtime has seen the component) `response` is absent, and an earlier response is removed
on the frame a new request is made.

Every part of the request is the document's to say: where it goes, the method, the headers and the
body. The response comes back whole. An answer of any HTTP status (404, 500) is a completed request,
with that number as `status`; `"failed"` is only for a request that got no answer (no network, a
refusal by the host, a timeout, an unreadable address).

**data**

| Field | Type | Default | Meaning |
|---|---|---|---|
| url | string | — | Where to send it: an absolute address, or one relative to the page that is running the document. Without one, nothing is sent |
| method | string | "GET" | `"GET"`, `"POST"`, `"PUT"`, `"PATCH"`, `"DELETE"`, `"HEAD"` or `"OPTIONS"` (any case; the request is sent in upper case) |
| headers | object | {} | Header names to values (strings). A header the host will not let a document set (the browser's forbidden headers, for one) is left out of the request and named in `state.ignored` |
| body | string | — | What is sent as the body. Ignored for `"GET"` and `"HEAD"` |
| bodyEncoding | string | "text" | `"text"` (sent as UTF-8) or `"base64"` (`body` is decoded and its bytes are sent) |
| responseEncoding | string | "text" | `"text"` (the body is read as UTF-8) or `"base64"` (for a body that is not text) |
| timeout | number | 30 | Seconds to wait for an answer before the request is given up as failed |
| redirect | string | "follow" | `"follow"`, or `"manual"` (the redirect itself is the response) |
| revision | integer | 0 | Changing it makes the request again |
| enabled | boolean | true | False keeps the component without making the request; a request that is under way is abandoned |

**state**

| Field | Type | Meaning |
|---|---|---|
| status | string | `"pending"` while the request has been made and is not answered; `"complete"` when it has been answered, with whatever status the server gave; `"failed"` when there was no answer. Absent until the request is first made (`enabled` false, or no `url`) |
| revision | integer | The revision the state is of (the request that was last made) |
| response | object | Present only when `status` is `"complete"`: `{ url, status, statusText, headers, body }` (below) |
| error | string | Present only when `status` is `"failed"`: why (`"network"`, `"timeout"`, `"refused"` when the host or the player did not allow it, `"invalid"` for a request that could not be made from its data, or the host's own words) |
| ignored | string[] | The names of headers that were not sent (see `headers`). Absent when none |
| elapsed | number | Seconds from the request being made to its being answered. Absent while pending |

`response` is an object of these:

| Field | Type | Meaning |
|---|---|---|
| url | string | The address the answer came from, after any redirects it followed |
| status | integer | The HTTP status code (200, 404 ...) |
| statusText | string | The reason phrase, if there was one |
| headers | object | The response's headers, names in lower case to values (strings). A header that was sent more than once is joined with `", "`. A header the host hides from a document (a browser hides those a cross-origin server does not expose) is not here |
| body | string | The body, read as `responseEncoding` says. Empty for a `"HEAD"` request |

What a machine allows is its own: a page is held to what its origin and the server's cross-origin
rules (CORS) permit, and a refusal is a failed request with `error` `"refused"` or `"network"` as
the host reports it. A host may ask the player before a document reaches an address it was not
loaded from. A document shall not suppose it can read an address its own origin could not.

#### 2.3.4 - listen

The player's speech, as text. The machine listens through the microphone and, each time the player
has said something it understands, puts the words in `state.transcript`, so a document can answer:
speech said back by `speech` (§2.3.7), an `audio` (§2.2.2) or a person on the network (§2.3.6) turns
this into a conversation. How the words are made out, in which languages and how well, is the
machine's, as the voices of `speech` are; a game shall not suppose that what it hears is right, or
that it is heard at all (`state.supported`).

The machine asks the player before it listens and shows that the microphone is in use. Where the
words are made out, on the machine or by a service the sound is sent to, is the machine's. A machine
where `state.supported` is false has no recognition, and a game for more than one kind of machine
gives the player another way to say it, as for any input a machine lacks.

**What it hears of itself.** The microphone hears what the machine plays, so a document with voices
of its own would take them for the player. It keeps its own voice out by setting `mute` while
anything of its own is being said (`speech.state.speaking`, `audio.state.playing`) and for a moment
after, and may also throw away what it hears that is only what it has said. A machine may do more
(cancel the echo, tell the voices apart), but a document shall not suppose it does.

**data**

| Field | Type | Default | Meaning |
|---|---|---|---|
| lang | string | "en" | The language that is listened for (a language prefix, as `speech.lang` is: "en", "de", "en-GB") |
| interim | boolean | false | Also put what is being said, before it is finished, in `state.partial` |
| mute | boolean | false | True stops listening (the machine lets the microphone go, and what was being said and not yet understood is thrown away); false begins again. Neither is instant |
| enabled | boolean | true | False is as `mute`, and keeps the component without asking for the microphone at all |

**state**

| Field | Type | Meaning |
|---|---|---|
| supported | boolean | The machine can make out speech |
| listening | boolean | The microphone is in use and the machine is waiting to hear |
| transcript | string | What the player last said, once it was understood. It stays until the next thing |
| confidence | number | 0 to 1: how sure the machine is that `transcript` is what was said, if it says |
| revision | integer | How many things have been understood since the document began. It changes with each, so that the same words said twice are two things |
| partial | string | What is being said and is not yet understood (only when `interim` is true; empty when nothing is) |
| error | string | Why it is not listening, when it is not and was asked to: `"denied"` (the player said no), `"unsupported"`, `"nomicrophone"`, `"network"` (a machine that makes it out elsewhere could not reach it; it tries again), or the machine's own words |

*Note.* A game should tell the player when what they say is sent to a service outside the machine.

#### 2.3.5 - serial

A standing connection to a device joined to the machine, as `socket` (§2.3.6) is to another machine:
a serial port, Bluetooth device, USB device, HID device or MIDI port. Messages go both ways as they
are ready, read and written through data and state, with no callback and no event. A microphone or
camera is `capture`, and a gamepad one of the controllers (§2.2.7). Kinds of device differ in what a
message is addressed to and how the device is opened; `transport` says which kind.

The player chooses the device. When the connection is begun the machine shows a list of the devices
that fit `filter`, and the player picks one or declines; a document cannot name a device and have it
opened unasked. The machine asks when the player has acted (a request made before that waits for
it). A machine may keep a choice and not ask again, and a program may be allowed to open what
`filter` names without asking.

**Opening.** The connection is begun as under §2.3.6 (the old one is closed first when `revision`
changes). Messages go out through `outbox` and come in through `state.inbox`, acknowledged by `ack`,
exactly as there: `outbox`, `packs`, `ack`, `inboxLimit`, `receive`, `reconnect` and the kinds
`"text"`, `"json"`, `"binary"` and `"packed"` mean what they mean there. A reconnect opens the
device that was chosen, without asking again where the machine can.

**data**

| Field | Type | Default | Meaning |
|---|---|---|---|
| transport | string | "serial" | `"serial"` (a serial port: a cable, a USB adapter, a Bluetooth serial profile), `"bluetooth"` (Bluetooth Low Energy: services and characteristics), `"usb"`, `"hid"` (human interface devices: reports) or `"midi"` (MIDI ports) |
| filter | object[] | [] | Which devices the player is offered: one that fits any entry is in the list, and with none every device of the kind is. Each entry, by `transport`: `"serial"` `{ usbVendorId, usbProductId }`; `"bluetooth"` `{ name, namePrefix, services }` (`services` are UUIDs, 16-bit numbers or standard names, such as `"battery_service"`); `"usb"` `{ vendorId, productId, classCode }`; `"hid"` `{ vendorId, productId, usagePage, usage }`; `"midi"` `{ name }` (part of a port's name) |
| options | object | {} | How it is opened, by `transport`: `"serial"` `{ baudRate (9600), dataBits (8), stopBits (1), parity ("none", "even", "odd"), flowControl ("none", "hardware") }`; `"bluetooth"` `{ optional }` (UUIDs of services the document uses that are not in `filter`; a machine allows only the services named in one or the other); `"usb"` `{ configuration (1), interface (0), in, out }` (the numbers of the endpoints read and written); `"midi"` `{ sysex (false) }` |
| subscribe | object[] | [] | For `"bluetooth"`: the characteristics to be told of when they change, `{ service, characteristic }`; each change is a message in `inbox` |
| framing | string | "none" | For `"serial"`, which has no messages of its own: `"none"` (what arrives is delivered as it arrives, as `"binary"`) or `"line"` (text, each ended by a line feed; a `"text"` message sent has one added) |
| outbox, packs, ack, inboxLimit, receive, reconnect | | | As for `socket` (§2.3.6) |
| revision | integer | 0 | Changing it opens the connection again |
| enabled | boolean | true | False closes the connection and keeps the component |

An `outbox` message is `{ id, kind, data, op, to }`. `op` is `"write"` (the default) or `"read"`
(ask for a value, which arrives in `inbox`: a Bluetooth characteristic's, a HID feature report;
`data` is absent). `to` is where it is addressed, by `transport`: `"bluetooth"`
`"service/characteristic"` (UUIDs, numbers or standard names); `"usb"` `"endpoint:n"` (the endpoint
in `options.out` when absent); `"hid"` `"report:n"` (an output report, `n` its id, 0 for a device
that has none) or `"feature:n"`; `"serial"` and `"midi"` need none. A MIDI message is `"binary"`:
the bytes of one message (a note on is three).

An `inbox` entry is `{ seq, kind, data, at, from }`, as for `socket`; `from` says where it came
from: `"service/characteristic"` for `"bluetooth"`, `"endpoint:n"` for `"usb"`, `"report:n"` for
`"hid"`, none for `"serial"` and `"midi"`. A MIDI input is one message to an entry; a serial one,
with `framing` `"none"`, is whatever arrived together.

**state**

| Field | Type | Meaning |
|---|---|---|
| available | boolean | The machine can open this `transport` |
| status | string | `"choosing"` while the player is picking a device; `"connecting"`; `"open"`; `"closed"` when a connection that had opened has ended; `"failed"` (its `error` says why); `"waiting"` between a failure or a close and the next try of `reconnect`. Absent until the first attempt (`enabled` false) |
| revision | integer | The revision the state is of |
| error | string | Present only when `status` is `"failed"` or a close was not clean: `"unavailable"` (the machine cannot open this `transport`), `"refused"` (the player declined, or the host did not allow it), `"nodevice"` (none fits `filter`), `"busy"` (another program has the device), `"lost"` (the device went away: unplugged, out of range), `"invalid"` (the data does not make a connection), or the host's own words |
| device | object | The one chosen: `{ name, id }`; `id` is the machine's own name for it, kept the same between visits where it can |
| services | string[] | For `"bluetooth"`: the services the device was found to have, of those the document may use |
| attempts | integer | Tries made since the connection was last `"open"` |
| sent, refused, inbox, dropped, queued | | As for `socket` (§2.3.6) |

**What a machine allows is its own.** A page can reach these only where its browser offers them (not
every browser offers each), only from a securely served page, and only for the device the player
chooses; `state.available` is false elsewhere, and a game that needs a device says so and offers
another way, as for any input a machine lacks. A program may be allowed more. What comes in from a
device is as safe as the device is.

#### 2.3.6 - socket

A standing connection to another machine, over which messages go both ways as they are ready, and
sound and pictures may be sent and received too. Where `http` (§2.3.3) is a question and its answer,
a socket stays open: a game's messages (positions, chat, events) and live voice or video share the
one connection, and the document reads and writes them through data and state, with no callback and
no event.

It works the same in a page and in a program; what differs is which `transport` the machine can
offer (`state.available`). A document that asks for one it cannot is told so, not left waiting.

**Opening.** The connection is begun when the component first appears, and again each time
`revision` changes (the old one is closed first, with code 1000); no other field reconnects. It is
asynchronous as in §2.3.3: begun after the frame that made it, never within it, with `state.status`
saying where it is.

**Messages go out through `outbox`.** A script cannot call anything, so it puts what it wants sent
in `outbox`, a list of messages each with an `id`. The frame after they appear, the runtime sends
those with an `id` greater than `state.sent`, in `id` order, and sets `state.sent` to the greatest
handed over. It never removes a message (the authority rule, §2.1.1.2): the document removes sent
ones when it likes, and none is sent twice. Messages put there while the connection is not `"open"`
wait and go when it opens (a document that does not want old ones sent after a reconnect removes
them). `id`s only grow: a message whose `id` is not greater than the one before it is not sent and
is counted in `state.refused`.

**Messages come in through `state.inbox`.** Each arrival is added to the end with a `seq` that grows
by one from 1 for the life of the component (a reconnect does not restart it). The document writes
`ack`, the greatest `seq` it has read, and the runtime drops everything up to it the frame after: a
script acts on every entry with `seq` greater than the `ack` it last wrote, then writes the new one.
Unacknowledged entries stay up to `inboxLimit`; past that the oldest are dropped and counted in
`state.dropped`, so a document that stops reading loses messages, not memory.

**data**

| Field | Type | Default | Meaning |
|---|---|---|---|
| url | string | — | Where to connect. `"websocket"` and `"peer"`: `ws://` or `wss://` (`http(s)://` is read as the same). `"tcp"` and `"udp"`: `tcp://host:port` or `udp://host:port`. Without one, nothing is opened |
| transport | string | "websocket" | `"websocket"` (every machine); `"tcp"`, `"udp"` (only where the game is a program; see `state.available`); `"peer"` (a direct connection between players, below) |
| protocols | string[] | — | Sub-protocols asked for, in order of preference. The one the other end chose is in `state.protocol` |
| headers | object | {} | Header names to values sent when connecting, where the transport has them (a native WebSocket does; a page's does not, and those are named in `state.ignored`) |
| framing | string | "length" | For `"tcp"` only, which has no messages of its own: `"length"` (each is sent behind four bytes, big-endian, of its length), `"line"` (text, each ended by a line feed) or `"none"` (what arrives is delivered as it arrives, in pieces; what is sent is sent as it is) |
| outbox | object[] | [] | Messages to send: `{ id, kind, data, delivery, key, ttl, pack }`. `kind` is `"text"` (`data` is the text, sent as UTF-8), `"json"` (`data` is any value, sent as JSON text), `"binary"` (`data` is base64) or `"packed"` (`data` is a list of values and `pack` names their layout; see *Compact messages*). `delivery` (default `"reliable"`), `key` and `ttl` are under *Delivery* |
| packs | object | {} | Layouts for compact messages, by name: `{ name: { tag, format } }` (see *Compact messages*) |
| ack | integer | 0 | The greatest `seq` of `state.inbox` that the document has read (above) |
| inboxLimit | integer | 256 | The most unacknowledged messages kept |
| reconnect | object | — | `{ delay, backoff, max }`: when the connection ends or fails to open, retry after `delay` seconds (default 1), each wait `backoff` times the last (default 2, up to 30 seconds), at most `max` times (0 or absent: no limit). Absent: do not reconnect |
| heartbeat | number | 0 | Seconds between pings, if above zero (the connection's own ping where it has one, else an empty text message that the other end need not understand). The round trip is in `state.latency`. A connection that answers nothing for three beats is closed (code 4000) |
| streams | object[] | [] | Sound and pictures sent and received over this connection (below) |
| receive | object | {} | What to do with what arrives: `{ json }`; when `json` is true (the default), a text message that is a JSON object or list becomes `kind` `"json"`, and otherwise (or if it does not parse) it stays `"text"` |
| room | string | — | For `"peer"` only: the name of the room to join (below) |
| ice | (string \| object)[] | [] | For `"peer"` only: servers that help players behind routers reach each other: a STUN address (`"stun:host:3478"`) or a TURN server `{ urls, username, credential }`. With none, only players on the same network or directly reachable connect |
| revision | integer | 0 | Changing it opens the connection again |
| enabled | boolean | true | False closes the connection (code 1000) and keeps the component |

**state**

| Field | Type | Meaning |
|---|---|---|
| available | boolean | The machine can open this `transport` |
| status | string | `"connecting"` from the frame after the connection is begun; `"open"`; `"closing"`; `"closed"` when an opened connection has ended (`code` and `reason` say how); `"failed"` when one could not be opened (`error` says why); `"waiting"` between a failure or close and the next `reconnect` try. Absent until the first attempt (`enabled` false, or no `url`) |
| revision | integer | The revision the state is of |
| error | string | Present only when `status` is `"failed"` or a close was not clean: `"unavailable"` (the machine cannot open this transport), `"refused"` (the host, the player or the other end did not allow it), `"network"`, `"timeout"`, `"invalid"` (the data does not make a connection), or the host's own words |
| code, reason | integer, string | How an ended connection ended (a WebSocket's close code and reason; for others 1000 for an end by either side's choice, 1006 for a lost connection) |
| protocol | string | The sub-protocol agreed, if there was one |
| attempts | integer | Tries made since the last time the connection was `"open"` (0 when it is) |
| sent | integer | The greatest `outbox` `id` handed to the connection |
| refused | integer | Messages not sent for an `id` that did not grow |
| inbox | object[] | Messages arrived and not acknowledged: `{ seq, kind, data, delivery, at, from, pack }`. `kind` is `"text"`, `"json"` (parsed when `receive.json` is true; `data` is the value), `"binary"` (`data` is base64) or `"packed"` (`data` is the values, `pack` the layout name). `delivery` is how it came (`"reliable"` or `"unreliable"`), `at` the arrival time on `time.state`, `from` the peer's id for `"peer"` (absent otherwise) |
| dropped | integer | Messages lost for want of room in `inbox` |
| queued | integer | Bytes handed to the connection and not yet sent on (a document that sends faster than it goes sees this grow, and can wait) |
| delivery | string[] | What the connection can do: `["reliable"]`, `["unreliable"]` or `["reliable", "unreliable"]` (see *Delivery*) |
| maxMessage | integer | The most bytes an `"unreliable"` message may be (see *Delivery*). Absent when the connection has no unreliable delivery |
| lost | integer | Unreliable messages that were not sent: ended their `ttl` waiting, or were taken by a later one with the same `key` |
| latency | number | Seconds a round trip took at the last heartbeat. Absent without one |
| ignored | string[] | Names of `headers` that were not sent. Absent when none |
| streams | object[] | One for each of `data.streams`: `{ name, status, level, size, bitrate }` (below) |
| peers | object[] | For `"peer"`: who is in the room: `{ id, status }` where `status` is `"connecting"`, `"open"` or `"closed"` |
| self | string | For `"peer"`: this player's own id in the room |

**Delivery.** A message is *reliable* (`"reliable"`, the default): it arrives once, in order, as
chat, trades and commands need, at the cost of everything behind it waiting when the network loses
something. Or it is *unreliable* (`"unreliable"`): sent once and let go if lost, and one sent after
it may arrive before it, as a position that will be sent again in a tenth of a second needs, since
an old one is of no use and a new one should not wait behind it. What a connection can do is in
`state.delivery`:

| `transport` | reliable | unreliable |
|---|---|---|
| `"websocket"` | yes | no |
| `"tcp"` | yes | no |
| `"udp"` | no | yes |
| `"peer"` | yes (an ordered, reliable data channel) | yes (a second data channel that is unordered and does not resend) |

A message is sent as it asks where the connection can. An unreliable message on a reliable-only
connection is sent reliably (better late than lost; a document that wants it lost can read
`state.delivery`); a reliable message on an unreliable-only connection is not sent and is counted in
`state.refused`. An unreliable message may be no more than `state.maxMessage` bytes (1 200, so it
fits in a packet; a native host may allow more and says so), and a longer one is refused the same
way. Each message may also have:

- `key` (string): of the unreliable messages waiting to be sent, only the last with a given `key` is
  sent, and the earlier ones are counted in `state.lost`. A document that sends the player's
  position every frame with `key` `"pos"` never sends more than the connection can carry, and never
  an old position behind a new one.
- `ttl` (seconds): an unreliable message that has waited this long without being handed over is not
  sent and is counted in `state.lost`. Without it, it waits as long as a reliable one.

`id` means what it did under *Messages go out through `outbox`*: an unreliable message is *handed
over* in `id` order, what happens after is the network's, and `state.sent` includes it. Over `"udp"`
each message is one datagram.

**Compact messages.** JSON text is easy to write and costs a great deal of room; a game that sends a
hundred positions a second sends them in bytes. A *pack* is a layout for a message of bytes, so the
document writes and reads lists of numbers and the runtime makes and reads the bytes. `packs` names
them: `{ tag, format }`, where `tag` is an integer 0 to 255 that is the first byte of every message
of that layout (so a receiver can tell which layout it is, and no two packs of one component share a
`tag`), and `format` is a list saying what follows, all numbers big-endian:

| Format | Is |
|---|---|
| `"B"`, `"b"` | An unsigned, a signed, 8-bit integer |
| `"H"`, `"h"` | An unsigned, a signed, 16-bit integer |
| `"I"`, `"i"` | An unsigned, a signed, 32-bit integer |
| `"f"`, `"d"` | A 32-bit, a 64-bit, floating-point number |
| `"?"` | A truth, in a byte |
| `"s"` | Text: two bytes (unsigned) of how many bytes of UTF-8, then them |
| `"y"` | Bytes: two bytes (unsigned) of how many, then them (in `data` it is base64) |
| a number ending in `/n` | An integer of one of the sizes above, such as `"h/100"`, divided by `n` when read and multiplied by it, and rounded, when written: fixed decimal places in less room than a float (`"h/100"` is a metre to a hundredth, over ±327 m) |
| a list as the *last* item | A record, itself a format, that is repeated to the end of the message: `["B", ["H", "h/100", "h/100"]]` is a byte and then as many triples as fit |

A message is sent with `kind` `"packed"`, `pack` naming the layout and `data` the values in order,
flat (the records of a final list follow one another: `[3, 17, 120.5, -4.25, 18, 99, 7.5]` is a 3
and two records of three). The count of values, and each one's fitting its type (a text where a
number goes, an integer out of range), is checked; a message that does not fit is not sent and is
counted in `state.refused`. A message that arrives as bytes whose first byte is the `tag` of a pack
is delivered as `kind` `"packed"` with `pack` and the values read back (records flat); one shorter
than its layout is not delivered and is counted in `state.dropped`. A binary message whose first
byte is no tag stays `"binary"`. When `streams` is not empty (below), the byte that tells a stream's
chunk from a document's message (`0`, a document's) comes first, then the `tag`, and the pack's
layout follows unchanged.

**Sound and pictures.** A document that sends or receives live sound or pictures lists them in
`streams`, each `{ name, direction, kind, source, bitrate, size, fps, channel }`:

| Field | Meaning |
|---|---|
| name | What it is called in the document and in the location that names it (below). Unique among the streams of one direction: a game sends a `"voice"` and receives the `"voice"` of the others |
| direction | `"send"` or `"receive"` |
| kind | `"audio"` or `"video"` |
| source | For `"send"`: `"microphone"`, `"camera"` or `"screen"` (what the machine offers; the player is asked first and may refuse, and the machine shows the device is in use while it is), or the location of a sound (`audio`, §2.2.2) or of a picture or video the document already has, so a game can send what it plays. Absent for `"receive"` |
| bitrate | Bits a second to aim for (default 32 000 for sound, 800 000 for pictures). The machine may use less |
| size | `[width, height]` of pictures to send (default [640, 360]); the machine may send less |
| fps | Pictures a second to send (default 24) |
| channel | An integer 1 to 255 that tells this stream from the others on the wire (default: its place in the list, from 1). Both ends must agree on it for `"websocket"`, `"tcp"` and `"udp"`; for `"peer"` the connection's own track gives it and it is not needed |

How a stream is coded is the machine's. A game for more than one kind of machine uses only the
codecs they share, Opus for sound and VP8 or H.264 for pictures, and a machine that cannot make or
play one says so in `state.streams` (`status` `"unsupported"`) and does not guess.

*Over a plain connection* (`"websocket"`, `"tcp"` or `"udp"`) a stream is carried as binary
messages. When `streams` is not empty, every binary message on the connection, the document's own
included, begins with one byte saying which it is: `0` is a document's message (the rest is `data`),
`1` is a chunk of a stream, followed by one byte of `channel`, one byte of flags (bit 0: a picture a
decoder can begin from; bit 1: the last chunk of a frame), four bytes, big-endian, of milliseconds
on the sender's clock, and the coded bytes. Text messages carry no such byte and are never a
stream's. A relay that only passes messages on needs to look at nothing but this first byte, and at
the channel if it chooses who gets what. A chunk for a channel that is not listed is dropped.

*Over `"peer"`* the machines are joined directly by what a browser calls WebRTC, which keeps the
delay small enough for a conversation: sound and pictures go on tracks and the document's messages
on a reliable, ordered data channel. The `url` is a *signalling* server, a WebSocket that passes
small text messages between the players of a room so they can find one another, and carries nothing
else. The messages are JSON, each `{ "t": type, "room", "from", "to", ... }`: `"join"` (sent by the
runtime when the connection opens; the server answers `{ "t": "peers", "self": the player's own id,
"peers": the ids of those already there }` and tells the others with `"join"` and `"leave"`; a
player that has just joined offers to each already there and waits for offers from those who join
later), `"offer"` and `"answer"` (with `"sdp"`), and `"candidate"` (with `"candidate"`), each sent
to one `"to"` and passed on by the server with `"from"` set to the sender. A server that does this
much serves any `"peer"` document, and the document never sees these messages. The messages the
document sends with `outbox` go to everyone in the room (a document that means one player puts who
it is for in the message's data); each message in `inbox` has `from`.

*What is received.* A received stream is not in `state` (that would be a flood) but a thing that can
be named: wherever a component takes a `source` that is a location of a sound or a picture, it may
be given `stream:` followed by the path of the entity that has the socket, `#`, and the stream's
name (`stream:world.voice#alice`). An `audio` with that `source` plays it (from its entity, if
`spatial`, so a voice comes from the one who speaks); a `texture` with it shows the latest picture,
and so does any material map that reads one. For `"peer"`, where each player may send streams of the
same name, the name has `@` and the player's id after it (`#cam@7f3a`), and `state.streams` has an
entry for each. A stream with nothing yet is silent, or the picture it last was (blank at first),
and its entry's `status` says why: `"waiting"` (nothing has come), `"live"`, `"ended"` (the other
end stopped it), `"denied"` (the player refused the microphone or camera, for a `"send"`) or
`"unsupported"`. `level` is how loud the sound is now, 0 to 1, for a voice meter or a game that
listens; `size` is the picture's width and height once there is one; `bitrate` is what is actually
sent or received.

**What a machine allows is its own.** A page is held to `ws://` and `wss://` (and, served over
`https`, to `wss://`), to the microphone and camera only after the player agrees, and to no `"tcp"`
or `"udp"`; a program may be allowed all of them, and a host may ask the player before a document
reaches a machine it was not loaded from. Sound and pictures are only sent after the player has
agreed to *that* stream, and a host shall make plain, while it lasts, that the microphone, camera or
screen is in use. Everything sent or received is as safe as the other end: a document shall treat
`inbox` as untrusted, as it would anything a stranger typed, and a game that lets players act on one
another shall have a server decide what happens, not the other players' machines.

#### 2.3.7 - speech

A voice. Speaking is a matter of data and state like everything else: the text is said when
`revision` changes, cutting off whatever was being said, and an empty text is silence. A line is
only said when `revision` changes, so a document that says the same words twice changes it twice.
Which voices exist, and how good they are, belongs to the machine the game runs on.

A line may have a recording: `sources` is a list of locations of one, tried in order, and the first
that can be played is played in place of the machine's voice, which says the line only if none can
(the file is missing, or the browser will not play it yet). A location that has failed once is not
tried again. A game can keep its recordings as files named for the person and the line number and
put the locations in `sources` when it says the line; a line without a recording is said as before.

**data**

| Field | Type | Default | Meaning |
|---|---|---|---|
| text | string | "" | What to say |
| revision | integer | 0 | Changing it says `text` again |
| lang | string | "en" | Language prefix of the voices to choose from |
| voice | string \| integer | — | Part of a voice's name ("Zira"), or the nth of the voices of the language |
| pitch, rate, volume | number | 1 | |
| sources | string[] | — | Locations of recordings of `text`, in the order they are tried (see above) |
| mute | boolean | false | |

**state**

| Field | Type | Meaning |
|---|---|---|
| supported | boolean | The machine can speak |
| speaking | boolean | A line is being said (by a recording or by the machine) |
| voices | integer | Voices the machine has (which may arrive after the first frame) |

#### 2.3.8 - storage

A value kept between visits. As with speech, writing is a revision: when `revision` changes, `value`
is stored under `key` (an empty value removes the key). The held value is always in `state.value`,
so a document reads what was kept from state and need hold a written value in its data only as long
as it takes to write it. It is a string; what is in it is the document's business.

**data**

| Field | Type | Default | Meaning |
|---|---|---|---|
| key | string | — | The name it is kept under |
| value | string | "" | What to keep, when `revision` changes |
| revision | integer | 0 | |

**state**

| Field | Type | Meaning |
|---|---|---|
| available | boolean | Anything can be kept (private windows may not allow it) |
| value | string | What is held |
| revision | integer | The revision last written |

### 2.4 - Environment

Larger features that an adapter provides whole, so that a game does not have to build them out of
the core components: land, the sea, clouds, and the sky beyond (stars, a sun, planets).

#### 2.4.1 - clouds

Clouds that are somewhere: heaps of soft puffs arranged in three dimensions, so the viewer can fly
round one, over it, or into it. A cloud is a flat-bottomed cluster, bigger puffs low, smaller high.
Each puff looks like a sphere lit from the sun with its edge eaten away by noise, brighter toward
the top of its cloud. The field is laid out around the viewer from where each cell is (so the sky is
always the same for a given seed) and drifts with the wind as a whole; far cells are a few big puffs
each. A puff the viewer is in or near fades out, so passing through is a thickening of the air.
Several fields (at different heights, with different winds and spins) may be in one world: they are
drawn one after the other, farthest first by how far the middle of each is from the viewer's height,
and the puffs of each far to near.

| Field | Type | Default | Meaning |
|---|---|---|---|
| altitude | number | 1400 | Height of the bases |
| thickness | number | 520 | How tall the tallest clouds are |
| cover | number | 0.5 | Threshold on the cover field: higher is clearer sky |
| cell | number | 1500 | Metres between clouds, about |
| range | number | 12500 | How far out clouds are made |
| wind | vec2 | [6,2.5] | Drift in metres per second |
| spin | number | 0 | Radians a second that the whole field is turned about `centre`: it swirls, the farther puffs going faster (a negative value is the other way). Fields at different heights with different spins move against one another |
| centre | vec2 | [0,0] | The x and z that `spin` turns about |
| clear | string | — | A tag: puffs give way to the meshes of the entities that have it, so that none cuts into one (they thin to nothing before they reach it). The nearest sixteen are kept clear of, looked for a few times a second |
| seed | integer | 7 | Which sky |
| lit, shade | color | | Sunlit and shadowed colours |
| opacity | number | 1 | Greatest opacity of a puff |
| shader | string | — | The name of a shader (§2.1.6) that draws it in place of the host's own |
| uniforms | object | — | Name to value: the values the shader reads, by the names its manifest gives them (§2.1.6.2) |

*Shader.* Its surface is drawn by the shader `ace.puff` (§2.1.6), of the kind `surface`.

#### 2.4.2 - planet

A world, of any size: made of pieces that are made finer where the viewer is close and coarser where
it is not, so that the same document is a ball seen from another star and a place to stand. It is
lit by `star` components. `kind` is `"telluric"` (the default) or `"gas"`.

**data**

| Field | Type | Default | Meaning |
|---|---|---|---|
| radius | number | 1e6 | In metres |
| seed | number | 0 | Decides the ground |
| kind | string | "telluric" | `"gas"` is a banded ball with no ground |
| spin | object | — | `{ period, tilt, angle }`: seconds per turn, the tilt of the axis in radians, and the turn at time zero |
| terrain | object | — | `{ continentsFrequency, continentsFragmentation, continentBaseHeight, mountainsFrequency, bumpsFrequency, maxMountainHeight, maxBumpHeight }`, the shape of the ground; the ground is a function of direction, so that it is the same however it is seen |
| ocean | object | — | `{ depth, shallow, deep, waves }`: the sea level above the lowest ground, the two colours, and a ripple texture |
| atmosphere | object | — | `{ height, density, rayleigh, mie, color }`: how deep the air is, how thick, the optical depth straight up of each colour, and the haze |
| clouds | object | — | `{ height, coverage, frequency }` |
| rings | object | — | `{ innerRadius, outerRadius, ice, dust, seed, frequency }` |
| palette | object | — | A gas world's bands: `{ color1, color2, color3, sharpness }` |
| warmth | number | 0.5 | How far from the poles it is cold |
| textures | object | — | `{ grass, rock, sand, ice }`: paths of the pictures the ground is made of (low ground, steep or high ground, shores, snow). Where one is absent the ground in that kind of place is a plain colour |
| tile | number | 14 | How many metres one repeat of a ground picture covers when seen close |
| tint | color | [1,1,1] | Multiplies the colour of the ground |
| barren | number | 0 (1 where there is no atmosphere) | 0 to 1: how much of the ground that would be grass is bare dust instead |
| detail | number | 2.4 | How near the viewer must be, in pieces' sizes, for a piece to be made finer |
| maxLevel | integer | 15 | The finest a piece may be made |
| shader | string | — | The name of a shader (§2.1.6) that draws it in place of the host's own |
| uniforms | object | — | Name to value: the values the shader reads, by the names its manifest gives them (§2.1.6.2) |

**state**

| Field | Type | Meaning |
|---|---|---|
| altitude | number | Of the viewer above the ground or the sea, whichever is higher, in metres |
| height | number | Of the ground beneath the viewer above the lowest ground |
| surface | number | The distance from the centre to the ground or sea beneath the viewer |
| up | vec3 | Away from the centre, in the planet's own frame (it turns with the planet) |
| latitude, longitude | number | In radians |
| chunks, queued | integer | How many pieces are made, and how many are wanted and not yet made |

*Shader.* Its surfaces are drawn by the shaders `ace.surface`, `ace.ocean`, `ace.atmosphere`,
`ace.planetclouds`, `ace.gas` and `ace.rings` (§2.1.6), each of the kind `surface`.

#### 2.4.3 - star

A sun: a lit ball with a glow, whose colour comes from its temperature. Other things in the scene
(`planet`) are lit by every `star` near enough to matter.

**data**

| Field | Type | Default | Meaning |
|---|---|---|---|
| radius | number | 6.96e8 | In metres |
| temperature | number | 5778 | In kelvin; the colour follows |
| seed | number | 0 | Of the surface's grain |
| kind | string | "star" | `"blackhole"` gives off no light and a dark centre with a glow around it |
| glowRadius | number | — | Overrides how far the glow reaches |
| shader | string | — | The name of a shader (§2.1.6) that draws it in place of the host's own |
| uniforms | object | — | Name to value: the values the shader reads, by the names its manifest gives them (§2.1.6.2) |

**state**

| Field | Type | Meaning |
|---|---|---|
| color | color | The light it gives, as a colour |
| luminosity | number | Relative to the Sun |
| radius | number | In metres |

*Shader.* Its body and its glow are drawn by the shaders `ace.star` and `ace.glow` (§2.1.6), each of
the kind `surface`.

#### 2.4.4 - starfield

The distant sky of a universe: stars and the band of a galaxy, at no distance at all. It follows the
viewer and is drawn behind everything.

**data**

| Field | Type | Default | Meaning |
|---|---|---|---|
| seed | number | 1 | Decides where the stars are |
| density | number | 1 | How many stars; 0 shows none |
| band | number | 1 | How bright the band of the galaxy is |
| axis | vec3 | [0,1,0] | The pole of the band |
| shader | string | — | The name of a shader (§2.1.6) that draws it in place of the host's own |
| uniforms | object | — | Name to value: the values the shader reads, by the names its manifest gives them (§2.1.6.2) |

*Shader.* Its stars are drawn by the shader `ace.starfield` (§2.1.6), of the kind `surface`.

#### 2.4.5 - terrain

A landscape too large to be a mesh: a height field read from an image, drawn in chunks whose detail
falls with the distance of the viewer.

Heights, and the weights that colour the surface, stay in files, so the document stays small enough
to read every frame. The component's `source` is the height image, a list of locations tried in turn
(§2.1.2.3). The entity carrying a terrain is neither rotated nor scaled, and should carry the tag
its queries select, usually `ground`, so scripts find the surface with a ray (§2.2.16); every chunk
answers as the entity.

Samples are columns along +X and rows along -Z, as for a mesh heightmap (§2.2.12). The image is
`resolution` samples across, where `resolution` minus one is a whole number of chunks.

A terrain is solid to a `character` (§2.2.5) while its entity is switched on. It is ground that has
a height grid, and the rules of §2.2.16 for such ground (`surfaces`, `under`, and rays that are not
straight down) are the rules for a terrain.

**data**

| Field | Type | Default | Meaning |
|---|---|---|---|
| size | vec2 | [1000,1000] | Extent in metres along X and Z, centred on the entity |
| elevation | vec2 | [0,100] | What the lowest and highest sample mean, in metres |
| encoding | string | "rg16" | "rg16": red is the high byte and green the low byte of a sixteen bit height. "r8": the red channel alone |
| chunk | integer | 128 | Cells per chunk edge |
| lods | object[] | see below | `{ range, step }` bands: the chunk is drawn at every `step`th sample while the viewer is within `range` metres. Default `[{700,1},{1600,2},{3400,4},{1e9,8}]` |
| layers | object | | `splat`: location of an RGBA image of weights over the whole extent, red rock, green sand, blue snow, alpha dirt, what remains grass. `grass`, `dirt`, `rock`, `sand`, `snow`: each `{ base, normal }` locations of a tiling colour and normal map |
| tile | number | 6 | Metres per repeat of the fine layers |
| rockTile | number | 9 | Metres per repeat of the rock layer, which is projected along all three axes so cliffs do not stretch |
| blend | number | 320 | Distance at which a layer has faded to its average colour |
| grassTint | color | [1,1,1] | Multiplies the grass layer |
| fade | vec2 | — | `[from, to]` in metres: the ground is increasingly transparent from `from` away from the viewer and gone at `to`, measured to each part of the ground, so the far side of a landscape goes before the near side. Absent, the ground is always whole. A water (§2.4.6) told the same distances (its `terrain.fade`) lays open sea where the ground has gone |
| shader | string | — | The name of a shader (§2.1.6) that draws it in place of the host's own |
| uniforms | object | — | Name to value: the values the shader reads, by the names its manifest gives them (§2.1.6.2) |

Heights are exact only if the image is a plain 8-bit PNG: a height is two bytes, one step of the
high byte is metres of ground, and a picture that has been through a browser's colour handling can
differ in those bytes. The water (§2.4.6) reads the same heights.

The terrain is lit by the scene's first directional light and first ambient light, and fogged as
the scene is (§2.2.22). Rock shows wherever the slope is steep whatever the splat says, and snow
lies only where it is not.

**state**

| Field | Type | Meaning |
|---|---|---|
| loaded | boolean | The height image has been read |
| exact | boolean | The heights were read from the image's own bytes. False means the image was an unusual kind of PNG, or not one, and was read as a picture, which a browser may alter slightly |
| chunks | integer | Chunks in the landscape |
| live | integer | Chunks currently drawn |
| queued | integer | Chunks waiting to change level of detail |
| resolution | vec2 | Samples across and down |
| error | string | Present only on failure |

*Shader.* Its ground is drawn by the shader `ace.terrain` (§2.1.6), of the kind `surface`.

#### 2.4.6 - water

The sea, seen from both sides: a surface at its entity's height, `size` across, made of a grid of
`segments` squares (one huge square would show its error at a shoreline). Above it the colour comes
from the depth of water over the ground, read from the terrain's height image: `shallow` over the
shoals, `deep` beyond, foam where it meets land and rolling in over the shallows, two or three
layers of ripples drifting different ways (the finest fade with distance), the sky reflected as
water reflects it, and a glitter of sun. From below, a bright window of sky about as wide as water's
refraction allows, and beyond it `under`. Both sides take the scene's fog.

| Field | Type | Default | Meaning |
|---|---|---|---|
| size | vec2 | [40000,40000] | |
| segments | integer | 300 | Squares along a side |
| shallow, deep, under | color | | Display-space colours: over shoals, in deep water, and the water as seen from inside |
| layers | object | | `{ a, b }`: two tileable normal maps |
| terrain | object | | `{ height, size, elevation, resolution, floor, center, fade }`: the height image, how wide it is, what 0 and 1 mean, its side in samples, the level of the sea floor past its edge, and the world x, z the image is centred on (default 0, 0). `fade` is `[from, to]`, the same distances as the terrain's own (§2.4.5) |
| terrain2 | object | | A second image of the same kind (`{ height, size, elevation, resolution, center, fade }`) for a second island; the depth of water is read from whichever covers the point, and from the floor level where neither does |
| maps | list | | Up to four more images of the same kind as `terrain2`, for as many more islands; each has its own height image, box, `fade` and, where it fades, its own sheet of open sea. A map is read whether or not its island is in the scene (an island brought in when near, §2.1.5, has its shores in the sea from the first), so the sea is shaded by it from the distance at which the island is fetched |
| shader | string | — | The name of a shader (§2.1.6) that draws it in place of the host's own |
| uniforms | object | — | Name to value: the values the shader reads, by the names its manifest gives them (§2.1.6.2) |

Where land is above the sea, the sea is not drawn: that is how an island stands out of it. Where an
island has a `fade`, the sea takes the island's place as it fades: over the land, the shoals and the
surf round it, the sea is open sea by the time the island is gone, so nothing of its shape is left
to see through to what is behind. The distances are measured from the viewer to the fragment being
drawn, so sea and ground agree at every point.

*Shader.* Its sea is drawn by the shader `ace.water` (§2.1.6), of the kind `surface`.

### 2.5 - Optional Conventions

Conventions for putting a game together, which nothing in a document depends on.

#### 2.5.1 - Folder Layout

This section is a convention, **optional but encouraged**. Nothing in a document depends on it and a
host does not require it; but a game that keeps to it can be understood at a glance, its parts can
be taken to another game, and the places a host looks in by default (the shaders, §2.1.6.1; the
terrain's and the water's pictures when a document names none) are already the right ones. Every
location in a document is relative to the page (§2.1.5), and so to the folder that holds the page,
which holds:

    # the document the page opens: always called game.json
    game.json
    assets/
    	# what belongs to this game alone
    	content/
    		# documents: ACE JSON files (the islands that the game brings in, say)
    		data/
    		# everything else: pictures, sounds, models, fonts, shaders, and the rest
    		resources/
    	# what a game is built on, and what another game could use as it is
    	templates/
    		# one folder to a template, which bears the template's name
    		<name>/
    			# the template's document: the package that a game names by location (§2.1.5)
    			template.json
    			# optional: what the template is, and what a game must provide for it
    			README.md
    			# optional: what the template must be kept with, laid out as above
    			content/
    				data/
    				resources/

The points of it:

- **`game.json` is the name of a game's document, and it stands beside `assets/`.** A host that is
  asked to open a folder opens `game.json` in it.
- **`content/` is the game's own, and `templates/` is not.** Nothing in `templates/` is specific to
  one game, and nothing in `content/` is meant to be taken to another.
- **A template brings what it needs.** A template that points to a sound, a model or a picture keeps
  the file in its own `content/resources/` and names it by its full location from the page
  (`assets/templates/<name>/content/resources/audio/hit.wav`), so its folder can be copied whole
  into another game's `assets/templates/` and work. A game may point to a file in a template's
  content; a template shall not point to a game's.
- **A template's document is a package** (§2.1.5): the game names it by its location,
  `"assets/templates/<name>/template.json"`, as it would any package given as a string.
- **Folders are free beneath `data/` and `resources/`.** The convention names the first two levels
  only; how a game sorts its pictures from its sounds is its own affair.

### 2.6 - Examples

A document written to this protocol, in full.

#### 2.6.1 - A Falling Cube

A cube that falls onto a floor, is lit, and can be pushed with the spacebar.

    {
    	"packages": {
    		"world": {
    			"properties": { "meta": { "data": { } } },
    			"utilities": {
    				"settings": {
    					"properties": {
    						"tags": ["world", "telos-ace"],
    						"data": {
    							"gravity": [0, -9.81, 0],
    							"background": "#101018",
    							"requires": ["physics"]
    						}
    					}
    				}
    			}
    		},
    		"camera": {
    			"properties": {
    				"meta": { "data": { "position": [0, 3, 8] } }
    			},
    			"utilities": {
    				"view": {
    					"properties": {
    						"tags": ["camera", "telos-ace"],
    						"data": { "target": [0, 0, 0], "control": "orbit" }
    					}
    				}
    			}
    		},
    		"sun": {
    			"properties": {
    				"meta": { "data": { "rotation": [-0.9, 0.5, 0] } }
    			},
    			"utilities": {
    				"light": {
    					"properties": {
    						"tags": ["light", "telos-ace"],
    						"data": { "type": "directional", "intensity": 2, "shadow": true }
    					}
    				}
    			}
    		},
    		"floor": {
    			"properties": {
    				"meta": { "data": { "position": [0, -1, 0] } }
    			},
    			"utilities": {
    				"mesh": {
    					"properties": {
    						"tags": ["mesh", "telos-ace"],
    						"data": { "shape": "box", "size": [20, 0.5, 20] }
    					}
    				},
    				"collider": {
    					"properties": {
    						"tags": ["collider", "telos-ace"],
    						"data": { "shape": "auto" }
    					}
    				}
    			}
    		},
    		"crate": {
    			"properties": {
    				"meta": { "data": { "position": [0, 5, 0] } }
    			},
    			"utilities": {
    				"mesh": {
    					"properties": {
    						"tags": ["mesh", "telos-ace"],
    						"data": { "shape": "box", "size": 1 }
    					}
    				},
    				"surface": {
    					"properties": {
    						"tags": ["material", "telos-ace"],
    						"data": { "color": "#c08040", "roughness": 0.8 }
    					}
    				},
    				"collider": {
    					"properties": {
    						"tags": ["collider", "telos-ace"],
    						"data": { "shape": "auto" }
    					}
    				},
    				"body": {
    					"properties": {
    						"tags": ["body", "telos-ace"],
    						"data": { "mode": "dynamic", "mass": 2 }
    					}
    				},
    				"push": {
    					"content": "const s = JSON.parse(state); const k = s.packages.engine.packages.controllers.utilities['keyboard-0']; if (!k || !k.properties.state.pressed.includes('Space')) return; return JSON.stringify({ packages: { crate: { utilities: { body: { properties: { data: { impulse: [0, 6, 0] } } } } } } });",
    					"properties": {
    						"tags": ["script", "telos-ace"],
    						"data": { "language": "js", "mode": "blunt", "output": "patch" }
    					}
    				}
    			}
    		}
    	}
    }
