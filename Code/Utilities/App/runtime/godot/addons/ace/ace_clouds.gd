## The `clouds` component (Liberty §2.3.25): heaps of soft puffs laid out in
## three dimensions, as the browser lays them, so that the same seed gives the
## same sky.
extends RefCounted


func create(runtime, instance: Dictionary) -> Dictionary:
	var data: Dictionary = instance["data"]
	var held = runtime.shaders.chosen(runtime, data, "ace.puff")
	var object = {"holder": runtime.node_for(instance["entity"]), "report": held["report"], "field": null, "built": null, "sorted": null, "count": 0, "disabled": held["shader"] == null}

	runtime.set_state(instance["record"], {"shader": held["report"]})

	if held["shader"] == null:
		return object

	var material = ShaderMaterial.new()
	material.shader = held["shader"]
	material.render_priority = 8
	material.set_shader_parameter("cloudMap", _noise(256))
	material.set_shader_parameter("base", float(data.get("altitude", 1400)))
	material.set_shader_parameter("tall", float(data.get("thickness", 520)))
	material.set_shader_parameter("opacity", float(data.get("opacity", 1)))
	material.set_shader_parameter("litColor", runtime._ops.vector(data.get("lit"), Vector3(1, 0.98, 0.94)))
	material.set_shader_parameter("shadeColor", runtime._ops.vector(data.get("shade"), Vector3(0.66, 0.71, 0.8)))

	var zeros = PackedVector4Array()
	zeros.resize(16)
	material.set_shader_parameter("clearAt", zeros)

	var quad = QuadMesh.new()
	quad.size = Vector2(2, 2)

	var multi = MultiMesh.new()
	multi.transform_format = MultiMesh.TRANSFORM_3D
	multi.use_custom_data = true
	multi.mesh = quad

	var drawn = MultiMeshInstance3D.new()
	drawn.name = "clouds"
	drawn.multimesh = multi
	runtime.shaders.give(material, data)
	drawn.material_override = material
	drawn.extra_cull_margin = 100000.0
	drawn.cast_shadow = GeometryInstance3D.SHADOW_CASTING_SETTING_OFF

	runtime.add_child(drawn)

	object["mesh"] = drawn
	object["multi"] = multi
	object["material"] = material

	return object


func update(runtime, instance: Dictionary) -> void:
	var object: Dictionary = instance["object"]

	if object["disabled"]:
		return

	var camera = runtime.viewer()

	if camera == null:
		return

	var data: Dictionary = instance["data"]
	var look = runtime.scene_look()
	var material: ShaderMaterial = object["material"]

	## A field that the document changes (the opening's gold sky in place of
	## the day's) is made again, with its new look.
	var seen = str([data.get("altitude"), data.get("thickness"), data.get("cover"), data.get("cell"), data.get("range"), data.get("seed"), data.get("lit"), data.get("shade"), data.get("opacity")])

	if object.get("seen") != seen:
		object["seen"] = seen
		object["built"] = null
		object["sorted"] = null

		material.set_shader_parameter("base", float(data.get("altitude", 1400)))
		material.set_shader_parameter("tall", float(data.get("thickness", 520)))
		material.set_shader_parameter("opacity", float(data.get("opacity", 1)))
		material.set_shader_parameter("litColor", runtime._ops.vector(data.get("lit"), Vector3(1, 0.98, 0.94)))
		material.set_shader_parameter("shadeColor", runtime._ops.vector(data.get("shade"), Vector3(0.66, 0.71, 0.8)))
	var eye = camera.global_position
	var wind = data.get("wind") if data.get("wind") is Array else [6, 2.5]
	var seconds = float(Time.get_ticks_msec() % 36000000) / 1000.0
	var drift = Vector3(float(wind[0]) * seconds, 0, float(wind[1]) * seconds)
	var cell = float(data.get("cell", 1500))
	var fx = eye.x - drift.x
	var fz = eye.z - drift.z
	var angle = 0.0
	var pivot = data.get("centre") if data.get("centre") is Array else [0, 0]

	if data.get("spin") is float or data.get("spin") is int:
		if float(data["spin"]) != 0.0:
			angle = fmod(float(data["spin"]) * seconds, TAU)

			var cs = cos(angle)
			var sn = sin(angle)
			var ex = eye.x - float(pivot[0])
			var ez = eye.z - float(pivot[1])

			fx = ex * cs + ez * sn + float(pivot[0]) - drift.x
			fz = -ex * sn + ez * cs + float(pivot[1]) - drift.z

	## A field is drawn after those whose middle is farther from the viewer's height.
	var middle = float(data.get("altitude", 1400)) + float(data.get("thickness", 520)) * 0.4
	object["mesh"].sorting_offset = 1.0 / (1.0 + absf(eye.y - middle) / 400.0)

	## Cloud is not drawn in a haze thick enough to hide it.
	object["mesh"].visible = look["fogDensity"] < 0.004 and object["holder"].is_visible_in_tree()

	if object["built"] == null or Vector2(fx - object["built"][0], fz - object["built"][1]).length() > cell * 1.2:
		object["field"] = _field(data, fx, fz)
		object["built"] = [fx, fz]
		object["sorted"] = null

	var puffs: PackedFloat32Array = object["field"]
	var count = puffs.size() / 5

	if object["sorted"] == null or Vector3(fx - object["sorted"][0], eye.y - object["sorted"][1], fz - object["sorted"][2]).length() > 150.0:
		## Far to near, so that they blend over one another correctly. The distance
		## and the puff's number are one whole number, which sorts in the engine.
		var keys = PackedInt64Array()

		keys.resize(count)

		for index in count:
			var dx = puffs[index * 5] - fx
			var dy = puffs[index * 5 + 1] - eye.y
			var dz = puffs[index * 5 + 2] - fz

			keys[index] = (int(dx * dx + dy * dy + dz * dz) << 20) | index

		keys.sort()

		var order = PackedInt32Array()

		order.resize(count)

		for slot in count:
			order[slot] = keys[count - 1 - slot] & 0xFFFFF

		var multi: MultiMesh = object["multi"]
		multi.instance_count = 0
		multi.instance_count = count

		var buffer = PackedFloat32Array()
		buffer.resize(count * 16)

		for slot in count:
			var at = order[slot] * 5
			var o = slot * 16
			var size = puffs[at + 3]

			buffer[o] = size
			buffer[o + 3] = puffs[at]
			buffer[o + 5] = size
			buffer[o + 7] = puffs[at + 1]
			buffer[o + 10] = size
			buffer[o + 11] = puffs[at + 2]
			buffer[o + 12] = puffs[at + 4]

		multi.buffer = buffer
		object["sorted"] = [fx, eye.y, fz]
		object["count"] = count

	material.set_shader_parameter("drift", drift)
	material.set_shader_parameter("spin", angle)
	material.set_shader_parameter("spinAt", Vector2(float(pivot[0]), float(pivot[1])))
	material.set_shader_parameter("sunDir", look["sunDir"])
	material.set_shader_parameter("sunColor", look["sunColor"])
	material.set_shader_parameter("fogColor", look["fogColor"])
	material.set_shader_parameter("fogDensity", look["fogDensity"])
	material.set_shader_parameter("time", seconds)

	runtime.set_state(instance["record"], {"puffs": object["count"], "shader": object["report"]})


# ----------------------------------------------------------------- the field

func _hash2(x: int, z: int, s: int) -> float:
	var h = ((x * 374761393) + (z * 668265263) + (s * 1442695041)) & 0xFFFFFFFF

	h = ((h ^ (h >> 13)) * 1274126177) & 0xFFFFFFFF
	h = h ^ (h >> 16)

	return float(h & 0xFFFFFFFF) / 4294967296.0


func _lattice(x: float, z: float, s: int, scale: float, salt: int) -> float:
	var fx = x / scale
	var fz = z / scale
	var ix = floori(fx)
	var iz = floori(fz)
	var tx = fx - ix
	var tz = fz - iz

	tx = tx * tx * (3.0 - 2.0 * tx)
	tz = tz * tz * (3.0 - 2.0 * tz)

	var a = _hash2(ix, iz, s + salt)
	var b = _hash2(ix + 1, iz, s + salt)
	var c = _hash2(ix, iz + 1, s + salt)
	var d = _hash2(ix + 1, iz + 1, s + salt)

	return (a + (b - a) * tx) * (1.0 - tz) + (c + (d - c) * tx) * tz


func _cover(x: float, z: float, s: int) -> float:
	return _lattice(x, z, s, 4.2, 11) * 0.72 + _lattice(x, z, s, 1.6, 23) * 0.28


func _field(data: Dictionary, cx: float, cz: float) -> PackedFloat32Array:
	var cell = float(data.get("cell", 1500))
	var reach_range = float(data.get("range", 9500))
	var base = float(data.get("altitude", 1400))
	var tall = float(data.get("thickness", 520))
	var cover = float(data.get("cover", 0.5))
	var seed = int(data.get("seed", 7))
	var puffs = PackedFloat32Array()
	var reach = ceili(reach_range / cell)
	var i0 = floori(cx / cell)
	var j0 = floori(cz / cell)

	for dj in range(-reach, reach + 1):
		for di in range(-reach, reach + 1):
			var ci = i0 + di
			var cj = j0 + dj

			if _cover(ci, cj, seed) < cover:
				continue

			var x = (ci + 0.5 + (_hash2(ci * 31 + 1, cj * 17 - 1, seed + 7) - 0.5) * 0.6) * cell
			var z = (cj + 0.5 + (_hash2(ci * 31 + 2, cj * 17 - 2, seed + 14) - 0.5) * 0.6) * cell
			var distance = Vector2(x - cx, z - cz).length()

			if distance > reach_range:
				continue

			var radius = 240.0 + _hash2(ci * 31 + 3, cj * 17 - 3, seed + 21) * 340.0
			var h4 = _hash2(ci * 31 + 4, cj * 17 - 4, seed + 28)
			var height = tall * (0.35 + h4 * h4 * 0.85)
			var floor_at = base + (_hash2(ci * 31 + 5, cj * 17 - 5, seed + 35) - 0.5) * 140.0
			var far = distance > 6000.0
			var count = roundi((30.0 + radius / 9.0) * (0.3 if far else 1.0))
			var grow = 1.9 if far else 1.0

			for k in count:
				var r = (k + 1) * 977 + ci * 3 + cj * 5
				var u = _hash2(r, 1, seed)
				var v = _hash2(r, 2, seed)
				var w = _hash2(r, 3, seed)
				var q = _hash2(r, 4, seed)
				var t = pow(u, 1.8)
				var flat_base = k < count * 0.3
				var level = v * 0.12 if flat_base else t
				var spread = radius * sqrt(v) * (1.0 - 0.62 * level) * (1.1 if flat_base else 0.9)
				var angle = w * TAU
				var size = (55.0 + q * 100.0) * (1.0 - 0.4 * level) * (0.7 + radius / 800.0) * grow * (1.25 if flat_base else 1.0)

				puffs.append_array([
					x + cos(angle) * spread,
					floor_at + level * height + (0.0 if flat_base else size * 0.15),
					z + sin(angle) * spread,
					size,
					_hash2(r, 5, seed)
				])

	return puffs


## Tileable value noise in one channel: the skin of a puff.
func _noise(size: int) -> ImageTexture:
	var seed = 12345
	var field = PackedFloat32Array()
	var total = 0.0
	var amplitude = 0.5
	var frequency = 4

	field.resize(size * size)

	for octave in 5:
		var n = frequency
		var grid = PackedFloat32Array()

		grid.resize(n * n)

		for index in grid.size():
			seed = (seed * 1664525 + 1013904223) & 0xFFFFFFFF
			grid[index] = float(seed) / 4294967296.0

		for y in size:
			var fy = float(y) / size * n
			var y0 = floori(fy)
			var ty = fy - y0

			ty = ty * ty * (3.0 - 2.0 * ty)

			for x in size:
				var fx = float(x) / size * n
				var x0 = floori(fx)
				var tx = fx - x0

				tx = tx * tx * (3.0 - 2.0 * tx)

				var a = grid[(y0 % n) * n + (x0 % n)]
				var b = grid[(y0 % n) * n + ((x0 + 1) % n)]
				var c = grid[((y0 + 1) % n) * n + (x0 % n)]
				var d = grid[((y0 + 1) % n) * n + ((x0 + 1) % n)]

				field[y * size + x] += amplitude * ((a + (b - a) * tx) * (1.0 - ty) + (c + (d - c) * tx) * ty)

		total += amplitude
		amplitude *= 0.5
		frequency *= 2

	var bytes = PackedByteArray()
	bytes.resize(size * size)

	for index in field.size():
		bytes[index] = roundi(clampf((field[index] / total - 0.2) / 0.62, 0.0, 1.0) * 255.0)

	var image = Image.create_from_data(size, size, false, Image.FORMAT_L8, bytes)
	image.generate_mipmaps()

	return ImageTexture.create_from_image(image)


func destroy(_runtime, instance: Dictionary) -> void:
	var object = instance.get("object")

	if object is Dictionary and object.get("mesh") != null and is_instance_valid(object["mesh"]):
		object["mesh"].queue_free()
