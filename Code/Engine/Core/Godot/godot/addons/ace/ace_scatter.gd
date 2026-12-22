## The `scatter` component (Liberty §2.3.19): many copies of a few models, read
## from a table, drawn a chunk at a time at the level of detail the viewer's
## distance asks for.
##
## Each part of a model is one MultiMesh for a chunk, so that a forest is a few
## draw calls a chunk and not a node a tree.
extends RefCounted

const RECORD = 5


## What `sway`, `skin` and `lit` (§2.3.19) ask of the way the instances are
## drawn, in one shader of the adapter's own: the tops are blown about, the
## surface is painted with a picture laid on in the world from three directions
## and lit as the ground is, and the back of a surface is lit as its front is.
const LOOK := """shader_type spatial;
render_mode cull_disabled;

uniform vec4 albedo_color : source_color = vec4(1.0);
uniform sampler2D albedo_tex : source_color, filter_linear_mipmap, repeat_enable;
uniform bool has_tex = false;
uniform bool vertex_colour = false;
uniform float scissor = -1.0;
uniform float roughness_value = 1.0;
uniform bool use_skin = false;
uniform sampler2D skin_tex : source_color, filter_linear_mipmap, repeat_enable;
uniform float tile = 8.0;
uniform float desaturate = 0.4;
uniform float shade = 1.0;
uniform vec3 tint = vec3(1.0);
uniform float soften = 0.35;
uniform bool lit_up = false;
uniform float sway_amount = 0.0;
uniform float sway_speed = 1.0;
uniform float sway_scale = 0.3;

varying vec3 wpos;
varying vec3 wnorm;

void vertex() {
	vec4 w = MODEL_MATRIX * vec4(VERTEX, 1.0);
	vec3 origin = MODEL_MATRIX[3].xyz;
	float h = clamp((w.y - origin.y) / 0.5, 0.0, 1.0);
	h *= h;
	float phase = TIME * sway_speed + (origin.x + origin.z * 0.7) * sway_scale;
	vec3 blow = vec3(sin(phase), 0.0, cos(phase * 0.83)) * sway_amount * h;
	w.xyz += blow;
	wpos = w.xyz;
	wnorm = normalize((MODEL_MATRIX * vec4(NORMAL, 0.0)).xyz);
	VERTEX = (inverse(MODEL_MATRIX) * w).xyz;
}

void fragment() {
	vec4 c = albedo_color;
	if (has_tex) c *= texture(albedo_tex, UV);
	if (vertex_colour) c *= COLOR;
	if (scissor >= 0.0 && c.a < scissor) discard;
	vec3 colour = c.rgb;

	if (use_skin) {
		vec3 n = pow(abs(wnorm), vec3(4.0));
		n /= max(n.x + n.y + n.z, 0.0001);
		vec3 t = texture(skin_tex, wpos.zy / tile).rgb * n.x + texture(skin_tex, wpos.xz / tile).rgb * n.y + texture(skin_tex, wpos.xy / tile).rgb * n.z;
		float grey = dot(t, vec3(0.299, 0.587, 0.114));
		colour = mix(t, vec3(grey), desaturate) * shade * tint;
		vec3 up = normalize((VIEW_MATRIX * vec4(0.0, 1.0, 0.0, 0.0)).xyz);
		NORMAL = normalize(mix(NORMAL, up, soften));
		ROUGHNESS = 1.0;
	} else {
		ROUGHNESS = roughness_value;
	}

	if (lit_up && !FRONT_FACING) NORMAL = -NORMAL;

	ALBEDO = colour;
}
"""

static var _look_shader: Shader = null


## The material for one surface of a model, or null when nothing is asked.
func _look(runtime, data: Dictionary, surface: Material) -> ShaderMaterial:
	var sway = data.get("sway")
	var skin = data.get("skin")

	if not (sway is Dictionary) and not (skin is Dictionary) and data.get("lit") != "up":
		return null

	if _look_shader == null:
		_look_shader = Shader.new()
		_look_shader.code = LOOK

	var made = ShaderMaterial.new()
	made.shader = _look_shader

	if surface is BaseMaterial3D:
		made.set_shader_parameter("albedo_color", surface.albedo_color)
		made.set_shader_parameter("roughness_value", surface.roughness)

		made.set_shader_parameter("vertex_colour", surface.vertex_color_use_as_albedo)

		if surface.albedo_texture != null:
			made.set_shader_parameter("albedo_tex", surface.albedo_texture)
			made.set_shader_parameter("has_tex", true)

		if surface.transparency == BaseMaterial3D.TRANSPARENCY_ALPHA_SCISSOR:
			made.set_shader_parameter("scissor", surface.alpha_scissor_threshold)

	if sway is Dictionary:
		made.set_shader_parameter("sway_amount", float(sway.get("amount", 0.0)))
		made.set_shader_parameter("sway_speed", float(sway.get("speed", 1.0)))
		made.set_shader_parameter("sway_scale", float(sway.get("scale", 0.3)))

	if skin is Dictionary:
		var picture = runtime.load_asset(skin.get("base")) if skin.get("base") is String else null

		if picture is Texture2D:
			made.set_shader_parameter("use_skin", true)
			made.set_shader_parameter("skin_tex", picture)
			made.set_shader_parameter("tile", float(skin.get("tile", 8.0)))
			made.set_shader_parameter("desaturate", float(skin.get("desaturate", 0.4)))
			made.set_shader_parameter("shade", float(skin.get("shade", 1.0)))
			made.set_shader_parameter("tint", runtime._ops.vector(skin.get("tint"), Vector3(1, 1, 1)))
			made.set_shader_parameter("soften", float(skin.get("soften", 0.35)))

	made.set_shader_parameter("lit_up", data.get("lit") == "up")

	return made


## The model as it is to be drawn: a copy, once for each, with a look of its own
## on each surface where one is asked for.
func _painted(runtime, data: Dictionary, object: Dictionary, mesh: Mesh) -> Mesh:
	var key = mesh.get_instance_id()

	if object["looks"].has(key):
		return object["looks"][key]

	var copy = mesh

	if mesh.get_surface_count() > 0:
		var made = mesh.duplicate()
		var changed = false

		for surface in mesh.get_surface_count():
			var look = _look(runtime, data, mesh.surface_get_material(surface))

			if look != null:
				made.surface_set_material(surface, look)
				changed = true

		if changed:
			copy = made

	object["looks"][key] = copy

	return copy


func create(runtime, instance: Dictionary) -> Dictionary:
	var data: Dictionary = instance["data"]
	var object = {
		"ready": false, "models": [], "buckets": {}, "count": 0, "frame": 0,
		"last": null, "pending": false, "holder": runtime.node_for(instance["entity"]),
		"supers": {}, "dirty": {}, "asleep": false, "nodes": [], "looks": {}
	}

	var locations = _list(data.get("table"))

	if (locations.is_empty() and not (data.get("sample") is Dictionary)) or not (data.get("lods") is Array):
		runtime.set_state(instance["record"], {
			"loaded": false, "error": "scatter needs data.table (or data.sample) and data.lods"
		})
		return object

	var table = PackedFloat32Array()
	var located = "sample"

	if data.get("sample") is Dictionary and locations.is_empty():
		table = _sampled(data["sample"])
	else:
		located = ""

		for source in locations:
			var path = runtime.resolve_asset(source)

			if path != "" and FileAccess.file_exists(path):
				var bytes = FileAccess.get_file_as_bytes(path)

				table = bytes.to_float32_array()
				located = source
				break

		if located == "":
			runtime.set_state(instance["record"], {"loaded": false, "error": "all sources failed"})
			return object

	for lod in data["lods"]:
		var found = null

		for source in _list(lod.get("source")):
			found = runtime.load_asset(source)

			if found != null:
				break

		object["models"].append(_parts(found) if found != null else [])

	var chunk = float(data.get("chunk", 256))

	object["count"] = table.size() / RECORD

	var groups = {}

	for index in object["count"]:
		var x = table[index * RECORD]
		var z = table[index * RECORD + 2]
		var key = str(floori(x / chunk)) + "," + str(floori(z / chunk))

		if not groups.has(key):
			groups[key] = []

		groups[key].append(index)

	for key in groups.keys():
		var list: Array = groups[key]
		var parts = key.split(",")
		var array = PackedFloat32Array()
		var sum = 0.0

		array.resize(list.size() * RECORD)

		for slot in list.size():
			for k in RECORD:
				array[slot * RECORD + k] = table[list[slot] * RECORD + k]

			sum += table[list[slot] * RECORD + 1]

		var i = int(parts[0])
		var j = int(parts[1])

		object["buckets"][key] = {
			"key": key, "i": i, "j": j, "super": null, "array": array,
			"count": list.size(), "cx": (i + 0.5) * chunk, "cz": (j + 0.5) * chunk,
			"cy": sum / list.size(), "half": chunk / 2.0, "lod": -1, "nodes": []
		}

	object["ready"] = true

	runtime.set_state(instance["record"], {
		"loaded": true, "source": located,
		"instances": object["count"], "chunks": object["buckets"].size()
	})

	return object


func _list(value) -> Array:
	if value is String:
		return [value]

	if value is Array:
		return value.filter(func(entry): return entry is String)

	return []


## The same rule the browser uses, so the same island has the same grass.
func _sampled(sample: Dictionary) -> PackedFloat32Array:
	var spacing = float(sample.get("spacing", 3.0))
	var origin = sample.get("origin") if sample.get("origin") is Array else [0, 0, 0]
	var size = sample.get("scale") if sample.get("scale") is Array else [0.85, 0.5]
	var radius = float(sample.get("radius", 0.0))
	var reach = radius - float(sample.get("inset", 0.0))
	var hole = float(sample.get("clear", 0.0))
	var seed = (int(sample.get("seed", 0)) & 0xFFFFFFFF) + 1
	var out = PackedFloat32Array()

	if spacing <= 0.0:
		spacing = 3.0

	var gz = -radius

	while gz < radius:
		var gx = -radius

		while gx < radius:
			seed = (seed + 0x6D2B79F5) & 0xFFFFFFFF
			var t = seed
			t = ((t ^ (t >> 15)) * (t | 1)) & 0xFFFFFFFF
			t = (t ^ ((t + (((t ^ (t >> 7)) * (t | 61)) & 0xFFFFFFFF)) & 0xFFFFFFFF)) & 0xFFFFFFFF
			var r1 = float((t ^ (t >> 14)) & 0xFFFFFFFF) / 4294967296.0

			seed = (seed + 0x6D2B79F5) & 0xFFFFFFFF
			t = seed
			t = ((t ^ (t >> 15)) * (t | 1)) & 0xFFFFFFFF
			t = (t ^ ((t + (((t ^ (t >> 7)) * (t | 61)) & 0xFFFFFFFF)) & 0xFFFFFFFF)) & 0xFFFFFFFF
			var r2 = float((t ^ (t >> 14)) & 0xFFFFFFFF) / 4294967296.0

			var x = gx + r1 * spacing
			var z = gz + r2 * spacing

			if sqrt(x * x + z * z) >= reach or (hole > 0.0 and absf(x) < hole and absf(z) < hole):
				gx += spacing
				continue

			## (a turn and a size are drawn only for a place that is kept)
			seed = (seed + 0x6D2B79F5) & 0xFFFFFFFF
			t = seed
			t = ((t ^ (t >> 15)) * (t | 1)) & 0xFFFFFFFF
			t = (t ^ ((t + (((t ^ (t >> 7)) * (t | 61)) & 0xFFFFFFFF)) & 0xFFFFFFFF)) & 0xFFFFFFFF
			var turn = float((t ^ (t >> 14)) & 0xFFFFFFFF) / 4294967296.0

			seed = (seed + 0x6D2B79F5) & 0xFFFFFFFF
			t = seed
			t = ((t ^ (t >> 15)) * (t | 1)) & 0xFFFFFFFF
			t = (t ^ ((t + (((t ^ (t >> 7)) * (t | 61)) & 0xFFFFFFFF)) & 0xFFFFFFFF)) & 0xFFFFFFFF
			var grow = float((t ^ (t >> 14)) & 0xFFFFFFFF) / 4294967296.0

			out.append_array([
				float(origin[0]) + x, float(origin[1]), float(origin[2]) + z,
				turn * TAU, float(size[0]) + grow * float(size[1])
			])

			gx += spacing

		gz += spacing

	return out


## The meshes of a model with where each stands in the model.
func _parts(root: Node) -> Array:
	var found = []

	_collect(root, root, found)

	return found


func _collect(root: Node, node: Node, found: Array) -> void:
	if node is MeshInstance3D and node.mesh != null:
		var relative = Transform3D.IDENTITY
		var up: Node = node

		while up != null and up != root:
			if up is Node3D:
				relative = up.transform * relative

			up = up.get_parent()

		found.append({"mesh": node.mesh, "relative": relative})

	for child in node.get_children():
		_collect(root, child, found)


func update(runtime, instance: Dictionary) -> void:
	var object: Dictionary = instance["object"]

	if not object["ready"]:
		return

	var holder: Node3D = object["holder"]

	if not holder.is_visible_in_tree():
		if not object["asleep"]:
			for key in object["buckets"].keys():
				var bucket = object["buckets"][key]
				_drop(bucket["nodes"])
				bucket["nodes"] = []
				bucket["lod"] = -1
				bucket["super"] = null

			for key in object["supers"].keys():
				_drop(object["supers"][key]["nodes"])

			object["supers"] = {}
			object["dirty"] = {}
			object["asleep"] = true

		runtime.set_state(instance["record"], {"live": 0, "queued": 0})
		return

	if object["asleep"]:
		object["asleep"] = false
		object["last"] = null

	var camera = runtime.viewer()

	if camera == null:
		return

	object["frame"] += 1

	var eye = camera.global_position
	var last = object["last"]
	var moved = (last == null or absf(eye.x - last.x) > 8.0
		or absf(eye.z - last.z) > 8.0 or absf(eye.y - last.y) > 30.0)

	if not moved and object["frame"] % 30 != 0 and not object["pending"]:
		return

	object["last"] = eye

	var origin = holder.global_position
	var lods: Array = instance["data"]["lods"]
	var pending = []
	var live = 0

	for key in object["buckets"].keys():
		var bucket = object["buckets"][key]
		var dx = maxf(0.0, absf(eye.x - origin.x - bucket["cx"]) - bucket["half"])
		var dz = maxf(0.0, absf(eye.z - origin.z - bucket["cz"]) - bucket["half"])
		var dy = maxf(0.0, absf(eye.y - origin.y - bucket["cy"]) - 20.0)
		var distance = sqrt(dx * dx + dz * dz + dy * dy)
		var wanted = -1

		for index in lods.size():
			## A little hysteresis, so a chunk on a boundary does not flicker.
			var reach = float(lods[index]["range"]) * (1.08 if bucket["lod"] == index else 1.0)

			if distance < reach:
				wanted = index
				break

		if wanted != bucket["lod"]:
			pending.append({"bucket": bucket, "wanted": wanted, "distance": distance})

		if bucket["lod"] >= 0:
			live += bucket["count"]

	pending.sort_custom(func(a, b): return a["distance"] < b["distance"])

	var began = Time.get_ticks_usec()
	var budget = 60000 if object["frame"] < 60 else 6000
	var built = 0

	for entry in pending:
		if built > 0 and Time.get_ticks_usec() - began > budget:
			break

		var bucket = entry["bucket"]
		var wanted = entry["wanted"]

		_leave(object, bucket)

		_drop(bucket["nodes"])
		bucket["nodes"] = []
		bucket["lod"] = wanted

		if wanted >= 0:
			var merged = int(lods[wanted].get("merge", 0)) if float(lods[wanted].get("merge", 0)) > 1.0 else 0

			if merged > 0:
				_join(object, bucket, wanted, merged)
			else:
				bucket["nodes"] = _build(runtime, instance, object, [bucket], wanted, origin)

		built += 1

	for key in object["dirty"].keys():
		var block = object["dirty"][key]
		_drop(block["nodes"])
		block["nodes"] = []

		if block["members"].is_empty():
			object["supers"].erase(key)
			continue

		block["nodes"] = _build(runtime, instance, object, block["members"].values(), block["lod"], origin)

	object["dirty"] = {}
	object["pending"] = pending.size() > built

	runtime.set_state(instance["record"], {"live": live, "queued": maxi(0, pending.size() - built)})


func _leave(object: Dictionary, bucket: Dictionary) -> void:
	var block = bucket["super"]

	if block == null:
		return

	block["members"].erase(bucket["key"])
	object["dirty"][block["key"]] = block
	bucket["super"] = null


func _join(object: Dictionary, bucket: Dictionary, lod: int, merged: int) -> void:
	var key = str(lod) + "|" + str(floori(float(bucket["i"]) / merged)) + "," + str(floori(float(bucket["j"]) / merged))

	if not object["supers"].has(key):
		object["supers"][key] = {"key": key, "lod": lod, "members": {}, "nodes": []}

	var block = object["supers"][key]

	block["members"][bucket["key"]] = bucket
	bucket["super"] = block
	object["dirty"][key] = block


func _drop(nodes: Array) -> void:
	for held in nodes:
		if is_instance_valid(held):
			held.queue_free()


func _build(runtime, instance: Dictionary, object: Dictionary, buckets: Array, lod: int, origin: Vector3) -> Array:
	var parts: Array = object["models"][lod]
	var made = []

	if parts.is_empty():
		return made

	var count = 0

	for bucket in buckets:
		count += bucket["count"]

	var align = clampf(float(instance["data"].get("align", 0.0)), 0.0, 1.0)
	var placed = []

	placed.resize(count)

	var at = 0

	for bucket in buckets:
		var array: PackedFloat32Array = bucket["array"]

		for index in bucket["count"]:
			var record = index * RECORD
			var size = array[record + 4]
			var basis = Basis(Vector3.UP, array[record + 3])

			if align > 0.0:
				var ground = runtime.ground_normal(array[record] + origin.x, array[record + 2] + origin.z)

				if ground != null:
					var lean = Vector3(ground.x * align, ground.y * align + (1.0 - align), ground.z * align).normalized()

					if lean.y < 0.9999:
						var axis = Vector3.UP.cross(lean).normalized()
						basis = Basis(axis, acos(minf(1.0, lean.y))) * basis

			## stood on the ground where there is a terrain under the place
			var base = array[record + 1]
			var floor_at = runtime.ground_height(array[record] + origin.x, array[record + 2] + origin.z)

			if floor_at != null:
				base = floor_at - origin.y

			placed[at] = Transform3D(basis.scaled(Vector3(size, size, size)),
				Vector3(array[record], base, array[record + 2]))
			at += 1

	var holder: Node3D = object["holder"]

	for part in parts:
		var multi = MultiMesh.new()

		multi.transform_format = MultiMesh.TRANSFORM_3D
		multi.mesh = part["mesh"]
		multi.instance_count = count

		var buffer = PackedFloat32Array()
		buffer.resize(count * 12)

		for index in count:
			var t: Transform3D = placed[index] * part["relative"]
			var b = t.basis
			var o = index * 12

			buffer[o] = b.x.x
			buffer[o + 1] = b.y.x
			buffer[o + 2] = b.z.x
			buffer[o + 3] = t.origin.x
			buffer[o + 4] = b.x.y
			buffer[o + 5] = b.y.y
			buffer[o + 6] = b.z.y
			buffer[o + 7] = t.origin.y
			buffer[o + 8] = b.x.z
			buffer[o + 9] = b.y.z
			buffer[o + 10] = b.z.z
			buffer[o + 11] = t.origin.z

		multi.buffer = buffer

		var drawn = MultiMeshInstance3D.new()
		drawn.name = "scatter"
		drawn.multimesh = multi
		drawn.cast_shadow = GeometryInstance3D.SHADOW_CASTING_SETTING_OFF

		drawn.multimesh.mesh = _painted(runtime, instance["data"], object, part["mesh"])

		holder.add_child(drawn)
		made.append(drawn)

	return made


func destroy(_runtime, instance: Dictionary) -> void:
	var object = instance.get("object")

	if not (object is Dictionary):
		return

	for key in object.get("buckets", {}).keys():
		_drop(object["buckets"][key]["nodes"])

	for key in object.get("supers", {}).keys():
		_drop(object["supers"][key]["nodes"])
