## The `terrain` component (Liberty §2.3.18): a height field drawn in chunks
## whose detail falls with the distance of the viewer, as the browser adapter
## draws it, so that the same document gives the same ground.
extends RefCounted

const LAYERS = {
	"grass": ["assets/content/resources/textures/grass_diff.jpg", "assets/content/resources/textures/grass_nor.jpg"],
	"dirt": ["assets/content/resources/textures/dirt_diff.jpg", "assets/content/resources/textures/dirt_nor.jpg"],
	"rock": ["assets/content/resources/textures/rock_diff.jpg", "assets/content/resources/textures/rock_nor.jpg"],
	"sand": ["assets/content/resources/textures/sand_diff.jpg", "assets/content/resources/textures/sand_nor.jpg"],
	"snow": ["assets/content/resources/textures/snow_diff.jpg", "assets/content/resources/textures/snow_nor.jpg"]
}

var _index_cache: Dictionary = {}


func create(runtime, instance: Dictionary) -> Dictionary:
	var data: Dictionary = instance["data"]
	var object = {
		"ready": false, "grid": null, "chunks": [], "material": null,
		"holder": runtime.node_for(instance["entity"]), "frame": 0,
		"last": null, "pending": false, "textures": {}
	}

	var sources = runtime.sources_of(instance["record"]["element"])

	if sources.is_empty():
		runtime.set_state(instance["record"], {"loaded": false, "error": "terrain has no source"})
		return object

	var image: Image = null
	var located = ""

	for source in sources:
		image = runtime.load_image(source)

		if image != null:
			located = source
			break

	if image == null:
		runtime.set_state(instance["record"], {"loaded": false, "error": "all sources failed"})
		return object

	var width = image.get_width()
	var height = image.get_height()
	var cells = int(data.get("chunk", 128))
	var across = float(width - 1) / cells
	var down = float(height - 1) / cells

	if across != floorf(across) or down != floorf(down):
		runtime.set_state(instance["record"], {
			"loaded": false,
			"error": "heightmap size minus one must be a multiple of the chunk size"
		})
		return object

	var size = _pair(data.get("size"), Vector2(1000, 1000))
	var elevation = _pair(data.get("elevation"), Vector2(0, 100))

	var grid = {
		"heights": runtime.heights_of(located, str(data.get("encoding", "rg16")))["heights"],
		"width": width, "height": height,
		"size": size, "elevation": elevation, "cells": cells
	}

	object["grid"] = grid
	runtime.terrains[instance["entityKey"]] = object

	object["material"] = _material(runtime, instance, object)

	for row in int(down):
		for column in int(across):
			var x0 = (float(column * cells) / (width - 1) - 0.5) * size.x
			var x1 = (float((column + 1) * cells) / (width - 1) - 0.5) * size.x
			var z0 = (0.5 - float(row * cells) / (height - 1)) * size.y
			var z1 = (0.5 - float((row + 1) * cells) / (height - 1)) * size.y

			object["chunks"].append({
				"column": column, "row": row, "lod": -1, "mesh": null,
				"cx": (x0 + x1) / 2.0, "cz": (z0 + z1) / 2.0,
				"half": absf(x1 - x0) / 2.0
			})

	runtime.solids.terrain_solid(runtime, instance, object)

	object["ready"] = true

	runtime.set_state(instance["record"], {
		"loaded": true, "exact": true, "source": located,
		"chunks": object["chunks"].size(),
		"size": [size.x, size.y], "resolution": [width, height]
	})

	return object


func _pair(value, fallback: Vector2) -> Vector2:
	if value is Array and value.size() > 1:
		return Vector2(float(value[0]), float(value[1]))

	return fallback


## Every sample as a fraction of the way from lowest to highest.
func decode(image: Image, encoding: String) -> PackedFloat32Array:
	if image.get_format() != Image.FORMAT_RGB8:
		image = image.duplicate()
		image.convert(Image.FORMAT_RGB8)

	var bytes = image.get_data()
	var count = image.get_width() * image.get_height()
	var out = PackedFloat32Array()

	out.resize(count)

	if encoding == "r8":
		for i in count:
			out[i] = bytes[i * 3] / 255.0
	else:
		for i in count:
			out[i] = (bytes[i * 3] * 256 + bytes[i * 3 + 1]) / 65535.0

	return out


## A texture that has mipmaps, which a shader samples at a distance.
func _texture(runtime, object: Dictionary, source: String) -> Texture2D:
	if object["textures"].has(source):
		return object["textures"][source]

	var image = runtime.load_image(source)
	var made: Texture2D = null

	if image != null:
		## The browser lays a picture's first row at the top of v, Godot at 0.
		image = image.duplicate()
		image.flip_y()
		image.generate_mipmaps()
		made = ImageTexture.create_from_image(image)
	else:
		runtime.report("terrain", "layers", "the picture " + source + " could not be read")

	object["textures"][source] = made

	return made


func _material(runtime, instance: Dictionary, object: Dictionary) -> Material:
	var data: Dictionary = instance["data"]
	var held = runtime.shaders.chosen(runtime, data, "ace.terrain")

	object["report"] = held["report"]

	if held["shader"] == null:
		## What the engine draws with when the game has no shader for it.
		var plain = StandardMaterial3D.new()
		plain.albedo_color = Color(0.45, 0.5, 0.35)
		plain.roughness = 1.0
		plain.cull_mode = BaseMaterial3D.CULL_DISABLED

		return plain

	var material = ShaderMaterial.new()
	material.shader = held["shader"]

	var layers = data.get("layers") if data.get("layers") is Dictionary else {}

	material.set_shader_parameter("splat", _texture(runtime, object,
		str(layers.get("splat", "assets/content/resources/terrain/splat.png"))))
	material.set_shader_parameter("forestMap", _texture(runtime, object,
		str(layers.get("forest", "assets/content/resources/terrain/forest.png"))))

	for name in LAYERS.keys():
		var given = layers.get(name) if layers.get(name) is Dictionary else {}

		material.set_shader_parameter(name + "D", _texture(runtime, object,
			str(given.get("base", LAYERS[name][0]))))
		material.set_shader_parameter(name + "N", _texture(runtime, object,
			str(given.get("normal", LAYERS[name][1]))))

	var tile = float(data.get("tile", 6))
	var tint = runtime._ops.vector(data.get("grassTint", [1, 1, 1]), Vector3(1, 1, 1))

	material.set_shader_parameter("grassTint", tint)
	material.set_shader_parameter("tiles", Vector4(tile, tile * 23.7,
		float(data.get("rockTile", 9)), float(data.get("blend", 320))))

	var fade = data.get("fade")

	material.set_shader_parameter("fade", Vector2(float(fade[0]), float(fade[1]))
		if fade is Array and fade.size() > 1 else Vector2.ZERO)

	runtime.shaders.give(material, data)

	return material


func update(runtime, instance: Dictionary) -> void:
	var object: Dictionary = instance["object"]

	if not object["ready"]:
		return

	var camera = runtime.viewer()

	if camera == null:
		return

	var data: Dictionary = instance["data"]
	var grid: Dictionary = object["grid"]
	var holder: Node3D = object["holder"]
	var eye = camera.global_position
	var origin = holder.global_position

	if object["material"] is ShaderMaterial:
		var look = runtime.scene_look()
		var material: ShaderMaterial = object["material"]

		material.set_shader_parameter("camPos", eye)
		material.set_shader_parameter("fogColor", look["fogColor"])
		material.set_shader_parameter("fogDensity", look["fogDensity"])
		material.set_shader_parameter("exposure", look["exposure"])
		material.set_shader_parameter("sunDir", look["sunDir"])
		material.set_shader_parameter("sunColor", look["sunColor"])
		material.set_shader_parameter("skyColor", look["skyColor"])
		material.set_shader_parameter("groundColor", look["groundColor"])
		material.set_shader_parameter("rect", Vector4(origin.x, origin.z, grid["size"].x, grid["size"].y))

	var lods = data.get("lods")

	if not (lods is Array) or lods.is_empty():
		lods = [{"range": 700, "step": 1}, {"range": 1600, "step": 2},
			{"range": 3400, "step": 4}, {"range": 1e9, "step": 8}]

	## What is switched off is not being made, and has nothing waiting.
	if not holder.is_visible_in_tree():
		if object.get("idle") != true:
			object["idle"] = true
			runtime.set_state(instance["record"], {"queued": 0})

		return

	object["idle"] = false

	object["frame"] += 1

	var last = object["last"]
	var moved = (last == null or absf(eye.x - last.x) > 6.0
		or absf(eye.z - last.z) > 6.0 or absf(eye.y - last.y) > 25.0)

	if not moved and object["frame"] % 20 != 0 and not object["pending"]:
		return

	object["last"] = eye

	var cell = grid["size"].x / (grid["width"] - 1)
	var pending = []

	for chunk in object["chunks"]:
		var dx = maxf(0.0, absf(eye.x - origin.x - chunk["cx"]) - chunk["half"])
		var dz = maxf(0.0, absf(eye.z - origin.z - chunk["cz"]) - chunk["half"])
		var dy = eye.y - origin.y
		var distance = sqrt(dx * dx + dz * dz + dy * dy * 0.25)
		var wanted = lods.size() - 1

		for index in lods.size():
			if distance < float(lods[index]["range"]):
				wanted = index
				break

		if wanted != chunk["lod"]:
			pending.append({"chunk": chunk, "wanted": wanted, "distance": distance})

	pending.sort_custom(func(a, b): return a["distance"] < b["distance"])

	## The first frames make the whole world; after that, a small slice of each.
	## A great many to do at once (the world has just been made, or the viewer
	## has been carried a long way) is caught up on in big slices; a few, in
	## small ones, so that moving does not stutter.
	var budget = 40000 if (object["frame"] < 40 or pending.size() > 24) else 4000
	var began = Time.get_ticks_usec()
	var built = 0

	for entry in pending:
		if built > 0 and Time.get_ticks_usec() - began > budget:
			break

		var chunk = entry["chunk"]
		var step = int(lods[entry["wanted"]]["step"])
		var arrays = _geometry(grid, chunk["column"], chunk["row"], step, 4.0 + step * cell * 0.4)

		if chunk["mesh"] == null:
			var made = MeshInstance3D.new()
			made.name = "chunk." + str(chunk["column"]) + "." + str(chunk["row"])
			made.material_override = object["material"]
			made.cast_shadow = GeometryInstance3D.SHADOW_CASTING_SETTING_OFF
			made.extra_cull_margin = 16384.0
			holder.add_child(made)
			chunk["mesh"] = made

		var mesh = ArrayMesh.new()
		mesh.add_surface_from_arrays(Mesh.PRIMITIVE_TRIANGLES, arrays)
		chunk["mesh"].mesh = mesh
		chunk["lod"] = entry["wanted"]
		built += 1

	object["pending"] = pending.size() > built

	var live = 0

	for chunk in object["chunks"]:
		if chunk["mesh"] != null:
			live += 1

	var report = {"live": live, "queued": maxi(0, pending.size() - built)}

	if object.has("report"):
		report["shader"] = object["report"]

	runtime.set_state(instance["record"], report)


func _indices(per: int) -> PackedInt32Array:
	if _index_cache.has(per):
		return _index_cache[per]

	var list = PackedInt32Array()

	for j in per - 1:
		for i in per - 1:
			var a = j * per + i
			var b = a + 1
			var c = a + per
			var d = c + 1

			list.append_array([a, c, b, b, c, d])

	## The skirts: a strip under each edge, which hides the crack between
	## chunks of different detail.
	var starts = [per * per, per * per + per, per * per + 2 * per, per * per + 3 * per]
	var edges = [
		func(k): return k,
		func(k): return (per - 1) * per + k,
		func(k): return k * per,
		func(k): return k * per + per - 1
	]

	for side in 4:
		for k in per - 1:
			var top = edges[side].call(k)
			var next = edges[side].call(k + 1)
			var start = starts[side]

			list.append_array([top, start + k, next, next, start + k, start + k + 1])

	_index_cache[per] = list

	return list


func _geometry(grid: Dictionary, column: int, row: int, step: int, skirt: float) -> Array:
	var heights: PackedFloat32Array = grid["heights"]
	var width: int = grid["width"]
	var height: int = grid["height"]
	var size: Vector2 = grid["size"]
	var elevation: Vector2 = grid["elevation"]
	var cells: int = grid["cells"]
	var cell_x = size.x / (width - 1)
	var cell_z = size.y / (height - 1)
	var rise = elevation.y - elevation.x
	var per = cells / step + 1

	var positions = PackedVector3Array()
	var normals = PackedVector3Array()

	positions.resize(per * per + 4 * per)
	normals.resize(per * per + 4 * per)

	var cursor = 0

	for pass_ in 2:
		for index in (per * per if pass_ == 0 else 4 * per):
			var i: int
			var j: int
			var drop = 0.0

			if pass_ == 0:
				i = column * cells + (index % per) * step
				j = row * cells + (index / per) * step
			else:
				var side = index / per
				var k = index % per
				var at = [k, (per - 1) * per + k, k * per, k * per + per - 1][side]

				i = column * cells + (at % per) * step
				j = row * cells + (at / per) * step
				drop = skirt

			var here = heights[clampi(j, 0, height - 1) * width + clampi(i, 0, width - 1)]
			var dx = (heights[clampi(j, 0, height - 1) * width + clampi(i + step, 0, width - 1)]
				- heights[clampi(j, 0, height - 1) * width + clampi(i - step, 0, width - 1)]) * rise / (2.0 * step * cell_x)
			var dz = (heights[clampi(j - step, 0, height - 1) * width + clampi(i, 0, width - 1)]
				- heights[clampi(j + step, 0, height - 1) * width + clampi(i, 0, width - 1)]) * rise / (2.0 * step * cell_z)
			var length = sqrt(dx * dx + 1.0 + dz * dz)

			positions[cursor] = Vector3(
				(float(i) / (width - 1) - 0.5) * size.x,
				elevation.x + rise * here - drop,
				(0.5 - float(j) / (height - 1)) * size.y)
			normals[cursor] = Vector3(-dx / length, 1.0 / length, -dz / length)
			cursor += 1

	var arrays = []

	arrays.resize(Mesh.ARRAY_MAX)
	arrays[Mesh.ARRAY_VERTEX] = positions
	arrays[Mesh.ARRAY_NORMAL] = normals
	arrays[Mesh.ARRAY_INDEX] = _indices(per)

	return arrays


## How high the ground is at a place, or null where there is none.
func height_at(object: Dictionary, origin: Vector3, x: float, z: float) -> Variant:
	var grid = object.get("grid")

	if grid == null:
		return null

	var size: Vector2 = grid["size"]
	var u = (x - origin.x) / size.x + 0.5
	var v = 0.5 - (z - origin.z) / size.y

	if u < 0.0 or u > 1.0 or v < 0.0 or v > 1.0:
		return null

	var fx = u * (grid["width"] - 1)
	var fz = v * (grid["height"] - 1)
	var i = mini(int(fx), grid["width"] - 2)
	var j = mini(int(fz), grid["height"] - 2)
	var tx = fx - i
	var tz = fz - j
	var heights: PackedFloat32Array = grid["heights"]
	var w: int = grid["width"]
	var h00 = heights[j * w + i]
	var h10 = heights[j * w + i + 1]
	var h01 = heights[(j + 1) * w + i]
	var h11 = heights[(j + 1) * w + i + 1]
	var mixed = lerpf(lerpf(h00, h10, tx), lerpf(h01, h11, tx), tz)

	return origin.y + grid["elevation"].x + (grid["elevation"].y - grid["elevation"].x) * mixed


func destroy(_runtime, instance: Dictionary) -> void:
	var object = instance.get("object")

	if not (object is Dictionary):
		return

	for chunk in object.get("chunks", []):
		if chunk["mesh"] != null and is_instance_valid(chunk["mesh"]):
			chunk["mesh"].queue_free()
