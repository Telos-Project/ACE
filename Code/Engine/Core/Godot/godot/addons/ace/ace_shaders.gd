## The shaders a game keeps in its assets (Liberty §2.8), as Godot reads them.
##
## A role is looked up in the game's shader folder: its manifest is read, the
## variant for this renderer (`godot`, `gdshader`) is taken, and a material is
## made of it. A game that has no such variant, or no folder, or a file that
## cannot be read, is not stopped: the caller is told there is nothing, and
## draws with what the engine has of its own.
extends RefCounted

const BACKEND = "godot"
const LANGUAGE = "gdshader"

var folder: String = "assets/content/resources/shaders/"
var _roles: Dictionary = {}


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


## The shader for a role, or null. Said once, and kept: `{ shader, report }`
## where the report is what a state field of the component says (§2.8.3).
func role(runtime, name: String) -> Dictionary:
	if _roles.has(name):
		return _roles[name]

	var held = {"shader": null, "report": {"role": name, "level": "builtin"}}
	_roles[name] = held

	var root = _root(runtime)

	if root == "":
		return held

	var index = _json(root.path_join("index.json"))

	if not (index is Dictionary):
		return held

	for entry in index.get("shaders", []):
		var manifest = _json(root.path_join(str(entry)))

		if not (manifest is Dictionary) or manifest.get("role") != name:
			continue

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
				"role": name, "level": "variant", "backend": BACKEND,
				"language": LANGUAGE, "file": str(variant.get("shader"))
			}

			return held

	return held


func _json(path: String) -> Variant:
	if not FileAccess.file_exists(path):
		return null

	return JSON.parse_string(FileAccess.get_file_as_string(path))
