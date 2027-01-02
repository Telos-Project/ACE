## The ACE runtime.
##
## Attached to the root of the exported scene. Loads the document, runs a frame
## in the order the standard sets out, and reconciles what the document says
## against the nodes that exist.
extends Node3D

const AceDocument = preload("res://addons/ace/ace_document.gd")
const AceDrive = preload("res://addons/ace/ace_drive.gd")
const AceOperators = preload("res://addons/ace/ace_operators.gd")
const AceScripts = preload("res://addons/ace/ace_scripts.gd")
const AceShaders = preload("res://addons/ace/ace_shaders.gd")
const AceTerrain = preload("res://addons/ace/ace_terrain.gd")
const AceCharacter = preload("res://addons/ace/ace_character.gd")
const AceScatter = preload("res://addons/ace/ace_scatter.gd")
const AceServices = preload("res://addons/ace/ace_services.gd")
const AceWater = preload("res://addons/ace/ace_water.gd")
const AceClouds = preload("res://addons/ace/ace_clouds.gd")
const AceParticles = preload("res://addons/ace/ace_particles.gd")
const AceNetwork = preload("res://addons/ace/ace_network.gd")
const AceText = preload("res://addons/ace/ace_text.gd")

@export var document_path: String = "res://document.json"
@export var manifest_path: String = "res://assets/manifest.json"

## Set to an entity's path — `avatar`, or `player.head` — to have what the
## document is being told about it printed twice a second. Two rounds of this
## port were spent guessing at a value nobody could see; this is cheaper.
@export var trace: String = ""

var data: Dictionary = {}
var resolved: Dictionary = {"components": [], "entities": [], "errors": []}
var instances: Dictionary = {}
var state: Dictionary = {}
var errors: Array = []
var frame: int = 0

var nodes: Dictionary = {}
var bodies: Dictionary = {}
var applied: Dictionary = {}
var manifest: Dictionary = {}
var cache: Dictionary = {}

var physics_on: bool = false
var step: float = 1.0 / 60.0
var elapsed: float = 0.0
var time_scale: float = 1.0

## Built in _ready rather than here. A class scope initialiser that reaches
## into another script is the one that has kept failing, and when one of them
## fails the rest never run: every member declared after it is left null.
var _doc = null
var _ops = null
var _scripts = null
var shaders = null
var terrain = null
var solids = null
var scatter = null
var services = null
var water = null
var clouds = null
var particles = null
var network = null
var typography = null
var terrains: Dictionary = {}

var _camera_claimed: bool = false
var _ambient: Color = Color(0, 0, 0)
var _ambient_energy: float = 0.0
var _xr_interface: XRInterface = null
var _xr_presenting: bool = false
var _xr_requested: Dictionary = {}
var _gesture: bool = false
var _said: Dictionary = {}
var _spaces: Dictionary = {}
var _pressed: Dictionary = {}
var _released: Dictionary = {}
var _previous_keys: Dictionary = {}
var _pointer: Dictionary = {"x": 0.5, "y": 0.5, "dx": 0.0, "dy": 0.0, "wheel": 0.0}
var _pointer_buttons: Array = []
var _drive = null
var _spent: float = 0.0


func _ready() -> void:
	_doc = AceDocument.new()
	_ops = AceOperators.new()
	_scripts = AceScripts.new()
	shaders = AceShaders.new()
	terrain = AceTerrain.new()
	solids = AceCharacter.new()
	scatter = AceScatter.new()
	services = AceServices.new()
	water = AceWater.new()
	clouds = AceClouds.new()
	particles = AceParticles.new()
	network = AceNetwork.new()
	typography = AceText.new()

	var settings = FileAccess.open("res://ace_settings.json", FileAccess.READ)

	if settings != null:
		var held = JSON.parse_string(settings.get_as_text())

		if held is Dictionary:
			assets_root = str(held.get("root", ""))

	var file = FileAccess.open(manifest_path, FileAccess.READ)

	if file != null:
		var listed = JSON.parse_string(file.get_as_text())
		if listed is Dictionary:
			manifest = listed

	var doc = FileAccess.open(document_path, FileAccess.READ)

	if doc == null:
		push_error("ACE: could not open " + document_path)
		return

	var parsed = JSON.parse_string(doc.get_as_text())

	if not (parsed is Dictionary):
		push_error("ACE: " + document_path + " is not a document")
		return

	data = parsed

	if OS.get_environment("ACE_DRIVE") != "":
		_drive = AceDrive.new()

		if not _drive.begin(OS.get_environment("ACE_DRIVE")):
			_drive = null

	set_process(true)
	set_process_input(true)


func _input(event: InputEvent) -> void:
	if event is InputEventKey and event.pressed:
		_gesture = true

		if not event.echo:
			var code = _code_of(event)

			if code != "" and not (code in _tapped):
				_tapped.append(code)

	if event is InputEventMouseButton:
		_gesture = true

		var name = "button" + str(event.button_index - 1)

		if event.pressed:
			if not (name in _pointer_buttons):
				_pointer_buttons.append(name)
		else:
			_pointer_buttons.erase(name)

	if event is InputEventMouseMotion:
		var size = get_viewport().get_visible_rect().size

		_pointer["dx"] += event.relative.x / maxf(1.0, size.x)
		_pointer["dy"] -= event.relative.y / maxf(1.0, size.y)
		_pointer["x"] = event.position.x / maxf(1.0, size.x)
		_pointer["y"] = 1.0 - event.position.y / maxf(1.0, size.y)


func _process(delta: float) -> void:
	if data.is_empty():
		return

	errors = []
	frame += 1

	_lap("")
	_sync(delta)
	_lap("sync")

	if _walk_again or resolved["components"].is_empty():
		resolved = _doc.collect(data)
		_walk_again = false
		_references()

	## what the document names by location from its start is had before the first
	## frame runs (Liberty 2.7): the scripts begin with it in the document
	if frame == 1:
		while not _refs_asked.is_empty():
			_answer_references()
			resolved = _doc.collect(data)
			_references()

	_lap("collect")

	_answer_references()

	if frame == 1:
		_run_scripts("start")

	_run_scripts("update")
	_run_steps(delta)
	_lap("scripts")

	_reconcile()
	_lap("reconcile")
	_consume()
	_lap("consume")
	_reflect()
	_lap("reflect")
	_update()
	_lap("update")
	_flush()
	_lap("flush")

	for problem in resolved["errors"]:
		errors.append({
			"type": "document", "hook": "collect",
			"message": problem["message"]
		})

	_announce()
	_trace()

	_pointer["dx"] = 0.0
	_pointer["dy"] = 0.0
	_pointer["wheel"] = 0.0
	_pressed = {}
	_released = {}

	_testing()


## For testing a game without a person: `ACE_PATCH` names a file whose patch is
## put into the document at frame 30, `ACE_SHOT` is `file.png:frames` and saves
## the picture after that many frames and quits, `ACE_REPORT` is a file that
## the runtime's errors and the frame times are written to on the way out.
var _engine_signature: String = "-"
var _walk_again: bool = true
var _times: Array = []
var _clock: int = 0
var _laps: Dictionary = {}
var _lap_at: int = 0
var _lap_before: Dictionary = {}
var _spike_parts: Array = []


## Where the time of a frame goes, by part, for finding what is slow.
func _lap(part: String) -> void:
	var now = Time.get_ticks_usec()

	if part == "" and frame == 60:
		_laps = {}

	if part != "":
		_laps[part] = float(_laps.get(part, 0.0)) + (now - _lap_at) / 1000.0

	_lap_at = now


func _testing() -> void:
	if _drive != null:
		_drive.tick(self)

	var now = Time.get_ticks_usec()

	if _clock != 0:
		_times.append((now - _clock) / 1000.0)

		## where a frame that took long spent it: the parts that took the most of it
		if _times.back() > 50.0 and _spike_parts.size() < 12:
			var spent = {}

			for part in _laps.keys():
				var took = float(_laps[part]) - float(_lap_before.get(part, 0.0))

				if took > 5.0:
					spent[part] = snappedf(took, 0.1)

			_spike_parts.append([frame, spent])

		_lap_before = _laps.duplicate()

	_clock = now

	## `ACE_PATCH` is `file@frame,file@frame`: each put into the document at its frame
	for entry in OS.get_environment("ACE_PATCH").split(",", false):
		var pieces = entry.rsplit("@", true, 1)
		var at = int(pieces[1]) if pieces.size() > 1 else 30

		if frame == at and FileAccess.file_exists(pieces[0]):
			var patch = JSON.parse_string(FileAccess.open(pieces[0], FileAccess.READ).get_as_text())

			if patch is Dictionary:
				_doc.merge(data, patch)
				_walk_again = true

	## `ACE_SERIES` is `prefix:frame,frame,...`: a picture at each of those
	## frames (prefix + frame + ".png"), the run going on to the last.
	var series = OS.get_environment("ACE_SERIES")

	if series != "":
		var halves = series.rsplit(":", true, 1)

		for each in halves[1].split(","):
			if int(each) == frame:
				var frame_picture = get_viewport().get_texture().get_image()

				if frame_picture != null:
					frame_picture.save_png(halves[0] + each + ".png")

	var shot = OS.get_environment("ACE_SHOT")

	if shot == "":
		return

	var parts = shot.rsplit(":", true, 1)

	if frame < int(parts[1]):
		return

	## (with no window, as when run headless, there is no picture to save)
	var picture = get_viewport().get_texture().get_image()

	if picture != null:
		picture.save_png(parts[0])

	if OS.get_environment("ACE_DUMP") != "":
		FileAccess.open(OS.get_environment("ACE_DUMP"), FileAccess.WRITE).store_string(JSON.stringify(data))

	var report = OS.get_environment("ACE_REPORT")

	if report != "":
		var sorted = _times.duplicate()
		sorted.sort()

		var out = FileAccess.open(report, FileAccess.WRITE)

		out.store_string(JSON.stringify({
			"frames": frame,
			"median_ms": sorted[sorted.size() / 2] if sorted.size() > 0 else 0,
			"parts_ms_per_frame": _laps.keys().reduce(func(a, k): a[k] = snappedf(_laps[k] / maxf(1.0, frame - 60), 0.01); return a, {}),
			"max_ms": sorted[sorted.size() - 1] if sorted.size() > 0 else 0,
			"p99_ms": sorted[int(sorted.size() * 0.99)] if sorted.size() > 0 else 0,
			"slow_frames": sorted.filter(func(t): return t > 100.0).size(),
			"spikes": _spikes(),
			"spike_parts": _spike_parts,
			"mean_ms": (_times.reduce(func(a, b): return a + b, 0.0) / maxf(1.0, _times.size())),
			"errors": errors.slice(0, 40)
		}, "\t"))

	get_tree().quit()


## The frames that took more than 50 ms, as [frame, ms], for finding what happens when one does.
func _spikes() -> Array:
	var found = []

	for index in range(_times.size()):
		if _times[index] > 50.0 and found.size() < 40:
			found.append([index + 1, snappedf(_times[index], 0.1)])

	return found


## Comparisons kept as methods rather than as lambdas: a lambda body is
## indentation sensitive in a way that is easy to get wrong and hard to see.
func _by_rank(a, b) -> bool:
	if a["rank"] != b["rank"]:
		return a["rank"] < b["rank"]

	return str(a["id"]) < str(b["id"])


func _by_distance(a, b) -> bool:
	return a["distance"] < b["distance"]


func report(type: String, hook: String, message: String) -> void:
	errors.append({"type": type, "hook": hook, "message": message})


## Everything the frame went wrong with, said once each.
##
## The browser adapter has a page to put these on and this has nothing, so
## until now a document could fail in every component it had and look merely
## odd. A fault that is not reported is one somebody has to guess at from the
## outside, which is the most expensive kind there is.
func _trace() -> void:
	if trace == "" or frame % 30 != 0:
		return

	var wanted = _doc.path_key(Array(trace.split(".")))

	for record in resolved["entities"]:
		if record["key"] != wanted:
			continue

		var held = state.get(_doc.identity(record))
		var body = bodies.get(record["key"])

		print("[ace ", trace, "] state ", held,
			"  velocity ", body.linear_velocity if body is RigidBody3D else "-",
			"  data ", record["data"])

	for record in resolved["components"]:
		if record["entityKey"] != wanted:
			continue

		print("  [ace ", ".".join(record["path"]), "] ", record["type"],
			" state ", state.get(_doc.identity(record)))


func _announce() -> void:
	for problem in errors:
		var line = ("ACE: " + str(problem["type"]) + "." + str(problem["hook"])
			+ ": " + str(problem["message"]))

		if _said.has(line):
			continue

		_said[line] = true

		push_warning(line)

	## A script that fails says so in its own state, where nothing reads it.
	for record in resolved["components"]:
		if record["type"] != "script" or record["reserved"] == true:
			continue

		var held = state.get(_doc.identity(record))

		if not (held is Dictionary) or held.get("error") == null:
			continue

		var failure = ("ACE: the script at " + ".".join(record["path"])
			+ " failed: " + str(held["error"]))

		if _said.has(failure):
			continue

		_said[failure] = true

		push_error(failure)


# ------------------------------------------------------------------- assets

## A source is looked up in the manifest the exporter wrote, which maps the
## location a document names to the file that was fetched for it.
## Where the game's own files are, when the project is not a copy of them: the
## folder that holds the document's `Assets`, written by the exporter.
var assets_root: String = ""


func resolve_asset(source: String) -> String:
	if manifest.has(source):
		return str(manifest[source])

	if assets_root != "" and not source.begins_with("http") and not source.begins_with("stream:"):
		var found = assets_root.path_join(source)

		if FileAccess.file_exists(found):
			return found

	if source.begins_with("res://"):
		return source

	return ""


func sources_of(element: Dictionary) -> Array:
	var source = element.get("source")

	if source is String:
		return [source]

	if source is Array:
		var list = []
		for entry in source:
			if entry is String:
				list.append(entry)
		return list

	return []


func load_asset(source: String) -> Variant:
	if cache.has(source):
		return cache[source]

	var path = resolve_asset(source)

	## Said out loud. A model or a texture that quietly fails to load leaves a
	## scene that looks wrong for no stated reason, which is the hardest kind
	## of fault to work back from.
	if path == "":
		cache[source] = null

		push_warning("ACE: nothing was fetched for " + source
			+ " — the export could not reach it, so it is not in assets/")

		return null

	## Read from the file rather than through the import pipeline. Godot only
	## imports what was on disk when the project was last opened in the editor,
	## and a project that has just been written has not been opened at all, so
	## everything the exporter fetched would be missing on the first run.
	var found = _read(path)

	if found == null and ResourceLoader.exists(path):
		found = ResourceLoader.load(path)

	if found == null:
		push_warning("ACE: could not read " + path + ", fetched for " + source
			+ ". The format may not be one Godot reads.")

	cache[source] = found

	return found


func _read(path: String) -> Variant:
	if not FileAccess.file_exists(path):
		return null

	match path.get_extension().to_lower():

		"glb", "gltf":
			var document = GLTFDocument.new()
			var held = GLTFState.new()

			if document.append_from_file(path, held) != OK:
				return null

			## Kept as a template and copied wherever it is used, since one
			## location may be named by several meshes.
			return document.generate_scene(held)

		"png", "jpg", "jpeg", "webp", "bmp", "tga", "svg":
			var image = Image.new()

			if image.load(path) != OK:
				return null

			return ImageTexture.create_from_image(image)

		"mp3":
			var file = FileAccess.open(path, FileAccess.READ)

			if file == null:
				return null

			var sound = AudioStreamMP3.new()
			sound.data = file.get_buffer(file.get_length())

			return sound

		"ogg":
			return AudioStreamOggVorbis.load_from_file(path)

		"wav":
			return _wav(FileAccess.get_file_as_bytes(path))

		"ogv":
			var film = VideoStreamTheora.new()
			film.file = path

			return film

	return null


## A WAV file of PCM: Godot reads the others at import, and a file read as it is
## here is not imported.
func _wav(bytes: PackedByteArray) -> AudioStreamWAV:
	if bytes.size() < 44 or bytes.slice(0, 4).get_string_from_ascii() != "RIFF":
		return null

	var at = 12
	var channels = 1
	var rate = 44100
	var bits = 16
	var pcm = PackedByteArray()

	while at + 8 <= bytes.size():
		var name = bytes.slice(at, at + 4).get_string_from_ascii()
		var size = bytes.decode_u32(at + 4)
		var body = at + 8

		if name == "fmt ":
			channels = bytes.decode_u16(body + 2)
			rate = bytes.decode_u32(body + 4)
			bits = bytes.decode_u16(body + 14)
		elif name == "data":
			pcm = bytes.slice(body, mini(body + size, bytes.size()))
			break

		at = body + size + (size % 2)

	if pcm.is_empty():
		return null

	var made = AudioStreamWAV.new()

	made.mix_rate = rate
	made.stereo = channels == 2
	made.format = AudioStreamWAV.FORMAT_8_BITS if bits == 8 else AudioStreamWAV.FORMAT_16_BITS

	if bits == 8:
		## WAV's eight bits are unsigned; Godot's are signed
		for i in pcm.size():
			pcm[i] = (pcm[i] + 128) % 256

	made.data = pcm

	return made


func load_image(source: String) -> Image:
	var found = load_asset(source)

	if found is Texture2D:
		return found.get_image()

	return null


## True once every texture the document declares has been built, so that
## something waiting on one knows when to stop waiting.
func textures_settled() -> bool:
	for record in resolved["components"]:
		if record["type"] != "texture":
			continue

		if not instances.has(_doc.identity(record)):
			return false

	return true


func texture_named(reference) -> Texture:
	var element = _doc.get_element(data, reference)

	if element.is_empty():
		return null

	var key = _doc.path_key(element["path"])

	for id in instances.keys():
		var instance = instances[id]

		if instance["key"] == key and instance["type"] == "texture":
			return instance["object"].get("texture")

	return null


## A moving picture, played over and over without sound (as the browser plays
## one), and given as the picture it is at the moment.
var _films: Dictionary = {}


func film_texture(film: VideoStream) -> Texture:
	if _films.has(film):
		return _films[film].get_video_texture()

	var player = VideoStreamPlayer.new()

	player.stream = film
	player.loop = true
	player.volume_db = -80.0

	## The player decodes, and is not seen: it sits in a box one pixel wide
	## that cuts off all but a corner of it.
	var box = Control.new()

	box.clip_contents = true
	box.custom_minimum_size = Vector2(1, 1)
	box.size = Vector2(1, 1)
	box.mouse_filter = Control.MOUSE_FILTER_IGNORE
	box.add_child(player)

	var layer = CanvasLayer.new()

	layer.layer = -100
	layer.add_child(box)
	add_child(layer)

	player.play()
	_films[film] = player

	return player.get_video_texture()


func clips_of(node: Node) -> Array:
	var player = find_player(node)

	if player == null:
		return []

	return Array(player.get_animation_list())


func find_player(node: Node) -> AnimationPlayer:
	if node is AnimationPlayer:
		return node

	for child in node.get_children():
		var found = find_player(child)
		if found != null:
			return found

	return null


# -------------------------------------------------------------------- nodes

## Entities are packages, so their nodes are built lazily by whichever
## component needs one first, and placed at once: a body built in the same
## frame is made from this transform.
func node_for(path: Array) -> Node3D:
	var key = _doc.path_key(path)

	if nodes.has(key) and is_instance_valid(nodes[key]):
		return nodes[key]

	var made = Node3D.new()
	made.name = str(path[path.size() - 1]) if path.size() > 0 else "root"

	nodes[key] = made

	if path.size() > 1:
		node_for(path.slice(0, path.size() - 1)).add_child(made)
	else:
		add_child(made)

	for record in resolved["entities"]:
		if record["key"] == key:
			_place(made, record["data"])
			break

	return made


## Which transform an entity's own is measured against.
##
## The default is the package it sits in, and a document says otherwise when it
## wants something to ride the view rather than stand in the world: a readout
## that hangs in front of the eyes belongs to the camera, wherever the camera
## has got to. Without this such a thing sits at the origin of the world, far
## away and facing nowhere, which is exactly how it looks.
func _rehome(record: Dictionary, node: Node3D, data: Dictionary) -> void:
	var wanted = str(data.get("space", "parent"))

	if _spaces.get(record["key"]) == wanted:
		return

	var host = null

	if wanted == "camera" or wanted == "screen":
		host = _view_node()

	elif wanted == "world":
		host = self

	elif wanted == "parent":
		host = (node_for(record["path"].slice(0, record["path"].size() - 1))
			if record["path"].size() > 1 else self)

	if host == null:
		## The camera may not be built yet; ask again next frame.
		return

	_spaces[record["key"]] = wanted

	if node.get_parent() == host:
		return

	if node.get_parent() != null:
		node.get_parent().remove_child(node)

	host.add_child(node)


## The entity the active camera belongs to, which is what a camera space is
## measured against: the camera itself carries no transform of the document's.
func _view_node() -> Node3D:
	for id in instances.keys():
		var instance = instances[id]

		if instance["type"] != "camera":
			continue

		var camera = instance["object"].get("camera")

		if camera != null and camera.current:
			return nodes.get(instance["entityKey"])

	return null


func _place(node: Node3D, data: Dictionary) -> void:
	if data.get("position") is Array:
		node.position = _ops.vector(data["position"])

	if data.get("rotation") != null:
		node.basis = _ops.basis_of(data["rotation"])

	if data.get("scale") != null:
		node.scale = _ops.scaling(data["scale"])


## A collider needs something to hang from. An entity with a body component
## gets one of the right kind; an entity with only colliders gets a static one.
func body_for(entity_key: String, body_data = null) -> Node3D:
	if bodies.has(entity_key) and is_instance_valid(bodies[entity_key]):
		return bodies[entity_key]

	var path: Array = Array(entity_key.split("/")) if entity_key != "" else []
	var parent = node_for(path)

	var mode = "static"

	if body_data is Dictionary:
		mode = str(body_data.get("mode", "dynamic"))
	else:
		for record in resolved["components"]:
			if record["type"] == "body" and record["entityKey"] == entity_key:
				mode = str(record["data"].get("mode", "dynamic"))
				break

	var made: Node3D

	match mode:
		"dynamic":
			made = RigidBody3D.new()
		"kinematic":
			made = CharacterBody3D.new()
		_:
			made = StaticBody3D.new()

	made.name = "body"

	if made is RigidBody3D:
		## A simulated body stands in the world rather than under the entity it
		## belongs to. Hung beneath it, the solver would move the body while the
		## entity stayed where it was put, and the document would be told its
		## subject had not moved: a scene that cannot be walked at all. The
		## entity follows the body instead, in _reflect.
		add_child(made)
		made.global_transform = parent.global_transform

	else:
		parent.add_child(made)

	bodies[entity_key] = made

	return made


## What each entity holds, by type, kept as instances come and go.
var _held: Dictionary = {}


func sibling(entity_key: String, type: String) -> Variant:
	var here = _held.get(entity_key)

	return here.get(type) if here != null else null


func claim_camera() -> bool:
	if _camera_claimed:
		return false

	_camera_claimed = true

	return true


func ambient(tint: Color, energy: float) -> void:
	_ambient = tint
	_ambient_energy = energy

	for child in get_children():
		if child is WorldEnvironment and child.environment != null:
			child.environment.ambient_light_color = tint
			child.environment.ambient_light_energy = energy


# --------------------------------------------------------------------- state

func set_state(record: Dictionary, values: Dictionary) -> void:
	var id = _doc.identity(record)

	if not state.has(id):
		state[id] = {}

	for key in values.keys():
		state[id][key] = values[key]


## The state said whole, so that what was there and is not said is gone.
func replace_state(record: Dictionary, values: Dictionary) -> void:
	state[_doc.identity(record)] = values.duplicate()


## A command that ended, said back to the main thread.
func _command_ended(instance: Dictionary, token: int, out: PackedByteArray, err: PackedByteArray, code: int, base64: bool, revision: int) -> void:
	network.ended(self, instance, token, out, err, code, base64, revision)


func clear_state(id: String) -> void:
	state.erase(id)


func _flush() -> void:
	for record in resolved["entities"]:
		_write(record, true)

	for record in resolved["components"]:
		_write(record, false)


func _write(record: Dictionary, is_entity: bool) -> void:
	if record.get("reserved") == true:
		return

	var id = _doc.identity(record)
	var element: Dictionary = record["element"]
	var held = state.get(id)

	if not (element.get("properties") is Dictionary):
		element["properties"] = {}

	if is_entity:
		if not (element["properties"].get("meta") is Dictionary):
			element["properties"]["meta"] = {}

		if held == null:
			element["properties"]["meta"].erase("state")
		else:
			element["properties"]["meta"]["state"] = held

		return

	if held == null:
		element["properties"].erase("state")
	else:
		element["properties"]["state"] = held


# --------------------------------------------------------------- consumables

func _consume() -> void:
	for record in resolved["components"]:
		var fields = _doc.CONSUMABLE.get(record["type"])

		if fields is Array:
			_fire(record, fields, record["data"], record)

	## Entity transform fields are consumable only where the entity carries a
	## dynamic body; otherwise they are authored state and must persist.
	var held = {}

	for candidate in resolved["components"]:
		if candidate["type"] == "body" and not held.has(candidate["entityKey"]):
			held[candidate["entityKey"]] = candidate

	for record in resolved["entities"]:
		var body = held.get(record["key"])

		if body == null:
			continue

		if str(body["data"].get("mode", "dynamic")) != "dynamic":
			continue

		_fire(record, _doc.CONSUMABLE[""], record["data"], body)


func _fire(record: Dictionary, fields: Array, holder: Dictionary,
		owner: Dictionary) -> void:

	for field in fields:
		if not holder.has(field):
			continue

		var value = holder[field]
		var id = _doc.identity(owner)
		var instance = instances.get(id)

		if instance != null:
			_apply_consumable(instance, field, value)

		holder.erase(field)

		if owner == record and instance != null:
			instance["data"].erase(field)


func _apply_consumable(instance: Dictionary, field: String, value) -> void:
	var object = instance.get("object")

	if not (object is Dictionary):
		return

	match instance["type"]:
		"body":
			var body = bodies.get(instance["entityKey"])

			if not (body is RigidBody3D):
				return

			match field:
				"impulse":
					body.apply_central_impulse(_ops.vector(value))
				"torque":
					body.apply_torque_impulse(_ops.vector(value))
				"teleport", "position":
					if value is Dictionary:
						body.global_position = _ops.vector(
							value.get("position"))
					else:
						body.global_position = _ops.vector(value)

					body.linear_velocity = Vector3.ZERO
					body.angular_velocity = Vector3.ZERO
				"rotation":
					body.global_basis = _ops.basis_of(value)

		"audio":
			var player = object.get("player")

			if player == null:
				return

			match field:
				"play": player.play()
				"stop": player.stop()
				"seek": player.seek(float(value))

		"animation":
			var motion: AnimationPlayer = object.get("player")

			if motion == null:
				return

			match field:
				"play":
					var clip = instance["data"].get("clip")
					if clip != null and motion.has_animation(str(clip)):
						motion.play(str(clip))
				"stop": motion.stop()
				"seek": motion.seek(float(value))


# ---------------------------------------------------------------- reconciler

var _reconciled = null
var _watched: Array = []


## When the document has not been walked again nothing has come or gone, so
## only what is rebuilt on a change of data need be looked at.
func _reconcile() -> void:
	if is_same(_reconciled, resolved):
		for living in _watched:
			if not instances.has(living["id"]):
				continue

			var current = living["record"]

			if (current["data"] != living["data"]
					or current["element"].get("source") != living["source"]
					or current["element"].get("content") != living["content"]):
				var previous = {"data": living["data"], "source": living["source"], "content": living["content"]}

				living["data"] = current["data"].duplicate(true)
				living["source"] = current["element"].get("source")
				living["content"] = current["element"].get("content")

				_change(living, previous)

		return

	_reconcile_all()
	_reconciled = resolved
	_watched = []

	for id in instances.keys():
		if instances[id]["type"] in _REBUILT:
			_watched.append(instances[id])


func _reconcile_all() -> void:
	var present = {}
	var order = _ops.table()

	for record in resolved["components"]:
		if record["reserved"] == true or record["type"] == "script":
			continue

		present[_doc.identity(record)] = record

	for id in instances.keys().duplicate():
		if present.has(id):
			continue

		var going = instances[id]

		_ops.destroy(self, going["type"], going)

		if _held.has(going["entityKey"]):
			_held[going["entityKey"]].erase(going["type"])

		instances.erase(id)
		clear_state(id)

	var ranked = []

	for id in present.keys():
		var kind = present[id]["type"]
		var rank = 0

		if order.has(kind):
			rank = int(order[kind].get("order", 0))

		ranked.append({"rank": rank, "id": id})

	ranked.sort_custom(_by_rank)

	var pending = []

	for entry in ranked:
		pending.append(entry["id"])

	for id in pending:
		if instances.has(id):
			continue

		var wanted: Dictionary = present[id]

		var built = {
			"id": id,
			"type": wanted["type"],
			"path": wanted["path"],
			"key": wanted["key"],
			"entity": wanted["entity"],
			"entityKey": wanted["entityKey"],
			"record": wanted,
			"data": wanted["data"].duplicate(true),
			"source": wanted["element"].get("source"),
			"content": wanted["element"].get("content"),
			"object": null
		}

		var object = _ops.create(self, wanted["type"], built)

		if object == null:
			continue

		built["object"] = object
		instances[id] = built
		built["turn"] = instances.size()

		if not _held.has(built["entityKey"]):
			_held[built["entityKey"]] = {}

		if not _held[built["entityKey"]].has(built["type"]):
			_held[built["entityKey"]][built["type"]] = built

	## Change is compared against data, source and content, and never against
	## state, which is what makes it safe for the engine to write into the
	## document every frame.
	for id in instances.keys():
		if not present.has(id):
			continue

		var living = instances[id]
		var current: Dictionary = present[id]

		living["record"] = current

		## Most kinds are not rebuilt when their data changes; they read it as it
		## is, each frame. For those the data is the document's own, and nothing
		## is compared.
		if not (living["type"] in _REBUILT):
			living["data"] = current["data"]

			if (current["element"].get("source") == living["source"]
					and current["element"].get("content") == living["content"]):
				continue

		var changed = (
			current["data"] != living["data"]
			or current["element"].get("source") != living["source"]
			or current["element"].get("content") != living["content"]
		)

		if not changed:
			continue

		var previous = {
			"data": living["data"],
			"source": living["source"],
			"content": living["content"]
		}

		living["data"] = current["data"].duplicate(true)
		living["source"] = current["element"].get("source")
		living["content"] = current["element"].get("content")

		_change(living, previous)


const _REBUILT = ["material", "text", "animation", "particles", "mesh"]


func _change(instance: Dictionary, _previous: Dictionary) -> void:
	match instance["type"]:
		"material":
			_ops.apply_material(self, instance, instance["object"])
		"text":
			if instance["object"].get("label") != null:
				typography.apply(self, instance, instance["object"])
		"animation":
			_ops.apply_clip(self, instance, instance["object"])
		"audio":
			if instance["object"].get("player") != null:
				_ops.apply_audio(instance["object"]["player"], instance["data"])
		"particles":
			particles.apply(self, instance, instance["object"])
		"mesh":
			## Instance lists change constantly in a tiled scene; the rest is a
			## rebuild.
			var object: Dictionary = instance["object"]

			if object.get("multi") != null and instance["data"].get("instances") is Array:
				var many: Array = instance["data"]["instances"]
				var multi: MultiMesh = object["multi"]

				multi.instance_count = many.size()

				for index in many.size():
					var entry = many[index]
					multi.set_instance_transform(index, Transform3D(
						_ops.basis_of(entry.get("rotation")).scaled(
							_ops.scaling(entry.get("scale", 1.0))),
						_ops.vector(entry.get("position"))
					))
			else:
				_ops.destroy(self, "mesh", instance)
				instance["object"] = _ops.create(self, "mesh", instance)
		_:
			pass


func _update() -> void:
	for id in instances.keys():
		var instance = instances[id]
		var began = Time.get_ticks_usec()
		_update_one(instance)
		_laps["u:" + instance["type"]] = float(_laps.get("u:" + instance["type"], 0.0)) + (Time.get_ticks_usec() - began) / 1000.0


func _update_one(instance: Dictionary) -> void:
	if true:

		match instance["type"]:
			"world":
				_ops.bind_sky(self, instance, instance["object"])
				_ops.bind_grade(self, instance, instance["object"])
				_ops.bind_finish_shaders(self, instance, instance["object"])
			"mesh": _ops.bind_material(self, instance, instance["object"])
			"body": _update_body(instance)
			"terrain": terrain.update(self, instance)
			"scatter": scatter.update(self, instance)
			"storage": services.storage_update(self, instance)
			"water": water.update(self, instance)
			"clouds": clouds.update(self, instance)
			"particles": particles.update(self, instance)
			"http": network.http_update(self, instance)
			"command": network.command_update(self, instance)
			"socket": network.socket_update(self, instance)
			"speech": services.speech_update(self, instance)
			"obstacle": solids.obstacle_update(self, instance)
			"character": solids.character_update(self, instance, get_process_delta_time())
			"query": _update_query(instance)
			"planet": _ops.planet_update(self, instance)
			"audio":
				var player = instance["object"].get("player")
				if player != null:
					set_state(instance["record"], {
						"playing": player.playing
					})
			"animation":
				var held_player = instance["object"].get("player")

				if not is_instance_valid(held_player):
					instance["object"]["player"] = null
					instance.erase("searched")
					held_player = null
				elif false:
					pass

				var motion: AnimationPlayer = held_player

				if motion == null:
					## A model that loaded after the component was built: looked
					## for now and then, and not every frame.
					if frame < int(instance.get("rebind_at", 0)):
						return

					instance["rebind_at"] = frame + 20
					instance["object"]["player"] = _rebind(instance)
					_ops.apply_clip(self, instance, instance["object"])

					return

				## said of a clip a few times a second, each at its own turn
				if (frame + int(instance.get("turn", 0))) % 4 != 0:
					return

				var running = motion.current_animation != ""

				set_state(instance["record"], {
					"playing": motion.is_playing(),
					"time": motion.current_animation_position if running else 0.0,
					"duration": motion.current_animation_length if running else 0.0
				})


## Heights read from a picture, as fractions of the way from lowest to highest,
## and kept: a picture is read once however many things use it.
func heights_of(source: String, encoding: String) -> Dictionary:
	var key = source + "|" + encoding

	if _heights.has(key):
		return _heights[key]

	var image = load_image(source)
	var made = {}

	if image != null:
		made = {
			"heights": terrain.decode(image, encoding),
			"width": image.get_width(), "height": image.get_height()
		}

	_heights[key] = made

	return made


var _heights: Dictionary = {}


## The cube the world's background is, which a shiny thing shows.
func sky_cube() -> Cubemap:
	for record in resolved["components"]:
		if record["type"] != "world":
			continue

		var background = record["data"].get("background")

		if background is Dictionary:
			var found = texture_named(background.get("texture"))

			if found is Cubemap:
				return found

		break

	return null


## Packages named by a location (Liberty §2.7): asked for the frame after they
## are named, let go the frame after they are not.
var _refs: Dictionary = {}

## What the game runs in and how it was started (spec 2.1.3): the engine, and the command line as process.argv has it (the program, then the arguments).
func _launch() -> Dictionary:
	var arguments = [OS.get_executable_path()]
	arguments.append_array(OS.get_cmdline_args())
	_launch_kept = {"engine": "godot", "dependent": _doc.dependent, "trustExternal": _doc.trust_external, "arguments": arguments}
	return _launch_kept.duplicate(true)


## What `launch` says is fixed for the run (spec 2.1.3): it is put back as it was, after each script.
var _launch_kept: Dictionary = {}


func _keep_launch() -> void:
	if _launch_kept.is_empty() or not (data is Dictionary):
		return

	var holder = data

	for name in ["packages", _doc.RESERVED, "properties", "meta", "state"]:
		if not (holder.get(name) is Dictionary):
			holder[name] = {}

		holder = holder[name]

	holder["launch"] = _launch_kept.duplicate(true)
var _refs_asked: Array = []


func _references() -> void:
	for location in _doc.named.keys():
		if not _refs.has(location):
			_refs[location] = "loading"
			_refs_asked.append(location)

	for location in _refs.keys():
		if not _doc.named.has(location):
			_refs.erase(location)
			_doc.externals.erase(location)
			_refs_asked.erase(location)
			_walk_again = true


func _answer_references() -> void:
	if _refs_asked.is_empty():
		return

	var location = _refs_asked.pop_front()
	var path = resolve_asset(location)
	var pkg = null

	if path != "" and FileAccess.file_exists(path):
		pkg = JSON.parse_string(FileAccess.get_file_as_string(path))

	if pkg is Dictionary:
		_doc.externals[location] = pkg
		_refs[location] = "loaded"
		_walk_again = true
	else:
		_refs[location] = "failed"
		push_warning("ACE: the package at " + location + " could not be read")


## The camera that is looking, which is what a view-dependent thing is drawn for.
func viewer() -> Camera3D:
	return get_viewport().get_camera_3d()


## What the scene looks like, as a shader wants it: the first directional light
## and first ambient light, the haze, and the exposure.
func scene_look() -> Dictionary:
	if _look_frame == frame:
		return _look

	_look_frame = frame

	var sun_dir = Vector3(0.3, 0.8, 0.4).normalized()
	var sun_color = Vector3.ZERO
	var sky = Vector3(0.3, 0.3, 0.3)
	var ground = Vector3(0.1, 0.1, 0.1)
	var seen_sun = false
	var seen_sky = false

	for id in instances.keys():
		var held = instances[id]

		if held["type"] != "light":
			continue

		var light = held["data"]
		var kind = str(light.get("type", "directional"))
		var tint = _ops.colour(light.get("color"), Color(1, 1, 1))
		var power = float(light.get("intensity", 1.0))

		if light.get("on") == false:
			continue

		if kind == "directional" and not seen_sun:
			var node = held["object"].get("light")

			if node != null:
				sun_dir = node.global_basis.z.normalized()
				sun_color = Vector3(tint.r, tint.g, tint.b) * power
				seen_sun = true

		elif kind == "ambient" and not seen_sky:
			sky = Vector3(tint.r, tint.g, tint.b) * power

			var under = _ops.colour(light.get("ground"), Color(0, 0, 0))

			ground = Vector3(under.r, under.g, under.b) * power
			seen_sky = true

	var haze = Color(0, 0, 0)
	var density = 0.0
	var exposure = 1.0

	for record in resolved["components"]:
		if record["type"] != "world":
			continue

		var world = record["data"]

		if world.get("fog") is Dictionary:
			haze = _ops.colour(world["fog"].get("color", world["fog"].get("colour")), Color(1, 1, 1))
			density = float(world["fog"].get("density", 0.0))

		if world.get("post") is Dictionary:
			exposure = float(world["post"].get("exposure", 1.0))

		break

	_look = {
		"sunDir": sun_dir, "sunColor": sun_color, "skyColor": sky,
		"groundColor": ground, "fogColor": Vector3(haze.r, haze.g, haze.b),
		"fogDensity": density, "exposure": exposure
	}

	return _look


var _look: Dictionary = {}
var _look_frame: int = -1


var _tags_by_key: Dictionary = {}
var _tags_for: Array = []


## The tags an entity carries.
func tags_of(entity_key: String) -> Array:
	if not is_same(_tags_for, resolved["entities"]):
		_tags_for = resolved["entities"]
		_tags_by_key = {}

		for record in _tags_for:
			_tags_by_key[record["key"]] = record.get("tags", [])

	return _tags_by_key.get(entity_key, [])


## How high the terrain is at a place, or null where there is none.
func ground_height(x: float, z: float) -> Variant:
	for key in terrains.keys():
		var held = terrains[key]
		var there = terrain.height_at(held, held["holder"].global_position, x, z)

		if there != null:
			return there

	return null


## The way the ground faces at a place, from the terrain under it, or null.
func ground_normal(x: float, z: float) -> Variant:
	for key in terrains.keys():
		var held = terrains[key]
		var origin = held["holder"].global_position
		var there = terrain.height_at(held, origin, x, z)

		if there == null:
			continue

		var step = 1.5
		var east = terrain.height_at(held, origin, x + step, z)
		var west = terrain.height_at(held, origin, x - step, z)
		var north = terrain.height_at(held, origin, x, z - step)
		var south = terrain.height_at(held, origin, x, z + step)

		if east == null or west == null or north == null or south == null:
			return Vector3.UP

		return Vector3(west - east, 2.0 * step, north - south).normalized()

	return null


func _rebind(instance: Dictionary) -> AnimationPlayer:
	var found = sibling(instance["entityKey"], "mesh")

	if found == null or found["object"].get("node") == null:
		return null

	## A model with no clips has none however often it is looked at.
	if instance.get("searched") == found["object"]["node"]:
		return null

	instance["searched"] = found["object"]["node"]

	return find_player(found["object"]["node"])


## What the simulation produced is read first. Reporting after the command is
## applied would hand a document back its own request, so gravity would never
## be seen and a body told to rise once would rise for ever.
func _update_body(instance: Dictionary) -> void:
	var body = bodies.get(instance["entityKey"])

	if not (body is RigidBody3D):
		return

	set_state(instance["record"], {
		"velocity": [body.linear_velocity.x, body.linear_velocity.y,
			body.linear_velocity.z],
		"angular": [body.angular_velocity.x, body.angular_velocity.y,
			body.angular_velocity.z],
		"sleeping": body.sleeping,
		"grounded": false
	})

	## The command itself is applied on the simulation's own clock, in
	## _physics_process, and not here. See the note there. What it asks is kept
	## until a step has taken it: frames are drawn faster than the simulation
	## steps, and a command that lasts one frame (a jump) would otherwise be
	## replaced before any step saw it.
	var asked = instance["data"].get("velocity")

	if asked is Array:
		var held: Array = instance.get("latched", [null, null, null])

		for k in mini(3, asked.size()):
			if asked[k] != null:
				held[k] = asked[k]

		instance["latched"] = held


## A standing instruction to the simulation belongs on the simulation's clock.
##
## Writing a velocity from the drawing frame sets the body's state, and a state
## written between one step and the next lands at the start of the following
## one — on top of the velocity that step had just integrated. Reading the
## vertical and handing it straight back therefore undoes exactly the gravity
## that had been applied to it, and a body told once to rise rises for ever at
## the speed it started with. Read in the drawing frame, applied here.
func _physics_process(_delta: float) -> void:
	if data.is_empty():
		return

	for id in instances.keys():
		var instance = instances[id]

		if instance["type"] != "body":
			continue

		var body = bodies.get(instance["entityKey"])

		if not (body is RigidBody3D):
			continue

		var asked = instance["data"].get("velocity")

		if not (asked is Array):
			continue

		var live = body.linear_velocity
		var held: Array = instance.get("latched", [null, null, null])

		## A component given as null is left to the simulation, unless an
		## earlier frame asked for one that no step has yet taken.
		var want = [live.x, live.y, live.z]

		for k in 3:
			if asked.size() > k and asked[k] != null:
				want[k] = float(asked[k])
			elif held[k] != null:
				want[k] = float(held[k])

		body.linear_velocity = Vector3(want[0], want[1], want[2])
		instance["latched"] = [null, null, null]


func _update_query(instance: Dictionary) -> void:
	var data: Dictionary = instance["data"]

	if data.get("continuous") != true and instance.get("answered") == true:
		return

	instance["answered"] = true

	var space = get_world_3d().direct_space_state
	var kind = str(data.get("type", "ray"))
	var limit = int(data.get("limit", 1))
	var wanted = data.get("tags")

	var hits = []

	var origin = _ops.vector(data.get("origin"))

	if not (data.get("origin") is Array):
		var node = nodes.get(instance["entityKey"])
		if node != null:
			origin = node.global_position

	origin += _ops.vector(data.get("offset"))

	if kind == "overlap":
		var radius = 1.0
		var form = data.get("shape")

		if form is Dictionary:
			var size = form.get("size")
			radius = float(size) if (size is float or size is int) else radius
		elif data.get("distance") != null:
			radius = float(data["distance"])

		var ball = SphereShape3D.new()
		ball.radius = radius

		var params = PhysicsShapeQueryParameters3D.new()
		params.shape = ball
		params.transform = Transform3D(Basis(), origin)
		params.collide_with_areas = true

		var mine = bodies.get(instance["entityKey"])

		if mine != null:
			params.exclude = [mine.get_rid()]

		var shaped = space.intersect_shape(params, 32)

		var apart: Array[RID] = []
		if mine != null:
			apart.append(mine.get_rid())

		for result in shaped:
			var found = _describe_collision(result.get("collider"), origin,
				wanted)

			if found.is_empty():
				continue

			## The nearest point of the other body, not its centre: asked of
			## the simulation with everything else put aside.
			var aside: Array[RID] = apart.duplicate()
			for other in shaped:
				if other["rid"] != result["rid"]:
					aside.append(other["rid"])

			params.exclude = aside
			var rest = space.get_rest_info(params)

			if not rest.is_empty() and rest.get("rid") == result["rid"]:
				var point: Vector3 = rest["point"]
				var out: Vector3 = origin - point
				var far = out.length()
				var normal: Vector3 = rest["normal"]

				if far > 0.0001:
					if normal.dot(out) < 0.0:
						normal = -normal
				elif normal.length() < 0.0001:
					normal = Vector3.UP

				found = {
					"target": found["target"],
					"point": [point.x, point.y, point.z],
					"normal": [normal.x, normal.y, normal.z],
					"distance": far
				}

			hits.append(found)
	else:
		var direction = _ops.vector(data.get("direction"),
			Vector3(0, 0, -1)).normalized()

		var distance = float(data.get("distance", 1000.0))

		var beam = PhysicsRayQueryParameters3D.create(
			origin, origin + direction * distance
		)

		beam.collide_with_areas = true
		beam.collide_with_bodies = true

		## A probe cast from within a subject must not answer with the subject.
		## A ground probe that finds the feet it was cast from reports no
		## ground at all once the answer is filtered by tag.
		var own = bodies.get(instance["entityKey"])

		if own != null:
			beam.exclude = [own.get_rid()]

		beam.collision_mask = 1 | 128

		## What is not wanted is looked through, as a pick that is told what to
		## pick is.
		for _try in 8:
			var result = space.intersect_ray(beam)

			if result.is_empty():
				break

			var struck = _describe_ray(result, origin, wanted)

			if not struck.is_empty():
				hits.append(struck)
				break

			var skip: Array[RID] = []
			skip.append_array(beam.exclude)
			skip.append(result["rid"])
			beam.exclude = skip

	hits.sort_custom(_by_distance)

	if limit > 0:
		hits = hits.slice(0, limit)

	set_state(instance["record"], {"hits": hits})


func _owner_of(node) -> Array:
	var current = node

	while current != null:
		var key = current.get_meta("ace_entity") if current.has_meta("ace_entity") else null

		if key != null:
			return Array(str(key).split("/")) if str(key) != "" else []

		current = current.get_parent()

	return []


func _wanted_here(path: Array, wanted) -> bool:
	if not (wanted is Array) or wanted.is_empty():
		return true

	if path.is_empty():
		return false

	for tag in tags_of(_doc.path_key(path)):
		if tag in wanted:
			return true

	return false


var _owner_cache: Dictionary = {}
var _owner_frame: int = -1


func _describe_ray(result: Dictionary, origin: Vector3, wanted) -> Dictionary:
	if frame % 120 == 0 and _owner_frame != frame:
		_owner_frame = frame
		_owner_cache = {}

	var cid = result.get("collider_id", 0)
	var path
	if _owner_cache.has(cid):
		path = _owner_cache[cid]
	else:
		path = _owner_of(result.get("collider"))
		_owner_cache[cid] = path

	if not _wanted_here(path, wanted):
		return {}

	var point: Vector3 = result["position"]
	var normal: Vector3 = result["normal"]

	return {
		"target": path,
		"point": [point.x, point.y, point.z],
		"normal": [normal.x, normal.y, normal.z],
		"distance": origin.distance_to(point)
	}


func _describe_collision(collider, origin: Vector3, wanted) -> Dictionary:
	var cid = collider.get_instance_id() if is_instance_valid(collider) else 0
	var path
	if _owner_cache.has(cid):
		path = _owner_cache[cid]
	else:
		path = _owner_of(collider)
		_owner_cache[cid] = path

	if not _wanted_here(path, wanted):
		return {}

	var where = origin

	if collider is Node3D:
		where = collider.global_position

	var away = origin - where
	var far = away.length()

	var normal = away.normalized() if far > 0.0001 else Vector3.UP

	return {
		"target": path,
		"point": [where.x, where.y, where.z],
		"normal": [normal.x, normal.y, normal.z],
		"distance": far
	}


# ---------------------------------------------------------------- transforms

func _reflect() -> void:
	var live = {}
	var own_nodes = {}

	for record in resolved["entities"]:
		if record.get("scene") == false:
			continue

		live[record["key"]] = true

		var node = node_for(record["path"])
		var data: Dictionary = record["data"]

		_rehome(record, node, data)

		var body = bodies.get(record["key"])
		var driven = body is RigidBody3D and physics_on

		## (`enabled` as a word: false and nothing hash alike)
		var signature = hash([
			data.get("position"), data.get("rotation"), data.get("scale"), str(data.get("enabled"))
		])
		var unchanged = applied.get(record["key"]) == signature and not driven

		if driven:
			## A simulated entity owns its own pose. An authored transform is a
			## teleport, taken only when it changes and carried to the body;
			## every other frame the entity follows what the solver did.
			if applied.get(record["key"]) != signature:
				_place(node, data)
				body.global_transform = node.global_transform

			else:
				node.global_transform = body.global_transform

		elif not unchanged:
			_place(node, data)

		applied[record["key"]] = signature

		## Nothing here has moved since the last frame: what was said of it is as true as it was.
		if unchanged:
			continue

		node.visible = _ops.truth(data.get("enabled"), true)

		## The entity carries its own identity, so that a collision can be
		## attributed however the node has been reparented.
		node.set_meta("ace_entity", record["key"])

		## (An entity nested in this one has an identity of its own, which is not this, nor is anything under it.)
		if own_nodes.is_empty():
			for each in nodes.values():
				if is_instance_valid(each):
					own_nodes[each.get_instance_id()] = true

		for child in node.get_children():
			if child is Node3D and not own_nodes.has(child.get_instance_id()):
				child.set_meta("ace_entity", record["key"])
				for grand in child.get_children():
					if grand is Node3D and not own_nodes.has(grand.get_instance_id()):
						grand.set_meta("ace_entity", record["key"])

		var world = node.global_position
		var turn = node.global_basis.get_rotation_quaternion()

		set_state(record, {
			"position": [world.x, world.y, world.z],
			"rotation": [turn.x, turn.y, turn.z, turn.w],
			"scale": [node.scale.x, node.scale.y, node.scale.z]
		})

	for key in nodes.keys().duplicate():
		if live.has(key):
			continue

		if is_instance_valid(nodes[key]):
			nodes[key].queue_free()

		nodes.erase(key)
		bodies.erase(key)
		applied.erase(key)
		_spaces.erase(key)
		clear_state(key)


# ------------------------------------------------------------------- scripts

## The scripts of the fixed step (2.2.5): as many times as the step, `world.data.step` seconds, fits in the time that has gone by.
func _run_steps(delta: float) -> void:
	for record in resolved["components"]:
		if record["type"] == "world" and not record["reserved"]:
			step = maxf(0.001, float(record["data"].get("step", 1.0 / 60.0)))
			break

	_spent = minf(_spent + minf(delta, 0.25) * time_scale, step * 4.0)

	while _spent >= step - 0.000000001:
		_spent -= step
		_run_scripts("step")


func _run_scripts(phase: String) -> void:
	var due = []

	for record in resolved["components"]:
		if record["type"] != "script" or record["reserved"] == true:
			continue

		if record["data"].get("enabled") == false or record["data"].get("helper") == true:
			continue

		if str(record["data"].get("phase", "update")) != phase:
			continue

		due.append(record)

	var ordered = []

	for record in due:
		ordered.append({
			"rank": int(record["data"].get("order", 0)),
			"id": record["key"],
			"record": record
		})

	ordered.sort_custom(_by_rank)

	var dirty = false

	for entry in ordered:
		var current = entry["record"]

		var began = Time.get_ticks_usec()
		var outcome = _scripts.run(self, current, data)
		_keep_launch()
		_laps["script " + str(entry["id"])] = float(_laps.get("script " + str(entry["id"]), 0.0)) + (Time.get_ticks_usec() - began) / 1000.0

		if outcome.get("error") != null:
			set_state(current, {"error": outcome["error"]})
			continue

		set_state(current, {"error": null, "runs": outcome.get("runs", 0)})

		var output = outcome.get("output")

		## A script that has already made its patch as a structure hands it over
		## as it is; one that answered in text is read.
		if output is String:
			if output == "":
				continue

			output = JSON.parse_string(output)

			if output == null:
				set_state(current, {"error": "output is not valid JSON"})
				continue

		if output == null:
			continue

		if str(current["data"].get("output", "patch")) == "override":
			data = output
			dirty = true
			_keep_launch()
		else:
			## Asked before the patch is put in, of the document as it was: a
			## change that goes into the data of what is there leaves the walk
			## as true as it was.
			if _reshapes(output, data):
				dirty = true

			_doc.merge(data, output)
			_keep_launch()

	## The document is walked again once, after the last script, and not
	## between each pair of them.
	if dirty:
		resolved = _doc.collect(data)


## Does a patch change the shape of the document (a package, a component, a
## field that a package passes down), or only what is in the data of something
## that is already there?
func _reshapes(patch, at) -> bool:
	if not (patch is Dictionary) or not (at is Dictionary):
		return true

	for key in patch.keys():
		var value = patch[key]

		if key == "properties":
			if not (value is Dictionary) or not (at.get("properties") is Dictionary):
				return true

			for name in value.keys():
				if name != "meta":
					return true

				var meta = value["meta"]
				var held = at["properties"].get("meta")

				if not (meta is Dictionary) or not (held is Dictionary):
					return true

				for field in meta.keys():
					if field != "data" or not (meta["data"] is Dictionary) or not (held.get("data") is Dictionary):
						return true

		elif key == "utilities":
			if not (value is Dictionary) or not (at.get("utilities") is Dictionary):
				return true

			for name in value.keys():
				var utility = value[name]
				var held = at["utilities"].get(name)

				if not (utility is Dictionary) or not (held is Dictionary) or not (held.get("properties") is Dictionary):
					return true

				for field in utility.keys():
					if field != "properties" or not (utility["properties"] is Dictionary):
						return true

					for part in utility["properties"].keys():
						if part != "data" or not (utility["properties"]["data"] is Dictionary) or not (held["properties"].get("data") is Dictionary):
							return true

		elif key == "packages":
			if not (value is Dictionary) or not (at.get("packages") is Dictionary):
				return true

			for name in value.keys():
				if _reshapes(value[name], at["packages"].get(name)):
					return true

		else:
			return true

	return false


# ------------------------------------------------------------ reserved entity

func xr_modes() -> Array:
	return ["vr"] if _xr_interface != null else []


func xr_presenting() -> bool:
	return _xr_presenting


func request_xr(_camera: Camera3D, wanted: Dictionary, instance: Dictionary) -> void:
	var key = _doc.identity(instance["record"])

	if _xr_requested.has(key):
		return

	_xr_requested[key] = true

	var mode = str(wanted.get("mode", "vr"))
	var name = "OpenXR" if mode == "vr" else "WebXR"

	var found = XRServer.find_interface(name)

	if found == null:
		found = XRServer.find_interface("OpenXR")

	if found == null or not found.is_initialized():
		if found != null and found.initialize():
			pass
		else:
			report("camera", "requestXR",
				"no immersive runtime is available")
			return

	_xr_interface = found
	_xr_presenting = true

	get_viewport().use_xr = true

	DisplayServer.window_set_vsync_mode(DisplayServer.VSYNC_DISABLED)

	set_state(instance["record"], {
		"supported": [mode], "presenting": true
	})


func _sync(delta: float) -> void:
	var reserved = data.get("packages", {}).get(_doc.RESERVED)

	var time_data = {}
	var display_data = {}

	if reserved is Dictionary and reserved.get("utilities") is Dictionary:
		var held = reserved["utilities"]

		if held.get("time") is Dictionary:
			var props = held["time"].get("properties", {})
			if props.get("data") is Dictionary:
				time_data = props["data"]

		if held.get("display") is Dictionary:
			var shown = held["display"].get("properties", {})
			if shown.get("data") is Dictionary:
				display_data = shown["data"]

	time_scale = float(time_data.get("scale", 1.0))

	var unscaled: float = minf(delta, 0.25)

	elapsed += unscaled * time_scale

	var size = get_viewport().get_visible_rect().size

	var controllers = {}

	_gather_keyboard(controllers)
	_gather_pointer(controllers)
	_gather_pads(controllers)
	_gather_xr(controllers)

	if not (data.get("packages") is Dictionary):
		data["packages"] = {}

	## The state is rewritten wholesale each frame; only the authored data is
	## carried across, so that a scale or a cursor mode a script set persists.
	var fresh = {
		"properties": {"meta": {"state": {"references": _refs, "launch": _launch()}}},
		"utilities": {
			"time": {"properties": {
				"tags": ["time", _doc.TAG],
				"data": time_data,
				"state": {
					"delta": unscaled * time_scale,
					"unscaled": unscaled,
					"elapsed": elapsed,
					"frame": frame,
					"step": step,
					"now": Time.get_unix_time_from_system() * 1000.0
				}
			}},
			"display": {"properties": {
				"tags": ["display", _doc.TAG],
				"data": display_data,
				"state": {
					"size": [size.x, size.y],
					"ratio": 1.0,
					"aspect": size.x / maxf(1.0, size.y),
					"focused": true,
					"fullscreen": DisplayServer.window_get_mode()
						== DisplayServer.WINDOW_MODE_FULLSCREEN,
					"gesture": _gesture,
					"locked": Input.get_mouse_mode()
						== Input.MOUSE_MODE_CAPTURED,
					"fps": Engine.get_frames_per_second(),
					"xr": {"presenting": _xr_presenting}
				}
			}}
		},
		"packages": {"controllers": {"utilities": controllers}}
	}

	## What is new each frame is the state. The shape is the same unless a
	## controller has come or gone, and then the document is walked again;
	## otherwise the state is put in where it is, and nothing needs walking.
	var signature = ",".join(controllers.keys())
	var held = data["packages"].get(_doc.RESERVED)

	if held is Dictionary and signature == _engine_signature:
		held["properties"] = fresh["properties"]
		held["utilities"]["time"]["properties"]["state"] = fresh["utilities"]["time"]["properties"]["state"]
		held["utilities"]["display"]["properties"]["state"] = fresh["utilities"]["display"]["properties"]["state"]

		for alias in controllers.keys():
			held["packages"]["controllers"]["utilities"][alias]["properties"]["state"] = controllers[alias]["properties"]["state"]

	else:
		data["packages"][_doc.RESERVED] = fresh
		_engine_signature = signature
		_walk_again = true

	match str(display_data.get("cursor", "default")):
		"locked": Input.set_mouse_mode(Input.MOUSE_MODE_CAPTURED)
		"hidden": Input.set_mouse_mode(Input.MOUSE_MODE_HIDDEN)
		_: Input.set_mouse_mode(Input.MOUSE_MODE_VISIBLE)


## The keys, by the names of the browser's `KeyboardEvent.code`: a letter is
## `KeyA`, a digit `Digit1`, and the rest are named as below.
const KEYS = {
	"Space": KEY_SPACE, "Enter": KEY_ENTER, "Escape": KEY_ESCAPE, "Tab": KEY_TAB,
	"Backspace": KEY_BACKSPACE, "Delete": KEY_DELETE, "Insert": KEY_INSERT,
	"Home": KEY_HOME, "End": KEY_END, "PageUp": KEY_PAGEUP, "PageDown": KEY_PAGEDOWN,
	"ShiftLeft": KEY_SHIFT, "ShiftRight": KEY_SHIFT,
	"ControlLeft": KEY_CTRL, "ControlRight": KEY_CTRL,
	"AltLeft": KEY_ALT, "AltRight": KEY_ALT,
	"ArrowUp": KEY_UP, "ArrowDown": KEY_DOWN, "ArrowLeft": KEY_LEFT, "ArrowRight": KEY_RIGHT,
	"Minus": KEY_MINUS, "Equal": KEY_EQUAL, "Comma": KEY_COMMA, "Period": KEY_PERIOD,
	"Slash": KEY_SLASH, "Semicolon": KEY_SEMICOLON, "Quote": KEY_APOSTROPHE,
	"BracketLeft": KEY_BRACKETLEFT, "BracketRight": KEY_BRACKETRIGHT,
	"Backslash": KEY_BACKSLASH, "Backquote": KEY_QUOTELEFT
}

var _key_map: Dictionary = {}
var _tapped: Array = []


func _key_table() -> Dictionary:
	if _key_map.is_empty():
		_key_map = KEYS.duplicate()

		for index in 26:
			_key_map["Key" + String.chr(65 + index)] = KEY_A + index

		for digit in 10:
			_key_map["Digit" + str(digit)] = KEY_0 + digit

		for number in range(1, 13):
			_key_map["F" + str(number)] = KEY_F1 + number - 1

	return _key_map


func _code_of(event: InputEventKey) -> String:
	var table = _key_table()
	var found = event.physical_keycode if event.physical_keycode != 0 else event.keycode

	for name in table.keys():
		if table[name] == found:
			return name

	return ""


func _publish(controllers: Dictionary, alias: String, device: String,
		index: int, handedness: String, digital: Array, pressed: Array,
		released: Array, analog: Dictionary, extra = {}) -> void:

	var reported = {
		"device": device, "index": index, "handedness": handedness,
		"digital": digital, "pressed": pressed, "released": released,
		"analog": analog
	}

	for key in extra.keys():
		reported[key] = extra[key]

	controllers[alias] = {"properties": {
		"tags": ["controller", _doc.TAG],
		"data": {},
		"state": reported
	}}


func _gather_keyboard(controllers: Dictionary) -> void:
	var digital = []

	var table = _key_table()

	for name in table.keys():
		if Input.is_physical_key_pressed(table[name]):
			digital.append(name)

	## A key tapped and let go between two frames is still struck in one.
	for name in _tapped:
		if not (name in digital):
			digital.append(name)

	_tapped = []

	## `ACE_KEYS` is `frame:Key,frame:Key`: a key held for three frames, for a test
	for entry in OS.get_environment("ACE_KEYS").split(",", false):
		var pair = entry.split(":")

		if pair.size() == 2 and frame >= int(pair[0]) and frame < int(pair[0]) + 3 and not (pair[1] in digital):
			digital.append(pair[1])
			_gesture = true

	if _drive != null:
		for code in _drive.keys(self):
			if not (code in digital):
				digital.append(code)
				_gesture = true

	var previous: Array = _previous_keys.get("keyboard-0", [])

	var pressed = []
	var released = []

	for name in digital:
		if not (name in previous):
			pressed.append(name)

	for name in previous:
		if not (name in digital):
			released.append(name)

	_previous_keys["keyboard-0"] = digital

	_publish(controllers, "keyboard-0", "keyboard", 0, "none",
		digital, pressed, released, {})


func _gather_pointer(controllers: Dictionary) -> void:
	var previous: Array = _previous_keys.get("pointer-0", [])

	var pressed = []
	var released = []

	for name in _pointer_buttons:
		if not (name in previous):
			pressed.append(name)

	for name in previous:
		if not (name in _pointer_buttons):
			released.append(name)

	_previous_keys["pointer-0"] = _pointer_buttons.duplicate()

	_publish(controllers, "pointer-0", "pointer", 0, "none",
		_pointer_buttons.duplicate(), pressed, released, _pointer.duplicate())


func _gather_pads(controllers: Dictionary) -> void:
	for device in Input.get_connected_joypads():
		var digital = []

		var buttons = {
			JOY_BUTTON_A: "a", JOY_BUTTON_B: "b", JOY_BUTTON_X: "x",
			JOY_BUTTON_Y: "y",
			JOY_BUTTON_LEFT_SHOULDER: "left-bumper",
			JOY_BUTTON_RIGHT_SHOULDER: "right-bumper",
			JOY_BUTTON_START: "start", JOY_BUTTON_BACK: "select",
			JOY_BUTTON_DPAD_UP: "up", JOY_BUTTON_DPAD_DOWN: "down",
			JOY_BUTTON_DPAD_LEFT: "left", JOY_BUTTON_DPAD_RIGHT: "right"
		}

		for code in buttons.keys():
			if Input.is_joy_button_pressed(device, code):
				digital.append(buttons[code])

		var alias = "gamepad-" + str(device)
		var previous: Array = _previous_keys.get(alias, [])

		var pressed = []
		var released = []

		for name in digital:
			if not (name in previous):
				pressed.append(name)

		for name in previous:
			if not (name in digital):
				released.append(name)

		_previous_keys[alias] = digital

		_publish(controllers, alias, "gamepad", device, "none",
			digital, pressed, released, {
				"left-x": Input.get_joy_axis(device, JOY_AXIS_LEFT_X),
				"left-y": -Input.get_joy_axis(device, JOY_AXIS_LEFT_Y),
				"right-x": Input.get_joy_axis(device, JOY_AXIS_RIGHT_X),
				"right-y": -Input.get_joy_axis(device, JOY_AXIS_RIGHT_Y),
				"left-trigger": Input.get_joy_axis(device, JOY_AXIS_TRIGGER_LEFT),
				"right-trigger": Input.get_joy_axis(device, JOY_AXIS_TRIGGER_RIGHT)
			})


## Tracked controllers are published as the same component as a keyboard or a
## pad, with a pose and a pointing ray added, and aliased by handedness.
func _gather_xr(controllers: Dictionary) -> void:
	if not _xr_presenting:
		return

	for child in get_tree().root.find_children("*", "XRController3D", true, false):
		var hand = "none"

		if child.tracker == "left_hand":
			hand = "left"
		elif child.tracker == "right_hand":
			hand = "right"

		var alias = "xr-controller-" + hand
		var digital = []

		for name in ["trigger_click", "grip_click", "primary_click",
				"ax_button", "by_button"]:
			if child.is_button_pressed(name):
				digital.append({
					"trigger_click": "trigger", "grip_click": "squeeze",
					"primary_click": "thumbstick", "ax_button": "a",
					"by_button": "b"
				}[name])

		if "trigger" in digital and not ("select" in digital):
			digital.append("select")

		var previous: Array = _previous_keys.get(alias, [])

		var pressed = []
		var released = []

		for name in digital:
			if not (name in previous):
				pressed.append(name)

		for name in previous:
			if not (name in digital):
				released.append(name)

		_previous_keys[alias] = digital

		var stick = child.get_vector2("primary")

		var forward = -child.global_basis.z

		_publish(controllers, alias, "xr-controller", 0, hand,
			digital, pressed, released, {
				"thumbstick-x": stick.x,
				"thumbstick-y": stick.y,
				"trigger": child.get_float("trigger"),
				"squeeze": child.get_float("grip")
			}, {
				"pose": {
					"position": [child.global_position.x,
						child.global_position.y, child.global_position.z],
					"rotation": [0, 0, 0, 1]
				},
				"ray": {
					"origin": [child.global_position.x,
						child.global_position.y, child.global_position.z],
					"direction": [forward.x, forward.y, forward.z]
				}
			})
