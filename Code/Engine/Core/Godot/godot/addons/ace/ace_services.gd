## The components that reach outside the scene: `storage` (Liberty §2.3.23) and
## `speech` (§2.3.22).
extends RefCounted

const FILE = "user://ace_storage.json"

var _kept: Dictionary = {}
var _loaded: bool = false


func _open() -> void:
	if _loaded:
		return

	_loaded = true

	if FileAccess.file_exists(FILE):
		var found = JSON.parse_string(FileAccess.get_file_as_string(FILE))

		if found is Dictionary:
			_kept = found


func _save() -> void:
	var file = FileAccess.open(FILE, FileAccess.WRITE)

	if file != null:
		file.store_string(JSON.stringify(_kept))


# ------------------------------------------------------------------ storage

func storage(runtime, instance: Dictionary) -> Dictionary:
	_open()

	var key = str(instance["data"].get("key", ""))

	runtime.set_state(instance["record"], {
		"available": key != "",
		"value": str(_kept.get(key, "")),
		"revision": int(instance["data"].get("revision", 0))
	})

	## What the document says on the frame it is made is what is already kept.
	return {"written": int(instance["data"].get("revision", 0))}


func storage_update(runtime, instance: Dictionary) -> void:
	var data: Dictionary = instance["data"]
	var object: Dictionary = instance["object"]
	var revision = int(data.get("revision", 0))

	if revision == object["written"]:
		return

	object["written"] = revision

	var key = str(data.get("key", ""))

	if key == "":
		return

	var value = str(data.get("value", ""))

	if value == "":
		_kept.erase(key)
	else:
		_kept[key] = value

	_save()

	runtime.set_state(instance["record"], {
		"available": true, "value": value, "revision": revision
	})


# ------------------------------------------------------------------- speech

func speech(runtime, instance: Dictionary) -> Dictionary:
	var voices = DisplayServer.tts_get_voices()

	runtime.set_state(instance["record"], {
		"supported": voices.size() > 0, "speaking": false, "voices": voices.size()
	})

	return {"said": int(instance["data"].get("revision", 0))}


func speech_update(runtime, instance: Dictionary) -> void:
	var data: Dictionary = instance["data"]
	var object: Dictionary = instance["object"]
	var revision = int(data.get("revision", 0))

	if revision != object["said"]:
		object["said"] = revision

		var text = str(data.get("text", ""))

		DisplayServer.tts_stop()

		if text != "" and data.get("mute") != true:
			var wanted = DisplayServer.tts_get_voices_for_language(str(data.get("lang", "en")))

			if wanted.size() > 0:
				var named = wanted[0]

				if data.get("voice") is String:
					for id in wanted:
						if str(data["voice"]).to_lower() in str(id).to_lower():
							named = id
							break

				DisplayServer.tts_speak(text, named, int(50.0 * float(data.get("volume", 1.0))),
					float(data.get("pitch", 1.0)), float(data.get("rate", 1.0)))

	runtime.set_state(instance["record"], {
		"supported": DisplayServer.tts_get_voices().size() > 0,
		"speaking": DisplayServer.tts_is_speaking(),
		"voices": DisplayServer.tts_get_voices().size()
	})
