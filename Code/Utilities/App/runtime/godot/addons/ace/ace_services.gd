## The components that reach outside the scene: `storage` (Liberty §2.3.23) and
## `speech` (§2.3.22). `listen`, `capture` and `serial` (§2.3.4, §2.3.1, §2.3.5) are made here too, to say what this machine does
## of them: Godot has no speech recognition, no microphone or camera capture and no serial or Bluetooth devices to give a document, so each says so.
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

		if object.get("recording") != null:
			object["recording"].stop()

		## A line with a recording is said from it; the machine's voice says
		## the line only if no recording can be played.
		var recorded = false

		if text != "" and data.get("mute") != true and data.get("sources") is Array:
			recorded = _recite(runtime, object, data)

		if text != "" and data.get("mute") != true and not recorded:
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
		"speaking": DisplayServer.tts_is_speaking() or (object.get("recording") != null and object["recording"].playing),
		"voices": DisplayServer.tts_get_voices().size()
	})


## Plays the first of the recordings that can be played. A location that has
## failed once is not tried again.
func _recite(runtime, object: Dictionary, data: Dictionary) -> bool:
	var failed: Dictionary = object.get("failed", {})

	object["failed"] = failed

	for source in data["sources"]:
		if not (source is String) or failed.has(source):
			continue

		var stream = runtime.load_asset(source)

		if not (stream is AudioStream):
			failed[source] = true
			continue

		if object.get("recording") == null:
			var player = AudioStreamPlayer.new()

			player.name = "voice"
			runtime.add_child(player)
			object["recording"] = player

		var voice: AudioStreamPlayer = object["recording"]

		voice.stream = stream
		voice.volume_db = linear_to_db(maxf(0.0001, float(data.get("volume", 1.0))))
		voice.pitch_scale = maxf(0.01, float(data.get("rate", 1.0)))
		voice.play()

		return true

	return false


# ------------------------------------------------------------------- listen, capture, serial: what this machine does not have

func listen(runtime, instance: Dictionary) -> Dictionary:
	runtime.set_state(instance["record"], {
		"supported": false, "listening": false, "transcript": "", "confidence": 0, "revision": 0, "partial": "", "error": "unsupported"
	})

	return {}


func capture(runtime, instance: Dictionary) -> Dictionary:
	var data: Dictionary = instance["data"]
	var wanted = data.get("enabled", true) != false and str(data.get("source", "")) != ""

	var state = {"supported": false, "recording": false, "captured": 0, "status": "idle"}

	if wanted:
		state["status"] = "failed"
		state["error"] = "unsupported"

	runtime.set_state(instance["record"], state)

	return {}


func serial(runtime, instance: Dictionary) -> Dictionary:
	var data: Dictionary = instance["data"]
	var state = {
		"available": false, "revision": int(data.get("revision", 0)), "attempts": 0, "sent": 0, "refused": 0, "dropped": 0, "queued": 0, "inbox": []
	}

	if data.get("enabled", true) != false:
		state["status"] = "failed"
		state["error"] = "unavailable"

	runtime.set_state(instance["record"], state)

	return {}
