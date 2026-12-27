## The components that reach the machine and the network: `http` (Liberty
## §2.3.31), `command` (§2.3.32) and `socket` (§2.3.33).
##
## All three are asynchronous in the way §2.7.4 asks: begun the frame after the
## one that asked, answered some frame after, and the document goes on running.
##
## What this does not do of a socket: the `"peer"` transport (it says it is not
## available), `streams` (each entry's status is `"unsupported"`), and `packed`
## messages (they are refused, and counted).
extends RefCounted

const FORBIDDEN = ["host", "content-length", "connection", "keep-alive", "transfer-encoding",
	"upgrade", "te", "trailer", "proxy-authorization", "expect"]

const STATUS_TEXT = {200: "OK", 201: "Created", 204: "No Content", 301: "Moved Permanently",
	302: "Found", 304: "Not Modified", 400: "Bad Request", 401: "Unauthorized",
	403: "Forbidden", 404: "Not Found", 500: "Internal Server Error", 503: "Service Unavailable"}


# --------------------------------------------------------------------- http

func http(runtime, instance: Dictionary) -> Dictionary:
	return {"revision": null, "due": 0, "request": null, "token": 0, "began": 0}


func http_update(runtime, instance: Dictionary) -> void:
	var object: Dictionary = instance["object"]
	var data: Dictionary = instance["data"]
	var revision = int(data.get("revision", 0))
	var on = data.get("enabled") != false

	if not on:
		_http_abandon(object)
		return

	if object["revision"] != revision:
		object["revision"] = revision
		object["due"] = runtime.frame + 1
		_http_abandon(object)
		runtime.set_state(instance["record"], {"revision": revision})

	if object["due"] > 0 and runtime.frame >= object["due"]:
		object["due"] = 0
		_http_begin(runtime, instance, object, data, revision)


func _http_abandon(object: Dictionary) -> void:
	object["token"] += 1

	if object["request"] != null and is_instance_valid(object["request"]):
		object["request"].cancel_request()
		object["request"].queue_free()

	object["request"] = null


func _http_begin(runtime, instance: Dictionary, object: Dictionary, data: Dictionary, revision: int) -> void:
	var record = instance["record"]
	var url = str(data.get("url", ""))

	## The response of an earlier request is removed on the frame a new one is made.
	runtime.replace_state(record, {"revision": revision})

	if url == "":
		return

	var method = str(data.get("method", "GET")).to_upper()
	var methods = {"GET": HTTPClient.METHOD_GET, "POST": HTTPClient.METHOD_POST,
		"PUT": HTTPClient.METHOD_PUT, "PATCH": HTTPClient.METHOD_PATCH,
		"DELETE": HTTPClient.METHOD_DELETE, "HEAD": HTTPClient.METHOD_HEAD,
		"OPTIONS": HTTPClient.METHOD_OPTIONS}

	## an address that is not a web one is a file of the game's own, read where the game's files are
	if methods.has(method) and not (url.begins_with("http://") or url.begins_with("https://")):
		var held = runtime.resolve_asset(url)
		var found = held != "" and FileAccess.file_exists(held)
		var text = FileAccess.get_file_as_string(held) if found else ""

		runtime.replace_state(record, {
			"revision": revision, "status": "complete",
			"response": {"url": url, "status": 200 if found else 404, "statusText": "OK" if found else "Not Found", "headers": {}, "body": text}
		})
		return

	if not methods.has(method) or not (url.begins_with("http://") or url.begins_with("https://")):
		runtime.replace_state(record, {"revision": revision, "status": "failed", "error": "invalid"})
		return

	var headers = PackedStringArray()
	var ignored = []

	if data.get("headers") is Dictionary:
		for name in data["headers"].keys():
			if str(name).to_lower() in FORBIDDEN:
				ignored.append(str(name))
			else:
				headers.append(str(name) + ": " + str(data["headers"][name]))

	var body = PackedByteArray()

	if method != "GET" and method != "HEAD" and data.get("body") != null:
		if str(data.get("bodyEncoding", "text")) == "base64":
			body = Marshalls.base64_to_raw(str(data["body"]))
		else:
			body = str(data["body"]).to_utf8_buffer()

	var request = HTTPRequest.new()
	request.timeout = float(data.get("timeout", 30))
	request.max_redirects = 0 if str(data.get("redirect", "follow")) == "manual" else 8
	request.accept_gzip = true
	runtime.add_child(request)

	object["request"] = request
	object["began"] = Time.get_ticks_msec()

	var token = object["token"]
	var encoding = str(data.get("responseEncoding", "text"))

	request.request_completed.connect(func(result, code, reply, bytes):
		if token != object["token"]:
			return

		var elapsed = float(Time.get_ticks_msec() - object["began"]) / 1000.0
		var state = {"revision": revision, "elapsed": elapsed}

		if ignored.size() > 0:
			state["ignored"] = ignored

		if result != HTTPRequest.RESULT_SUCCESS:
			state["status"] = "failed"
			state["error"] = "timeout" if result == HTTPRequest.RESULT_TIMEOUT else "network"
			runtime.replace_state(record, state)
			return

		var seen = {}

		for line in reply:
			var at = line.find(":")

			if at > 0:
				var key = line.substr(0, at).strip_edges().to_lower()
				var value = line.substr(at + 1).strip_edges()

				seen[key] = (seen[key] + ", " + value) if seen.has(key) else value

		state["status"] = "complete"
		state["response"] = {
			"url": url, "status": code, "statusText": STATUS_TEXT.get(code, ""),
			"headers": seen,
			"body": Marshalls.raw_to_base64(bytes) if encoding == "base64" else bytes.get_string_from_utf8()
		}

		runtime.replace_state(record, state)
	)

	var made = request.request_raw(url, headers, methods[method], body)

	if made != OK:
		runtime.replace_state(record, {"revision": revision, "status": "failed", "error": "network"})
		return

	var pending = {"revision": revision, "status": "pending"}

	if ignored.size() > 0:
		pending["ignored"] = ignored

	runtime.replace_state(record, pending)


# ------------------------------------------------------------------ command

func command(runtime, instance: Dictionary) -> Dictionary:
	runtime.set_state(instance["record"], {"available": OS.has_feature("pc")})

	return {"revision": null, "due": 0, "thread": null, "token": 0, "pid": -1, "began": 0}


func command_update(runtime, instance: Dictionary) -> void:
	var object: Dictionary = instance["object"]
	var data: Dictionary = instance["data"]
	var revision = int(data.get("revision", 0))

	if data.get("enabled") == false:
		_command_stop(object)
		return

	if object["revision"] != revision:
		object["revision"] = revision
		object["due"] = runtime.frame + 1
		_command_stop(object)

	if object["due"] > 0 and runtime.frame >= object["due"]:
		object["due"] = 0
		_command_begin(runtime, instance, object, data, revision)

	## A running command is given up when its time is.
	var limit = float(data.get("timeout", 60))

	if object["pid"] > 0 and limit > 0.0 and float(Time.get_ticks_msec() - object["began"]) / 1000.0 > limit:
		object["timed_out"] = true
		OS.kill(object["pid"])


func _command_stop(object: Dictionary) -> void:
	object["token"] += 1

	if object["pid"] > 0 and OS.is_process_running(object["pid"]):
		OS.kill(object["pid"])

	object["pid"] = -1


func _quote(text: String) -> String:
	if OS.get_name() == "Windows":
		return "\"" + text.replace("\"", "\"\"") + "\""

	return "'" + text.replace("'", "'\\''") + "'"


func _command_begin(runtime, instance: Dictionary, object: Dictionary, data: Dictionary, revision: int) -> void:
	var record = instance["record"]
	var text = str(data.get("command", ""))
	var available = OS.has_feature("pc")

	runtime.replace_state(record, {"available": available, "revision": revision})

	if text == "":
		return

	if not available:
		runtime.replace_state(record, {"available": false, "revision": revision, "status": "failed", "error": "unavailable"})
		return

	var windows = OS.get_name() == "Windows"
	var line = text

	if data.get("args") is Array:
		line = _quote(text)

		for each in data["args"]:
			line += " " + _quote(str(each))

	var prefix = ""

	if data.get("cwd") != null:
		prefix += ("cd /d " + _quote(str(data["cwd"])) + " && ") if windows else ("cd " + _quote(str(data["cwd"])) + " && ")

	if data.get("env") is Dictionary:
		for name in data["env"].keys():
			prefix += ("set \"" + str(name) + "=" + str(data["env"][name]) + "\" && ") if windows else (str(name) + "=" + _quote(str(data["env"][name])) + " ")

	var program = "cmd.exe" if windows else "sh"
	var arguments = ["/c", prefix + line] if windows else ["-c", prefix + line]

	var piped = OS.execute_with_pipe(program, arguments, false)

	if piped.is_empty():
		runtime.replace_state(record, {"available": true, "revision": revision, "status": "failed", "error": "not found"})
		return

	object["pid"] = int(piped["pid"])
	object["began"] = Time.get_ticks_msec()
	object["timed_out"] = false

	runtime.replace_state(record, {"available": true, "revision": revision, "status": "pending"})

	var token = object["token"]
	var stdin = str(data.get("stdin", ""))
	var base64 = str(data.get("encoding", "text")) == "base64"

	if data.get("stdin") != null:
		piped["stdio"].store_string(stdin)

	piped["stdio"].flush()

	var worker = Thread.new()

	worker.start(func():
		var out = PackedByteArray()
		var err = PackedByteArray()

		## Read as it prints, and once more when it has ended: a pipe gives
		## what is there and does not wait for more.
		var running = true

		while true:
			running = OS.is_process_running(piped["pid"])

			var chunk = piped["stdio"].get_buffer(65536)
			var oops = piped["stderr"].get_buffer(65536)

			out.append_array(chunk)
			err.append_array(oops)

			if out.size() > 8000000 or err.size() > 8000000:
				break

			if not running and chunk.is_empty() and oops.is_empty():
				break

			if chunk.is_empty() and oops.is_empty():
				OS.delay_msec(5)

		var code = OS.get_process_exit_code(piped["pid"])

		runtime.call_deferred("_command_ended", instance, token, out, err, code, base64, revision)
	)

	object["thread"] = worker


## Said on the main thread, when the command has ended.
func ended(runtime, instance: Dictionary, token: int, out: PackedByteArray, err: PackedByteArray, code: int, base64: bool, revision: int) -> void:
	var object: Dictionary = instance["object"]

	if object.get("thread") != null:
		object["thread"].wait_to_finish()
		object["thread"] = null

	if token != object["token"]:
		return

	object["pid"] = -1

	var elapsed = float(Time.get_ticks_msec() - object["began"]) / 1000.0

	if object.get("timed_out") == true:
		runtime.replace_state(instance["record"], {"available": true, "revision": revision, "status": "failed", "error": "timeout", "elapsed": elapsed})
		return

	var result = {
		"stdout": Marshalls.raw_to_base64(out) if base64 else out.get_string_from_utf8(),
		"stderr": Marshalls.raw_to_base64(err) if base64 else err.get_string_from_utf8(),
		"code": code
	}

	if out.size() > 8000000 or err.size() > 8000000:
		result["truncated"] = true

	runtime.replace_state(instance["record"], {
		"available": true, "revision": revision, "status": "complete",
		"result": result, "elapsed": elapsed
	})


# ------------------------------------------------------------------- socket

func socket(runtime, instance: Dictionary) -> Dictionary:
	var object = {
		"revision": null, "due": 0, "peer": null, "kind": "", "status": "", "attempts": 0,
		"sent": 0, "refused": 0, "dropped": 0, "lost": 0, "seq": 0, "inbox": [],
		"buffer": PackedByteArray(), "wait_until": 0, "delay": 0.0, "opened": false,
		"seen_bad": {}, "first_seen": {}, "closed_by_us": false, "beat": 0, "code": 0, "reason": ""
	}

	return object


func _can(transport: String) -> bool:
	match transport:
		"websocket": return true
		"tcp", "udp": return OS.has_feature("pc")

	return false


func socket_update(runtime, instance: Dictionary) -> void:
	var object: Dictionary = instance["object"]
	var data: Dictionary = instance["data"]
	var revision = int(data.get("revision", 0))
	var transport = str(data.get("transport", "websocket"))
	var on = data.get("enabled") != false

	if not on:
		if object["peer"] != null:
			_close(object, 1000, "")
			_publish(runtime, instance, object, data, transport)

		object["revision"] = null
		return

	if object["revision"] != revision:
		object["revision"] = revision
		object["due"] = runtime.frame + 1
		object["attempts"] = 0
		object["delay"] = 0.0

		if object["peer"] != null:
			_close(object, 1000, "")

	if object["due"] > 0 and runtime.frame >= object["due"]:
		object["due"] = 0
		_open(runtime, instance, object, data, transport)

	if object["status"] == "waiting" and Time.get_ticks_msec() >= object["wait_until"]:
		_open(runtime, instance, object, data, transport)

	_pump(runtime, instance, object, data, transport)
	_publish(runtime, instance, object, data, transport)


func _open(runtime, instance: Dictionary, object: Dictionary, data: Dictionary, transport: String) -> void:
	var url = str(data.get("url", ""))

	object["error"] = ""
	object["buffer"] = PackedByteArray()
	object["opened"] = false

	if url == "":
		object["status"] = ""
		return

	if not _can(transport):
		object["status"] = "failed"
		object["error"] = "unavailable"
		return

	object["attempts"] += 1

	match transport:
		"websocket":
			var ws = WebSocketPeer.new()

			if data.get("protocols") is Array:
				ws.supported_protocols = PackedStringArray(data["protocols"].map(func(p): return str(p)))

			if data.get("headers") is Dictionary:
				var list = PackedStringArray()

				for name in data["headers"].keys():
					list.append(str(name) + ": " + str(data["headers"][name]))

				ws.handshake_headers = list

			var address = url.replace("http://", "ws://").replace("https://", "wss://")

			if ws.connect_to_url(address) != OK:
				object["status"] = "failed"
				object["error"] = "invalid"
				return

			object["peer"] = ws
		"tcp":
			var parts = _host_port(url)
			var tcp = StreamPeerTCP.new()

			if parts.is_empty() or tcp.connect_to_host(parts[0], parts[1]) != OK:
				object["status"] = "failed"
				object["error"] = "invalid"
				return

			object["peer"] = tcp
		"udp":
			var parts = _host_port(url)
			var udp = PacketPeerUDP.new()

			if parts.is_empty() or udp.connect_to_host(parts[0], parts[1]) != OK:
				object["status"] = "failed"
				object["error"] = "invalid"
				return

			object["peer"] = udp
			object["opened"] = true

	object["kind"] = transport
	object["status"] = "open" if transport == "udp" else "connecting"
	object["closed_by_us"] = false


func _host_port(url: String) -> Array:
	var rest = url.substr(url.find("://") + 3) if url.find("://") >= 0 else url
	var at = rest.rfind(":")

	if at < 0:
		return []

	return [rest.substr(0, at), int(rest.substr(at + 1))]


func _close(object: Dictionary, code: int, reason: String) -> void:
	var peer = object["peer"]

	object["closed_by_us"] = true

	if peer is WebSocketPeer:
		peer.close(code, reason)
		object["status"] = "closing"
	elif peer is StreamPeerTCP:
		peer.disconnect_from_host()
		object["status"] = "closed"
		object["peer"] = null
	elif peer is PacketPeerUDP:
		peer.close()
		object["status"] = "closed"
		object["peer"] = null

	object["code"] = code
	object["reason"] = reason


func _pump(runtime, instance: Dictionary, object: Dictionary, data: Dictionary, transport: String) -> void:
	var peer = object["peer"]

	if peer == null:
		return

	var lost_it = false

	if peer is WebSocketPeer:
		peer.poll()

		match peer.get_ready_state():
			WebSocketPeer.STATE_OPEN:
				if object["status"] == "connecting":
					object["status"] = "open"
					object["opened"] = true
					object["attempts"] = 0
					object["protocol"] = peer.get_selected_protocol()

				while peer.get_available_packet_count() > 0:
					var packet = peer.get_packet()
					_arrive(object, data, packet, peer.was_string_packet())
			WebSocketPeer.STATE_CLOSED:
				object["code"] = peer.get_close_code()
				object["reason"] = peer.get_close_reason()
				lost_it = true

	elif peer is StreamPeerTCP:
		peer.poll()

		match peer.get_status():
			StreamPeerTCP.STATUS_CONNECTED:
				if object["status"] == "connecting":
					object["status"] = "open"
					object["opened"] = true
					object["attempts"] = 0

				var available = peer.get_available_bytes()

				if available > 0:
					var got = peer.get_data(available)

					if got[0] == OK:
						_stream_in(object, data, got[1])
			StreamPeerTCP.STATUS_ERROR, StreamPeerTCP.STATUS_NONE:
				object["code"] = 1006
				lost_it = true

	elif peer is PacketPeerUDP:
		while peer.get_available_packet_count() > 0:
			_arrive(object, data, peer.get_packet(), false)

	if lost_it:
		object["peer"] = null

		if object["closed_by_us"]:
			object["status"] = "closed"
		elif object["opened"]:
			object["status"] = "closed"
			object["error"] = "network" if int(object["code"]) == 1006 else ""
		else:
			object["status"] = "failed"
			object["error"] = "network"

		var wait = data.get("reconnect")

		if wait is Dictionary and not object["closed_by_us"]:
			var limit = int(wait.get("max", 0))

			if limit == 0 or object["attempts"] < limit:
				if object["delay"] <= 0.0:
					object["delay"] = float(wait.get("delay", 1.0))
				else:
					object["delay"] = minf(30.0, object["delay"] * float(wait.get("backoff", 2.0)))

				object["status"] = "waiting"
				object["wait_until"] = Time.get_ticks_msec() + int(object["delay"] * 1000.0)

		return

	## What the document asked to be sent, and what it has read.
	if object["status"] == "open":
		_send_outbox(object, data, transport)

	var ack = int(data.get("ack", 0))

	if ack > 0 and object["inbox"].size() > 0:
		object["inbox"] = object["inbox"].filter(func(entry): return entry["seq"] > ack)


func _stream_in(object: Dictionary, data: Dictionary, bytes: PackedByteArray) -> void:
	match str(data.get("framing", "length")):
		"none":
			_arrive(object, data, bytes, false)
		"line":
			object["buffer"].append_array(bytes)

			while true:
				var at = object["buffer"].find(10)

				if at < 0:
					break

				var line = object["buffer"].slice(0, at)
				object["buffer"] = object["buffer"].slice(at + 1)
				_arrive(object, data, line, true)
		_:
			object["buffer"].append_array(bytes)

			while object["buffer"].size() >= 4:
				var size = (object["buffer"][0] << 24) | (object["buffer"][1] << 16) | (object["buffer"][2] << 8) | object["buffer"][3]

				if object["buffer"].size() < 4 + size:
					break

				var body = object["buffer"].slice(4, 4 + size)
				object["buffer"] = object["buffer"].slice(4 + size)
				_arrive(object, data, body, true)


func _arrive(object: Dictionary, data: Dictionary, bytes: PackedByteArray, as_text: bool) -> void:
	var entry = {"seq": 0, "delivery": "unreliable" if object["kind"] == "udp" else "reliable", "at": Time.get_ticks_msec() / 1000.0}

	if as_text:
		var text = bytes.get_string_from_utf8()
		var receive = data.get("receive") if data.get("receive") is Dictionary else {}

		entry["kind"] = "text"
		entry["data"] = text

		if receive.get("json") != false and (text.begins_with("{") or text.begins_with("[")):
			var parsed = JSON.parse_string(text)

			if parsed != null:
				entry["kind"] = "json"
				entry["data"] = parsed
	else:
		entry["kind"] = "binary"
		entry["data"] = Marshalls.raw_to_base64(bytes)

	object["seq"] += 1
	entry["seq"] = object["seq"]
	object["inbox"].append(entry)

	var limit = int(data.get("inboxLimit", 256))

	while object["inbox"].size() > limit:
		object["inbox"].pop_front()
		object["dropped"] += 1


func _send_outbox(object: Dictionary, data: Dictionary, transport: String) -> void:
	var box = data.get("outbox")

	if not (box is Array):
		return

	var previous = -1
	var unreliable_latest = {}
	var ready = []

	for index in box.size():
		var message = box[index]

		if not (message is Dictionary):
			continue

		var id = int(message.get("id", 0))

		if id <= previous:
			var signature = str(index) + ":" + str(id)

			if not object["seen_bad"].has(signature):
				object["seen_bad"][signature] = true
				object["refused"] += 1

			continue

		previous = id

		if id > object["sent"]:
			ready.append(message)

	for message in ready:
		var id = int(message.get("id", 0))
		var wants = str(message.get("delivery", "reliable"))

		if transport == "udp" and wants == "reliable":
			object["refused"] += 1
			object["sent"] = id
			continue

		if wants == "unreliable":
			if not object["first_seen"].has(id):
				object["first_seen"][id] = Time.get_ticks_msec()

			var ttl = float(message.get("ttl", 0))

			if ttl > 0.0 and float(Time.get_ticks_msec() - object["first_seen"][id]) / 1000.0 > ttl:
				object["lost"] += 1
				object["sent"] = id
				continue

			var key = str(message.get("key", ""))

			if key != "":
				if unreliable_latest.has(key):
					object["lost"] += 1
					## the earlier is let go, and the later is sent
					unreliable_latest[key]["__skip"] = true

				unreliable_latest[key] = message

	for message in ready:
		var id = int(message.get("id", 0))

		if message.get("__skip") == true:
			object["sent"] = id
			message.erase("__skip")
			continue

		if object["sent"] >= id:
			continue

		var bytes = _encode(message)

		if bytes == null:
			object["refused"] += 1
			object["sent"] = id
			continue

		if str(message.get("delivery", "reliable")) == "unreliable" and bytes.size() > 1200 and transport == "udp":
			object["refused"] += 1
			object["sent"] = id
			continue

		_write(object, data, transport, bytes, str(message.get("kind", "text")) != "binary")
		object["sent"] = id


func _encode(message: Dictionary) -> Variant:
	match str(message.get("kind", "text")):
		"text":
			return str(message.get("data", "")).to_utf8_buffer()
		"json":
			return JSON.stringify(message.get("data")).to_utf8_buffer()
		"binary":
			return Marshalls.base64_to_raw(str(message.get("data", "")))

	## packed layouts are not made by this adapter
	return null


func _write(object: Dictionary, data: Dictionary, transport: String, bytes: PackedByteArray, as_text: bool) -> void:
	var peer = object["peer"]

	if peer is WebSocketPeer:
		if as_text:
			peer.send_text(bytes.get_string_from_utf8())
		else:
			peer.send(bytes)
	elif peer is StreamPeerTCP:
		match str(data.get("framing", "length")):
			"line":
				var line = bytes.duplicate()
				line.append(10)
				peer.put_data(line)
			"none":
				peer.put_data(bytes)
			_:
				var head = PackedByteArray([(bytes.size() >> 24) & 255, (bytes.size() >> 16) & 255, (bytes.size() >> 8) & 255, bytes.size() & 255])
				peer.put_data(head + bytes)
	elif peer is PacketPeerUDP:
		peer.put_packet(bytes)


func _publish(runtime, instance: Dictionary, object: Dictionary, data: Dictionary, transport: String) -> void:
	var state = {
		"available": _can(transport), "revision": int(data.get("revision", 0)),
		"attempts": object["attempts"], "sent": object["sent"], "refused": object["refused"],
		"inbox": object["inbox"], "dropped": object["dropped"], "lost": object["lost"],
		"delivery": ["unreliable"] if transport == "udp" else ["reliable"],
		"queued": 0
	}

	if transport == "udp":
		state["maxMessage"] = 1200

	if object["status"] != "":
		state["status"] = object["status"]

	if str(object.get("error", "")) != "":
		state["error"] = object["error"]

	if object["status"] == "closed" or object["status"] == "failed":
		state["code"] = int(object["code"])
		state["reason"] = str(object["reason"])

	if object.get("protocol") != null and str(object["protocol"]) != "":
		state["protocol"] = object["protocol"]

	if data.get("streams") is Array and data["streams"].size() > 0:
		state["streams"] = data["streams"].map(func(each): return {
			"name": str(each.get("name", "")) if each is Dictionary else "",
			"status": "unsupported"
		})

	runtime.replace_state(instance["record"], state)


func destroy(runtime, type: String, instance: Dictionary) -> void:
	var object = instance.get("object")

	if not (object is Dictionary):
		return

	match type:
		"http":
			_http_abandon(object)
		"command":
			_command_stop(object)
		"socket":
			if object.get("peer") != null:
				_close(object, 1000, "")
