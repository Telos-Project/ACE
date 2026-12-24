## A script of steps for a test, in the same form every adapter reads:
##   [{ "wait": seconds }, { "set": entity, "data": {...} }, { "key": code, "for": seconds },
##    { "dump": [entity ...], "label": name }, { "shot": png }, { "quit": true }]
## It is named by the environment variable `ACE_DRIVE`; the dumps are written to the file the script's `out` names, as the run goes on.
var steps: Array = []
var out_path: String = ""
var at: int = -1
var until: float = 0.0
var dumps: Array = []
var held: Dictionary = {}
var done: bool = false
var started: int = 0


func begin(path: String) -> bool:
	var file = FileAccess.open(path, FileAccess.READ)

	if file == null:
		push_error("ACE: no drive file " + path)
		return false

	var spec = JSON.parse_string(file.get_as_text())

	if not (spec is Dictionary):
		return false

	steps = spec.get("steps", [])
	out_path = str(spec.get("out", "ace-drive-out.json"))
	started = Time.get_ticks_msec()
	return true


## The keys held now, for the keyboard.
func keys(runtime) -> Array:
	var now: Array = []

	for code in held.keys():
		if runtime.elapsed < held[code]:
			now.append(code)

	return now


func _entity(runtime, key: String) -> Dictionary:
	var node = runtime.data

	for part in key.split("."):
		var kids = node.get("packages", {}) if node is Dictionary else {}

		if not (kids is Dictionary) or not (kids.get(part) is Dictionary):
			return {}

		node = kids[part]

	return node


func _meta(entity: Dictionary, field: String) -> Dictionary:
	var props = entity.get("properties", {})

	if not (props is Dictionary) or not (props.get("meta") is Dictionary):
		return {}

	var meta = props["meta"]

	if not (meta.get(field) is Dictionary):
		meta[field] = {}

	return meta[field]


func tick(runtime) -> void:
	if done or runtime.frame < 3:
		return

	while true:
		if at >= 0 and runtime.elapsed < until:
			return

		at += 1

		if at >= steps.size():
			_finish(runtime)
			return

		var step = steps[at]

		if step.has("wait"):
			until = runtime.elapsed + float(step["wait"])
			continue

		if step.has("set"):
			var entity = _entity(runtime, str(step["set"]))

			if entity.is_empty():
				push_warning("ACE: drive: no entity " + str(step["set"]))
			else:
				runtime._doc.merge(_meta(entity, "data"), step.get("data", {}))
				runtime._walk_again = true

			continue

		if step.has("key"):
			held[str(step["key"])] = runtime.elapsed + float(step.get("for", 0.1)) + 0.05
			continue

		if step.has("dump"):
			var entities = {}

			for key in step["dump"]:
				var entity = _entity(runtime, str(key))

				if not entity.is_empty():
					entities[str(key)] = entity.duplicate(true)

			dumps.append({
				"label": str(step.get("label", "")), "frame": runtime.frame, "elapsed": runtime.elapsed,
				"entities": entities, "errors": runtime.errors.slice(0, 40).map(func(e): return str(e.get("type", "")) + " " + str(e.get("hook", "")) + ": " + str(e.get("message", "")))
			})
			continue

		if step.has("shot"):
			runtime.get_viewport().get_texture().get_image().save_png(str(step["shot"]))
			continue

		if step.has("quit"):
			_finish(runtime)
			return


func _finish(runtime) -> void:
	done = true

	var file = FileAccess.open(out_path, FileAccess.WRITE)
	file.store_string(JSON.stringify({
		"dumps": dumps, "frames": runtime.frame,
		"seconds": (Time.get_ticks_msec() - started) / 1000.0,
		"slowFrames": runtime._times.filter(func(t): return t > 100.0).size(),
		"maxFrameMs": runtime._times.max() if runtime._times.size() > 0 else 0,
		"profileMs": runtime._laps.keys().reduce(func(a, k): a[k] = snappedf(runtime._laps[k] * 1000.0, 0.1); return a, {})
	}))
	file.close()
	runtime.get_tree().quit()
