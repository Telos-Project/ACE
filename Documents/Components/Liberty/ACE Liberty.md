# ACE Liberty

## 1 - Abstract

ACE Liberty is an ACE component protocol: a codified standard for a set of ACE components that ACE
adapters support. It says what a component looks like in a document, which fields it has, what each
field means, and what the player sees and the document can read back as a result.

A document is an APInt document in the form of G-Scene, in which entities stand for packages and
components for utilities, as ACE defines. A game written to this protocol is written once, and an
adapter for any engine renders it; this is ACE's *write once, render anywhere*. In this document a
*host* is whatever an adapter runs in or on (an engine, a browser, a player's machine), and an
*adapter* is what makes a host play a document.

This document is arranged from the ground up. Section 2.1 is the foundations: how a document is
written, what an entity is, how a frame runs, scripts, external packages and shaders. Section 2.2 is
the core components. Section 2.3 is storage, the network and devices. Section 2.4 is the larger
features of an environment: land, sea, clouds and sky. Section 2.5 is the optional convention for
laying a game out in folders, and Section 2.6 is examples.

## 2 - Contents

### 2.1 - Foundations

What the rest rests on: how a document is written, what an entity is and how a frame runs, the one
entity that the runtime keeps for itself, the scripts that give a document its behaviour, how a
world is spread over several documents, and how a game keeps the shaders it draws with.

#### 2.1.1 - Conventions

All ACE component utilities shall have the tag "telos-ace", and their primary tag (index 0 of the
tags list, per APInt §2.2.4) shall determine the type of component they represent.

##### 2.1.1.1 - Components and Content

A utility without the tag is not a component and is ignored by the game entirely. It remains part
of the document, and is therefore readable by scripts, which is how a document carries the things a
scene is made *from* rather than made *of*: maps, tables of monsters and items, quest definitions,
dialogue, saved progress, and any part of a world that outlives the moment being played.

A package containing no component anywhere beneath it is not part of the scene: it is a filing
system, not a place.

The distinction is the document's own, and needs nothing added to APInt to express: the tag marks a
utility as part of the scene, and everything untagged is simply data that happens to be kept in the
same file as the scene that reads it.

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
| rotation | vec3 \| vec4 | [0,0,0] | Length 3 = angles in radians `[x, y, z]`: x tilts about X (pitch), y turns about Y (yaw), z rolls about Z. They are applied yaw first, then pitch, then roll, each about the axes the one before has already turned, so `[0, yaw, 0]` turns on the spot and `[pitch, yaw, 0]` looks up or down along the heading. Length 4 = quaternion XYZW |
| scale | vec3 \| number | [1,1,1] | A single number scales uniformly |
| space | string | "parent" | "parent", "world", "screen", or "camera" |
| enabled | boolean | true | If false, the entity and its descendants are inert and not drawn. See below |
| visible | boolean | true | If false, the entity and its descendants are not drawn but remain simulated |
| anchor | boolean | false | XR only. `true` requests a persistent spatial anchor at this pose. Any other value (an entity may keep a point called `anchor` of its own) is ordinary data and requests nothing |

An entity's `meta.data` may carry any other fields. They have no effect on the scene and are the
document's own: scripts read and write them freely, which is how an entity holds its health, its
kind, its speed, where it is heading, and whatever else the game keeps about it. A name in the table
above is reserved.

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

**Sources.** Wherever a component takes a `source`, APInt 2.1.2 permits a list of locations in
order of preference. Each is tried in turn, on whether it can be reached rather than on what its
file extension suggests, and loading fails only when every candidate has failed. The component's
state records which candidate succeeded. This is how a document that depends on third-party hosts
degrades rather than breaks, and it holds for every component that loads something, not only
models.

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
| query | (the whole component, when `continuous` is false) |

No other field is consumable.

##### 2.1.2.5 - Simulation Stepping

Physics advances in fixed steps of `world.data.step` seconds, never by a frame's measured
duration. Time that passes between frames is carried over and spent in whole steps, with a limit on
how many are taken in one frame so that a stall cannot compound.

The consequence, and the reason for the rule, is that a document is reproducible: the same document
advanced the same number of frames produces the same state, at any frame rate. Documents driven by
the Dynamic Declarative Simulation Pipeline depend on this, since an AI rewriting the simulation
reference must be able to predict the effect of the rewrite.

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
8. The frame is drawn, and the simulation advances by §2.1.2.5.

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

Scripts of the requested phase execute once per frame, in ascending `order`, then in document
order among equal orders. Each script's output is applied before the next script executes, so a
script observes the results of those preceding it in the same frame.

After all scripts have executed, and before changes are applied, the runtime:

1. Discards any content written to a `state` object or to the reserved entity (§2.1.3).
2. Applies and then clears all consumable fields (§2.1.2.4).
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
calls can be made with a structure may also take `input: "object"`: the script's first parameter is
the document itself, and its second the script's path, as a list, and not as text. The script must
not change the document it is given; it answers with a patch (or, for `output: "override"`, a whole
document) as a structure, or as text as before. A language that cannot take one gives `state.error`
("unsupported input") for a script that asks, and the script does not run. A document that uses
only strings runs as it always has.

The document is not turned to text for such a script, nor parsed by it, so the cost of a script no
longer grows with the size of the document it does not read.

A script that changes the document it was given is in error, and what follows from it is undefined:
it may change the document at once, behind the engine's back, which then does not know that it has
changed. An engine may check for it, and the check is not part of the standard's meaning: a script
with `strict: true` (or any such script, where the engine has a way of asking for it) is run
against a copy that cannot be written to, in a form of the language that refuses a write, if there
is one; a write is then an error of that script (§2.1.4.3), recorded in `state.error`, its patch is
discarded, and the scripts after it run. Making the copy costs as much as the document is large,
every time, so it is for finding the fault, and not for leaving on.

##### 2.1.4.6 - Helper Scripts

A script with `helper: true` is not run. Its code is placed before the code of every other script of
the same language, in the order of the helpers (§2.2.18), as one body, so that what a helper
declares (functions, constants) is in scope for the scripts after it, and each script is its own
scope: names declared in one script are not seen by another. Helpers hold what scripts share
(utilities for reading and patching the document, tables), once, and not once in every script.

##### 2.1.4.7 - Script Merging

The scripts of a frame are executed *as if* each were run alone, in the order of §2.1.4.3, with the
document serialised for it, its answer parsed, and the patch applied, all before the next. What an
engine does to make that cheaper is its own, so long as no script can tell:

- The document is serialised once for the scripts that follow one another and change nothing, or
  not at all for those that take objects (§2.1.4.5), and again after a script that has changed it.
- The document is resolved again (§2.1.2) only when a script's patch could have changed a script
  that has still to run: its existence, its code, its `enabled`, `order`, `input` or other data, its
  tags, or what a package says of itself that its contents inherit. A patch that changes the data of
  things that are not scripts does not, and the resolution is made once, after the last.
- A script that has compiled is kept while its code, and that of the helpers before it, has not
  changed.

A script that is added, or whose code changes, during a frame runs, in its new form, from the next.
A script that throws has its error recorded as itself (§2.1.4.3) and the scripts after it run.

#### 2.1.5 - External Packages

A package may be given as a string in place of an object (APInt §2.1.2). The string is a *location*,
and the package it stands for is fetched, by a means the host chooses, and is integrated into the
document in the string's place (APInt §2.1.2), where it stays for as long as the document names it.
This is how a world is spread over several documents, with the parts brought in and sent away as
they are needed: an island is a file; the document says where, and the game plays with the island
that arrives. It is also how what several games share is kept apart from what is each game's: the
player, the interface and the scripts that run them may be a file of their own, which each game
names. The convention below is everything a document and its scripts may rely on; how a location
is read (a file, a network request, a store of packages) is the host's own.

##### 2.1.5.1 - Naming and Releasing

A document names a location by having it as a package. It stops naming it by removing it (a patch
that sets the package to `null`, §2.1.4.2), or by replacing it with another. Nothing else is needed
to bring a part in or to send it away, and no script need call anything to do either: a script
that wants an island present puts its location in the document, and one that wants it gone takes
it out.

A location is requested the first time a document names it. It is *released* when the document no
longer names it: the package it stood for is gone from the document (so that its entities and
components are destroyed as any are that are removed, in the same step) and so is what the host
holds of its state. A location named again after it was released is requested again; nothing from
the first time is kept, so a part that was changed while it was in play comes back as its file has
it.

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
and further string packages (these are requested and released in turn, and are released
along with it). Its aliases are those of the place it stands in, so that two locations
named in different places may hold the same names without meeting.

A package that arrives *is* part of the document, from the frame after its state becomes `loaded`:
in the place of the string there is the package, and scripts that are given the document as a
structure see it as they see any other, read it and patch it. A patch that goes into it changes
the document's copy of it, which lasts for as long as the package does, and is not written back
to the location: the file is what the package is when it arrives, and is not changed by play. For
the same reason a package that is released, and requested again, is what its file says, and not
what it was left as. What is to last past a part (taken items, defeated creatures, an opened
door) belongs in a package that is not named by location, or in the document the player saves.

A path that passes through a package that arrived is a path like any other (APInt §2.1.4): a
document that names a file `midgard` at the root, and whose file has a package `player`, has
`midgard.player`, and `player` is the same element, since the aliases of a path need not be
adjacent.

##### 2.1.5.4 - Timing

A request is answered after the frame that made it, never within it. The first frame that has the
package is a later one, of a number the host decides, and a document shall not suppose a part
present before its state is `loaded`. Releasing is immediate: the frame after the document stops
naming a location, nothing of it remains. Parts to be brought in should be named some distance
before they are needed, and parts to be sent away should be released some distance after they
are not, so that a player who stops at the edge of a distance does not see a part brought in and
sent away on every other frame; a script that does this keeps the distances as two, one to name
at and a longer to release at.

#### 2.1.6 - Shaders

Some of what an adapter's host draws is drawn by a program for the graphics hardware, a *shader*:
the blend of one picture into another by height on a `material` (§2.2.11), the grade of the whole
picture (§2.2.15), the sway of a plant in the wind, and the like. A shader is written in a language
that belongs to a graphics interface and not to ACE, so that one written for one interface cannot
run on another. This section says how a game keeps the shaders it draws with *with the game*, in
its assets, a version of each for every interface it is to run on, so that one document and one
folder of assets are the whole game on every host; and what an adapter does when the shader it
needs is not there.

A document does not name a shader. The component says what is to be drawn (a mix, a grade), and the
*role* of the shader is the host's to know. The roles that ACE defines for the core components
(§2.2) are:

| Role | Drawn by | Kind |
|---|---|---|
| `ace.sway` | `scatter` with `sway`: the bend of a plant in the wind | hooks |
| `ace.skin` | `scatter` with `skin`: ground paint on what stands on it | hooks |
| `ace.dither` | a `mesh` with `dither: true` (§2.2.12): faded by discarding pixels | hooks |
| `ace.mix` | a `material` with `maps.mix`: one picture into another by height | hooks |
| `ace.grade` | `world.post.finish.grade` (§2.2.15): the grade of the whole picture | post |

A component that an adapter provides beyond these has roles of its own, which its entry names.

The kinds are:

- A **surface** shader draws a surface whole: a vertex stage and a fragment stage, with lighting and
  fog and all.
- A **hooks** shader changes what a surface that the host's own material draws would do, at named
  points (a vertex is moved, an albedo is replaced), and so is a few lines at each.
- A **post** shader is run over the finished picture.

##### 2.1.6.1 - Where They Are

A game that brings shaders keeps them in a folder of its assets, `assets/content/resources/shaders/`
(§2.5.1; relative to the page, as every location is). In it is a file `index.json`, which lists the
*manifests*, one for each role the game brings:

    { "shaders": [ "grade.shader.json", "mix.shader.json" ] }

A host reads the index, and each manifest it lists, before the world is shown; this is part of what
the loading cover of `boot` waits for (§2.1.1.2). `boot.shaders` (§2.2.22) names another folder, or
`false` for none. A game with no `index.json` brings no shaders, and a host draws everything with
the shaders it has of its own (§2.1.6.3): the folder is only ever an addition.

##### 2.1.6.2 - A Manifest

A manifest is JSON:

    {
    	"role": "ace.grade",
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
| role | string | — | The role the manifest is for (above) |
| version | integer | — | The version of the role's *interface*: it grows when what a host must bind changes. A host that does not know the version of a role does not use the manifest (§2.1.6.3) |
| kind | string | — | `"surface"`, `"hooks"` or `"post"` |
| interface | object | — | The contract that every variant keeps (below) |
| variants | list | [] | The ways of drawing the role, one for each pair of `backend` and `language` the game has (below) |
| fallback | object | `{ "builtin": true }` | What is done when no variant can be used (below) |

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

**variants**

| Field | Type | Default | Meaning |
|---|---|---|---|
| backend | string | — | The graphics interface the variant is for (below) |
| language | string | — | The language of the files: `"glsl"`, `"wgsl"` or `"gdshader"`, or another that a host declares |
| vertex, fragment | string | — | The files of a `"surface"` or a `"post"` (a post has `fragment` only), as locations relative to the manifest |
| shader | string | — | The file of a language whose shaders are one file (`"gdshader"`), in place of `vertex` and `fragment` |
| hooks | string | — | The file of a `"hooks"` shader (below) |
| source | string | — | The file the variant was *made from*, where one was: a tool may make the variants of a role from a single shader written in a language of its own. A host ignores it; it is for authors, so that a variant that was made can be made again. A variant that a person wrote has none |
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
| builtin | boolean | Draw with the host's own shader for the role. This is the default |
| material | object | Draw with an ordinary material of the host, with this data (§2.2.11), in place of the shader: a flat colour or a baked picture |
| none | boolean | Do not draw what needs the shader |

A host that has a shader of its own for the role always uses it (`builtin`), whatever `fallback`
says; `material` and `none` are for a host that has none (§2.1.6.3, step 4).

##### 2.1.6.3 - Choosing, and Doing Without

A host has a list, in order of preference, of the pairs of `backend` and `language` it can use. For
each role it needs, it goes down that list and takes:

1. The first variant of the manifest, in the manifest's order, for the first pair it prefers that
   the manifest has. If that variant's binary is usable, the binary.
2. If that did not load (the file is missing, or the hardware's compiler refused it, with the error
   kept), the next variant that fits, and so on.
3. When no variant fits or none loads, the manifest's `fallback`.
4. When there is no manifest for the role, or its `version` is not one the host knows, or it cannot
   be read, the host's own shader (`builtin`), which a host shall have for every role it draws, as
   its last resort. A host that cannot draw a role at all (one without custom shaders) uses the
   `fallback` of the manifest, and with no manifest does without the shader as the component's own
   description allows (a surface is drawn in a flat colour).

A host may read the folder only when a role is first needed, so long as the choice is made before
anything that uses it is shown. A host need not support every kind; one that does not use a role of
a kind takes step 4 for it.

The choice is made once, when the shader is first needed, and is not made again unless the
component is made again. A document runs the same whichever is chosen; only how it looks differs.

The component that draws with a shader reports the choice in its state, as `shader`:

**state**

| Field | Type | Meaning |
|---|---|---|
| shader | object | `{ role, level, backend, language, file, error }` |

and `shader` has these:

| Field | Type | Meaning |
|---|---|---|
| role | string | The role |
| level | string | `"variant"` (a variant of the manifest was used), `"binary"` (a binary of one was), `"fallback"` or `"builtin"` |
| backend, language | string | Of the variant used, when `level` is `"variant"` or `"binary"` |
| file | string | The file that was used, when there was one |
| error | string | The first reason for a variant not being used (the compiler's words, or that the file was not found), when one was passed over. Absent when all went well |

##### 2.1.6.4 - Limits

A shader changes how a thing looks and never what it is: it shall not change positions that the
document's physics or queries use, and a host does not read anything back from one.

A shader runs on the hardware of whoever plays, and one that takes too long may stop a frame. A host
that finds that one does (a compile that does not end, a frame that does not) shall give it up for
the next choice and say so in `error`.

A manifest that is wrong in any way (not JSON, a role the host does not know, a variant that names
no files) is passed over and is an `error` of the component that needed it, never a failure of the
document.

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
| look | object | — | `{ bone, neck, range, yaw, pitch, speed, clips }`. After the clip has set the pose of the frame, the figure's head follows the camera. `bone` and `neck` are the ends of the names of the head's and the neck's joints ("head" and "neck"); the way the figure faces is taken from its hips (across from the joint `l thigh` to `r thigh`, turned a quarter, the way chosen once from where the toes, `l toe0` and `r toe0`, lie from the feet, `l foot` and `r foot`; a figure without thighs is read from its feet alone). The joints are brought up to date as the clip has just left them before they are read, and the turn is added to the pose the clip gave, so that nothing builds up from frame to frame. The head is made to point at the viewer (not to move as far as would be needed from the clip's pose: two clips hold the head differently, and a gaze that only added to the clip's pose would jump when the clip changed): the direction it is to point is limited to `yaw` (sideways from the way the figure faces, radians, 1) and `pitch` (up or down, 0.5), eased at `speed` (4) per second, and 85% of the turn to it is made (the neck 40% of that and the head 60%), the share eased in and out with the viewer's coming and going. The axis of the head that points the way it faces is found once. A viewer farther than `range` metres (18), or nearly behind the figure, is not looked at, and the head returns to the clip's; with `clips` (a list of words), the figure looks only while the clip that plays has one of them in its name (`["Idle"]`: a person who walks looks where they go) |
| range | vec2 | — | Sub-range of the clip, in seconds |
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

Presence of the `xr` field is a request to present this camera in an immersive session; absence
means no session is requested. Sessions are never started on their own: whatever entry and exit
control the platform provides is left in place. Where a session cannot be offered the request is
simply not taken up, so the same document runs unchanged on a device with no headset.

While presenting, the headset's pose is reported relative to the document: `pose` is in world space
and `offset` is relative to the camera's entity, so that a document turning about the head has a
value whose frame it can rely on. The document's transform of the camera's entity is where the
viewer is, and locomotion is expressed exactly as it is without a session. In a floor-relative space
the headset measures eye height itself, so a document that raises its camera for a flat view is
responsible for lowering it again while presenting.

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
it is solid, and then released. A document that writes the position every frame writes what the
state said. The body moves after the frame's scripts and before probes are answered (§2.1.2.6), so a
probe sees where the body now is.

**What is solid to it** is what the document already says is solid, near the body and only there:

- ground made of a height grid, while its entity is switched on, as the surface its heights
  describe;
- any mesh whose entity is tagged `solid` or `ground`, as its triangles in the world; one whose
  entity is also tagged `moving` is carried: its shape is made as it is before the mesh's own turn
  and place, and the body is put where the mesh is, every frame, as an `obstacle` is (so a rock that
  drifts and turns is as solid where it goes as it was where it began);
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
controller, a pinch of a tracked hand, and a tap on the screen of a phone. A controller reports it
alongside `trigger`, so that a document binding to `select` needs no second binding for any of the
three. A controller is present whether or not there is a gamepad behind it — a phone in a session
has a ray and a select and nothing else.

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
| target | string | — | Named material slot of a loaded model to override |

Each value of `maps` is either a literal location string or a texture reference of the form
`{ "texture": <element path> }`.

A literal location that names a video file (`.mp4`, `.webm`, `.ogv` or `.m4v`) is a moving picture:
it is played without sound, from the start, and again whenever it ends. It is a map like any other,
so a plane with an unlit material whose base map is a video is a screen. Until the video has a
picture to show, the surface is not shown at all (what is behind it is), and `loaded` is false; if
the video cannot be played the surface stays unshown and `loaded` becomes true, so that a still
picture placed behind it is what is seen.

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
the vertical range, and `segments` the tessellation. The heights come either from a greyscale image
at `source`, or from `content` — as a string, JSON of the form `{ heights, resolution }` where each
height is a number in [0,1]; as a number array, raw RGBA samples whose grid is declared by
`data.resolution`. Columns run along +X and rows along -Z in every form, so the same ground is
described whichever is used, and a document authored against a remote image can be tested against
generated heights.

Numeric heights are used at the precision given. An eight bit image has only 256 levels, which on
a gentle grade is coarse enough to change the slope the surface reports and anything a document
derives from it.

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
| dither | boolean | false | Fade by discarding pixels instead of blending them. A mesh with `dither: true` stays opaque (drawn with the opaque things, writing depth, hidden and shown by the depth test as any solid is), and `opacity` is the share of its pixels that are kept, in a fixed pattern of noise: it needs no sorting against anything translucent, so a thing that fades in front of another translucent surface or its own far side is right from every side. Prefer it for anything that fades out (a place that is going, a body that is falling). Translucency by blending remains right for glass, haze and soft particles, where the thing is meant to be seen through, and is ordered by `order` (below) and by distance within an order |
| order | integer | 0 | Draw layer; see below |

2D sprites are expressed as `shape: "plane"` with a material carrying a `region`. Sprite sheets
animate by patching that region.

**Draw layers.** `order` is the layer of a translucent mesh or text. Within a layer, translucent
surfaces are drawn far to near, measured to the middle of each, which puts a wide panel in front of
text that lies across its corner; a higher layer is drawn later, over every lower one, and only the
surfaces of one layer are sorted against each other. Everything translucent in a world (by default
at 5 to 8) sits below menus (10 to 20) and the heads-up display (30 to 32). An `order` of 10 or more
makes the surface an *overlay*: it is drawn after everything else with its own depth, so a wall
between it and the viewer does not hide it. A heads-up display or menu is an overlay, and may be
placed far from the camera and scaled up, which keeps small position errors far from the world's
origin from showing as shaking. The flat pieces of an overlay (planes, text) are painted in the
order of their `order` and, within one order, from the far to the near, and are not tested against
one another's depth: pieces that are millimetres apart in a world whose numbers are not that exact
(a menu a long way from the middle of a large world) cannot then tilt into one another and cut
across, however far the viewer is from the origin. Loaded models in an overlay do keep their own
depth. (A loaded model in an overlay is drawn with the blended things too, with its depth laid down
first, for the same reason. The flat pieces are drawn with the blended things whatever their
material, since a group draws everything opaque before anything blended and would otherwise put an
opaque picture under a dimming layer of a lower order.)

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

**state**

| Field | Type | Meaning |
|---|---|---|
| alive | integer | Particles currently alive |

#### 2.2.15 - Post-processing

`world.post.finish` is `{ bloom: { threshold, weight, kernel, scale }, fxaa, msaa, grade: {
exposure, saturation, contrast, shadows, highlights, vignette, sharpen } }`: a glow round anything
much brighter than its surroundings and smoothed edges (`fxaa` is a filter over the finished
picture; `msaa`, a number of samples a pixel, or `true` for 4, smooths the edges of everything as it
is drawn, and is not taken on a screen of 1.5 or more pixels to a CSS pixel, where the edges are
fine enough already), then one grading pass (a filmic tone curve in linear light, cool shadows and
warm highlights as RGB multipliers, a vignette, a sharpen, and a little grain). It applies to the
active camera. It is not applied while a camera is presenting in an immersive session. `fog`,
`post`, `finish` and `sky` take effect in place when they alone change, so a document may change
them every frame.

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
| surfaces | string | — | `"all"`: a ray aimed straight down at ground that has a height grid (a landscape drawn from heights) also tests the other ground meshes (a roof, a floor, a bridge), and the higher surface that is nearer the ray's start wins. Without it such a ray is answered from that ground alone, which is much cheaper. Starting the ray just above a head, with `"all"`, finds the floor under a roof and not the roof |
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
the other body, `distance` is how far that lies from the query centre, and `normal` points from that
point back toward the centre — so a document separates two bodies by moving along `normal` by
`radius - distance`. Where the centre lies inside the other body there is no surface direction to
report, and the normal points out through the nearest **side** face, with `distance` negative: how
far in the query has gone along that normal. Answering zero would have a document separate by a
fixed amount however deep it was, and anything moving faster than that per frame would walk through
a step at a time.

An overlap against a mesh that does not move and is not a skinned or repeated model answers for its
triangles, so a building can be walked round, into and under; a skinned or repeated model answers
for its bounding box, which is generous for a long thin shape held at an angle. Scattered instances
answer overlaps only if they carry `collide` (§2.2.17), and answer no ray or pick.

An overlap is answered from the state of the previous frame, so a document is responsible for not
moving further in one step than the body it is moving. Following the nearest face out of something
thin can eject a body through its far side; a document that knows which way it was travelling should
retreat along that instead. The floor of a volume a body is standing inside is usually the nearest
face of all, and answering with it says the way out is downwards, which is no use to anything that
walks: separating vertically belongs to a downward probe, and an overlap answers laterally. A body
that separates along the whole normal will ride up and over whatever it walks into; using only the
horizontal part stops it instead, which is usually what is wanted, and is the document's decision.

An unrestricted query answers for the nearest surface of any kind, which is rarely what a probe
wants: a downward ground probe will otherwise report the underside of whatever the subject is
standing beneath. Tagging the surfaces a probe should accept is how a document expresses the
difference between the ground and the things resting on it.

Tags cannot separate a floor from a roof, because a platform is both: something to stand on from
above and something to walk beneath from below. A probe cast from overhead should therefore ask for
every surface it passes rather than the nearest, by setting `limit` to zero, and the document should
choose among the answers — the highest that is not further above the subject than it could climb.
Nothing overhead should count while the subject is off the ground, or it will be caught on a roof
at the top of a jump. How far above counts as climbable is the same decision as how far up a body's
own volume begins: a body stopped by anything its shape touches cannot rise onto a step its shape is
already resting against, so the step height and the clearance beneath the body are set against one
another or neither works.

`type: "hit-test"` requires an XR session with the "hit-test" feature and ignores origin and
direction, using the session's tracked input ray or viewer pose.

#### 2.2.17 - scatter

Many copies of a few models, read from a table.

`data.table` is a list of locations of a binary file of little-endian 32 bit floats, five to a
record: x, y, z, yaw about +Y and uniform scale, relative to the entity. The table is divided into
square chunks of `data.chunk` metres (default 256). While the viewer is within `range` of a chunk,
the chunk is drawn, and `lods` names the model for each distance band, nearest first, so that a
forest is a few hundred triangles a tree in the distance. A chunk beyond the last range is not
drawn at all.

**data**

| Field | Type | Default | Meaning |
|---|---|---|---|
| table | string \| string[] | — | Locations of the instance table |
| sample | object | — | A table that is a rule, in place of `table`: `{ radius, spacing, seed, origin, inset, clear, scale }`. Over a disc of `radius` metres about `origin` ([x, y, z]), on a grid of `spacing` with each place moved by a random share of it, none within `inset` of the edge nor within `clear` (a half-width, a square hole in the middle), each turned at random and `scale[0]` plus up to `scale[1]` in size; the same every time, from `seed`. The grass of a floating island is a rule of this kind, not a file |
| chunk | number | 256 | Chunk size in metres |
| lods | object[] | — | `{ source, range, merge }` in increasing range; `source` is a list of locations as for a mesh. `merge` (a number above 1, optional): the chunks that want this level are drawn together, as one mesh for each block of `merge` x `merge` chunks, not a mesh to a chunk; for the far levels of a scatter, where a mesh to a chunk is more calls to the graphics card than the view needs. A block is made again when a chunk joins it or leaves it |
| collide | object | — | Makes the instances solid (§2.2.16, §2.2.5). A trunk, `{ radius, height, base }`, as a cylinder in metres at unit scale about each instance's origin, and optionally a `crown`, `{ radius, base, height }`, above it. Scaled with the instance. The entity must carry a tag the query selects |
| align | number | 0 | 0 to 1: how far each instance is leaned from upright to the ground it stands on (1 so that its base lies along the slope; 0.5 half of the way). For things that are wide and flat at the foot (grass), which on a slope would pass through it. Needs ground that has a height grid under it (§2.2.16); where there is none an instance stands upright |
| sway | object | — | Wind. `{ amount, speed, scale }`: the tops of the instances are blown about, by up to `amount` metres, at `speed` radians a second, the swell varying over the ground at `scale` radians a metre. A vertex moves in proportion to the square of its height above its instance's origin (full at half a metre and over), so the roots stay put. Done where vertices are placed, so it costs nothing per instance |
| skin | object | — | `{ base, tile, desaturate, shade, tint, soften, blend }`: the instances are painted, whatever their models carry, with the picture `base`, laid on in the world from three directions so that it runs on from one instance into the next and into the ground, `tile` metres to the repeat (default 8), drained of `desaturate` (0.4) of its colour and multiplied by `shade` (1) and by `tint` (a colour, white: to match what lights the ground); their own relief and shine are dropped and their surface normals are turned `soften` (0.35) of the way toward straight up, so that they are lit as smoothly as the ground is; and, as the ground's own rock does, fading over `blend` metres (340) to the picture's average colour with distance, so that rocks laid over a mountain belong to it |
| lit | string | — | `"up"`: the back of a surface is lit as its front is, as foliage that faces the sky whichever side is seen. Otherwise a surface seen from behind is lit as a back |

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
| cube | boolean | false | Treat as a cubemap. A location in `source` is the common prefix of six face files (`_px _py _pz _nx _ny _nz`, `.jpg`), or one file that is a cube in itself: a Radiance `.hdr` (an equirectangular panorama, the middle of which is the way a view looks at first, `-z`), or a Babylon `.env` (a prefiltered environment, of which the sharpest level is the cube). Each location in a list of sources is tried in turn, and the first that can be read is the cube. An adapter reads the formats it can and reports (`error`) those it cannot; it may keep a high-dynamic-range picture as 8-bit colour (what is brighter than the screen rolled off), and a game must not depend on the range beyond it. A cube made of a panorama has faces 512 pixels wide |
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

Scene-wide settings. Exactly one per document, in the root entity. Ignored elsewhere.

**data**

| Field | Type | Default | Meaning |
|---|---|---|---|
| gravity | vec3 | [0,-9.81,0] | Omit or set null to disable physics simulation entirely |
| background | color \| reference | [0,0,0,1] | Pure black (`#000000`) unless the document says otherwise, in every adapter: what is behind everything, with no sky or colour given, and where a sky could not be made, is black and never an engine's own default colour. A color, or `{ "texture": <path> }` referencing a cube texture, which becomes the sky and the environment. It follows the document: a patch that names another cube texture (both loaded, neither made again) gives the world the other sky and the other light, at once. The sky is scenery and never answers a query. A background whose alpha is zero shows nothing at all, which is what an augmented session needs: the camera passthrough shows wherever the document has drawn nothing. The same document on a screen shows black |
| horizon | number | 1000 | Sky radius |
| ambient | color | [0,0,0] | Ambient light contribution |
| fog | object | — | `{ color, near, far }` for a linear fog, or `{ color, density }` for an exponential-squared haze. A fog colour is a display colour: it is mixed in after the gamma curve |
| sky | boolean | true | False hides the sky (a viewer under water), leaving the fog's colour behind everything |
| post | object | — | `{ exposure, contrast, tonemap, vignette }`, grading every material that takes part in the scene's image processing; `tonemap` is `"aces"` or absent. See also §2.2.15 for `finish` |
| step | number | 1/60 | Fixed physics timestep; see §2.1.2.5 |
| substeps | integer | 1 | Physics solver substeps per step |
| requires | string[] | [] | Required capabilities: "physics", "xr-vr", "xr-ar", "audio", "hands" |
| physics | string | — | "character" asks for the collision support that `character` components (§2.2.5) need. A document names a capability, never an engine. Where it cannot be supplied, `character.state.available` is false, and the document should move itself as it would without it |
| boot | object | — | How the game presents itself while it starts: `{ title, shaders, fonts: [{ family, src, weight }], loading: { title, status, percent, ready, background, color, muted, track, bar, titleFont, bodyFont, minimum, timeout, warm, done, start } }`. `title` is the window's title. `shaders` is where the game's shaders are (§2.1.6.1): a location of a folder, or `false` for none; by default `assets/resources/shaders/`. `fonts` are loaded before the world is made, so that text drawn in them uses them. `loading` is a cover shown until the world is made, with its own title, colours and fonts (and, when the world is made, for up to `warm` seconds more, 6 if it is not given, while the shaders of everything that can be drawn are built: otherwise each is built, with everything stopping for as long as it takes, the first time its surface is seen); when `start` (a string) is given, the cover does not go when the world is made: it shows a button with that text, and goes when it is clicked (a page that has not been clicked or pressed cannot play sound, and a world that began without a click would be silent), with `done` (default none) shown in place of `ready` over the button; the status reads `status`, a colon, and `n of m.` (or, when `percent` is true, the share done as a whole number, rounded down, such as `42%`) until the world is seen to be ready, then `ready` for good (it does not go back); when absent, the game just starts |
| origin | reference[] | — | An entity, named as a path, that the view is measured from. Where the world is far larger than the numbers a display can hold, every entity at the top of the document is drawn at its position *minus* that entity's position, so that whatever is near the viewer is drawn precisely wherever it is. Positions in the document are unchanged, and are kept as full-precision numbers. Absent, nothing is moved |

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

#### 2.3.1 - capture

The machine's own microphone, camera or screen, taken into the document. Where `socket` (§2.3.6)
sends them to another machine, `capture` keeps them here: a document can show the player's camera on
a surface, play the player's microphone, read how loud it is, take a picture from it, and record
from it; and what it records is data, which the document can send over `http` (to something that
makes the words out, say), keep in `storage` or play again.

The machine asks the player before it opens the microphone, camera or screen, and shows that it is
in use for as long as it is. A player who says no leaves `state.status` `"failed"` with `error`
`"denied"`.

**data**

| Field | Type | Default | Meaning |
|---|---|---|---|
| source | string | — | `"microphone"`, `"camera"` or `"screen"` (what the machine offers). Without one, nothing is opened |
| device | string | — | Part of the name of the device to prefer, where the machine has several; for `"camera"`, `"user"` or `"environment"` for the way it faces. The machine opens what it has where none fits |
| size | vec2 | [640,360] | For `"camera"` and `"screen"`: pixels asked for; the machine may give less (`state.size`) |
| fps | number | 24 | For `"camera"` and `"screen"`: pictures a second asked for |
| rate | number | 16000 | For `"microphone"`: samples a second asked for, which is the rate of a recording; the machine may use another and says which in `state.rate` |
| echo | boolean | true | For `"microphone"`: take out of what is heard what the machine itself is playing, where it can (`state.echo` says whether it does) |
| noise | boolean | true | For `"microphone"`: suppress steady background noise, where it can |
| limit | number | 30 | The most seconds one recording may last; it ends by itself there |
| record | boolean \| number | — | *Consumable.* Begin recording; a number is the seconds to record before it stops of itself (up to `limit`) |
| stop | boolean | — | *Consumable.* End the recording |
| snapshot | boolean \| string | — | *Consumable.* For `"camera"` and `"screen"`: a picture of what is seen now, delivered to `state.snapshot` as a data URL, a PNG, or a JPEG for `"jpeg"` |
| revision | integer | 0 | Changing it asks the machine for the device again (after a refusal, or to change `device`), and clears `snapshot` and `clip` |
| enabled | boolean | true | False lets the device go (the machine's sign that it is in use goes with it) and keeps the component |

**state**

| Field | Type | Meaning |
|---|---|---|
| supported | boolean | The machine can capture this `source` |
| status | string | `"asking"` while the player is being asked; `"live"`; `"idle"` when `enabled` is false or there is no `source`; `"failed"` (its `error` says why). Absent until the first attempt |
| error | string | Present only when `status` is `"failed"`: `"denied"` (the player or the host did not allow it), `"nodevice"` (there is none), `"unsupported"`, `"busy"` (another program has it), or the host's own words |
| size | vec2 | What the machine is giving, for `"camera"` and `"screen"` |
| fps | number | The same, pictures a second |
| rate | number | The same, for `"microphone"`: samples a second |
| echo | boolean | Whether echo is being taken out |
| level | number | For `"microphone"`: how loud it is now, 0 to 1 (the root mean square of the last tenth of a second, as a fraction of the loudest there can be) |
| recording | boolean | A recording is being made |
| clip | object | The last recording made: `{ mime, data, duration, bytes }`. `data` is base64. For `"microphone"`, `mime` is `"audio/wav"`: the sound as it was, 16-bit, one channel, at `state.rate`, to be sent on as it is. For `"camera"` and `"screen"` it is the machine's own coded video (`"video/webm"` or `"video/mp4"`), without sound. It stays until the next is made or `revision` changes |
| snapshot | string | The last picture asked for, as a data URL. It stays as `clip` does |
| captured | integer | How many pictures and recordings have been made since the document began. It changes with each, so that a document can tell a new one has come |

**As a location.** The location of what a capture takes in is `stream:` followed by the path of the
entity that has the capture (`stream:player.eyes`; there is no `#` and no name, as there is for what
`socket` receives). It is a location of a sound or a picture wherever a component takes one: an
`audio` whose `source` it is plays the microphone (from its entity, if it is `spatial`), a `texture`
shows the camera or the screen, and a `socket` stream can send it (§2.3.6, `source`).

#### 2.3.2 - command

A command run on the machine, and what it printed. It is only offered where the game runs as a
program on a desktop (the host is not a web page): a browser cannot run commands, and where there is
no way to run one, `state.available` is false and the command *fails* (`status` `"failed"`, `error`
`"unavailable"`) without anything having been run.

It is made once, when the component first appears in the document, and again each time `revision`
changes; a change to any other field does nothing by itself, and a command that is still running
when a new one is made is stopped (ended as the host ends a process; what it had printed is lost)
before the new one begins.

The command is *asynchronous*. It is begun after the frame that made it, never within it (§2.1.5.4),
the document goes on running while it works, and `state.status` says where it is: `"pending"` from
the frame after it was made until it has ended, then `"complete"` or `"failed"`. A document shall
not suppose output before `status` is `"complete"`. While it is pending `result` is absent, and the
result of an earlier command is removed on the frame a new one is made. A command that ran and ended
with a non-zero exit code *completed*: its `code` says so. `"failed"` is only for a command that
could not be run to an end (it was not found, the host or the player refused it, it was given up
after `timeout`).

**data**

| Field | Type | Default | Meaning |
|---|---|---|---|
| command | string | — | What to run. Without `args` it is a command line, given whole to the machine's shell (`sh -c` where there is a Unix shell, `cmd /c` on Windows), so that pipes, redirection and the shell's own words work. With `args` it is the name of a program, run directly with no shell, and nothing in `args` is read by one |
| args | string[] | — | The arguments of a program run directly |
| cwd | string | — | The directory to run it in. The game's own folder if absent |
| env | object | {} | Variables (names to strings) added to the machine's, for this command only |
| stdin | string | — | Text given to the command's input, which is then closed. If absent, its input is closed at once |
| timeout | number | 60 | Seconds it may run. After that it is stopped and the command has failed with `error` `"timeout"`; `0` is no limit |
| encoding | string | "text" | `"text"` (what it prints is read as UTF-8) or `"base64"` (for output that is not text) |
| revision | integer | 0 | Changing it runs the command again |
| enabled | boolean | true | False keeps the component without running it; one that is running is stopped |

**state**

| Field | Type | Meaning |
|---|---|---|
| available | boolean | The machine lets a document run commands (false in a browser) |
| status | string | `"pending"` while it is made and has not ended; `"complete"` when it ended by itself, whatever it exited with; `"failed"` when it could not be run to an end. Absent until the command is first made (`enabled` false, or no `command`) |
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
few megabytes), and when it does, says so by `truncated: true` in `result`. A command is run with
the authority of the player who is playing, and a document that runs one is running code on that
person's machine: a host shall run a command only from a game the player has chosen to open from
their own machine or has allowed to, and may ask before each command, or before the first. A
document shall not build a command from text it did not write (a name the player typed, a line from
the network) without making it safe for the shell, or it shall give `args` and no shell. A refusal
is a failed command with `error` `"refused"`; nothing is run.

#### 2.3.3 - http

A request to the network, and what came back. It is made once, when the component first appears in
the document (a component that is switched off with `enabled: false` is not there until it is
switched on), and again each time `revision` changes; a change to any other field does nothing by
itself, so that a document can prepare a request over several frames and send it when it is ready. A
new request is made from the data as it is then, and a request that is still waiting is abandoned
for it (its answer, if it comes, is thrown away).

The request is *asynchronous*. It is answered after the frame that made it, never within it
(§2.1.5.4), and the document goes on running while it waits. `state.status` says where it is:
`"pending"` from the frame after the request is made until it is answered, and then `"complete"` or
`"failed"`. A document shall not suppose a response present before `status` is `"complete"`. While
it is pending (and when the component has not yet been seen by the runtime) `response` is absent,
and the response of an earlier request is removed on the frame a new one is made.

Every part of the request is the document's to say: where it goes, by what method, with what headers
and with what body. The response comes back whole: its address, its status, its headers and its
body. An answer of any HTTP status (404, 500) is a completed request, and its `status` is that
number: `"failed"` is only for a request that got no answer at all (no network, a refusal by the
host, a timeout, an address that cannot be read).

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

What a machine allows is its own: a page in a browser is held to what the page's origin and the
server's cross-origin rules (CORS) permit, and a refusal is a failed request with `error`
`"refused"` or `"network"` as the host reports it. A host may ask the player before a document
reaches an address it was not loaded from. A document shall not suppose that it can read an address
that its own origin could not.

#### 2.3.4 - listen

The player's speech, as text. The machine listens through the microphone and, each time the player
has said something and it is understood, puts the words in `state.transcript`, so that a document
can answer: speech, said back by `speech` (§2.3.7), by an `audio` (§2.2.2) or by a person on the
network (§2.3.3), is what turns this into a conversation. How the words are made out, in which
languages and how well, belongs to the machine the game runs on, as the voices of `speech` do; a
game written for it shall not suppose that what it hears is right, nor that it is heard at all
(`state.supported`).

The machine asks the player before it listens, and shows that the microphone is in use for as long
as it is. Where the words are made out, on the machine or by a service that the machine sends the
sound to, is the machine's; a machine where `state.supported` is false has no recognition, and a
game for more than one kind of machine gives the player another way to say it, as it does for any
input a machine lacks.

**What it hears of itself.** The microphone hears what the machine plays, and a document that has
voices of its own would take them for the player. The document keeps its own voice out: it sets
`mute` while anything of its own is being said (`speech.state.speaking`, `audio.state.playing`) and
for a moment after, and a document that is careful too throws away what it hears that is only what
it has said. A machine may do more (cancel the echo, tell the voices apart) but a document shall not
suppose that it does.

**data**

| Field | Type | Default | Meaning |
|---|---|---|---|
| lang | string | "en" | The language that is listened for (a language prefix, as `speech.lang` is: "en", "de", "en-GB") |
| interim | boolean | false | Also put what is being said, before it is finished, in `state.partial` |
| mute | boolean | false | True stops listening (the machine lets the microphone go, and what was being said and not yet understood is thrown away); false begins again. Neither is instant: a machine may take a moment to start |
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

A standing connection to a device that is joined to the machine, as `socket` (§2.3.6) is to another
machine: a serial port, a Bluetooth device, a USB device, a HID device or a MIDI port. Messages go
both ways as they are ready, and the document reads and writes them through data and state, with no
callback and no event. A microphone or a camera is not this, it is `capture`; a gamepad is one of
the controllers (§2.2.7). What differs from one kind of device to another is what a message is
addressed to and how the device is opened, and `transport` says which kind it is.

The player chooses the device. When the connection is begun the machine shows the player a list of
the devices that fit `filter` and the player picks one, or declines; a document cannot name a device
and have it opened unasked. The machine shows that a device is in use for as long as it is, and asks
when the player has acted (a request made before that waits for it). A machine may keep a choice and
not ask again; a program may be allowed to open what `filter` names without asking.

**Opening.** The connection is begun when the component first appears in the document, and again
each time `revision` changes (the old one is closed first), asynchronously and in the way of §2.3.3:
after the frame that made it, never within it. Messages go out through `outbox`, with `id`s that
grow, and come in through `state.inbox`, acknowledged by `ack`, exactly as under §2.3.6 (`outbox`,
`packs`, `ack`, `inboxLimit`, `receive` and `reconnect` mean what they mean there, and so do the
kinds `"text"`, `"json"`, `"binary"` and `"packed"`; a reconnect opens the device that was chosen,
without asking again where the machine can).

**data**

| Field | Type | Default | Meaning |
|---|---|---|---|
| transport | string | "serial" | `"serial"` (a serial port: a cable, a USB adapter, a Bluetooth serial profile), `"bluetooth"` (Bluetooth Low Energy: services and characteristics), `"usb"`, `"hid"` (human interface devices: reports) or `"midi"` (MIDI ports) |
| filter | object[] | [] | What the list the player chooses from is made of: a device that fits any one of them is in it, and with none every device of the kind is. Each, by `transport`: `"serial"` `{ usbVendorId, usbProductId }`; `"bluetooth"` `{ name, namePrefix, services }` (`services` are UUIDs, 16-bit numbers or the standard names, such as `"battery_service"`); `"usb"` `{ vendorId, productId, classCode }`; `"hid"` `{ vendorId, productId, usagePage, usage }`; `"midi"` `{ name }` (part of a port's name) |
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

An `inbox` entry is `{ seq, kind, data, at, from }`, as for `socket`, and `from` says where it came
from: `"service/characteristic"` for `"bluetooth"`, `"endpoint:n"` for `"usb"`, `"report:n"` for
`"hid"`; `"serial"` and `"midi"` have none. A MIDI input is one message to an entry; a serial one,
with `framing` `"none"`, is whatever arrived together.

**state**

| Field | Type | Meaning |
|---|---|---|
| available | boolean | The machine can open this `transport` |
| status | string | `"choosing"` while the player is picking a device; `"connecting"`; `"open"`; `"closed"` when a connection that had opened has ended; `"failed"` (its `error` says why); `"waiting"` between a failure or a close and the next try of `reconnect`. Absent until the first attempt (`enabled` false) |
| revision | integer | The revision the state is of |
| error | string | Present only when `status` is `"failed"` or a close was not clean: `"unavailable"` (the machine cannot open this `transport`), `"refused"` (the player declined, or the host did not allow it), `"nodevice"` (none fits `filter`), `"busy"` (another program has the device), `"lost"` (the device went away: unplugged, out of range), `"invalid"` (the data does not make a connection), or the host's own words |
| device | object | The one chosen: `{ name, id }`; `id` is the machine's own name for it, which it keeps the same from one visit to the next where it can |
| services | string[] | For `"bluetooth"`: the services the device was found to have, of those the document may use |
| attempts | integer | Tries made since the connection was last `"open"` |
| sent, refused, inbox, dropped, queued | | As for `socket` (§2.3.6) |

**What a machine allows is its own.** A page can reach a serial port, a Bluetooth device, a USB or
HID device or a MIDI port only where its browser offers that (not every browser offers each), only
from a page that is served securely, and only for the device the player chooses; `state.available`
is false elsewhere, and a game that needs a device says so and gives the player another way, as it
does for any input a machine lacks. A program may be allowed more. Whatever comes in from a device
is as safe as the device is.

#### 2.3.6 - socket

A standing connection to another machine, over which messages go both ways as they are ready, and
over which sound and pictures may be sent and received as well. Where `http` (§2.3.3) is a question
and its answer, a socket stays open: a game's own messages (positions, chat, events) and a live
voice or video are all on the one connection, and the document reads and writes them through data
and state like everything else, with no callback and no event.

It works the same where the game runs in a page and where it runs as a program. What differs is only
which `transport` the machine can offer (`state.available`), and a document that asks for one that
it cannot is told so, and not left waiting.

**Opening.** The connection is begun when the component first appears in the document, and again
each time `revision` changes (the old connection is closed first, with code 1000). A change to any
other field does not reconnect. It is asynchronous in the way of §2.3.3: it is begun after the frame
that made it, never within it, and `state.status` says where it is.

**Messages go out through `outbox`.** A script cannot call anything, so it puts what it wants sent
in `outbox`, a list of messages each with an `id`; the runtime sends those whose `id` is greater
than `state.sent`, in order of `id`, the frame after they appear, and sets `state.sent` to the
greatest it has handed to the connection. A message is not removed by the runtime (the authority
rule, §2.1.1.2): the document takes sent ones out when it likes, and one that is still there is not
sent twice. Messages that are put there while the connection is not `"open"` wait, and go when it
opens (and a document that does not want old ones sent after a reconnect takes them out). `id`s only
ever grow: a message whose `id` is not greater than the one before it in the list is not sent and is
counted in `state.refused`.

**Messages come in through `state.inbox`.** Each that arrives is added to the end of `state.inbox`
with a `seq` that grows by one from 1 for the life of the component (it does not start again on a
reconnect). The document says what it has dealt with by writing `ack`, the greatest `seq` it has
read; the runtime drops everything up to it, the frame after. So a script reads `inbox`, acts on
every entry with `seq` greater than the `ack` it last wrote, and writes the new `ack`. Entries that
are not acknowledged stay, up to `inboxLimit`; past that the oldest are dropped, and `state.dropped`
counts them, so a document that stops reading loses messages and not memory.

**data**

| Field | Type | Default | Meaning |
|---|---|---|---|
| url | string | — | Where to connect. For `"websocket"` and `"peer"`: `ws://` or `wss://` (or `http(s)://`, read as the same). For `"tcp"` and `"udp"`: `tcp://host:port` or `udp://host:port`. Without one, nothing is opened |
| transport | string | "websocket" | `"websocket"` (every machine); `"tcp"`, `"udp"` (only where the game is a program; see `state.available`); `"peer"` (a direct connection between players, made by the means below) |
| protocols | string[] | — | Sub-protocols asked for, in order of preference (a WebSocket's). The one the other end chose is in `state.protocol` |
| headers | object | {} | Header names to values sent when the connection is made, where the transport has them (a native WebSocket does; a page's does not, and these are named in `state.ignored`) |
| framing | string | "length" | For `"tcp"` only, which has no messages of its own: `"length"` (each is sent behind four bytes, big-endian, of how long it is), `"line"` (text, each ended by a line feed) or `"none"` (what arrives is delivered as it arrives, in pieces, and what is sent is sent as it is) |
| outbox | object[] | [] | Messages to send (above): `{ id, kind, data, delivery, key, ttl, pack }`. `kind` is `"text"` (`data` is the text, sent as UTF-8), `"json"` (`data` is any value, sent as its JSON text), `"binary"` (`data` is base64 of the bytes) or `"packed"` (`data` is a list of values, `pack` names how they are laid out: see *Compact messages*). `delivery`, `key` and `ttl` are explained under *Delivery*; `delivery` defaults to `"reliable"` |
| packs | object | {} | Layouts for compact messages, by name: `{ name: { tag, format } }` (see *Compact messages*) |
| ack | integer | 0 | The greatest `seq` of `state.inbox` that the document has read (above) |
| inboxLimit | integer | 256 | The most unacknowledged messages kept |
| reconnect | object | — | `{ delay, backoff, max }`: when the connection ends or fails to open, try again after `delay` seconds (default 1), each time `backoff` times as long as the time before (default 2, up to 30 seconds), at most `max` times (0 or absent, no limit). Absent: do not reconnect |
| heartbeat | number | 0 | Seconds between pings, if above zero (the connection's own ping where it has one, else a message of the runtime's own that the other end need not understand: an empty text message); the time a round trip took is in `state.latency`. A connection that answers nothing for three beats is closed (code 4000) |
| streams | object[] | [] | Sound and pictures sent and received over this connection (below) |
| receive | object | {} | What to do with what arrives: `{ json }`, `json` true (the default) parses a text message that is a JSON object or list into `kind` `"json"`, and false leaves it `"text"`. A text that does not parse stays text |
| room | string | — | For `"peer"` only: the name of the room to join (below) |
| ice | (string \| object)[] | [] | For `"peer"` only: the servers that help two players behind routers to reach each other: each is the address of a STUN server (`"stun:host:3478"`) or `{ urls, username, credential }` of a TURN server. With none, players on the same network and those that can be reached directly connect, and others do not |
| revision | integer | 0 | Changing it opens the connection again |
| enabled | boolean | true | False closes the connection (code 1000) and keeps the component |

**state**

| Field | Type | Meaning |
|---|---|---|
| available | boolean | The machine can open this `transport` |
| status | string | `"connecting"` from the frame after the connection is begun; `"open"`; `"closing"`; `"closed"` when a connection that had opened has ended (its `code` and `reason` say how); `"failed"` when one could not be opened (its `error` says why); `"waiting"` between a failure or a close and the next try of `reconnect`. Absent until the first attempt (`enabled` false, or no `url`) |
| revision | integer | The revision the state is of |
| error | string | Present only when `status` is `"failed"` or a close was not clean: `"unavailable"` (the machine cannot open this transport), `"refused"` (the host or the player did not allow it, or the other end did), `"network"`, `"timeout"`, `"invalid"` (the data does not make a connection), or the host's own words |
| code, reason | integer, string | How a connection that ended did so (a WebSocket's close code and reason; for others 1000 for an end by either side's choice, 1006 for one that was lost) |
| protocol | string | The sub-protocol agreed, if there was one |
| attempts | integer | Tries made since the last time the connection was `"open"` (0 when it is) |
| sent | integer | The greatest `outbox` `id` handed to the connection |
| refused | integer | Messages not sent for an `id` that did not grow |
| inbox | object[] | Messages arrived and not acknowledged: `{ seq, kind, data, delivery, at, from, pack }`. `kind` is `"text"` (`data` is the text), `"json"` (a text that is JSON, parsed when `receive.json` is true, the default: `data` is the value), `"binary"` (`data` is base64) or `"packed"` (`data` is the list of values and `pack` is the name of the layout). `delivery` is how it came (`"reliable"` or `"unreliable"`). `at` is the time on `time.state` that it arrived. `from` is the peer's id, for `"peer"`; absent otherwise |
| dropped | integer | Messages lost for want of room in `inbox` |
| queued | integer | Bytes handed to the connection and not yet sent on by it (a document that sends faster than it goes can see it grow, and wait) |
| delivery | string[] | What the connection can do: `["reliable"]`, `["unreliable"]` or `["reliable", "unreliable"]` (see *Delivery*) |
| maxMessage | integer | The most bytes an `"unreliable"` message may be (see *Delivery*). Absent when the connection has no unreliable delivery |
| lost | integer | Unreliable messages that were not sent: ended their `ttl` waiting, or were taken by a later one with the same `key` |
| latency | number | Seconds a round trip took at the last heartbeat. Absent without one |
| ignored | string[] | Names of `headers` that were not sent. Absent when none |
| streams | object[] | One for each of `data.streams`: `{ name, status, level, size, bitrate }` (below) |
| peers | object[] | For `"peer"`: who is in the room: `{ id, status }` where `status` is `"connecting"`, `"open"` or `"closed"` |
| self | string | For `"peer"`: this player's own id in the room |

**Delivery.** A message is *reliable* (`delivery` `"reliable"`, the default): it arrives, once, in
the order it was sent, which is what chat, trades and the commands of a game need, and which costs
time when the network loses something, since everything behind it waits for it. Or it is
*unreliable* (`"unreliable"`): it is sent once and is let go if it is lost, and one sent after it
may arrive before it; that is what a position that will be sent again in a tenth of a second needs,
since an old one is of no use and a new one should not wait behind it. What a connection can do is
in `state.delivery`:

| `transport` | reliable | unreliable |
|---|---|---|
| `"websocket"` | yes | no |
| `"tcp"` | yes | no |
| `"udp"` | no | yes |
| `"peer"` | yes (an ordered, reliable data channel) | yes (a second data channel that is unordered and does not resend) |

A message is sent in the way it asks for where the connection can, and where it cannot: an
unreliable message on a connection that has only reliable delivery is sent reliably (it is better
late than lost, and a document that wants it lost can read `state.delivery`), and a reliable message
on a connection that has only unreliable delivery is not sent and is counted in `state.refused`. An
unreliable message may be no more than `state.maxMessage` bytes (1 200, so that it fits in a packet;
a native host may allow more and says so), and a longer one is refused in the same way. Each message
may also have:

- `key` (string): of the unreliable messages that are waiting to be sent, only the last of those
  that have the same `key` is sent, and the earlier ones are counted in `state.lost`. A document
  that sends where the player is, every frame, with `key` `"pos"`, never sends more than the
  connection can carry, and never an old position behind a new one.
- `ttl` (seconds): an unreliable message that has waited this long without being handed to the
  connection is not sent, and is counted in `state.lost`. Without it, it waits as long as a reliable
  one.

`id` has the meaning it had under *Messages go out through `outbox`*: an unreliable message is
*handed over* in order of `id`, and what happens to it after that is the network's. `state.sent`
includes it. Over `"udp"` each message is one datagram.

**Compact messages.** A text message that is JSON is easy to write and costs a great deal of room; a
game that sends a hundred positions a second sends them in bytes. A *pack* is a layout for a message
of bytes, so that the document writes and reads lists of numbers and the runtime makes and reads the
bytes. `packs` names them: `{ tag, format }`, where `tag` is an integer from 0 to 255 and is the
first byte of every message of that layout (it is how a receiver tells which layout one is: no two
packs of one component have the same `tag`), and `format` is a list that says what follows, all
numbers big-endian:

| Format | Is |
|---|---|
| `"B"`, `"b"` | An unsigned, a signed, 8-bit integer |
| `"H"`, `"h"` | An unsigned, a signed, 16-bit integer |
| `"I"`, `"i"` | An unsigned, a signed, 32-bit integer |
| `"f"`, `"d"` | A 32-bit, a 64-bit, floating-point number |
| `"?"` | A truth, in a byte |
| `"s"` | Text: two bytes (unsigned) of how many bytes of UTF-8, then them |
| `"y"` | Bytes: two bytes (unsigned) of how many, then them (in `data` it is base64) |
| a number ending in `/n` | An integer of one of the sizes above, `"h/100"`, that is divided by `n` when it is read and multiplied by it, and rounded, when it is written: a number with a fixed number of places, in less room than a float (`"h/100"` is a metre to a hundredth and a range of ±327 m) |
| a list as the *last* item | A record, itself a format, that is repeated to the end of the message: `["B", ["H", "h/100", "h/100"]]` is a byte and then as many triples as fit |

A message is sent with `kind` `"packed"`, `pack` naming the layout and `data` the values, in order,
flat (the records of a final list follow one another in `data`: `[3, 17, 120.5, -4.25, 18, 99, 7.5]`
is a 3 and two records of three). The number of values, and each one's fitting its type (a text
where a number goes, an integer out of range), is checked, and a message that does not fit is not
sent and is counted in `state.refused`. A message that arrives as bytes whose first byte is the
`tag` of a pack is delivered as `kind` `"packed"` with `pack` and `data` the values read back
(records flat, as they were written); one that is shorter than its layout is not delivered and is
counted in `state.dropped`. A binary message whose first byte is no tag stays `"binary"`. When
`streams` is not empty (below) the byte that tells a stream's chunk from a document's message (`0`,
a document's) comes first and the `tag` after it, and a pack's layout is in the bytes that follow,
unchanged.

**Sound and pictures.** A document that wants to send or receive live sound or pictures lists them
in `streams`; each is `{ name, direction, kind, source, bitrate, size, fps, channel }`:

| Field | Meaning |
|---|---|
| name | What it is called in the document, and in the location that names it (below). Unique among the streams of one direction: a game sends a `"voice"` and receives the `"voice"` of the others |
| direction | `"send"` or `"receive"` |
| kind | `"audio"` or `"video"` |
| source | For `"send"`: `"microphone"`, `"camera"`, `"screen"` (what the machine offers; the player is asked first and may say no, and the machine shows that it is in use for as long as it is), or the location of a sound (`audio`, §2.2.2) or of a picture or video that the document already has, so that a game can send what it plays. Absent for `"receive"` |
| bitrate | Bits a second to aim for (default 32 000 for sound, 800 000 for pictures). The machine may use less |
| size | `[width, height]` of pictures to send (default [640, 360]); the machine may send less |
| fps | Pictures a second to send (default 24) |
| channel | An integer 1 to 255 that tells this stream from the others on the wire (default: its place in the list, from 1). The two ends must agree on it for `"websocket"`, `"tcp"` and `"udp"`; for `"peer"` it is given by the connection's own track and is not needed |

How a stream is coded is the machine's; a game that is to be played on more than one kind of machine
uses only the codecs they share, which are Opus for sound and VP8 or H.264 for pictures, and a
machine that cannot make or play one says so in `state.streams` (`status` `"unsupported"`) and does
not guess.

*Over a plain connection* (`"websocket"`, `"tcp"` or `"udp"`) the stream is carried as binary
messages. When `streams` is not empty, every binary message on the connection, the document's own as
well, begins with one byte that says which kind it is: `0` is a message of the document's (the rest
is `data`), and `1` is a chunk of a stream, and then follow one byte of `channel`, one byte of flags
(bit 0 set: a picture that a decoder can begin from; bit 1 set: the last chunk of a frame), four
bytes, big-endian, of milliseconds on the sender's own clock, and the coded bytes. Text messages
carry no such byte and are never a stream's. A server that only passes messages on (a relay) needs
to look at nothing but this first byte, and at the channel if it chooses who gets what. A chunk that
arrives for a channel that is not listed is dropped.

*Over `"peer"`* the machines are joined to each other directly by the means a browser calls WebRTC,
which is what makes the delay small enough for a conversation: the sound and pictures go on tracks
and the document's own messages go on a reliable, ordered data channel. The `url` is a *signalling*
server, a WebSocket that passes small text messages between the players of a room so that they can
find one another; it carries nothing else. The messages are JSON, each
`{ "t": type, "room", "from", "to", ... }`: `"join"` (the runtime sends it when the connection
opens; the server answers with `{ "t": "peers", "self": the player's own id, "peers": the ids of
those already there }`, and tells the others with `"join"` and `"leave"`; a player that has just
joined offers to each that was there, and waits for offers from those that join after), `"offer"`
and `"answer"` (with `"sdp"`) and `"candidate"` (with `"candidate"`), each sent to one `"to"` and
passed by the server to it with `"from"` set to the sender. A server that does this much serves any
`"peer"` document, and the document never sees these messages. The messages the document sends with
`outbox` go to everyone in the room (a document that means one player puts who it is for in the
message's data); each message in `inbox` has `from`.

*What is received.* A received stream is not in `state` (that would be a flood), but a thing that
can be named, and wherever a component takes a `source` that is a location of a sound or a picture,
it may be given the location `stream:` followed by the path of the entity that has the socket, `#`,
and the stream's name (`stream:world.voice#alice`). An `audio` whose `source` it is plays it (and,
if `spatial`, from its entity, so that a voice comes from the one who speaks); a `texture` whose
`source` it is shows the latest picture, and so does any material map that reads one. For `"peer"`,
where each player may send streams of the same name, the name has `@` and the player's id after it
(`#cam@7f3a`), and `state.streams` has one entry for each. A stream that has nothing yet is silent,
or is the picture it was last (blank at first), and its entry's `status` says why: `"waiting"`
(nothing has come), `"live"`, `"ended"` (the other end stopped it), `"denied"` (the player said no
to the microphone or camera, for a `"send"`) or `"unsupported"`. `level` is how loud the sound is
now, 0 to 1, for a voice meter or for a game that listens; `size` is the picture's width and height,
once there is one; `bitrate` is what is actually being sent or received.

**What a machine allows is its own.** A page is held to `ws://` and `wss://` (and a page served over
`https` to `wss://`), to the microphone and camera only after the player agrees, and to no `"tcp"`
or `"udp"`; a program may be allowed all of them, and a host may ask the player before a document
reaches a machine it was not loaded from. Sound and pictures are only ever sent after the player has
agreed to *that* stream, and a host shall make it plain, as long as it lasts, that the microphone,
camera or screen is in use. Everything a document sends or is sent is as safe as the other end: a
document shall treat what is in `inbox` as untrusted, as it would anything a stranger typed, and a
game that lets players act on one another shall have a server decide what happens, and not the other
players' machines.

#### 2.3.7 - speech

A voice. Speaking is a matter of data and state like everything else: the text is said when
`revision` changes, cutting off whatever was being said, and an empty text is silence. A line is
only said when `revision` changes, so a document that says the same words twice changes it twice.
Which voices exist, and how good they are, belongs to the machine the game runs on.

A line may have a recording: `sources` is a list of locations of one, tried in order, and the first
that can be played is played in place of the machine's voice, which says the line only if none can
(the file is not there, or the browser will not play it yet). A location that has failed once is not
tried again. A game can keep its recordings as files named for the person and the number of the line
and put the locations in `sources` when it says the line; one without a recording is said as it
always was.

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

A value kept between visits. As with speech, writing is a revision: when `revision` changes,
`value` is stored under `key` (an empty value removes the key). The value that is held is always in
`state.value`, so a document reads what was kept from state and need hold a written value in its
data for no longer than it takes to write it. It is a string; what is in it is the document's
business.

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

Clouds that are somewhere: heaps of soft puffs arranged in three dimensions, so that the viewer can
fly round one, over it, or into it. A cloud is a flat-bottomed cluster, bigger puffs low, smaller
high. Each puff looks like a sphere lit from the sun with its edge eaten away by noise, brighter
toward the top of its cloud. The field is laid out around the viewer from where each cell is (so the
sky is always the same for a given seed) and drifts with the wind as a whole; the far cells are a
few big puffs each. A puff the viewer is in or near fades out, so passing through is a thickening of
the air. Several fields (at different heights, with different winds and spins) may be in one world:
they are drawn, the one after the other, in the order of how far the middle of each is from the
viewer's height, the farthest first, and the puffs of each far to near.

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

*Shader.* Its surface is drawn by the role `ace.puff` (§2.1.6), of the kind `surface`.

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

**state**

| Field | Type | Meaning |
|---|---|---|
| altitude | number | Of the viewer above the ground or the sea, whichever is higher, in metres |
| height | number | Of the ground beneath the viewer above the lowest ground |
| surface | number | The distance from the centre to the ground or sea beneath the viewer |
| up | vec3 | Away from the centre, in the planet's own frame (it turns with the planet) |
| latitude, longitude | number | In radians |
| chunks, queued | integer | How many pieces are made, and how many are wanted and not yet made |

*Shader.* Its surfaces are drawn by the roles `ace.surface`, `ace.ocean`, `ace.atmosphere`,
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

**state**

| Field | Type | Meaning |
|---|---|---|
| color | color | The light it gives, as a colour |
| luminosity | number | Relative to the Sun |
| radius | number | In metres |

*Shader.* Its body and its glow are drawn by the roles `ace.star` and `ace.glow` (§2.1.6), each of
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

*Shader.* Its stars are drawn by the role `ace.starfield` (§2.1.6), of the kind `surface`.

#### 2.4.5 - terrain

A landscape too large to be a mesh: a height field read from an image, drawn in chunks whose detail
falls with the distance of the viewer.

Heights, and the weights that colour the surface, stay in files, so that the document stays small
enough to read every frame. The component's `source` is the height image, a list of locations tried
in turn (§2.1.2.3). The entity carrying a terrain is neither rotated nor scaled. It should carry the
tag its queries select, usually `ground`, so that scripts find the surface with a ray (§2.2.16);
every chunk answers as the entity.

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
| fade | vec2 | — | `[from, to]` in metres: the ground is more and more transparent from `from` away from the viewer, and is not there at `to`. The distance is that to each part of the ground, so the far side of a landscape goes before the near side. Absent, the ground is always whole. A water (§2.4.6) that is told the same distances (its `terrain.fade`) lays open sea where the ground has gone |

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

*Shader.* Its ground is drawn by the role `ace.terrain` (§2.1.6), of the kind `surface`.

#### 2.4.6 - water

The sea, seen from both sides: a surface at its entity's height, `size` across, made of a grid of
`segments` squares (a single huge square would show its error at a shoreline). Above it the colour
comes from the depth of water over the ground, which is read from the terrain's height image:
`shallow` over the shoals, `deep` beyond, foam where it meets land and rolling in over the shallows,
two or three layers of ripples drifting different ways (the finest fade with distance), the sky
reflected as water reflects it, and a glitter of sun. From below, a bright window of sky about as
wide as the refraction of water allows, and beyond it `under`. Both sides take the scene's fog.

| Field | Type | Default | Meaning |
|---|---|---|---|
| size | vec2 | [40000,40000] | |
| segments | integer | 300 | Squares along a side |
| shallow, deep, under | color | | Display-space colours: over shoals, in deep water, and the water as seen from inside |
| layers | object | | `{ a, b }`: two tileable normal maps |
| terrain | object | | `{ height, size, elevation, resolution, floor, center, fade }`: the height image, how wide it is, what 0 and 1 mean, its side in samples, the level of the sea floor past its edge, and the world x, z the image is centred on (default 0, 0). `fade` is `[from, to]`, the same distances as the terrain's own (§2.4.5) |
| terrain2 | object | | A second image of the same kind (`{ height, size, elevation, resolution, center, fade }`) for a second island; the depth of water is read from whichever covers the point, and from the floor level where neither does |
| maps | list | | Up to four more images of the same kind as `terrain2`, for as many more islands; each has its own height image, box, `fade` and, where it fades, its own sheet of open sea. A map is read whether or not the island it is of is in the scene (an island that is a part brought in when it is near, §2.1.5, has its shores in the sea from the first), so that the sea is shaded by it from the distance at which the island is fetched |

Where land is above the sea, the sea is not drawn: that is how an island stands out of it. Where an
island has a `fade`, the sea takes the island's place as the island fades: over the land, and over
the shoals and the surf round it, the sea is open sea by the time the island is gone, so that
nothing of the island's shape is left to see through to what is behind. The distances are measured
from the viewer to the fragment being drawn, so that the sea and the ground agree at every point.

*Shader.* Its sea is drawn by the role `ace.water` (§2.1.6), of the kind `surface`.

### 2.5 - Optional Conventions

Conventions for putting a game together, which nothing in a document depends on.

#### 2.5.1 - Folder Layout

This section is a convention, **optional but encouraged**. Nothing in a document depends on it, and
a host does not require it; but a game that keeps to it can be understood at a glance, its parts can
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
  the file in its own `content/resources/`, and names it by its full location from the page
  (`assets/templates/<name>/content/resources/audio/hit.wav`), so that the template's folder can be
  copied whole into another game's `assets/templates/` and work. A game may point to a file in a
  template's content, and a template shall not point to a game's.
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
