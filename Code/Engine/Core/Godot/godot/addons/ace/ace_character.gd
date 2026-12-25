## What is solid, and the bodies that move through it (Liberty §2.3.26 and
## §2.3.30): `character`, `obstacle`, and the solids a document does not say
## in so many words (ground, tagged meshes, terrain).
##
## Layers: what is solid is on layer 1, as is everything a ray should find. An
## obstacle is on layer 2 and a character on layer 3, so that a character is
## stopped by an obstacle and nothing else notices either.
extends RefCounted

const SOLID = 1
const OBSTACLE = 2
const CHARACTER = 4
const SEEN = 128


# ------------------------------------------------------------------- solids

## The terrain as a surface to stand on: one height field the size of the
## terrain, which the physics server answers rays and capsules against.
func terrain_solid(runtime, instance: Dictionary, object: Dictionary) -> void:
	var grid: Dictionary = object["grid"]
	var width: int = grid["width"]
	var height: int = grid["height"]
	var heights: PackedFloat32Array = grid["heights"]
	var elevation: Vector2 = grid["elevation"]
	var rise = elevation.y - elevation.x

	var metres = PackedFloat32Array()
	metres.resize(width * height)

	## Rows run towards -Z in the image and towards +Z in the shape.
	for row in height:
		var from = (height - 1 - row) * width
		var into = row * width

		for column in width:
			metres[into + column] = elevation.x + rise * heights[from + column]

	var shape = HeightMapShape3D.new()
	shape.map_width = width
	shape.map_depth = height
	shape.map_data = metres

	var body = StaticBody3D.new()
	body.name = "terrain.solid"
	body.collision_layer = SOLID
	body.collision_mask = 0

	var holder = CollisionShape3D.new()
	holder.shape = shape
	body.add_child(holder)

	## One sample is a metre wide in the shape, and a cell is more.
	body.scale = Vector3(grid["size"].x / (width - 1), 1.0, grid["size"].y / (height - 1))
	body.set_meta("ace_entity", instance["entityKey"])

	object["holder"].add_child(body)
	object["solid"] = body


## Whatever a mesh was tagged `solid` or `ground` is made solid where it is.
func mesh_solid(runtime, instance: Dictionary, node: Node) -> void:
	if node == null:
		return

	var tags = runtime.tags_of(instance["entityKey"])

	if not ("solid" in tags or "ground" in tags):
		## Not solid to a body, but a ray still finds it (2.3.14): its own layer, which only queries look at
		if runtime.sibling(instance["entityKey"], "body") == null:
			_trimesh(node, SEEN)

		return

	_trimesh(node, SOLID)


## Takes back the surfaces mesh_solid made.
func release(node: Node) -> void:
	for child in node.get_children():
		if child is StaticBody3D:
			child.queue_free()
		else:
			release(child)


func _trimesh(node: Node, layer: int = SOLID) -> void:
	if node is MeshInstance3D and node.mesh != null:
		node.create_trimesh_collision()

		for child in node.get_children():
			if child is StaticBody3D:
				child.collision_layer = layer
				child.collision_mask = 0

				## A surface is solid from either side, as a probe from above
				## or below finds it whichever way its triangles are wound.
				for shaped in child.get_children():
					if shaped is CollisionShape3D and shaped.shape is ConcavePolygonShape3D:
						shaped.shape.backface_collision = true

	for child in node.get_children():
		if not (child is StaticBody3D):
			_trimesh(child, layer)


# ---------------------------------------------------------------- obstacles

func obstacle(runtime, instance: Dictionary) -> Dictionary:
	var data: Dictionary = instance["data"]
	var radius = float(data.get("radius", 0.5))
	var shape: Shape3D

	var body = AnimatableBody3D.new()
	body.name = "obstacle"
	body.sync_to_physics = false
	body.collision_layer = OBSTACLE
	body.collision_mask = 0

	if str(data.get("shape", "sphere")) == "capsule":
		var pill = CapsuleShape3D.new()
		pill.radius = radius
		pill.height = maxf(float(data.get("height", 4.0 * radius)), 2.0 * radius)
		shape = pill

		## A capsule stands along Y; the axis turns it.
		match str(data.get("axis", "y")):
			"x": body.rotation = Vector3(0, 0, PI / 2.0)
			"z": body.rotation = Vector3(PI / 2.0, 0, 0)
	else:
		var ball = SphereShape3D.new()
		ball.radius = radius
		shape = ball

	var holder = CollisionShape3D.new()
	holder.shape = shape
	body.add_child(holder)

	var host: Node3D = runtime.node_for(instance["entity"])
	host.add_child(body)

	## The offset is in the entity's own frame, so it is turned with the entity
	## and the capsule's own axis turn is applied inside it.
	var shell = Node3D.new()
	shell.name = "obstacle.offset"
	shell.position = runtime._ops.vector(data.get("offset"))
	host.add_child(shell)
	host.remove_child(body)
	shell.add_child(body)

	return {"body": body, "holder": holder, "shell": shell}


func obstacle_update(runtime, instance: Dictionary) -> void:
	var object: Dictionary = instance["object"]
	var holder: CollisionShape3D = object.get("holder")

	if holder == null or not is_instance_valid(holder):
		return

	var host: Node3D = runtime.node_for(instance["entity"])
	var on = runtime._ops.truth(instance["data"].get("enabled"), true) and host.is_visible_in_tree()

	holder.disabled = not on


# --------------------------------------------------------------- characters

func character(runtime, instance: Dictionary) -> Dictionary:
	var data: Dictionary = instance["data"]
	var radius = float(data.get("radius", 0.55))
	var height = maxf(float(data.get("height", 1.8)), radius * 2.0)

	var body = CharacterBody3D.new()
	body.name = "character"
	body.collision_layer = CHARACTER
	body.collision_mask = SOLID | OBSTACLE
	body.floor_max_angle = acos(clampf(float(data.get("slope", 0.2)), 0.0, 1.0))
	body.floor_snap_length = 0.3
	body.floor_stop_on_slope = false
	body.motion_mode = CharacterBody3D.MOTION_MODE_GROUNDED
	body.safe_margin = 0.01

	var pill = CapsuleShape3D.new()
	pill.radius = radius
	pill.height = height

	var holder = CollisionShape3D.new()
	holder.shape = pill
	holder.position = Vector3(0, height / 2.0, 0)
	body.add_child(holder)

	runtime.add_child(body)

	var at: Vector3 = runtime.node_for(instance["entity"]).global_position
	body.global_position = at

	runtime.set_state(instance["record"], {
		"available": true, "position": [at.x, at.y, at.z],
		"velocity": [0, 0, 0], "grounded": false, "support": "unsupported",
		"normal": [0, 1, 0], "settled": false, "pending": 0
	})

	return {"body": body, "settled": false, "told": at, "frames": 0}


func character_update(runtime, instance: Dictionary, delta: float) -> void:
	var object: Dictionary = instance["object"]
	var body: CharacterBody3D = object["body"]
	var data: Dictionary = instance["data"]
	var node: Node3D = runtime.node_for(instance["entity"])
	var wanted = node.global_position
	var told: Vector3 = object["told"]

	object["frames"] += 1

	## The entity is somewhere the state did not say: it is a teleport.
	if wanted.distance_to(told) > 0.001:
		body.global_position = wanted
		body.velocity = Vector3.ZERO
		object["settled"] = false
		object["frames"] = 0

	## The world round it is solid when the physics server has had a step with
	## it in.
	if not object["settled"]:
		if object["frames"] < 3:
			_report(runtime, instance, body, false)
			object["told"] = body.global_position
			return

		object["settled"] = true

	body.velocity = runtime._ops.vector(data.get("velocity"))
	body.move_and_slide()

	object["told"] = body.global_position

	## The entity goes where the body got to (what the document wrote is only where it was put).
	node.global_position = body.global_position
	_report(runtime, instance, body, true)


func _report(runtime, instance: Dictionary, body: CharacterBody3D, settled: bool) -> void:
	var at = body.global_position
	var speed = body.velocity
	var floor_normal = body.get_floor_normal() if body.is_on_floor() else Vector3.UP
	var support = "unsupported"

	if body.is_on_floor():
		support = "supported"
	elif body.is_on_wall():
		support = "sliding"

	runtime.set_state(instance["record"], {
		"available": true,
		"position": [at.x, at.y, at.z],
		"velocity": [speed.x, speed.y, speed.z],
		"grounded": body.is_on_floor(),
		"support": support,
		"normal": [floor_normal.x, floor_normal.y, floor_normal.z],
		"settled": settled,
		"pending": 0
	})


func destroy(_runtime, instance: Dictionary) -> void:
	var object = instance.get("object")

	if not (object is Dictionary):
		return

	for key in ["body", "shell"]:
		var held = object.get(key)

		if held is Node and is_instance_valid(held):
			held.queue_free()
