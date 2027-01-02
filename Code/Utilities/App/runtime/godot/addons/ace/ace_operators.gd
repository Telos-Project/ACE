## The Godot operator table: what each kind of ACE component builds, changes,
## and destroys.
##
## Godot's 3D space is right handed, Y up, with -Z forward, which is the
## convention the standard already mandates, so no axis is converted anywhere
## in this file.
extends RefCounted


func table() -> Dictionary:
	return {
		"world": {"order": -100},
		"texture": {"order": -20},
		"material": {"order": -10},
		"camera": {"order": 0},
		"light": {"order": 0},
		"mesh": {"order": 0},
		"terrain": {"order": 5},
		"scatter": {"order": 6},
		"water": {"order": 7},
		"clouds": {"order": 8},
		"particles": {"order": 9},
		"http": {"order": 0},
		"command": {"order": 0},
		"socket": {"order": 0},
		"storage": {"order": 0},
		"speech": {"order": 0},
		"listen": {"order": 0},
		"capture": {"order": 0},
		"serial": {"order": 0},
		"obstacle": {"order": 50},
		"character": {"order": 60},
		"text": {"order": 0},
		"collider": {"order": 10},
		"body": {"order": 20},
		"joint": {"order": 30},
		"animation": {"order": 10},
		"audio": {"order": 0},
		"query": {"order": 40},
		"star": {"order": 0},
		"planet": {"order": 0},
		"starfield": {"order": 0},
		"script": {"order": 0}
	}


# ---------------------------------------------------------------- conversions

func vector(value, fallback = Vector3.ZERO) -> Vector3:
	if not (value is Array):
		return fallback

	return Vector3(
		float(value[0]) if value.size() > 0 else 0.0,
		float(value[1]) if value.size() > 1 else 0.0,
		float(value[2]) if value.size() > 2 else 0.0
	)


func scaling(value) -> Vector3:
	if value is float or value is int:
		return Vector3(float(value), float(value), float(value))
	return vector(value, Vector3.ONE)


func basis_of(value) -> Basis:
	if value is Array and value.size() >= 4:
		return Basis(Quaternion(
			float(value[0]), float(value[1]),
			float(value[2]), float(value[3])
		))

	if value is Array:
		var euler = vector(value)
		return Basis.from_euler(euler)

	return Basis()


## A colour is a three or four element array of linear floats, or an sRGB hex
## string. Both are accepted everywhere.
func colour(value, fallback = Color(0, 0, 0, 1)) -> Color:
	if value is String and value.begins_with("#"):
		return Color(value)

	if value is Array:
		return Color(
			float(value[0]) if value.size() > 0 else 0.0,
			float(value[1]) if value.size() > 1 else 0.0,
			float(value[2]) if value.size() > 2 else 0.0,
			float(value[3]) if value.size() > 3 else 1.0
		)

	return fallback


## A field that reads as a flag is not always a bool. `shadow` is false, or
## true, or a dictionary of settings which means true, and comparing a
## dictionary to a bool is not something GDScript will do.
func truth(value, fallback: bool) -> bool:
	if value is bool:
		return value

	if value == null:
		return fallback

	return true


func dimensions(data: Dictionary, fallback = Vector3.ONE) -> Vector3:
	var size = data.get("size")

	if size is float or size is int:
		return Vector3(float(size), float(size), float(size))

	return vector(size, fallback)


# -------------------------------------------------------------------- create

func create(runtime, type: String, instance: Dictionary) -> Variant:
	match type:
		"world": return _world(runtime, instance)
		"camera": return _camera(runtime, instance)
		"light": return _light(runtime, instance)
		"texture": return _texture(runtime, instance)
		"material": return _material(runtime, instance)
		"mesh":
			var made = _mesh(runtime, instance)
			if made is Dictionary and made.get("node") is Node3D:
				runtime.set_state(instance["record"], {"bounds": _bounds_of(made["node"], runtime.node_for(instance["entity"]))})
			if made is Dictionary and made.get("node") != null and made.get("shape") != "heightmap":
				runtime.solids.mesh_solid(runtime, instance, made["node"])
			return made
		"obstacle": return runtime.solids.obstacle(runtime, instance)
		"character": return runtime.solids.character(runtime, instance)
		"terrain": return runtime.terrain.create(runtime, instance)
		"scatter": return runtime.scatter.create(runtime, instance)
		"water": return runtime.water.create(runtime, instance)
		"clouds": return runtime.clouds.create(runtime, instance)
		"particles": return runtime.particles.create(runtime, instance)
		"http": return runtime.network.http(runtime, instance)
		"command": return runtime.network.command(runtime, instance)
		"socket": return runtime.network.socket(runtime, instance)
		"storage": return runtime.services.storage(runtime, instance)
		"speech": return runtime.services.speech(runtime, instance)
		"listen": return runtime.services.listen(runtime, instance)
		"capture": return runtime.services.capture(runtime, instance)
		"serial": return runtime.services.serial(runtime, instance)
		"text": return _text(runtime, instance)
		"collider": return _collider(runtime, instance)
		"body": return _body(runtime, instance)
		"joint": return _joint(runtime, instance)
		"audio": return _audio(runtime, instance)
		"animation": return _animation(runtime, instance)
		"query": return {}
		"script": return {}
		"star": return _star(runtime, instance)
		"planet": return _planet(runtime, instance)
		"starfield": return _starfield(runtime, instance)

	runtime.report(type, "create", "no operator for component type")
	## a type this host does not know has no effect, and says so (spec 2.1.1.1)
	runtime.set_state(instance["record"], {"supported": false})
	return null


## The fog of a world, which a patch to it may change. (Its ambient light is
## set once: Godot lights a surface with it where the browser does not.)
func atmosphere(env: Environment, data: Dictionary) -> void:
	if data.get("fog") is Dictionary:
		var haze = data["fog"]

		env.fog_enabled = true
		env.fog_light_color = colour(haze.get("colour", haze.get("color")), Color(1, 1, 1))
		env.fog_sky_affect = 0.0

		if haze.get("density") != null:
			## Godot has no squared fall-off; the same density gives the same
			## haze at the distance where it is thickest to the eye.
			env.fog_mode = Environment.FOG_MODE_EXPONENTIAL
			env.fog_density = float(haze["density"])
		else:
			env.fog_mode = Environment.FOG_MODE_DEPTH
			env.fog_depth_begin = float(haze.get("near", 0.0))
			env.fog_depth_end = float(haze.get("far", 1000.0))
			env.fog_depth_curve = 1.0
	else:
		env.fog_enabled = false


func _world(runtime, instance: Dictionary) -> Dictionary:
	var data: Dictionary = instance["data"]
	var env = Environment.new()

	runtime.shaders.configure(data)
	runtime.typography.configure(runtime, data)

	var background = data.get("background")

	if background is Dictionary:
		## A sky is bound later: the world is built before anything else, and
		## the texture it names does not exist yet.
		env.background_mode = Environment.BG_COLOR
		env.background_color = Color(0, 0, 0, 1)

	elif background == null:
		env.background_mode = Environment.BG_COLOR
		env.background_color = Color(0, 0, 0, 1)
	else:
		var tint = colour(background, Color(0, 0, 0, 1))
		env.background_mode = Environment.BG_COLOR
		env.background_color = tint

		## An alpha of zero clears to nothing at all, which is what an
		## augmented session needs.
		if tint.a < 0.001:
			env.background_mode = Environment.BG_CANVAS

	env.ambient_light_color = colour(data.get("ambient"), Color(0, 0, 0))
	env.ambient_light_energy = 1.0
	env.ambient_light_source = Environment.AMBIENT_SOURCE_COLOR

	atmosphere(env, data)

	var holder = WorldEnvironment.new()
	holder.environment = env
	holder.name = "AceEnvironment"

	runtime.add_child(holder)

	var gravity = data.get("gravity", [0, -9.81, 0])
	var physics = gravity != null

	if physics:
		var pull = vector(gravity, Vector3(0, -9.81, 0))

		PhysicsServer3D.area_set_param(
			runtime.get_viewport().find_world_3d().space,
			PhysicsServer3D.AREA_PARAM_GRAVITY_VECTOR,
			pull.normalized() if pull.length() > 0.0 else Vector3.DOWN
		)

		PhysicsServer3D.area_set_param(
			runtime.get_viewport().find_world_3d().space,
			PhysicsServer3D.AREA_PARAM_GRAVITY,
			pull.length()
		)

	runtime.physics_on = physics

	var capabilities = ["audio"]

	if physics:
		capabilities.append("physics")

	var missing = []
	var required = data.get("requires")

	if required is Array:
		for want in required:
			if not (want in capabilities):
				missing.append(want)

	if missing.size() > 0:
		runtime.report("world", "create",
			"unmet capabilities: " + ", ".join(missing))

	runtime.set_state(instance["record"], {
		"ready": true, "capabilities": capabilities
	})

	return {"environment": holder}


## A background naming a texture is a sky, and Godot wants one image wrapped
## around the horizon for it. A document that named six faces of a cube, or a
## format Godot cannot read, keeps the ambient colour and is told why, rather
## than being given a black screen with nothing said.
func bind_sky(runtime, instance: Dictionary, object: Dictionary) -> void:
	var background = instance["data"].get("background")

	if object.get("environment") != null:
		var seen = str(instance["data"].get("fog"))

		if object.get("atmosphere") != seen:
			object["atmosphere"] = seen
			atmosphere(object["environment"].environment, instance["data"])

	if not (background is Dictionary):
		return

	## A patch that names another sky gives the world the other sky.
	if object.get("sky_ref") != background.get("texture"):
		object["sky_ref"] = background.get("texture")
		object["sky_bound"] = false

	if object.get("sky_bound") == true:
		return

	if object.get("environment") == null:
		return

	var texture = runtime.texture_named(background.get("texture"))

	if texture == null:
		## Only give up once every texture in the document has had its turn.
		if not runtime.textures_settled():
			return

		object["sky_bound"] = true

		runtime.report("world", "background",
			"the background names a texture that could not be made into a "
			+ "sky. Godot wraps one image around the horizon, so a cube of "
			+ "six faces is not one, and .env is not a format it reads")

		return

	var sky = Sky.new()

	if texture is Cubemap:
		var code = Shader.new()
		code.code = "shader_type sky;\nuniform samplerCube cube : source_color, filter_linear_mipmap;\nvoid sky() { COLOR = texture(cube, EYEDIR * vec3(1.0, 1.0, -1.0)).rgb; }"

		var shaded = ShaderMaterial.new()
		shaded.shader = code
		shaded.set_shader_parameter("cube", texture)
		sky.sky_material = shaded
	else:
		var painted = PanoramaSkyMaterial.new()
		painted.panorama = texture
		sky.sky_material = painted

	var env = object["environment"].environment

	env.background_mode = Environment.BG_SKY
	env.sky = sky

	object["sky_bound"] = true


## The grade over the finished picture (`world.post.finish.grade`, §2.3.21),
## drawn with the game's `ace.grade` shader as one rectangle over the view and
## under the interface.
func bind_grade(runtime, instance: Dictionary, object: Dictionary) -> void:
	var post = instance["data"].get("post")
	var finish = post.get("finish") if post is Dictionary else null
	var g = finish.get("grade") if finish is Dictionary else null

	if not (g is Dictionary):
		if object.get("grade_layer") != null:
			object["grade_layer"].queue_free()
			object["grade_layer"] = null

		return

	if object.get("grade_layer") == null:
		if object.get("grade_tried") == true:
			return

		object["grade_tried"] = true

		var held = runtime.shaders.named(runtime, "ace.grade", "post")

		if held["shader"] == null:
			return

		var layer = CanvasLayer.new()
		layer.layer = -1

		var cover = ColorRect.new()
		cover.set_anchors_preset(Control.PRESET_FULL_RECT)
		cover.mouse_filter = Control.MOUSE_FILTER_IGNORE

		var material = ShaderMaterial.new()
		material.shader = held["shader"]
		cover.material = material

		layer.add_child(cover)
		runtime.add_child(layer)

		object["grade_layer"] = layer
		object["grade_material"] = material

	var shader: ShaderMaterial = object["grade_material"]
	var shadows = g.get("shadows") if g.get("shadows") is Array else [0.93, 1, 1.05]
	var highlights = g.get("highlights") if g.get("highlights") is Array else [1.05, 1, 0.94]
	var size = runtime.get_viewport().get_visible_rect().size

	shader.set_shader_parameter("g1", Vector3(float(g.get("exposure", 1.1)),
		float(g.get("saturation", 1.1)), float(g.get("contrast", 1.05))))
	shader.set_shader_parameter("g2", Vector3(float(g.get("vignette", 0.2)),
		float(Time.get_ticks_msec() % 1000) / 1000.0, float(g.get("sharpen", 0.35))))
	shader.set_shader_parameter("shadowTint", Vector3(float(shadows[0]), float(shadows[1]), float(shadows[2])))
	shader.set_shader_parameter("highlightTint", Vector3(float(highlights[0]), float(highlights[1]), float(highlights[2])))
	shader.set_shader_parameter("texel", Vector2(1.0 / size.x, 1.0 / size.y))


## The shaders of the game's own run over the finished picture
## (`world.post.finish.shaders`, §2.2.15): each a rectangle over the view, in the
## order given, over the grade and under the interface.
func bind_finish_shaders(runtime, instance: Dictionary, object: Dictionary) -> void:
	var post = instance["data"].get("post")
	var finish = post.get("finish") if post is Dictionary else null
	var list = finish.get("shaders") if finish is Dictionary and finish.get("shaders") is Array else []
	var signature = JSON.stringify(list.map(func(entry): return entry.get("shader") if entry is Dictionary else null))

	if object.get("finish_signature") != signature:
		for layer in object.get("finish_layers", []):
			layer.queue_free()

		object["finish_layers"] = []
		object["finish_materials"] = []
		object["finish_signature"] = signature

		for index in range(list.size()):
			var entry = list[index]

			if not (entry is Dictionary) or not (entry.get("shader") is String):
				continue

			var held = runtime.shaders.named(runtime, str(entry["shader"]), "post")

			if held["shader"] == null:
				continue

			var layer = CanvasLayer.new()
			layer.layer = -1

			var cover = ColorRect.new()
			cover.set_anchors_preset(Control.PRESET_FULL_RECT)
			cover.mouse_filter = Control.MOUSE_FILTER_IGNORE

			var material = ShaderMaterial.new()
			material.shader = held["shader"]
			cover.material = material

			layer.add_child(cover)
			runtime.add_child(layer)

			object["finish_layers"].append(layer)
			object["finish_materials"].append({"material": material, "at": index})

	for made in object.get("finish_materials", []):
		if made["at"] < list.size():
			runtime.shaders.give(made["material"], list[made["at"]])


func _camera(runtime, instance: Dictionary) -> Dictionary:
	var data: Dictionary = instance["data"]
	var camera = Camera3D.new()

	camera.name = "camera"
	camera.near = float(data.get("near", 0.1))
	camera.far = float(data.get("far", 1000.0))

	if data.get("projection") == "orthographic":
		camera.projection = Camera3D.PROJECTION_ORTHOGONAL
		camera.size = float(data.get("size", 10.0))
	else:
		camera.projection = Camera3D.PROJECTION_PERSPECTIVE
		camera.fov = rad_to_deg(float(data.get("fov", 1.05)))

	var holder = null
	var following = null
	var region = data.get("viewport")
	var inset = region is Array and region.size() >= 4 and not (
		float(region[0]) <= 0.0 and float(region[1]) <= 0.0
		and float(region[2]) >= 1.0 and float(region[3]) >= 1.0)

	if inset:
		## A camera that draws into part of the display (a map in the corner)
		## looks from a viewport of its own, laid over the main picture; its pose
		## is the entity's, followed by a node that stands where the entity does.
		holder = CanvasLayer.new()
		holder.name = "inset"
		holder.layer = 1 + int(data.get("order", 0))

		var container = SubViewportContainer.new()
		container.stretch = true
		container.mouse_filter = Control.MOUSE_FILTER_IGNORE
		container.anchor_left = float(region[0])
		container.anchor_right = float(region[0]) + float(region[2])
		container.anchor_bottom = 1.0 - float(region[1])
		container.anchor_top = 1.0 - float(region[1]) - float(region[3])
		container.offset_left = 0
		container.offset_right = 0
		container.offset_top = 0
		container.offset_bottom = 0
		holder.add_child(container)

		var view = SubViewport.new()
		view.transparent_bg = not truth(data.get("clear"), true)
		view.handle_input_locally = false
		container.add_child(view)
		view.add_child(camera)
		runtime.add_child(holder)

		var follow = RemoteTransform3D.new()
		follow.use_global_coordinates = true
		runtime.node_for(instance["entity"]).add_child(follow)
		follow.remote_path = follow.get_path_to(camera)
		following = follow
	else:
		runtime.node_for(instance["entity"]).add_child(camera)

	if data.get("target") is Array:
		camera.look_at(vector(data["target"]), Vector3.UP)

	camera.current = (not inset) and runtime.claim_camera()
	if inset:
		camera.current = true

	runtime.set_state(instance["record"], {
		"supported": runtime.xr_modes(), "presenting": runtime.xr_presenting()
	})

	if data.get("xr") is Dictionary:
		runtime.request_xr(camera, data["xr"], instance)

	return {"camera": camera, "holder": holder, "following": following}


func _light(runtime, instance: Dictionary) -> Dictionary:
	var data: Dictionary = instance["data"]
	var kind = str(data.get("type", "directional"))
	var light: Node3D

	match kind:
		"point":
			light = OmniLight3D.new()
			light.omni_range = float(data.get("range", 10.0))
		"spot":
			light = SpotLight3D.new()
			light.spot_range = float(data.get("range", 10.0))
			light.spot_angle = rad_to_deg(float(data.get("angle", 0.7)))
		"ambient":
			## Carried by the environment rather than by a node of its own.
			runtime.ambient(colour(data.get("color"), Color(1, 1, 1)),
				float(data.get("intensity", 1.0)))
			return {"light": null, "ambient": true}
		_:
			light = DirectionalLight3D.new()

	light.name = "light"
	light.light_color = colour(data.get("color"), Color(1, 1, 1))
	light.light_energy = float(data.get("intensity", 1.0))

	light.shadow_enabled = truth(data.get("shadow"), false)

	runtime.node_for(instance["entity"]).add_child(light)

	return {"light": light}


func _texture(runtime, instance: Dictionary) -> Dictionary:
	var data: Dictionary = instance["data"]
	var element: Dictionary = instance["record"]["element"]
	var content = element.get("content")

	## Raw samples, given as bytes.
	if content is Array and data.get("size") is Array:
		var width = int(data["size"][0])
		var height = int(data["size"][1])
		var bytes = PackedByteArray()

		for value in content:
			bytes.append(int(value) & 0xFF)

		var image = Image.create_from_data(
			width, height, false, Image.FORMAT_RGBA8, bytes
		)

		var made = ImageTexture.create_from_image(image)

		runtime.set_state(instance["record"], {
			"loaded": true, "size": [width, height]
		})

		return {"texture": made}

	var sources = runtime.sources_of(element)

	## A cube: the location is the front of six file names, which `faces` finish.
	if data.get("cube") == true:
		var cube = _cube(runtime, sources, data.get("faces") if data.get("faces") is Array else [])

		runtime.set_state(instance["record"], {"loaded": cube != null}
			if cube != null else {"loaded": false, "error": "all sources failed"})

		return {"texture": cube}

	for source in sources:
		var found = runtime.load_asset(source)

		if found != null:
			runtime.set_state(instance["record"], {
				"loaded": true, "source": source
			})
			return {"texture": found}

	runtime.set_state(instance["record"], {
		"loaded": false,
		"error": "all sources failed" if sources.size() > 0
			else "texture has neither source nor content"
	})

	return {"texture": null}


## Six pictures made one. A document gives its faces as +X, +Y, +Z, -X, -Y, -Z
## and Godot wants +X, -X, +Y, -Y, +Z, -Z.
func _cube(runtime, sources: Array, named: Array) -> Cubemap:
	for source in sources:
		var pictures = []

		## Faces not named are the common ones (_px _py _pz _nx _ny _nz), in JPEG, or in PNG for an .env or .hdr, which the exporter made into six.
		var faces = named

		if faces.is_empty():
			var kind = "png" if str(source).split("?")[0].to_lower().ends_with(".env") or str(source).split("?")[0].to_lower().ends_with(".hdr") else "jpg"
			faces = ["_px." + kind, "_py." + kind, "_pz." + kind, "_nx." + kind, "_ny." + kind, "_nz." + kind]

		for face in faces:
			var image = runtime.load_image(source + str(face))

			if image == null:
				break

			pictures.append(image)

		if pictures.size() != 6:
			continue

		var size = pictures[0].get_width()
		var ordered = []

		for index in [0, 3, 1, 4, 2, 5]:
			var one: Image = pictures[index]

			if one.get_width() != size or one.get_height() != size:
				one.resize(size, size)

			one.convert(Image.FORMAT_RGB8)
			ordered.append(one)

		var cube = Cubemap.new()

		if cube.create_from_images(ordered) == OK:
			return cube

	return null


## A surface that passes from one picture to another by its height (`maps.mix`,
## the role `ace.mix`): all of the second within a quarter of `mixRho` below the
## height of the mesh's own origin, and the base from there, over the next
## `mixRho` and a half, on.
const MIX := """shader_type spatial;
render_mode cull_disabled;

uniform vec4 tint : source_color = vec4(1.0);
uniform float rho = 10.0;
uniform float roughness_value = 1.0;
uniform float normal_depth = 0.5;
uniform sampler2D base_map : source_color, filter_linear_mipmap, repeat_enable;
uniform sampler2D mix_map : source_color, filter_linear_mipmap, repeat_enable;
uniform sampler2D normal_map : hint_normal, filter_linear_mipmap, repeat_enable;
uniform bool has_normal = false;

varying float world_y;
varying float top_y;

void vertex() {
	world_y = (MODEL_MATRIX * vec4(VERTEX, 1.0)).y;
	top_y = MODEL_MATRIX[3].y;
}

void fragment() {
	float w = 1.0 - smoothstep(0.25 * rho, 1.7 * rho, top_y - world_y);
	vec3 a = texture(base_map, UV).rgb;
	vec3 b = texture(mix_map, UV).rgb;
	ALBEDO = mix(a, b, w) * tint.rgb;
	ROUGHNESS = roughness_value;
	if (has_normal) {
		NORMAL_MAP = texture(normal_map, UV).rgb;
		NORMAL_MAP_DEPTH = normal_depth;
	}
}
"""

static var _mix_shader: Shader = null


func _mix_material(runtime, instance: Dictionary) -> ShaderMaterial:
	if _mix_shader == null:
		_mix_shader = Shader.new()
		_mix_shader.code = MIX

	var made = ShaderMaterial.new()
	made.shader = _mix_shader

	return made


func _material(runtime, instance: Dictionary) -> Dictionary:
	var maps = instance["data"].get("maps")
	var wanted = instance["data"].get("shader")

	## A shader of the game's own draws the surface in place of the engine's (§2.1.6).
	if wanted is String and wanted != "":
		var held = runtime.shaders.named(runtime, wanted, "surface")

		runtime.set_state(instance["record"], {"shader": held["report"], "loaded": true})

		if held["shader"] != null:
			var own = ShaderMaterial.new()

			own.shader = held["shader"]
			runtime.shaders.give(own, instance["data"])

			if maps is Dictionary:
				for slot in maps.keys():
					var given = maps[slot]
					var picture = null

					if given is Dictionary and given.has("texture"):
						picture = runtime.texture_named(given["texture"])
					elif given is String:
						picture = runtime.load_asset(given)

					if picture != null:
						own.set_shader_parameter(str(slot), picture)

			return {"material": own, "custom": true}

	if maps is Dictionary and maps.has("mix"):
		var mixed = _mix_material(runtime, instance)
		var made_object = {"material": mixed}

		apply_material(runtime, instance, made_object)

		return made_object

	var made = StandardMaterial3D.new()
	var object = {"material": made}

	apply_material(runtime, instance, object)

	return object


func apply_material(runtime, instance: Dictionary, object: Dictionary) -> void:
	var data: Dictionary = instance["data"]

	if object.get("custom") == true:
		runtime.shaders.give(object["material"], data)

		return

	if object["material"] is ShaderMaterial:
		_apply_mix(runtime, instance, object["material"])

		return

	var made: StandardMaterial3D = object["material"]

	var base = colour(data.get("color"), Color(1, 1, 1, 1))

	made.albedo_color = base
	made.metallic = float(data.get("metallic", 0.0))
	made.roughness = float(data.get("roughness", 1.0))

	var glow = colour(data.get("emissive"), Color(0, 0, 0))

	made.emission_enabled = glow.r + glow.g + glow.b > 0.0
	made.emission = glow

	if data.get("unlit") == true:
		made.shading_mode = BaseMaterial3D.SHADING_MODE_UNSHADED

	match str(data.get("blend", "opaque")):
		"blend":
			made.transparency = BaseMaterial3D.TRANSPARENCY_ALPHA
		"mask":
			made.transparency = BaseMaterial3D.TRANSPARENCY_ALPHA_SCISSOR
			made.alpha_scissor_threshold = float(data.get("cutoff", 0.5))
		_:
			made.transparency = (BaseMaterial3D.TRANSPARENCY_ALPHA
				if base.a < 1.0 else BaseMaterial3D.TRANSPARENCY_DISABLED)

	match str(data.get("side", "front")):
		"double": made.cull_mode = BaseMaterial3D.CULL_DISABLED
		"back": made.cull_mode = BaseMaterial3D.CULL_FRONT
		_: made.cull_mode = BaseMaterial3D.CULL_BACK

	var loaded = true
	var maps = data.get("maps")

	if maps is Dictionary:
		for slot in maps.keys():
			var value = maps[slot]
			var texture = null

			if value is Dictionary and value.has("texture"):
				texture = runtime.texture_named(value["texture"])
				if texture == null:
					loaded = false
			elif value is String:
				texture = runtime.load_asset(value)

				if texture is VideoStream:
					texture = runtime.film_texture(texture)

			if texture == null:
				continue

			match slot:
				"base": made.albedo_texture = texture
				"normal":
					made.normal_enabled = true
					made.normal_texture = texture
					made.normal_scale = float(data.get("bump", 1.0))
				"emissive":
					made.emission_enabled = true
					made.emission_texture = texture
				"occlusion":
					made.ao_enabled = true
					made.ao_texture = texture

	if data.get("tiling") is Array:
		var tiling: Array = data["tiling"]
		made.uv1_scale = Vector3(float(tiling[0]), float(tiling[1]), 1.0)

	if data.get("region") is Array:
		var region: Array = data["region"]
		made.uv1_offset = Vector3(float(region[0]), 1.0 - float(region[1]) - float(region[3]), 0.0)
		made.uv1_scale = Vector3(float(region[2]), float(region[3]), 1.0)

	runtime.set_state(instance["record"], {"loaded": loaded})

	var found = runtime.sibling(instance["entityKey"], "mesh")

	if found != null:
		_layer(made, data, int(found["data"].get("order", 0)), found["record"]["element"].get("source") != null)


func _apply_mix(runtime, instance: Dictionary, made: ShaderMaterial) -> void:
	var data: Dictionary = instance["data"]
	var maps: Dictionary = data.get("maps", {})
	var loaded = true

	made.set_shader_parameter("tint", colour(data.get("color"), Color(1, 1, 1, 1)))
	made.set_shader_parameter("rho", float(data.get("mixRho", 10.0)))
	made.set_shader_parameter("roughness_value", float(data.get("roughness", 1.0)))
	made.set_shader_parameter("normal_depth", float(data.get("bump", 1.0)))

	for slot in ["base", "mix", "normal"]:
		var value = maps.get(slot)
		var texture = null

		if value is Dictionary and value.has("texture"):
			texture = runtime.texture_named(value["texture"])
		elif value is String:
			texture = runtime.load_asset(value)

		if texture == null:
			if value != null:
				loaded = false

			continue

		match slot:
			"base": made.set_shader_parameter("base_map", texture)
			"mix": made.set_shader_parameter("mix_map", texture)
			"normal":
				made.set_shader_parameter("normal_map", texture)
				made.set_shader_parameter("has_normal", true)

	runtime.set_state(instance["record"], {"loaded": loaded})


## A translucent surface has a layer (§2.3.4): a higher one is drawn over a
## lower, and one of 10 or more is an overlay, seen through walls.
##
## The browser draws a picture with its own transparency in an overlay so
## that it covers what is behind it very nearly wholly (a panel that is four
## fifths opaque as a picture is a dark one on the screen), which is had here by
## drawing it twice.
func _layer(made, data: Dictionary, order: int, model: bool) -> void:
	if order == 0:
		return

	made.render_priority = clampi(order, -128, 126)

	if order >= 10 and not model and made is BaseMaterial3D:
		made.no_depth_test = true

		if made.transparency == BaseMaterial3D.TRANSPARENCY_DISABLED:
			made.transparency = BaseMaterial3D.TRANSPARENCY_ALPHA

		if data.get("alpha") == "texture" and str(data.get("blend", "opaque")) == "blend":
			var again: StandardMaterial3D = made.duplicate()

			again.next_pass = null
			made.next_pass = again
		else:
			made.next_pass = null


func _mesh(runtime, instance: Dictionary) -> Dictionary:
	var data: Dictionary = instance["data"]
	var element: Dictionary = instance["record"]["element"]
	var parent = runtime.node_for(instance["entity"])
	var shape = data.get("shape")

	var object = {"node": null, "shape": shape, "loaded": false}

	## Terrain. The heights arrive as an image or as numbers, and both build
	## the same surface.
	if shape == "heightmap":
		var built = _heightmap(runtime, instance)

		if built != null:
			var terrain = MeshInstance3D.new()
			terrain.name = "mesh"
			terrain.mesh = built
			parent.add_child(terrain)
			object["node"] = terrain
			object["loaded"] = true
			runtime.set_state(instance["record"], {"loaded": true})
		else:
			runtime.set_state(instance["record"], {
				"loaded": false, "error": "heightmap has no usable heights"
			})

		return object

	## A loaded model.
	if element.get("source") != null:
		for source in runtime.sources_of(element):
			var scene = runtime.load_asset(source)

			## A location read straight from disk arrives already built; one
			## that came through the import pipeline arrives packed.
			if scene is PackedScene or scene is Node:
				var loaded = scene.instantiate() if scene is PackedScene \
					else scene.duplicate()
				loaded.name = "mesh"
				parent.add_child(loaded)

				object["node"] = loaded
				object["loaded"] = true

				runtime.set_state(instance["record"], {
					"loaded": true,
					"clips": runtime.clips_of(loaded),
					"materials": _material_names(loaded),
					"bounds": _bounds_of(loaded, runtime.node_for(instance["entity"])),
					"source": source
				})

				return object

		runtime.set_state(instance["record"], {
			"loaded": false, "error": "all sources failed"
		})

		return object

	## Manual geometry, given in the content field.
	if element.get("content") != null and shape == null:
		var custom = _manual(element["content"])

		if custom != null:
			var surface = MeshInstance3D.new()
			surface.name = "mesh"
			surface.mesh = custom
			parent.add_child(surface)
			object["node"] = surface
			object["loaded"] = true
			object["shape"] = "convex"
			runtime.set_state(instance["record"], {"loaded": true})
			return object

	## A parametric primitive.
	var size = dimensions(data)
	var segments = 16

	if data.get("segments") is Array:
		segments = int(data["segments"][0])
	elif data.get("segments") != null:
		segments = int(data["segments"])

	var made_mesh: Mesh = null

	match str(shape if shape != null else "box"):
		"box":
			var box = BoxMesh.new()
			box.size = size
			made_mesh = box
		"sphere":
			var ball = SphereMesh.new()
			ball.radius = size.x / 2.0
			ball.height = size.y
			ball.radial_segments = segments
			ball.rings = int(segments / 2.0)
			made_mesh = ball
		"plane":
			## Standing up in XY, so its height is the second dimension.
			var upright = PlaneMesh.new()
			upright.size = Vector2(size.x, size.y)
			upright.orientation = PlaneMesh.FACE_Z
			made_mesh = upright
		"ground":
			## Lying flat in XZ, so its depth is the third, or the second
			## where a document gave only two.
			var flat = PlaneMesh.new()
			flat.size = Vector2(size.x, size.z if size.z > 0.0 else size.y)
			flat.orientation = PlaneMesh.FACE_Y
			made_mesh = flat
		"cylinder":
			var tube = CylinderMesh.new()
			tube.top_radius = size.x / 2.0
			tube.bottom_radius = size.x / 2.0
			tube.height = size.y
			tube.radial_segments = segments
			made_mesh = tube
		"capsule":
			var pill = CapsuleMesh.new()
			pill.radius = size.x / 2.0
			pill.height = size.y
			pill.radial_segments = segments
			made_mesh = pill
		"torus":
			var ring = TorusMesh.new()
			ring.inner_radius = maxf(0.01, (size.x - size.y) / 2.0)
			ring.outer_radius = size.x / 2.0
			made_mesh = ring
		"lathe":
			made_mesh = _lathe(data)
		_:
			runtime.report("mesh", "create", "unknown shape: " + str(shape))
			runtime.set_state(instance["record"], {
				"loaded": false, "error": "unknown shape: " + str(shape)
			})
			return object

	var holder = MeshInstance3D.new()
	holder.name = "mesh"
	holder.mesh = made_mesh

	## One mesh drawn many times. A tiled scene is thousands of copies of a
	## handful of shapes, and a node apiece would be thousands of nodes.
	if data.get("instances") is Array:
		var many: Array = data["instances"]
		var multi = MultiMesh.new()

		multi.transform_format = MultiMesh.TRANSFORM_3D
		multi.mesh = made_mesh
		multi.instance_count = many.size()

		for index in many.size():
			var entry = many[index]
			var where = Transform3D(
				basis_of(entry.get("rotation")).scaled(
					scaling(entry.get("scale", 1.0))
				),
				vector(entry.get("position"))
			)
			multi.set_instance_transform(index, where)

		var drawn = MultiMeshInstance3D.new()
		drawn.name = "mesh"
		drawn.multimesh = multi
		parent.add_child(drawn)

		object["node"] = drawn
		object["multi"] = multi
		object["loaded"] = true

		runtime.set_state(instance["record"], {"loaded": true})

		return object

	parent.add_child(holder)

	object["node"] = holder
	object["loaded"] = true

	runtime.set_state(instance["record"], {"loaded": true})

	return object


## A surface of revolution, made as the browser adapter makes it, so the same
## seed gives the same edge (§2.3.4).
func _lathe(data: Dictionary) -> Mesh:
	var profile = []

	for point in data.get("profile", []):
		if point is Array and point.size() >= 2:
			profile.append(point)

	if profile.size() < 2:
		return null

	var segments = maxi(3, int(data.get("segments", 32)))
	var rim = data.get("rim") if data.get("rim") is Dictionary else {}
	var amount = float(rim.get("amount", 0.0))
	var tile = float(data.get("tile", 16))
	var drop = float(data.get("drop", 13))
	var seed = (int(rim.get("seed", 0)) & 0xFFFFFFFF) + 1
	var waves = []

	for pair in [[2, 0.5], [3, 0.35], [5, 0.15]]:
		seed = (seed + 0x6D2B79F5) & 0xFFFFFFFF

		var t = seed

		t = ((t ^ (t >> 15)) * (t | 1)) & 0xFFFFFFFF
		t = (t ^ ((t + (((t ^ (t >> 7)) * (t | 61)) & 0xFFFFFFFF)) & 0xFFFFFFFF)) & 0xFFFFFFFF

		var unit = float((t ^ (t >> 14)) & 0xFFFFFFFF) / 4294967296.0

		waves.append([pair[0], pair[1], unit * TAU])

	var positions = PackedVector3Array()
	var uvs = PackedVector2Array()
	var indices = PackedInt32Array()

	for point in profile:
		for step in segments:
			var angle = float(step) / segments * TAU
			var wobble = 0.0

			for wave in waves:
				wobble += wave[1] * sin(wave[0] * angle + wave[2])

			var reach = float(point[0]) * (1.0 + amount * wobble)
			var x = cos(angle) * reach
			var z = sin(angle) * reach
			var y = float(point[1])

			positions.append(Vector3(x, y, z))
			uvs.append(Vector2(x / tile + y / drop, z / tile + y / (drop * 1.15)))

	for ring in profile.size() - 1:
		for step in segments:
			var a = ring * segments + step
			var b = ring * segments + (step + 1) % segments
			var c = (ring + 1) * segments + step
			var d = (ring + 1) * segments + (step + 1) % segments

			indices.append_array([a, c, b, b, c, d])

	var tool = SurfaceTool.new()
	tool.begin(Mesh.PRIMITIVE_TRIANGLES)

	for index in indices:
		tool.set_uv(uvs[index])
		tool.add_vertex(positions[index])

	tool.generate_normals()

	return tool.commit()


func _manual(content) -> Mesh:
	var geometry = content

	if content is String:
		geometry = JSON.parse_string(content)

	if not (geometry is Dictionary) or not (geometry.get("positions") is Array):
		return null

	var points = PackedVector3Array()
	var raw: Array = geometry["positions"]
	var index = 0

	while index + 2 < raw.size():
		points.append(Vector3(
			float(raw[index]), float(raw[index + 1]), float(raw[index + 2])
		))
		index += 3

	var arrays = []
	arrays.resize(Mesh.ARRAY_MAX)
	arrays[Mesh.ARRAY_VERTEX] = points

	if geometry.get("indices") is Array:
		var faces = PackedInt32Array()
		for value in geometry["indices"]:
			faces.append(int(value))
		arrays[Mesh.ARRAY_INDEX] = faces

	if geometry.get("uvs") is Array:
		var coords = PackedVector2Array()
		var uvs: Array = geometry["uvs"]
		var step = 0
		while step + 1 < uvs.size():
			coords.append(Vector2(float(uvs[step]), float(uvs[step + 1])))
			step += 2
		arrays[Mesh.ARRAY_TEX_UV] = coords

	var made = ArrayMesh.new()
	made.add_surface_from_arrays(Mesh.PRIMITIVE_TRIANGLES, arrays)

	return made


## Columns run along +X and rows along -Z, matching the way an image heightmap
## is sampled, so both forms describe the same terrain. Numbers are used at the
## precision given rather than being crushed into eight bits.
func _heightmap(runtime, instance: Dictionary) -> Mesh:
	var data: Dictionary = instance["data"]
	var element: Dictionary = instance["record"]["element"]

	var heights = []
	var width = 0
	var depth = 0

	var content = element.get("content")

	if content is String:
		var parsed = JSON.parse_string(content)

		if parsed is Dictionary and parsed.get("heights") is Array:
			heights = parsed["heights"]
			width = int(parsed["resolution"][0])
			depth = int(parsed["resolution"][1])

	if heights.is_empty() and element.get("source") != null:
		for source in runtime.sources_of(element):
			var image = runtime.load_image(source)

			if image == null:
				continue

			## An imported texture may be compressed, and a compressed image
			## cannot be read a pixel at a time.
			if image.is_compressed():
				image.decompress()

			width = image.get_width()
			depth = image.get_height()

			for row in depth:
				for column in width:
					heights.append(image.get_pixel(column, row).r)

			break

	if heights.is_empty():
		return null

	var size = dimensions(data)
	var steps: int = maxi(1, int(data.get("segments", 100)))

	var low = 0.0
	var high = size.y

	if data.get("elevation") is Array:
		low = float(data["elevation"][0])
		high = float(data["elevation"][1])

	var span = size.z if size.z > 0.0 else size.x

	var points = PackedVector3Array()
	var coords = PackedVector2Array()
	var faces = PackedInt32Array()

	for row in steps + 1:
		for column in steps + 1:
			var u = float(column) / float(steps)
			var v = float(row) / float(steps)

			var sx: int = clampi(int(u * (width - 1)), 0, width - 1)
			var sy: int = clampi(int(v * (depth - 1)), 0, depth - 1)

			var height: float = low + (high - low) * float(
				heights[sy * width + sx]
			)

			points.append(Vector3(
				(u - 0.5) * size.x, height, span / 2.0 - v * span
			))

			coords.append(Vector2(u, 1.0 - v))

	for row in steps:
		for column in steps:
			var a = row * (steps + 1) + column
			var b = a + 1
			var c = a + steps + 1
			var d = c + 1

			## Godot takes clockwise as the front, seen from above.
			faces.append(a)
			faces.append(c)
			faces.append(b)
			faces.append(b)
			faces.append(c)
			faces.append(d)

	var arrays = []
	arrays.resize(Mesh.ARRAY_MAX)
	arrays[Mesh.ARRAY_VERTEX] = points
	arrays[Mesh.ARRAY_TEX_UV] = coords
	arrays[Mesh.ARRAY_INDEX] = faces

	var surface = SurfaceTool.new()
	surface.create_from_arrays(arrays)
	surface.generate_normals()

	return surface.commit()


## A mesh wears the material declared beside it. Without this every surface
## keeps Godot's default, which under no light at all is black — and a document
## that lights nothing and paints everything unlit renders as an empty screen.
func bind_material(runtime, instance: Dictionary, object: Dictionary) -> void:
	var node = object.get("node")

	if node == null:
		return

	var found = runtime.sibling(instance["entityKey"], "material")
	var made = null

	if found != null:
		made = found["object"].get("material")

	if made == null:
		return

	if object.get("bound") == made:
		return

	object["bound"] = made

	_layer(made, found["data"], int(instance["data"].get("order", 0)), instance["record"]["element"].get("source") != null)

	_paint(node, made)


func _paint(node, made) -> void:
	if node is MeshInstance3D or node is MultiMeshInstance3D:
		node.material_override = made

	for child in node.get_children():
		_paint(child, made)


func _text(runtime, instance: Dictionary) -> Dictionary:
	return runtime.typography.create(runtime, instance)


func _collider(runtime, instance: Dictionary) -> Dictionary:
	var data: Dictionary = instance["data"]
	var shape = str(data.get("shape", "auto"))
	var size = dimensions(data)

	if shape == "auto":
		var found = runtime.sibling(instance["entityKey"], "mesh")

		if found != null:
			shape = str(found["object"].get("shape", "box"))

			var mesh_data: Dictionary = found["data"]

			if mesh_data.get("size") != null:
				size = dimensions(mesh_data)

		if shape in [null, "", "auto"]:
			shape = "box"

	var made: Shape3D

	match shape:
		"sphere":
			var ball = SphereShape3D.new()
			ball.radius = size.x / 2.0
			made = ball
		"capsule":
			var pill = CapsuleShape3D.new()
			pill.radius = size.x / 2.0
			pill.height = size.y
			made = pill
		"cylinder":
			var tube = CylinderShape3D.new()
			tube.radius = size.x / 2.0
			tube.height = size.y
			made = tube
		"heightmap", "mesh", "convex":
			var owner = runtime.sibling(instance["entityKey"], "mesh")
			var source: Node = null

			if owner != null:
				source = owner["object"].get("node")

			if source is MeshInstance3D and source.mesh != null:
				made = source.mesh.create_trimesh_shape()
			else:
				var fallback = BoxShape3D.new()
				fallback.size = size
				made = fallback
		_:
			var box = BoxShape3D.new()
			box.size = size
			made = box

	var holder = CollisionShape3D.new()
	holder.name = "collider"
	holder.shape = made
	holder.position = vector(data.get("offset"))

	var carrier = runtime.body_for(instance["entityKey"])
	carrier.add_child(holder)

	## How it grips and how it springs back (2.3.8): without it every body holds on to whatever it touches.
	if carrier is RigidBody3D or carrier is StaticBody3D:
		var surface = PhysicsMaterial.new()
		surface.friction = float(data.get("friction", 0.5))
		surface.bounce = float(data.get("restitution", 0.0))
		carrier.physics_material_override = surface

	runtime.set_state(instance["record"], {"contacts": []})

	return {"shape": holder}


func _body(runtime, instance: Dictionary) -> Dictionary:
	var data: Dictionary = instance["data"]
	var body = runtime.body_for(instance["entityKey"], data)

	if body is RigidBody3D:
		## Solid through its own collider. A surface of the mesh moving with it (made when the mesh came, before the body was known) would be a second solid in the same
		## place, one that the body collides with and cannot get away from.
		var drawn = runtime.sibling(instance["entityKey"], "mesh")

		if drawn != null and drawn["object"].get("node") != null:
			runtime.solids.release(drawn["object"]["node"])

		body.mass = float(data.get("mass", 1.0))
		body.can_sleep = truth(data.get("sleep"), true)

		var freeze = data.get("freeze")

		if freeze is Dictionary and freeze.get("rotation") is Array:
			var locked: Array = freeze["rotation"]

			body.axis_lock_angular_x = locked.size() > 0 and locked[0] == true
			body.axis_lock_angular_y = locked.size() > 1 and locked[1] == true
			body.axis_lock_angular_z = locked.size() > 2 and locked[2] == true

		if data.get("gravity") != null:
			body.gravity_scale = float(data["gravity"])

	return {"body": body}


## A joint (2.3.10) between the body of this entity and the body of its target, or the world. Where the engine has no joint of the kind, the nearest it has:
## a distance is a box of limits about the target's anchor, and a spring is the six-degree joint with its spring on.
func _joint(runtime, instance: Dictionary) -> Dictionary:
	var data: Dictionary = instance["data"]
	var a = runtime.bodies.get(instance["entityKey"])

	if not (a is PhysicsBody3D):
		runtime.set_state(instance["record"], {"loaded": false, "error": "a joint needs a body"})
		return {}

	var b = null

	if data.get("target") != null:
		b = runtime.bodies.get(str(data["target"]).replace(".", "/"))

	var kind = str(data.get("type", "fixed"))
	var anchor = vector(data.get("anchor"))
	var world = a.global_transform * anchor
	var axis = (a.global_transform.basis * vector(data.get("axis"), Vector3.UP)).normalized()
	var limits = data.get("limits")
	var has_limits = limits is Array and limits.size() >= 2
	var joint: Node3D

	match kind:
		"hinge":
			var hinge = HingeJoint3D.new()

			if has_limits:
				hinge.set_flag(HingeJoint3D.FLAG_USE_LIMIT, true)
				hinge.set_param(HingeJoint3D.PARAM_LIMIT_LOWER, float(limits[0]))
				hinge.set_param(HingeJoint3D.PARAM_LIMIT_UPPER, float(limits[1]))

			joint = hinge

		"slider":
			var slide = SliderJoint3D.new()

			if has_limits:
				slide.set_param(SliderJoint3D.PARAM_LINEAR_LIMIT_LOWER, float(limits[0]))
				slide.set_param(SliderJoint3D.PARAM_LINEAR_LIMIT_UPPER, float(limits[1]))

			joint = slide

		"ball":
			joint = PinJoint3D.new()

		## a distance joint is a rod pinned where the target holds it (the engine has no joint of two points at a distance)
		"distance":
			joint = PinJoint3D.new()
			world = (b.global_transform * vector(data.get("targetAnchor"))) if b is Node3D else world

		_:
			var six = Generic6DOFJoint3D.new()
			var reach = 0.0

			if kind == "distance":
				reach = float(limits[1]) if has_limits else float(data.get("distance", 1.0))

			for dim in [Vector3.AXIS_X, Vector3.AXIS_Y, Vector3.AXIS_Z]:
				match kind:
					"fixed":
						_lock_6dof(six, dim)
					"distance":
						_limit_6dof(six, dim, -reach, reach)
					_:
						_spring_6dof(six, dim, float(data.get("stiffness", 10.0)), float(data.get("damping", 0.5)))

			## A spring pulls the body's anchor to the target's anchor: it is at rest when the two frames (both put where the body's anchor is) are
			## apart by as much as the two anchors are
			if kind == "spring" and b is Node3D:
				var gap = (b.global_transform * vector(data.get("targetAnchor"))) - world

				six.set_param_x(Generic6DOFJoint3D.PARAM_LINEAR_SPRING_EQUILIBRIUM_POINT, -gap.x)
				six.set_param_y(Generic6DOFJoint3D.PARAM_LINEAR_SPRING_EQUILIBRIUM_POINT, -gap.y)
				six.set_param_z(Generic6DOFJoint3D.PARAM_LINEAR_SPRING_EQUILIBRIUM_POINT, -gap.z)

			joint = six

	runtime.add_child(joint)

	## The axis of a hinge is the joint's own Z, of a slider its X.
	var basis = Basis()

	if kind == "hinge":
		basis = Basis(Quaternion(Vector3.BACK, axis))
	elif kind == "slider":
		basis = Basis(Quaternion(Vector3.RIGHT, axis))

	joint.global_transform = Transform3D(basis, world)
	joint.set("node_a", joint.get_path_to(a))

	if b is PhysicsBody3D:
		joint.set("node_b", joint.get_path_to(b))

	runtime.set_state(instance["record"], {"loaded": true, "force": 0.0, "broken": false})

	return {"node": joint}


func _lock_6dof(six: Generic6DOFJoint3D, dim: int) -> void:
	_limit_6dof(six, dim, 0.0, 0.0)

	match dim:
		Vector3.AXIS_X:
			six.set_flag_x(Generic6DOFJoint3D.FLAG_ENABLE_ANGULAR_LIMIT, true)
			six.set_param_x(Generic6DOFJoint3D.PARAM_ANGULAR_LOWER_LIMIT, 0.0)
			six.set_param_x(Generic6DOFJoint3D.PARAM_ANGULAR_UPPER_LIMIT, 0.0)
		Vector3.AXIS_Y:
			six.set_flag_y(Generic6DOFJoint3D.FLAG_ENABLE_ANGULAR_LIMIT, true)
			six.set_param_y(Generic6DOFJoint3D.PARAM_ANGULAR_LOWER_LIMIT, 0.0)
			six.set_param_y(Generic6DOFJoint3D.PARAM_ANGULAR_UPPER_LIMIT, 0.0)
		_:
			six.set_flag_z(Generic6DOFJoint3D.FLAG_ENABLE_ANGULAR_LIMIT, true)
			six.set_param_z(Generic6DOFJoint3D.PARAM_ANGULAR_LOWER_LIMIT, 0.0)
			six.set_param_z(Generic6DOFJoint3D.PARAM_ANGULAR_UPPER_LIMIT, 0.0)


func _limit_6dof(six: Generic6DOFJoint3D, dim: int, low: float, high: float) -> void:
	match dim:
		Vector3.AXIS_X:
			six.set_flag_x(Generic6DOFJoint3D.FLAG_ENABLE_LINEAR_LIMIT, true)
			six.set_param_x(Generic6DOFJoint3D.PARAM_LINEAR_LOWER_LIMIT, low)
			six.set_param_x(Generic6DOFJoint3D.PARAM_LINEAR_UPPER_LIMIT, high)
		Vector3.AXIS_Y:
			six.set_flag_y(Generic6DOFJoint3D.FLAG_ENABLE_LINEAR_LIMIT, true)
			six.set_param_y(Generic6DOFJoint3D.PARAM_LINEAR_LOWER_LIMIT, low)
			six.set_param_y(Generic6DOFJoint3D.PARAM_LINEAR_UPPER_LIMIT, high)
		_:
			six.set_flag_z(Generic6DOFJoint3D.FLAG_ENABLE_LINEAR_LIMIT, true)
			six.set_param_z(Generic6DOFJoint3D.PARAM_LINEAR_LOWER_LIMIT, low)
			six.set_param_z(Generic6DOFJoint3D.PARAM_LINEAR_UPPER_LIMIT, high)


func _spring_6dof(six: Generic6DOFJoint3D, dim: int, stiffness: float, damping: float) -> void:
	match dim:
		Vector3.AXIS_X:
			six.set_flag_x(Generic6DOFJoint3D.FLAG_ENABLE_LINEAR_LIMIT, false)
			six.set_flag_x(Generic6DOFJoint3D.FLAG_ENABLE_LINEAR_SPRING, true)
			six.set_param_x(Generic6DOFJoint3D.PARAM_LINEAR_SPRING_STIFFNESS, stiffness)
			six.set_param_x(Generic6DOFJoint3D.PARAM_LINEAR_SPRING_DAMPING, damping)
		Vector3.AXIS_Y:
			six.set_flag_y(Generic6DOFJoint3D.FLAG_ENABLE_LINEAR_LIMIT, false)
			six.set_flag_y(Generic6DOFJoint3D.FLAG_ENABLE_LINEAR_SPRING, true)
			six.set_param_y(Generic6DOFJoint3D.PARAM_LINEAR_SPRING_STIFFNESS, stiffness)
			six.set_param_y(Generic6DOFJoint3D.PARAM_LINEAR_SPRING_DAMPING, damping)
		_:
			six.set_flag_z(Generic6DOFJoint3D.FLAG_ENABLE_LINEAR_LIMIT, false)
			six.set_flag_z(Generic6DOFJoint3D.FLAG_ENABLE_LINEAR_SPRING, true)
			six.set_param_z(Generic6DOFJoint3D.PARAM_LINEAR_SPRING_STIFFNESS, stiffness)
			six.set_param_z(Generic6DOFJoint3D.PARAM_LINEAR_SPRING_DAMPING, damping)


## The names of the materials a loaded model has (2.3.1).
func _material_names(node: Node) -> Array:
	var names = []
	var pending = [node]

	while not pending.is_empty():
		var each = pending.pop_back()

		for kid in each.get_children():
			pending.append(kid)

		if each is MeshInstance3D and each.mesh != null:
			for surface in range(each.mesh.get_surface_count()):
				var held = each.get_active_material(surface)

				if held != null and held.resource_name != "" and not (held.resource_name in names):
					names.append(held.resource_name)

	return names


## `{ min, max }` of what is drawn below a node, in the space of the entity it belongs to (2.3.1).
func _bounds_of(node: Node3D, space: Node3D) -> Dictionary:
	var low = Vector3(INF, INF, INF)
	var high = Vector3(-INF, -INF, -INF)
	var pending = [node]

	while not pending.is_empty():
		var each = pending.pop_back()

		for kid in each.get_children():
			pending.append(kid)

		if each is MeshInstance3D and each.mesh != null:
			var box: AABB = each.get_aabb()
			var to_entity: Transform3D = space.global_transform.affine_inverse() * each.global_transform

			for corner in range(8):
				var point = to_entity * box.get_endpoint(corner)
				low = low.min(point)
				high = high.max(point)

	if low.x == INF:
		return {}

	return {"min": [low.x, low.y, low.z], "max": [high.x, high.y, high.z]}


## A star (2.3.28): its colour from its temperature (a black body, as the others make it) and what it gives off. It is not drawn yet.
func _star(runtime, instance: Dictionary) -> Dictionary:
	var data: Dictionary = instance["data"]
	var kelvin = float(data.get("temperature", 5778.0))
	var radius = float(data.get("radius", 6.96e8))
	var t = kelvin / 100.0
	var r = 255.0 if t <= 66.0 else 329.698727446 * pow(t - 60.0, -0.1332047592)
	var g = 99.4708025861 * log(t) - 161.1195681661 if t <= 66.0 else 288.1221695283 * pow(t - 60.0, -0.0755148492)
	var b = 255.0 if t >= 66.0 else (0.0 if t <= 19.0 else 138.5177312231 * log(t - 10.0) - 305.0447927307)

	runtime.set_state(instance["record"], {
		"color": [clampf(r / 255.0, 0.0, 1.0), clampf(g / 255.0, 0.0, 1.0), clampf(b / 255.0, 0.0, 1.0)],
		"luminosity": pow(radius / 6.96e8, 2.0) * pow(kelvin / 5778.0, 4.0),
		"radius": radius, "loaded": true
	})

	return {}


## A planet (2.3.27): where the camera is over it. Its surface is not drawn yet.
func _planet(runtime, instance: Dictionary) -> Dictionary:
	runtime.set_state(instance["record"], {"chunks": 0, "queued": 0, "loaded": true})
	return {}


func planet_update(runtime, instance: Dictionary) -> void:
	var camera = runtime.get_viewport().get_camera_3d()
	var centre = runtime.node_for(instance["entity"])

	if camera == null or centre == null:
		return

	var radius = float(instance["data"].get("radius", 1.0e6))
	var rel: Vector3 = camera.global_position - centre.global_position
	var distance = rel.length()
	var up = rel / distance if distance > 0.0 else Vector3.UP

	runtime.set_state(instance["record"], {
		"altitude": distance - radius, "height": 0.0, "surface": radius,
		"up": [up.x, up.y, up.z],
		"latitude": asin(clampf(up.y, -1.0, 1.0)), "longitude": atan2(-up.z, up.x)
	})


## A field of stars (2.3.29): not drawn yet.
func _starfield(runtime, instance: Dictionary) -> Dictionary:
	runtime.set_state(instance["record"], {"loaded": true, "count": int(instance["data"].get("count", 0))})
	return {}


func _audio(runtime, instance: Dictionary) -> Dictionary:
	var data: Dictionary = instance["data"]
	var element: Dictionary = instance["record"]["element"]

	var player: Node

	if data.get("spatial") == true:
		player = AudioStreamPlayer3D.new()
	else:
		player = AudioStreamPlayer.new()

	player.name = "audio"

	var stream = null

	for source in runtime.sources_of(element):
		stream = runtime.load_asset(source)
		if stream != null:
			break

	if stream == null:
		runtime.set_state(instance["record"], {
			"loaded": false, "playing": false, "error": "all sources failed"
		})
		return {"player": null}

	player.stream = stream
	apply_audio(player, data)

	runtime.node_for(instance["entity"]).add_child(player)

	if data.get("loop") == true:
		if stream is AudioStreamWAV:
			stream.loop_mode = AudioStreamWAV.LOOP_FORWARD
			stream.loop_end = stream.data.size() / (4 if stream.stereo else 2) if stream.format == AudioStreamWAV.FORMAT_16_BITS else stream.data.size()
		elif "loop" in stream:
			stream.loop = true

	if data.get("autoplay") == true:
		player.play()

	runtime.set_state(instance["record"], {"loaded": true, "playing": false, "duration": stream.get_length(), "time": 0.0})

	return {"player": player}


## What of a sound the document may change while it plays: how loud, how fast,
## and, for a spatial one, how far it carries.
func apply_audio(player: Node, data: Dictionary) -> void:
	player.volume_db = linear_to_db(maxf(0.0001, float(data.get("volume", 1.0))))
	player.pitch_scale = maxf(0.01, float(data.get("rate", 1.0)))

	if player is AudioStreamPlayer3D:
		var reach = data.get("distance")

		if reach is Array and reach.size() >= 2:
			player.unit_size = maxf(0.01, float(reach[0]))
			player.max_distance = float(reach[1])


func _animation(runtime, instance: Dictionary) -> Dictionary:
	var found = runtime.sibling(instance["entityKey"], "mesh")
	var player: AnimationPlayer = null

	if found != null and found["object"].get("node") != null:
		player = runtime.find_player(found["object"]["node"])

	var object = {"player": player, "clip": null}

	apply_clip(runtime, instance, object)

	return object


## Which clip is playing, how fast, and whether it comes round again.
##
## A clip loops because the document says so, and nothing else. Godot takes
## that from the Animation resource, and a clip that arrived in a model has
## whatever the model said — which for glTF is that it plays once. A document
## asking for a walk it never leaves would get a second of walking and then a
## figure sliding along in whatever pose it stopped in, since the document only
## asks again when the clip changes.
func apply_clip(runtime, instance: Dictionary, object: Dictionary) -> void:
	var player: AnimationPlayer = object.get("player")

	if player == null:
		return

	var data: Dictionary = instance["data"]
	var clip = data.get("clip")

	if clip == null:
		return

	var name = str(clip)

	if not player.has_animation(name):
		runtime.report("animation", "clip",
			"this model has no clip called " + name + "; it has "
			+ ", ".join(player.get_animation_list()))

		return

	var held = player.get_animation(name)

	if held != null:
		held.loop_mode = (Animation.LOOP_LINEAR if data.get("loop") != false
			else Animation.LOOP_NONE)

	player.speed_scale = float(data.get("speed", 1.0))

	if object.get("clip") != clip or not player.is_playing():
		player.play(name)

		object["clip"] = clip


# ------------------------------------------------------------------- destroy

func destroy(_runtime, type: String, instance: Dictionary) -> void:
	var object = instance.get("object")

	if not (object is Dictionary):
		return

	if type == "obstacle" or type == "character":
		_runtime.solids.destroy(_runtime, instance)

	if type == "http" or type == "command" or type == "socket":
		_runtime.network.destroy(_runtime, type, instance)

	if type == "particles":
		_runtime.particles.destroy(_runtime, instance)

	if type == "clouds":
		_runtime.clouds.destroy(_runtime, instance)

	if type == "water":
		_runtime.water.destroy(_runtime, instance)

	if type == "scatter":
		_runtime.scatter.destroy(_runtime, instance)

	if type == "terrain":
		_runtime.terrain.destroy(_runtime, instance)
		_runtime.terrains.erase(instance["entityKey"])

	for key in ["environment", "camera", "holder", "following", "light", "node", "label", "shape",
			"player"]:
		var node = object.get(key)

		if node is Node and is_instance_valid(node):
			node.queue_free()

	if type == "material" and object.get("material") != null:
		object["material"] = null
