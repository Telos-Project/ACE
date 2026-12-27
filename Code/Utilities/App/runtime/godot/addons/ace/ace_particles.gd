## The `particles` component (Liberty §2.3.20): an emitter at its entity, made
## of Godot's GPU particles so that thousands cost the processor nothing.
extends RefCounted


func create(runtime, instance: Dictionary) -> Dictionary:
	var system = GPUParticles3D.new()
	system.name = "particles"

	var quad = QuadMesh.new()
	quad.size = Vector2(1, 1)

	var sprite = StandardMaterial3D.new()
	sprite.shading_mode = BaseMaterial3D.SHADING_MODE_UNSHADED
	sprite.billboard_mode = BaseMaterial3D.BILLBOARD_PARTICLES
	sprite.vertex_color_use_as_albedo = true
	sprite.cull_mode = BaseMaterial3D.CULL_DISABLED
	sprite.disable_fog = true
	sprite.transparency = BaseMaterial3D.TRANSPARENCY_ALPHA
	sprite.no_depth_test = false

	var location = runtime.sources_of(instance["record"]["element"])

	for source in location:
		var picture = runtime.load_asset(source)

		if picture is Texture2D:
			sprite.albedo_texture = picture
			break

	quad.material = sprite
	system.draw_pass_1 = quad
	system.process_material = ParticleProcessMaterial.new()
	system.extra_cull_margin = 64.0
	system.cast_shadow = GeometryInstance3D.SHADOW_CASTING_SETTING_OFF
	system.fixed_fps = 0

	runtime.node_for(instance["entity"]).add_child(system)

	var object = {"system": system, "sprite": sprite}

	apply(runtime, instance, object)

	runtime.set_state(instance["record"], {"loaded": true, "alive": 0})

	return object


func apply(runtime, instance: Dictionary, object: Dictionary) -> void:
	var data: Dictionary = instance["data"]
	var system: GPUParticles3D = object["system"]
	var material: ParticleProcessMaterial = system.process_material
	var ops = runtime._ops

	var size = _pair(data.get("size"), Vector2(0.5, 1.5))
	var life = _pair(data.get("life"), Vector2(0.5, 1.2))
	var power = _pair(data.get("speed"), Vector2(1, 3))
	var radius = float(data.get("radius", 0.2))
	var spread = float(data.get("spread", 1.0))
	var rate = 0.0 if data.get("emitting") == false else float(data.get("rate", 60))
	var capacity = int(data.get("capacity", 300))

	## Particles are born at a rate and live a while; the number alive is the
	## product, and the card is told that many.
	system.lifetime = maxf(0.05, life.y)
	system.amount = clampi(ceili(maxf(rate, 1.0) * life.y), 1, capacity)
	system.explosiveness = 0.0
	system.emitting = rate > 0.0
	system.local_coords = data.get("local") == true
	system.speed_scale = float(data.get("timeScale", 0.016)) / 0.016
	system.position = ops.vector(data.get("offset"))

	material.emission_shape = ParticleProcessMaterial.EMISSION_SHAPE_BOX
	material.emission_box_extents = Vector3(radius, radius, radius)

	var aimed = Vector3(0, 1, 0)

	if data.get("direction") is Array:
		aimed = ops.vector(data["direction"]).normalized()

	material.direction = aimed
	material.spread = 40.0
	material.initial_velocity_min = power.x * spread
	material.initial_velocity_max = power.y * spread
	material.gravity = ops.vector(data.get("gravity"))
	material.scale_min = size.x
	material.scale_max = size.y
	material.lifetime_randomness = clampf(1.0 - life.x / maxf(life.y, 0.001), 0.0, 1.0)

	var born = ops.colour(data.get("color"), Color(1, 0.8, 0.4, 1))
	var other = ops.colour(data.get("color2"), Color(1, 0.4, 0.1, 1))
	var died = ops.colour(data.get("fade"), Color(0.2, 0.1, 0.1, 0))

	var pick = Gradient.new()
	pick.set_color(0, born)
	pick.set_color(1, other)

	var chosen = GradientTexture1D.new()
	chosen.gradient = pick
	material.color_initial_ramp = chosen

	## What the particle is multiplied by as it ages, from nothing changed to
	## what it fades to.
	var ramp = Gradient.new()
	ramp.set_color(0, Color(1, 1, 1, 1))
	ramp.set_color(1, Color(
		died.r / maxf(born.r, 0.05), died.g / maxf(born.g, 0.05),
		died.b / maxf(born.b, 0.05), died.a / maxf(born.a, 0.05)))

	var over = GradientTexture1D.new()
	over.gradient = ramp
	material.color_ramp = over

	object["sprite"].blend_mode = (BaseMaterial3D.BLEND_MODE_MIX if data.get("blend") == "standard"
		else BaseMaterial3D.BLEND_MODE_ADD)


func update(runtime, instance: Dictionary) -> void:
	var object: Dictionary = instance["object"]
	var system: GPUParticles3D = object["system"]

	if (instance["tick"] if instance.has("tick") else 0) % 8 == 0:
		runtime.set_state(instance["record"], {"loaded": true, "alive": system.amount if system.emitting else 0})

	instance["tick"] = (instance["tick"] if instance.has("tick") else int(instance.get("turn", 0))) + 1


func _pair(value, fallback: Vector2) -> Vector2:
	if value is Array and value.size() > 1:
		return Vector2(float(value[0]), float(value[1]))

	return fallback


func destroy(_runtime, instance: Dictionary) -> void:
	var object = instance.get("object")

	if object is Dictionary and object.get("system") != null and is_instance_valid(object["system"]):
		object["system"].queue_free()
