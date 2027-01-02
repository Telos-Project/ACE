## The shaders a game keeps in its assets (Liberty §2.1.6), as Godot reads them.
##
## A name is looked up in the game's shader folder: its manifest is read, the
## variant for this renderer (`godot`, `gdshader`) is taken, and a material is
## made of it. A game that has no such variant, or no folder, or a file that
## cannot be read, is not stopped: the caller is told there is nothing, and
## draws with what the engine has of its own.
extends RefCounted

const BACKEND = "godot"
const LANGUAGE = "gdshader"

var folder: String = "assets/content/resources/shaders/"
var _named: Dictionary = {}


## Where the folder is, or false for none (`world.boot.shaders`).
func configure(world_data: Dictionary) -> void:
	var boot = world_data.get("boot")

	if boot is Dictionary and boot.has("shaders"):
		var given = boot["shaders"]

		if given is String:
			folder = given
		elif given == false:
			folder = ""


func _root(runtime) -> String:
	if folder == "":
		return ""

	if runtime.assets_root != "":
		var there = runtime.assets_root.path_join(folder)

		if FileAccess.file_exists(there.path_join("index.json")):
			return there

	var inside = "res://".path_join(folder)

	if FileAccess.file_exists(inside.path_join("index.json")):
		return inside

	return ""


## The shader of a name, or null. Said once, and kept: `{ shader, report }`
## where the report is what a state field of the component says (§2.1.6.3).
## `kind` is what the caller draws ("surface" or "post"): a shader of another
## kind is not used. A shader whose manifest has a `displacement` (§2.1.6.5) is
## not used either, for this host's physics does not take it.
func named(runtime, name: String, kind: String = "") -> Dictionary:
	if _named.has(name):
		return _named[name]

	var held = {"shader": null, "report": {"name": name, "level": "builtin"}}
	_named[name] = held

	var root = _root(runtime)

	if root == "":
		return held

	var index = _json(root.path_join("index.json"))

	if not (index is Dictionary):
		return held

	for entry in index.get("shaders", []):
		var manifest = _json(root.path_join(str(entry)))

		if not (manifest is Dictionary) or manifest.get("name", manifest.get("role")) != name:
			continue

		if kind != "" and manifest.has("kind") and manifest["kind"] != kind:
			held["report"]["error"] = "a shader of the kind " + str(manifest["kind"]) + " is not drawn as " + kind + " by this host"
			return held

		if manifest.get("displacement") is Dictionary:
			held["report"]["error"] = "this host does not give the displacement of a shader to its physics"
			return held

		for variant in manifest.get("variants", []):
			if variant.get("backend") != BACKEND or variant.get("language") != LANGUAGE:
				continue

			var file = root.path_join(str(variant.get("shader", "")))

			if not FileAccess.file_exists(file):
				held["report"]["error"] = str(variant.get("shader")) + " was not found"
				return held

			var made = Shader.new()
			made.code = FileAccess.get_file_as_string(file)

			held["shader"] = made
			held["report"] = {
				"name": name, "level": "variant", "backend": BACKEND,
				"language": LANGUAGE, "file": str(variant.get("shader"))
			}

			return held

		held["report"]["error"] = "no variant of this shader is for this host's graphics interface"
		return held

	if name.begins_with("ace.") == false:
		held["report"]["error"] = "there is no shader of this name in the shaders folder"

	return held


## The shader that a component's `shader` names, when it has one that can be used;
## otherwise the host's own of `builtin` (drawn as without a shader), with what
## went wrong in the report.
func chosen(runtime, data: Dictionary, builtin: String, kind: String = "surface") -> Dictionary:
	var wanted = data.get("shader")

	if not (wanted is String) or wanted == "":
		return named(runtime, builtin, kind)

	var own = named(runtime, wanted, kind)

	if own["shader"] != null:
		return own

	var plain = named(runtime, builtin, kind) if builtin != "" else {"shader": null, "report": {}}

	return {"shader": plain["shader"], "report": own["report"], "custom": false}


## What a component's `uniforms` (§2.1.6.2) give the shader, by their names.
func give(material: ShaderMaterial, data: Dictionary) -> void:
	var values = data.get("uniforms")

	if not (values is Dictionary):
		return

	for key in values.keys():
		var value = values[key]

		if value is Array:
			var numbers = PackedFloat32Array()

			for item in value:
				numbers.append(float(item))

			match numbers.size():
				2: value = Vector2(numbers[0], numbers[1])
				3: value = Vector3(numbers[0], numbers[1], numbers[2])
				4: value = Vector4(numbers[0], numbers[1], numbers[2], numbers[3])
				_: continue

		material.set_shader_parameter(str(key), value)


func _json(path: String) -> Variant:
	if not FileAccess.file_exists(path):
		return null

	return JSON.parse_string(FileAccess.get_file_as_string(path))
