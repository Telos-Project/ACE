## The `text` component (Liberty §2.3.7), laid out as the browser lays it out: a
## line of text is `resolution` pixels high however large it is drawn, the
## box is `width` wide, a line is `size * leading` high, and `anchor` says which
## part of the box is at the entity. And the fonts the document names (in the
## world's `boot.fonts`), found again by the family a font string names.
extends RefCounted

## family (lower case) -> [{weight_low, weight_high, font}]
var families: Dictionary = {}
var _configured: String = ""
var _variations: Dictionary = {}


## The fonts of the document, from the world's `boot.fonts`.
func configure(runtime, world_data: Dictionary) -> void:
	var boot = world_data.get("boot")

	if not (boot is Dictionary) or not (boot.get("fonts") is Array):
		return

	var signature = str(boot["fonts"])

	if signature == _configured:
		return

	_configured = signature
	families = {}
	_variations = {}

	for entry in boot["fonts"]:
		if not (entry is Dictionary):
			continue

		var path = runtime.resolve_asset(str(entry.get("src", "")))

		if path == "" or not FileAccess.file_exists(path):
			continue

		var font = FontFile.new()

		if font.load_dynamic_font(path) != OK:
			## a file that is read as bytes, for a path that is not one Godot opens
			font.data = FileAccess.get_file_as_bytes(path)

		var range = str(entry.get("weight", "400")).split(" ")
		var low = int(range[0])
		var high = int(range[range.size() - 1])
		var family = str(entry.get("family", "")).to_lower()

		if not families.has(family):
			families[family] = []

		families[family].append({"low": low, "high": high, "font": font})


## `700 54px Cinzel, sans-serif` -> {px, font (a Font or null for the default), bold}
func parse(css: String) -> Dictionary:
	var weight = 400
	var px = 16.0
	var names = []
	var words = css.strip_edges().split(" ", false)
	var index = 0

	while index < words.size():
		var word = words[index]
		var lower = word.to_lower()

		if lower == "bold":
			weight = 700
		elif lower == "bolder":
			weight = 800
		elif word.is_valid_int():
			weight = int(word)
		elif lower.ends_with("px") and word.substr(0, word.length() - 2).is_valid_float():
			px = float(word.substr(0, word.length() - 2))
			names = " ".join(words.slice(index + 1)).split(",")
			break

		index += 1

	var chosen = null

	for name in names:
		var family = name.strip_edges().trim_prefix("\"").trim_suffix("\"").to_lower()

		if families.has(family):
			chosen = _face(families[family], family, weight)
			break

	if chosen == null:
		var base = FontVariation.new()

		base.variation_embolden = 0.9 if weight >= 600 else 0.0
		chosen = base

	return {"px": px, "font": chosen}


func _face(options: Array, family: String, weight: int) -> Font:
	var best = options[0]
	var distance = 100000

	for each in options:
		var here = 0 if weight >= each["low"] and weight <= each["high"] else mini(absi(weight - each["low"]), absi(weight - each["high"]))

		if here < distance:
			distance = here
			best = each

	var key = family + ":" + str(weight) + ":" + str(best["low"])

	if _variations.has(key):
		return _variations[key]

	var variation = FontVariation.new()

	variation.base_font = best["font"]

	## A font that holds a range of weights is a variable one: ask it for this one.
	if best["high"] > best["low"]:
		var tag = TextServerManager.get_primary_interface().name_to_tag("wght")

		variation.variation_opentype = {tag: clampi(weight, best["low"], best["high"])}

	_variations[key] = variation

	return variation


func create(runtime, instance: Dictionary) -> Dictionary:
	var object = {"label": null, "shadow": null, "signature": ""}

	object["label"] = Label3D.new()
	object["label"].name = "text"
	object["label"].shaded = false
	object["label"].double_sided = true

	object["shadow"] = Label3D.new()
	object["shadow"].name = "shadow"
	object["shadow"].shaded = false
	object["shadow"].double_sided = true

	runtime.node_for(instance["entity"]).add_child(object["label"])
	object["label"].add_child(object["shadow"])

	apply(runtime, instance, object)

	return object


func apply(runtime, instance: Dictionary, object: Dictionary) -> void:
	var data: Dictionary = instance["data"]
	var label: Label3D = object["label"]
	var shadow: Label3D = object["shadow"]
	var text = str(instance.get("content", "")) if instance.get("content") != null else ""

	var size = float(data.get("size", 1.0))
	var leading = float(data.get("leading", 1.2))
	var width = maxf(float(data.get("width", text.length() * size * 0.6)), 0.001)
	var line_height = float(data.get("resolution", 128))
	var per_pixel = size * leading / line_height
	var canvas_width = clampf(roundf(line_height * width / (size * leading)), 64.0, 4096.0)
	var css = str(data.get("font", "bold " + str(roundi(line_height * 0.56)) + "px sans-serif"))
	var made = parse(css)
	var font: Font = made["font"]

	## Label3D draws a font at up to 127 pixels; a bigger one is drawn at that and scaled.
	var font_size = mini(127, maxi(1, roundi(made["px"])))
	var pixel_size = per_pixel * made["px"] / font_size
	var padding = roundf(line_height * 0.18)
	var align = str(data.get("align", "center"))

	if align != "left" and align != "right":
		align = "center"

	var lines = text.split("\n")

	if data.get("wrap") == true:
		var wrapped = []
		var limit = (canvas_width - padding * 2.0) * per_pixel / pixel_size

		for line in lines:
			var current = ""

			for word in line.split(" "):
				var attempt = word if current == "" else current + " " + word

				if current != "" and font.get_string_size(attempt, HORIZONTAL_ALIGNMENT_LEFT, -1, font_size).x > limit:
					wrapped.append(current)
					current = word
				else:
					current = attempt

			wrapped.append(current)

		lines = PackedStringArray(wrapped)

	var rows = maxi(1, lines.size())
	var height = size * leading * rows
	var anchor = str(data.get("anchor", "center"))
	var box_x = width / 2.0 if anchor.contains("left") else (-width / 2.0 if anchor.contains("right") else 0.0)
	var box_y = -height / 2.0 if anchor.contains("top") else (height / 2.0 if anchor.contains("bottom") else 0.0)
	var glyph_height = font.get_height(font_size) * pixel_size
	var pitch = size * leading

	var origin_x = 0.0

	if align == "left":
		origin_x = -width / 2.0 + padding * per_pixel
	elif align == "right":
		origin_x = width / 2.0 - padding * per_pixel

	var origin_y = height / 2.0 - pitch / 2.0 + glyph_height / 2.0

	var order = int(data.get("order", 0))
	var overlay = order >= 10
	var base = runtime._ops.colour(data.get("color"), Color(1, 1, 1, 1))
	var billboard = (BaseMaterial3D.BILLBOARD_ENABLED
		if data.get("billboard") != null and str(data.get("billboard")) != "none"
		else BaseMaterial3D.BILLBOARD_DISABLED)

	for each in [label, shadow]:
		each.font = font
		each.font_size = font_size
		each.pixel_size = pixel_size
		each.text = "\n".join(lines)
		each.billboard = billboard
		each.horizontal_alignment = (HORIZONTAL_ALIGNMENT_LEFT if align == "left"
			else (HORIZONTAL_ALIGNMENT_RIGHT if align == "right" else HORIZONTAL_ALIGNMENT_CENTER))
		each.vertical_alignment = VERTICAL_ALIGNMENT_TOP
		each.line_spacing = pitch / pixel_size - font.get_height(font_size)
		each.autowrap_mode = TextServer.AUTOWRAP_OFF
		each.outline_size = 0
		each.no_depth_test = overlay
		each.fixed_size = false

	label.render_priority = clampi(order, -128, 126) + 1
	label.modulate = base
	label.position = Vector3(box_x + origin_x, box_y + origin_y, 0.0)

	var drop = data.get("shadow")
	shadow.visible = not (drop is bool and not drop) and not (drop is Dictionary and drop.get("cast", true) == false)
	shadow.render_priority = label.render_priority - 1
	shadow.modulate = Color(0, 0, 0, 0.85 * base.a)

	var offset = maxf(1.0, roundf(line_height * 0.02)) * per_pixel

	shadow.position = Vector3(offset, -offset, -0.0001)

	runtime.set_state(instance["record"], {
		"loaded": true,
		"lines": rows,
		"bounds": {"min": [-width / 2.0, -height / 2.0, 0], "max": [width / 2.0, height / 2.0, 0]}
	})
