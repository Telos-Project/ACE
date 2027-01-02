## The `water` component (Liberty §2.3.24): a sea that knows where the land is,
## drawn with the game's own water shader.
extends RefCounted

const MORE = ["3", "4", "5", "6"]


func create(runtime, instance: Dictionary) -> Dictionary:
	var data: Dictionary = instance["data"]
	var holder: Node3D = runtime.node_for(instance["entity"])
	var size = data.get("size") if data.get("size") is Array else [40000, 40000]
	var held = runtime.shaders.chosen(runtime, data, "ace.water")
	var object = {"holder": holder, "sheets": [], "report": held["report"], "textures": {}}

	if held["shader"] == null:
		runtime.set_state(instance["record"], {"shader": held["report"]})
		return object

	var plane = PlaneMesh.new()
	plane.size = Vector2(float(size[0]), float(size[1]))
	plane.subdivide_width = int(data.get("segments", 300))
	plane.subdivide_depth = int(data.get("segments", 300))

	var material = ShaderMaterial.new()
	material.shader = held["shader"]
	material.render_priority = 5

	var layers = data.get("layers") if data.get("layers") is Dictionary else {}

	material.set_shader_parameter("normA", _picture(runtime, str(layers.get("a", "assets/content/resources/textures/water_nor.png"))))
	material.set_shader_parameter("normB", _picture(runtime, str(layers.get("b", "assets/content/resources/textures/water_nor2.png"))))
	material.set_shader_parameter("under", 0.0)

	var terrain = data.get("terrain") if data.get("terrain") is Dictionary else {}
	var second = data.get("terrain2") if data.get("terrain2") is Dictionary else null
	var ops = runtime._ops

	_height(runtime, material, "heightMap", str(terrain.get("height", "assets/content/resources/terrain/height.png")))
	_height(runtime, material, "heightMap2", str(second.get("height")) if second != null
		else str(terrain.get("height", "assets/content/resources/terrain/height.png")))

	var elevation = terrain.get("elevation") if terrain.get("elevation") is Array else [-80, 1500]
	var extent = float(terrain.get("size", 8192))
	var middle = terrain.get("center") if terrain.get("center") is Array else [0, 0]

	material.set_shader_parameter("rect", Vector4(float(middle[0]), float(middle[1]), extent, extent))
	material.set_shader_parameter("hinfo", Vector4(float(terrain.get("resolution", 2049)),
		float(elevation[0]), float(elevation[1]) - float(elevation[0]), float(terrain.get("floor", -72))))

	if second != null:
		var c2 = second.get("center") if second.get("center") is Array else [0, 0]
		var e2 = second.get("elevation") if second.get("elevation") is Array else [-80, 1500]

		material.set_shader_parameter("rect2", Vector4(float(c2[0]), float(c2[1]), float(second["size"]), float(second["size"])))
		material.set_shader_parameter("hinfo2", Vector4(float(second["resolution"]), float(e2[0]), float(e2[1]) - float(e2[0]), 0))
	else:
		material.set_shader_parameter("rect2", Vector4(0, 0, 0, 0))
		material.set_shader_parameter("hinfo2", Vector4(2, 0, 1, 0))

	material.set_shader_parameter("shallowColor", ops.vector(data.get("shallow"), Vector3(0.1, 0.5, 0.52)))
	material.set_shader_parameter("deepColor", ops.vector(data.get("deep"), Vector3(0.01, 0.12, 0.24)))
	material.set_shader_parameter("underColor", ops.vector(data.get("under"), Vector3(0.02, 0.2, 0.32)))
	material.set_shader_parameter("fadeA", _span(terrain.get("fade")))
	material.set_shader_parameter("fadeB", _span(second.get("fade")) if second != null else Vector2.ZERO)

	var more = []

	if data.get("maps") is Array:
		for entry in data["maps"]:
			if entry is Dictionary and more.size() < MORE.size():
				more.append(entry)

	for k in MORE.size():
		var n = MORE[k]

		if k >= more.size():
			_height(runtime, material, "heightMap" + n, "")
			material.set_shader_parameter("rect" + n, Vector4(0, 0, 0, 0))
			material.set_shader_parameter("hinfo" + n, Vector4(2, 0, 1, 0))
			material.set_shader_parameter("fade" + n, Vector2.ZERO)
			continue

		var map: Dictionary = more[k]
		var c = map.get("center") if map.get("center") is Array else [0, 0]
		var e = map.get("elevation") if map.get("elevation") is Array else [-80, 1500]

		_height(runtime, material, "heightMap" + n, str(map.get("height")))
		material.set_shader_parameter("rect" + n, Vector4(float(c[0]), float(c[1]), float(map["size"]), float(map["size"])))
		material.set_shader_parameter("hinfo" + n, Vector4(float(map["resolution"]), float(e[0]), float(e[1]) - float(e[0]), 0))
		material.set_shader_parameter("fade" + n, _span(map.get("fade")))

	var sea = MeshInstance3D.new()
	sea.name = "water"
	sea.mesh = plane
	runtime.shaders.give(material, data)
	sea.material_override = material
	sea.extra_cull_margin = 16384.0
	sea.cast_shadow = GeometryInstance3D.SHADOW_CASTING_SETTING_OFF
	holder.add_child(sea)

	object["mesh"] = sea
	object["material"] = material
	object["materials"] = [material]

	## Where an island fades with distance the sea is laid under it as well,
	## so that what the fading ground lets through is sea and not the sky.
	var maps = []

	if terrain.get("fade") is Array:
		maps.append({"center": middle, "size": extent, "fade": terrain["fade"]})

	if second != null:
		maps.append(second)

	maps.append_array(more)

	for map in maps:
		if not (map.get("fade") is Array) or map["fade"].size() < 2:
			continue

		var at = map.get("center") if map.get("center") is Array else [0, 0]
		var flat = PlaneMesh.new()
		flat.size = Vector2(float(map["size"]), float(map["size"]))

		var copy: ShaderMaterial = material.duplicate()
		copy.set_shader_parameter("under", 1.0)
		copy.render_priority = 0

		var layer = MeshInstance3D.new()
		layer.name = "water.sheet"
		layer.mesh = flat
		layer.material_override = copy
		layer.position = Vector3(float(at[0]) - holder.global_position.x, 0.02, float(at[1]) - holder.global_position.z)
		layer.extra_cull_margin = 16384.0
		layer.cast_shadow = GeometryInstance3D.SHADOW_CASTING_SETTING_OFF
		holder.add_child(layer)

		object["sheets"].append(layer)
		object["materials"].append(copy)

	runtime.set_state(instance["record"], {"shader": held["report"]})

	return object


func _span(value) -> Vector2:
	if value is Array and value.size() > 1:
		return Vector2(float(value[0]), float(value[1]))

	return Vector2.ZERO


func _picture(runtime, source: String) -> Texture2D:
	var image = runtime.load_image(source)

	if image == null:
		return null

	image = image.duplicate()
	image.flip_y()
	image.generate_mipmaps()

	return ImageTexture.create_from_image(image)


## Heights as numbers a shader reads exactly: a float picture, rows turned over
## so that row 0 is the near edge.
func _height(runtime, material: ShaderMaterial, sampler: String, source: String) -> void:
	var texture: Texture2D

	if source == "":
		texture = ImageTexture.create_from_image(Image.create_from_data(1, 1, false, Image.FORMAT_RF, PackedFloat32Array([0.0]).to_byte_array()))
	else:
		var grid = runtime.heights_of(source, "rg16")

		if grid.is_empty():
			texture = ImageTexture.create_from_image(Image.create_from_data(1, 1, false, Image.FORMAT_RF, PackedFloat32Array([0.0]).to_byte_array()))
		else:
			var width: int = grid["width"]
			var height: int = grid["height"]
			var heights: PackedFloat32Array = grid["heights"]
			var turned = PackedFloat32Array()

			turned.resize(heights.size())

			for row in height:
				var from = row * width
				var into = (height - 1 - row) * width

				for column in width:
					turned[into + column] = heights[from + column]

			texture = ImageTexture.create_from_image(Image.create_from_data(width, height, false, Image.FORMAT_RF, turned.to_byte_array()))

	material.set_shader_parameter(sampler, texture)


func update(runtime, instance: Dictionary) -> void:
	var object: Dictionary = instance["object"]

	if not object.has("materials"):
		return

	var camera = runtime.viewer()

	if camera == null:
		return

	var look = runtime.scene_look()
	var level = object["holder"].global_position.y
	var sky = runtime.sky_cube()
	var time = float(Time.get_ticks_msec() % 3600000) / 1000.0

	for material in object["materials"]:
		material.set_shader_parameter("camPos", camera.global_position)
		material.set_shader_parameter("sunDir", look["sunDir"])
		material.set_shader_parameter("sunColor", look["sunColor"])
		material.set_shader_parameter("fogColor", look["fogColor"])
		material.set_shader_parameter("fogDensity", look["fogDensity"])
		material.set_shader_parameter("time", time)
		material.set_shader_parameter("level", level)

		if sky != null:
			material.set_shader_parameter("sky", sky)


func destroy(_runtime, instance: Dictionary) -> void:
	var object = instance.get("object")

	if not (object is Dictionary):
		return

	if object.get("mesh") != null and is_instance_valid(object["mesh"]):
		object["mesh"].queue_free()

	for sheet in object.get("sheets", []):
		if is_instance_valid(sheet):
			sheet.queue_free()
