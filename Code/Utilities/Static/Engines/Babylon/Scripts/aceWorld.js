/*

	ACE - Babylon.js world extensions.

	Loads after aceOperators.js. Adds the components a large open world needs and
	that the base adapter has no way to express without carrying the whole world
	inside the document:

		terrain    A streamed, level-of-detail heightfield read from an image,
		           shaded from a splat map and a set of tiling material layers.
		scatter    Many copies of a few models, read from a binary table and drawn
		           by chunk, with a model per distance band.
		particles  A particle emitter.
		speech     A voice, through the host's speech synthesis.
		listen     The player's speech as text, through the host's speech recognition.
		storage    A value the host keeps between sessions.
		http       A request to the network, and its answer.
		command    A command run on the machine (where the game is a program), and what it printed.
		socket     A connection that stays open: messages both ways, and live sound and pictures.
		water      The sea: depth-coloured, foamed, rippled, seen from both sides.
		clouds     Clouds: heaps of lit puffs in three dimensions.

	The common thread is that bulk data stays in files. Every script receives the
	serialised document on every frame, and the reconciler compares every
	component's data on every frame, so a document that held a million height
	samples or fifty thousand tree positions would spend its whole frame on them.

	See "ACE Liberty.md" sections 2.3.18 to 2.3.20.

*/

(function(root) {
	/* The files that add to the adapter may be loaded in any order after ace.js: one that arrives before the adapter
	   waits for it, and the adapter starts it when it is made. */
	const extension = function() {


	const ace = root.ace;
	const BABYLON = root.BABYLON;
	const H = ace.adapter.helpers;

	/* What a component that draws with a shader of the game's (ACE Liberty 2.8) says of it: in `state.shader`, when it is first known and when it changes. */
	const reportShader = (context, instance, object, role) => {

		let shader = ace.shaders.state(role);

		if(shader == null || (object.shaderLevel === shader.level && object.shaderError === shader.error))
			return;

		object.shaderLevel = shader.level;
		object.shaderError = shader.error;
		ace.setState(context, instance.record, { shader });
	};

	const isObject = value =>
		value != null && typeof value === "object" && !Array.isArray(value);

	const sourcesOf = value =>
		(Array.isArray(value) ? value : [value]).filter(
			candidate => typeof candidate === "string"
		);

	/* Tries each candidate location in turn (APInt 2.1.2). */
	const fetchFirst = async (locations, kind) => {

		let failure = null;

		for(const location of locations) {

			try {

				let response = await fetch(location);

				if(!response.ok)
					throw new Error("HTTP " + response.status);

				return { location, data: await response[kind]() };

			} catch(error) {

				failure = error;
			}
		}

		throw failure != null ? failure : new Error("no source");
	};

	const now = () =>
		root.performance != null ? root.performance.now() : Date.now();

	// ================================================================ terrain

	/*

		Height samples are read from an image. Two encodings:

			"rg16"  red is the high byte and green the low byte of a sixteen
			        bit height, which is what lets a 600 m range come out
			        without terracing.
			"r8"    a single eight bit channel.

		Samples are a grid of columns along +X and rows along -Z, the same
		orientation the mesh heightmap uses.

	*/
	const decodeHeights = async (bitmap, encoding) => {

		let canvas = typeof OffscreenCanvas !== "undefined" ?
			new OffscreenCanvas(bitmap.width, bitmap.height) :
			Object.assign(root.document.createElement("canvas"), {
				width: bitmap.width, height: bitmap.height
			});

		let context = canvas.getContext("2d", { willReadFrequently: true });

		context.drawImage(bitmap, 0, 0);

		let pixels = context.getImageData(0, 0, bitmap.width, bitmap.height).data;
		let heights = new Float32Array(bitmap.width * bitmap.height);

		if(encoding === "r8") {

			for(let index = 0; index < heights.length; index++)
				heights[index] = pixels[index * 4] / 255;

		} else {

			for(let index = 0; index < heights.length; index++) {

				heights[index] =
					(pixels[index * 4] * 256 + pixels[index * 4 + 1]) / 65535;
			}
		}

		return { heights, width: bitmap.width, height: bitmap.height };
	};

	/*

		The same heights, without a canvas. Drawing an image to a canvas and
		reading it back hands the bytes to the browser to treat as a picture:
		it may convert colours for the display, premultiply, or (with its
		fingerprinting protection on) change the low bits of what is read, and
		a height held in two bytes is wrecked by any of them: one step of the
		high byte is metres of ground. A PNG is read here directly: the
		chunks, the inflate, the row filters. Only the plain forms are
		handled (8 bits a channel, not interlaced); anything else returns
		null and the canvas is used.

	*/
	const inflate = async bytes => {

		let stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate"));

		return new Uint8Array(await new Response(stream).arrayBuffer());
	};

	const decodePng = async buffer => {

		if(typeof DecompressionStream === "undefined")
			return null;

		let d = new Uint8Array(buffer);
		let signature = [137, 80, 78, 71, 13, 10, 26, 10];

		if(d.length < 33 || signature.some((value, index) => d[index] !== value))
			return null;

		let view = new DataView(d.buffer, d.byteOffset, d.byteLength);
		let at = 8, width = 0, height = 0, depth = 0, type = 0, interlace = 0, parts = [];

		while(at + 8 <= d.length) {

			let length = view.getUint32(at);
			let name = String.fromCharCode(d[at + 4], d[at + 5], d[at + 6], d[at + 7]);

			if(name === "IHDR") {

				width = view.getUint32(at + 8);
				height = view.getUint32(at + 12);
				depth = d[at + 16];
				type = d[at + 17];
				interlace = d[at + 20];

			} else if(name === "IDAT") {

				parts.push(d.subarray(at + 8, at + 8 + length));

			} else if(name === "IEND") {

				break;
			}

			at += 12 + length;
		}

		let channels = type === 0 ? 1 : type === 2 ? 3 : type === 6 ? 4 : 0;

		if(depth !== 8 || interlace !== 0 || channels === 0 || width === 0 || parts.length === 0)
			return null;

		let joined = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
		let place = 0;

		parts.forEach(part => { joined.set(part, place); place += part.length; });

		let raw = await inflate(joined);
		let stride = width * channels;

		if(raw.length < (stride + 1) * height)
			return null;

		let out = new Uint8Array(stride * height);

		for(let row = 0; row < height; row++) {

			let filter = raw[row * (stride + 1)];
			let from = row * (stride + 1) + 1;
			let into = row * stride;
			let above = into - stride;

			for(let x = 0; x < stride; x++) {

				let value = raw[from + x];
				let left = x >= channels ? out[into + x - channels] : 0;
				let up = row > 0 ? out[above + x] : 0;
				let corner = row > 0 && x >= channels ? out[above + x - channels] : 0;

				if(filter === 1)
					value += left;
				else if(filter === 2)
					value += up;
				else if(filter === 3)
					value += (left + up) >> 1;
				else if(filter === 4) {

					let guess = left + up - corner;
					let a = Math.abs(guess - left), b = Math.abs(guess - up), c = Math.abs(guess - corner);

					value += a <= b && a <= c ? left : b <= c ? up : corner;

				} else if(filter !== 0)
					return null;

				out[into + x] = value & 255;
			}
		}

		return { width, height, channels, data: out };
	};

	/* Heights in [0,1] from the location of an image: exact where the image is a plain PNG, through a canvas where it is not. */
	const loadHeights = async (locations, encoding) => {

		let result = await fetchFirst(locations, "arrayBuffer");
		let png = null;

		try { png = await decodePng(result.data); } catch(error) { png = null; }

		if(png != null) {

			let count = png.width * png.height;
			let heights = new Float32Array(count);

			if(encoding === "r8" || png.channels === 1) {

				for(let index = 0; index < count; index++)
					heights[index] = png.data[index * png.channels] / 255;

			} else {

				for(let index = 0; index < count; index++) {

					heights[index] = (png.data[index * png.channels] * 256 +
						png.data[index * png.channels + 1]) / 65535;
				}
			}

			return { heights, width: png.width, height: png.height, location: result.location, exact: true };
		}

		let bitmap = await root.createImageBitmap(new Blob([result.data]), {
			colorSpaceConversion: "none",
			premultiplyAlpha: "none"
		});

		let decoded = await decodeHeights(bitmap, encoding);

		decoded.location = result.location;
		decoded.exact = false;

		return decoded;
	};

	const TERRAIN_VERTEX = `
		precision highp float;
		attribute vec3 position;
		attribute vec3 normal;
		uniform mat4 world;
		uniform mat4 viewProjection;
		varying vec3 vWorld;
		varying vec3 vNormal;
		void main(void) {
			vec4 w = world * vec4(position, 1.0);
			vWorld = w.xyz;
			vNormal = normalize(mat3(world) * normal);
			gl_Position = viewProjection * w;
		}
	`;

	const TERRAIN_FRAGMENT = `
		precision highp float;
		varying vec3 vWorld;
		varying vec3 vNormal;
		uniform vec3 camPos;
		uniform vec3 sunDir;
		uniform vec3 sunColor;
		uniform vec3 skyColor;
		uniform vec3 groundColor;
		uniform vec3 fogColor;
		uniform float fogDensity;
		uniform float exposure;
		uniform vec3 grassTint;
		uniform vec4 rect;
		uniform vec4 tiles;
		uniform vec2 fade;
		uniform sampler2D splat, forestMap;
		uniform sampler2D grassD, grassN, dirtD, dirtN, rockD, rockN, sandD, sandN, snowD, snowN;

		vec3 lin(vec3 c) { return pow(c, vec3(2.2)); }

		// Near the viewer the layer tiles finely. Further away it fades to its own average colour, modulated by a
		// very large tile so the landscape keeps a believable variation instead of a visible repeat.
		vec3 sampleLayer(sampler2D t, vec2 p, float tile, float far, float f) {
			vec3 near = lin(texture2D(t, p / tile).rgb);
			vec3 mean = lin(texture2D(t, p / far, 9.0).rgb);
			vec3 macro = lin(texture2D(t, p / far).rgb) / max(mean, vec3(0.02));
			macro = clamp(macro, vec3(0.55), vec3(1.7));
			vec3 mid = clamp(lin(texture2D(t, p / (tile * 4.3)).rgb) / max(mean, vec3(0.02)), vec3(0.6), vec3(1.6));
			return mix(near, mean, f) * mix(vec3(1.0), macro, 0.4) * mix(vec3(1.0), sqrt(mid), 0.55 * (1.0 - f));
		}

		void main(void) {
			vec3 N = normalize(vNormal);
			vec3 toCam = camPos - vWorld;
			float dist = length(toCam);
			vec2 p = vWorld.xz;

			vec2 suv = vec2(0.5 + (vWorld.x - rect.x) / rect.z, 0.5 + (vWorld.z - rect.y) / rect.w);
			vec4 sp = texture2D(splat, suv);

			// steep ground is rock whatever the splat map says
			float steep = smoothstep(0.24, 0.46, 1.0 - N.y);
			float wRock = clamp(max(sp.r, steep), 0.0, 1.0);
			float wSnow = sp.b;      // (what the splat map says, whatever the slope: steep faces between ledges are not bare)
			float wSand = sp.g * (1.0 - steep);
			wRock *= 1.0 - wSnow;
			float wDirt = sp.a * (1.0 - steep);
			float wGrass = max(1.0 - wRock - wSnow - wSand - wDirt, 0.0);
			float total = wRock + wSnow + wSand + wDirt + wGrass;
			wRock /= total; wSnow /= total; wSand /= total; wDirt /= total; wGrass /= total;

			float f = smoothstep(tiles.w * 0.25, tiles.w * 1.1, dist);
			float tn = tiles.x, tf = tiles.y;

			vec3 albedo = vec3(0.0);
			vec2 nm = vec2(0.0);
			vec3 nr = vec3(0.0);
			float detail = 1.0 - smoothstep(40.0, 260.0, dist);

			if (wGrass > 0.003) {
				albedo += wGrass * sampleLayer(grassD, p, tn, tf, f) * grassTint;
				if (detail > 0.0) nm += wGrass * (texture2D(grassN, p / tn).xy * 2.0 - 1.0);
			}
			if (wDirt > 0.003) {
				albedo += wDirt * sampleLayer(dirtD, p, tn, tf, f);
				if (detail > 0.0) nm += wDirt * (texture2D(dirtN, p / tn).xy * 2.0 - 1.0);
			}
			if (wSand > 0.003) {
				albedo += wSand * sampleLayer(sandD, p, tn * 1.2, tf, f);
				if (detail > 0.0) nm += wSand * (texture2D(sandN, p / (tn * 1.2)).xy * 2.0 - 1.0);
			}
			if (wSnow > 0.003) {
				albedo += wSnow * sampleLayer(snowD, p, tn * 1.5, tf, f);
				if (detail > 0.0) nm += wSnow * (texture2D(snowN, p / (tn * 1.5)).xy * 2.0 - 1.0);
			}
			if (wRock > 0.003) {
				vec3 bw = pow(abs(N), vec3(4.0));
				bw /= (bw.x + bw.y + bw.z);
				float rt = tiles.z;
				vec3 r = bw.y * sampleLayer(rockD, p, rt, rt * 27.3, f)
					+ bw.x * sampleLayer(rockD, vWorld.zy, rt, rt * 27.3, f)
					+ bw.z * sampleLayer(rockD, vWorld.xy, rt, rt * 27.3, f);
				float rl = dot(r, vec3(0.3, 0.59, 0.11));
				r = mix(r, vec3(rl), 0.4) * vec3(0.88, 0.9, 0.97);
				albedo += wRock * r;
				// the relief of the rock is projected from all three ways, as its colour is, so that a cliff is rough as well as flat ground
				if (detail > 0.0) {
					vec2 ny = texture2D(rockN, p / rt).xy * 2.0 - 1.0;
					vec2 nx = texture2D(rockN, vWorld.zy / rt).xy * 2.0 - 1.0;
					vec2 nz = texture2D(rockN, vWorld.xy / rt).xy * 2.0 - 1.0;
					nr += wRock * (bw.y * vec3(ny.x, 0.0, ny.y) + bw.x * vec3(0.0, nx.y, nx.x) + bw.z * vec3(nz.x, nz.y, 0.0));
				}
				albedo *= mix(1.0, 0.82, wRock * steep);
			}

			// woodland: darker, greener ground under the trees, which is also what shows from far above
			float woods = texture2D(forestMap, suv).r;
			albedo *= mix(vec3(1.0), vec3(0.5, 0.66, 0.42), woods * 0.9);

			vec3 n = normalize(N + vec3(nm.x, 0.0, nm.y) * 0.9 * detail + nr * 1.25 * detail);

			float ndl = max(dot(n, sunDir), 0.0);
			vec3 hemi = mix(groundColor, skyColor, n.y * 0.5 + 0.5);
			vec3 col = albedo * (sunColor * ndl + hemi * 1.45) * exposure;

			// PBR materials apply fog after the gamma curve, so the haze is mixed in display space here as well
			float fog = 1.0 - exp(-pow(dist * fogDensity, 2.0));
			col = pow(col, vec3(1.0 / 2.2));
			col = mix(col, fogColor, clamp(fog, 0.0, 1.0));

			// far enough away the ground is less and less there, and then not there at all
			float seen = fade.y > fade.x ? 1.0 - smoothstep(fade.x, fade.y, dist) : 1.0;

			if (seen <= 0.004) discard;

			gl_FragColor = vec4(col, seen);
		}
	`;

	const DEFAULT_LAYERS = {
		grass: ["assets/content/resources/textures/grass_diff.jpg", "assets/content/resources/textures/grass_nor.jpg"],
		dirt: ["assets/content/resources/textures/dirt_diff.jpg", "assets/content/resources/textures/dirt_nor.jpg"],
		rock: ["assets/content/resources/textures/rock_diff.jpg", "assets/content/resources/textures/rock_nor.jpg"],
		sand: ["assets/content/resources/textures/sand_diff.jpg", "assets/content/resources/textures/sand_nor.jpg"],
		snow: ["assets/content/resources/textures/snow_diff.jpg", "assets/content/resources/textures/snow_nor.jpg"]
	};

	const terrainMaterial = (context, instance, grid) => {

		let scene = context.meta.scene;
		let data = instance.data;
		let layers = isObject(data.layers) ? data.layers : { };

		if(BABYLON.Effect.ShadersStore.aceTerrainVertexShader == null) {

			BABYLON.Effect.ShadersStore.aceTerrainVertexShader = TERRAIN_VERTEX;
			BABYLON.Effect.ShadersStore.aceTerrainFragmentShader = TERRAIN_FRAGMENT;
		}

		let material = new BABYLON.ShaderMaterial(
			instance.path.join(".") + ".material",
			scene,
			ace.shaders.use("ace.terrain", { vertex: "aceTerrain", fragment: "aceTerrain" }),
			{
				attributes: ["position", "normal"],
				uniforms: [
					"world", "viewProjection", "camPos", "sunDir", "sunColor",
					"skyColor", "groundColor", "fogColor", "fogDensity", "exposure", "grassTint",
					"rect", "tiles", "fade"
				],
				samplers: [
					"splat", "forestMap", "grassD", "grassN", "dirtD", "dirtN", "rockD", "rockN",
					"sandD", "sandN", "snowD", "snowN"
				]
			}
		);

		ace.shaders.guard(material, "ace.terrain");
		material.backFaceCulling = false;
		material.needAlphaBlending = () => material.blended === true;
		material.forceDepthWrite = true;      // translucent, it is still a solid surface: the ground behind it does not show through the ground in front

		const texture = (url, repeat) => {

			let result = new BABYLON.Texture(
				url, scene, false, true, BABYLON.Texture.TRILINEAR_SAMPLINGMODE
			);

			result.wrapU = result.wrapV = repeat ?
				BABYLON.Texture.WRAP_ADDRESSMODE : BABYLON.Texture.CLAMP_ADDRESSMODE;

			if(repeat)
				result.anisotropicFilteringLevel = 8;

			return result;
		};

		let owned = [];

		const bind = (sampler, url, repeat) => {

			let result = texture(url, repeat);

			owned.push(result);
			material.setTexture(sampler, result);
		};

		bind("splat", layers.splat != null ? layers.splat : "assets/content/resources/terrain/splat.png", false);
		bind("forestMap", layers.forest != null ? layers.forest : "assets/content/resources/terrain/forest.png", false);

		Object.keys(DEFAULT_LAYERS).forEach(name => {

			let given = isObject(layers[name]) ? layers[name] : { };

			bind(name + "D", given.base != null ? given.base : DEFAULT_LAYERS[name][0], true);
			bind(name + "N", given.normal != null ? given.normal : DEFAULT_LAYERS[name][1], true);
		});

		let tile = data.tile != null ? data.tile : 6;

		material.setColor3("grassTint", H.color3(data.grassTint, [1, 1, 1]));
		material.setVector2("fade", Array.isArray(data.fade) && data.fade.length > 1 ?
			new BABYLON.Vector2(data.fade[0], data.fade[1]) : new BABYLON.Vector2(0, 0));
		material.setVector4("rect", new BABYLON.Vector4(0, 0, grid.size[0], grid.size[1]));
		material.setVector4("tiles", new BABYLON.Vector4(
			tile,
			tile * 23.7,
			data.rockTile != null ? data.rockTile : 9,
			data.blend != null ? data.blend : 320
		));

		return { material, owned };
	};

	/*

		One chunk's vertex data at a given step. Normals come from the full
		resolution grid so that lighting does not shift when a chunk changes
		level, and a skirt hangs below each edge so that neighbours at
		different levels cannot show a crack between them.

	*/
	/*

		The triangles of a chunk depend only on how many vertices it has along a
		side, so they are made once for each size and shared, and the vertices are
		written straight into typed arrays of the size they will be: this runs
		whenever the viewer's movement asks for a piece of ground to be drawn
		finer or coarser, and as lists that grow it made a great deal of
		garbage.

	*/
	const chunkIndexCache = new Map();

	const chunkIndices = per => {

		let cached = chunkIndexCache.get(per);

		if(cached != null)
			return cached;

		let vertices = per * per + 4 * per;
		let list = [];

		for(let j = 0; j < per - 1; j++) {

			for(let i = 0; i < per - 1; i++) {

				let a = j * per + i, b = a + 1, c = a + per, d = c + 1;

				list.push(a, b, c, b, d, c);
			}
		}

		/* the skirts: a strip under each edge, which hides the crack between chunks of different detail */
		const edge = (index, start) => {

			for(let k = 0; k < per - 1; k++) {

				let top = index(k), topNext = index(k + 1);

				list.push(top, topNext, start + k, topNext, start + k + 1, start + k);
			}
		};

		edge(k => k, per * per);                                  // north (row 0)
		edge(k => (per - 1) * per + k, per * per + per);          // south
		edge(k => k * per, per * per + 2 * per);                  // west
		edge(k => k * per + per - 1, per * per + 3 * per);        // east

		cached = vertices < 65536 ? new Uint16Array(list) : new Uint32Array(list);
		chunkIndexCache.set(per, cached);

		return cached;
	};

	const chunkGeometry = (grid, column, row, step, skirt) => {

		let { heights, width, height, size, elevation, cells } = grid;
		let cellX = size[0] / (width - 1);
		let cellZ = size[1] / (height - 1);
		let rise = elevation[1] - elevation[0];
		let per = cells / step + 1;

		let positions = new Float32Array((per * per + 4 * per) * 3);
		let normals = new Float32Array((per * per + 4 * per) * 3);

		const at = (i, j) => heights[
			(j < 0 ? 0 : j > height - 1 ? height - 1 : j) * width +
			(i < 0 ? 0 : i > width - 1 ? width - 1 : i)
		];

		let cursor = 0;

		const vertex = (i, j, drop) => {

			positions[cursor] = (i / (width - 1) - 0.5) * size[0];
			positions[cursor + 1] = elevation[0] + rise * at(i, j) - drop;
			positions[cursor + 2] = (0.5 - j / (height - 1)) * size[1];

			let dx = (at(i + step, j) - at(i - step, j)) * rise / (2 * step * cellX);
			let dz = (at(i, j - step) - at(i, j + step)) * rise / (2 * step * cellZ);
			let length = Math.sqrt(dx * dx + 1 + dz * dz);

			normals[cursor] = -dx / length;
			normals[cursor + 1] = 1 / length;
			normals[cursor + 2] = -dz / length;

			cursor += 3;
		};

		for(let j = 0; j < per; j++) {

			for(let i = 0; i < per; i++)
				vertex(column * cells + i * step, row * cells + j * step, 0);
		}

		const edge = index => {

			for(let k = 0; k < per; k++) {

				let at = index(k);

				vertex(column * cells + (at % per) * step, row * cells + Math.floor(at / per) * step, skirt);
			}
		};

		edge(k => k);                       // north (row 0)
		edge(k => (per - 1) * per + k);     // south
		edge(k => k * per);                 // west
		edge(k => k * per + per - 1);       // east

		return { positions, normals, indices: chunkIndices(per) };
	};

	const terrain = {

		type: "terrain",
		order: 5,

		onCreate: (context, instance) => {

			let object = {
				disposed: false,
				ready: false,
				grid: null,
				key: instance.entityKey,
				chunks: [],
				material: null,
				owned: [],
				node: H.nodeFor(context, instance.entity),
				frame: 0,
				last: null,
				fixed: null
			};

			let data = instance.data;
			let locations = sourcesOf(instance.source);

			if(locations.length === 0) {

				ace.setState(context, instance.record, {
					loaded: false, error: "terrain has no source"
				});

				return object;
			}

			ace.setState(context, instance.record, { loaded: false });

			loadHeights(locations, data.encoding != null ? data.encoding : "rg16").then(async decoded => {

				let result = { location: decoded.location };

				if(object.disposed)
					return;

				let size = Array.isArray(data.size) ? data.size : [1000, 1000];

				let grid = Object.assign(decoded, {
					size,
					elevation: Array.isArray(data.elevation) ? data.elevation : [0, 100],
					cells: data.chunk != null ? data.chunk : 128
				});

				let across = (grid.width - 1) / grid.cells;
				let down = (grid.height - 1) / grid.cells;

				if(across !== Math.floor(across) || down !== Math.floor(down)) {

					ace.setState(context, instance.record, {
						loaded: false,
						error: "heightmap size minus one must be a multiple of the chunk size"
					});

					return;
				}

				object.grid = grid;

				/* the ground can be asked how high it is anywhere, without a ray: see ace.adapter.groundAt */
				context.meta.terrains = (context.meta.terrains || []).filter(
					entry => entry.object !== object
				).concat([{ key: object.key, object }]);

				let built = terrainMaterial(context, instance, grid);

				object.material = built.material;
				object.owned = built.owned;
				object.material.blended = false;

				for(let row = 0; row < down; row++) {

					for(let column = 0; column < across; column++) {

						let x0 = (column * grid.cells / (grid.width - 1) - 0.5) * size[0];
						let x1 = ((column + 1) * grid.cells / (grid.width - 1) - 0.5) * size[0];
						let z0 = (0.5 - row * grid.cells / (grid.height - 1)) * size[1];
						let z1 = (0.5 - (row + 1) * grid.cells / (grid.height - 1)) * size[1];

						object.chunks.push({
							column, row, lod: -1, mesh: null,
							cx: (x0 + x1) / 2, cz: (z0 + z1) / 2,
							half: Math.abs(x1 - x0) / 2
						});
					}
				}

				object.ready = true;

				ace.setState(context, instance.record, {
					loaded: true,
					exact: decoded.exact,
					source: result.location,
					chunks: object.chunks.length,
					size,
					resolution: [grid.width, grid.height]
				});

			}).catch(error => {

				ace.setState(context, instance.record, {
					loaded: false, error: error.message
				});
			});

			return object;
		},

		/* Streaming is re-evaluated whenever the viewer has moved, and at worst every few frames. */
		onUpdate: (context, instance) => {

			let object = instance.object;

			if(!object.ready)
				return;


			reportShader(context, instance, object, "ace.terrain");
			let scene = context.meta.scene;
			let camera = scene.activeCamera;

			if(camera == null)
				return;

			let data = instance.data;
			let lods = Array.isArray(data.lods) ? data.lods : [
				{ range: 700, step: 1 }, { range: 1600, step: 2 },
				{ range: 3400, step: 4 }, { range: 1e9, step: 8 }
			];

			/* The sun, the sky, and the haze come from whatever the document set on the scene. */
			let material = object.material;
			let eye = camera.globalPosition;

			material.setVector3("camPos", eye);
			material.setColor3("fogColor", scene.fogColor);
			material.setFloat("fogDensity",
				scene.fogMode === BABYLON.Scene.FOGMODE_EXP2 ? scene.fogDensity : 0);
			material.setFloat("exposure", scene.imageProcessingConfiguration.exposure);

			/* Some of it is further than the fade begins: from here on it is drawn translucent, nearer it is not. */
			if(Array.isArray(data.fade) && data.fade.length > 1 && object.grid != null) {

				let centre = object.node.absolutePosition;
				let reach = Math.hypot(
					Math.abs(eye.x - centre.x) + object.grid.size[0] / 2,
					Math.abs(eye.z - centre.z) + object.grid.size[1] / 2
				);

				object.blended = reach > data.fade[0];

			} else {

				object.blended = false;
			}

			material.blended = object.blended;

			let sun = null;
			let sky = null;

			scene.lights.forEach(light => {

				if(light instanceof BABYLON.DirectionalLight && sun == null)
					sun = light;

				if(light instanceof BABYLON.HemisphericLight && sky == null)
					sky = light;
			});

			if(sun != null) {

				let direction = sun.getAbsoluteDirection != null ?
					sun.getAbsoluteDirection() : sun.direction;

				material.setVector3("sunDir", direction.scale(-1).normalize());
				material.setColor3("sunColor", sun.diffuse.scale(sun.intensity));

			} else {

				material.setVector3("sunDir", new BABYLON.Vector3(0.3, 0.8, 0.4).normalize());
				material.setColor3("sunColor", new BABYLON.Color3(0, 0, 0));
			}

			material.setColor3("skyColor", sky != null ?
				sky.diffuse.scale(sky.intensity) : new BABYLON.Color3(0.3, 0.3, 0.3));

			material.setColor3("groundColor", sky != null ?
				sky.groundColor.scale(sky.intensity) : new BABYLON.Color3(0.1, 0.1, 0.1));

			if(!object.node.isEnabled(true)) {

				object.last = null;
				object.pending = null;

				ace.setState(context, instance.record, {
					live: object.chunks.filter(chunk => chunk.mesh != null).length, queued: 0
				});

				return;
			}

			object.node.computeWorldMatrix(true);

			let origin = object.node.absolutePosition;

			material.setVector4("rect", new BABYLON.Vector4(
				origin.x, origin.z, object.grid.size[0], object.grid.size[1]
			));

			object.frame++;

			let moved = object.last == null ||
				Math.abs(eye.x - object.last.x) > 6 ||
				Math.abs(eye.z - object.last.z) > 6 ||
				Math.abs(eye.y - object.last.y) > 25;

			if(!moved && object.frame % 20 !== 0 && object.pending == null)
				return;

			object.last = { x: eye.x, y: eye.y, z: eye.z };

			let grid = object.grid;
			let cell = grid.size[0] / (grid.width - 1);
			let pending = [];

			object.chunks.forEach(chunk => {

				let dx = Math.max(0, Math.abs(eye.x - origin.x - chunk.cx) - chunk.half);
				let dz = Math.max(0, Math.abs(eye.z - origin.z - chunk.cz) - chunk.half);
				let dy = eye.y - origin.y;
				let distance = Math.sqrt(dx * dx + dz * dz + dy * dy * 0.25);

				let wanted = lods.length - 1;

				for(let index = 0; index < lods.length; index++) {

					if(distance < lods[index].range) {

						wanted = index;
						break;
					}
				}

				if(wanted !== chunk.lod)
					pending.push({ chunk, wanted, distance });
			});

			pending.sort((a, b) => a.distance - b.distance);

			/* The first frames stream in the whole world; after that, a small slice each frame. */
			let budget = object.frame < 40 ? 28 : 4;
			let started = now();

			let built = 0;

			for(const entry of pending) {

				if(built > 0 && now() - started > budget)
					break;

				let { chunk, wanted } = entry;
				let step = lods[wanted].step;

				let geometry = chunkGeometry(
					grid, chunk.column, chunk.row, step,
					4 + step * cell * 0.4
				);

				let vertexData = new BABYLON.VertexData();

				vertexData.positions = geometry.positions;
				vertexData.normals = geometry.normals;
				vertexData.indices = geometry.indices;

				if(chunk.mesh == null) {

					chunk.mesh = new BABYLON.Mesh(
						instance.path.join(".") + ".chunk." + chunk.column + "." + chunk.row,
						scene
					);

					chunk.mesh.parent = object.node;
					chunk.mesh.material = material;
					chunk.mesh.receiveShadows = false;
					chunk.mesh.alphaIndex = 1;      // translucent, it is drawn before the sea (which is 5) and after what is behind it

					/* Ground does not move: its place is worked out once, and not again every frame for every piece of it. */
					object.node.computeWorldMatrix(true);
					chunk.mesh.freezeWorldMatrix();

					H.own(chunk.mesh, instance.entityKey);
				}

				vertexData.applyToMesh(chunk.mesh, false);
				chunk.mesh.refreshBoundingInfo();

				chunk.lod = wanted;
				built++;
			}

			object.pending = pending.length > built ? true : null;

			ace.setState(context, instance.record, {
				live: object.chunks.filter(chunk => chunk.mesh != null).length,
				queued: Math.max(0, pending.length - built)
			});
		},

		onDestroy: (context, instance) => {

			let object = instance.object;

			object.disposed = true;

			object.chunks.forEach(chunk => {

				if(chunk.mesh != null)
					chunk.mesh.dispose();
			});

			object.owned.forEach(texture => texture.dispose());

			if(object.material != null)
				object.material.dispose();
		}
	};

	// ================================================================ scatter

	const loadModel = async (context, locations) => {

		let scene = context.meta.scene;
		let failure = null;

		for(const location of locations) {

			try {

				let split = location.lastIndexOf("/") + 1;

				let content = await BABYLON.SceneLoader.ImportMeshAsync(
					"", location.substring(0, split), location.substring(split), scene
				);

				let parts = [];

				content.meshes.forEach(mesh => {

					if(mesh.getTotalVertices == null || mesh.getTotalVertices() === 0)
						return;

					mesh.computeWorldMatrix(true);

					parts.push({
						mesh,
						relative: mesh.getWorldMatrix().clone()
					});
				});

				content.meshes.forEach(mesh => mesh.setEnabled(false));

				return { content, parts, location };

			} catch(error) {

				failure = error;
			}
		}

		throw failure != null ? failure : new Error("no source");
	};

	const RECORD = 5; // x, y, z, yaw, scale

	/* worked in, never kept: what a chunk is made with */
	const { Matrix, Quaternion, Vector3, Axis } = BABYLON;

	const scratch = {
		scale: new Vector3(), position: new Vector3(), axis: new Vector3(),
		rotation: new Quaternion(), lean: new Quaternion(),
		placed: new Matrix(), out: new Matrix()
	};

	/*

		Wind. A scatter whose data has `sway` ({ amount, speed, scale }, in metres,
		radians per second and radians per metre) has the tops of its instances
		blown about: each vertex is moved sideways in the world by a swell of sines
		of the time and of where it is, more the higher it is above its own root
		(over the first half metre of the model, and by the square of that, so a
		root stays put). It is done in the vertex shader, as a plugin of the
		material, so a field of ten thousand tufts costs nothing more to move than
		to draw.

	*/
	const swayed = (material, sway) => {

		if(material == null || material.aceSway === true || BABYLON.MaterialPluginBase == null)
			return;

		material.aceSway = true;

		class Sway extends BABYLON.MaterialPluginBase {

			constructor(owner) {

				super(owner, "AceSway", 300, { ACE_SWAY: false });
				this._enable(true);
			}

			getClassName() { return "AceSway"; }

			prepareDefines(defines) { defines.ACE_SWAY = true; }

			getUniforms() {

				return {
					ubo: [{ name: "aceSway", size: 4, type: "vec4" }],
					vertex: "uniform vec4 aceSway;"
				};
			}

			bindForSubMesh(uniformBuffer) {

				uniformBuffer.updateFloat4(
					"aceSway",
					sway.amount != null ? sway.amount : 0.1,
					sway.speed != null ? sway.speed : 1.6,
					sway.scale != null ? sway.scale : 0.3,
					performance.now() / 1000
				);
			}

			getCustomCode(shaderType) {

				if(shaderType !== "vertex")
					return null;

				return {
					CUSTOM_VERTEX_UPDATE_WORLDPOS: `
						float aceH = clamp(positionUpdated.y * 2.0, 0.0, 1.0); aceH *= aceH;
						float aceT = aceSway.w * aceSway.y;
						vec2 aceP = worldPos.xz * aceSway.z;
						worldPos.x += (sin(aceT + aceP.x + aceP.y * 0.7) + 0.45 * sin(aceT * 2.3 + aceP.y * 1.9 + 1.7)) * aceSway.x * aceH;
						worldPos.z += (sin(aceT * 0.8 + aceP.y - aceP.x * 0.6 + 0.9) + 0.35 * sin(aceT * 1.9 - aceP.x * 1.3)) * aceSway.x * 0.6 * aceH;
					`
				};
			}
		}

		new Sway(material);
	};

	/*

		A scatter whose data has `skin` ({ base, tile, desaturate, shade }) is
		painted, whatever its models carry, as the ground's rock is: the picture
		`base`, laid on in the world from three directions (so that it runs on
		from one instance into the next, and into the ground), `tile` metres to
		the repeat, drained of `desaturate` of its colour and darkened by `shade`,
		as the terrain does its own rock. Rocks laid over a mountain are then of
		the mountain, and not objects on it.

	*/
	const skinned = (material, skin, scene) => {

		if(material == null || material.aceSkin === true || BABYLON.MaterialPluginBase == null || skin.base == null)
			return;

		material.aceSkin = true;

		/* its own relief and shine belong to the model, not to the ground: the shading is of its shape alone, and dull */
		if("metallic" in material) {

			material.metallic = 0;
			material.roughness = 1;
			material.metallicTexture = null;
			material.bumpTexture = null;
		}

		let picture = new BABYLON.Texture(skin.base, scene, false, true, BABYLON.Texture.TRILINEAR_SAMPLINGMODE);

		picture.wrapU = picture.wrapV = BABYLON.Texture.WRAP_ADDRESSMODE;
		picture.anisotropicFilteringLevel = 8;

		class Skin extends BABYLON.MaterialPluginBase {

			constructor(owner) {

				super(owner, "AceSkin", 310, { ACE_SKIN: false });
				this._enable(true);
			}

			getClassName() { return "AceSkin"; }

			prepareDefines(defines) { defines.ACE_SKIN = true; }

			getSamplers(samplers) { samplers.push("aceSkin"); }

			getUniforms() {

				return {
					ubo: [{ name: "aceSkinInfo", size: 4, type: "vec4" }, { name: "aceSkinTint", size: 4, type: "vec4" }],
					fragment: "uniform vec4 aceSkinInfo; uniform vec4 aceSkinTint;"
				};
			}

			bindForSubMesh(uniformBuffer) {

				uniformBuffer.updateFloat4(
					"aceSkinInfo",
					skin.tile != null ? skin.tile : 8,
					skin.desaturate != null ? skin.desaturate : 0.4,
					skin.shade != null ? skin.shade : 1,
					skin.blend != null ? skin.blend : 340
				);

				let tint = Array.isArray(skin.tint) ? skin.tint : [1, 1, 1];

				uniformBuffer.updateFloat4("aceSkinTint", tint[0], tint[1], tint[2], skin.soften != null ? skin.soften : 0.35);
				uniformBuffer.setTexture("aceSkin", picture);
			}

			getCustomCode(shaderType) {

				if(shaderType !== "fragment")
					return null;

				return {
					CUSTOM_FRAGMENT_DEFINITIONS: "uniform sampler2D aceSkin;",
					CUSTOM_FRAGMENT_BEFORE_LIGHTS: `
						normalW = normalize(mix(normalW, vec3(0.0, 1.0, 0.0), aceSkinTint.w));
						vec3 aceW = pow(abs(normalW), vec3(4.0)); aceW /= (aceW.x + aceW.y + aceW.z);
						vec3 aceC = texture2D(aceSkin, vPositionW.zy / aceSkinInfo.x).rgb * aceW.x
							+ texture2D(aceSkin, vPositionW.xz / aceSkinInfo.x).rgb * aceW.y
							+ texture2D(aceSkin, vPositionW.xy / aceSkinInfo.x).rgb * aceW.z;
						aceC = pow(aceC, vec3(2.2));
						vec3 aceM = pow(texture2D(aceSkin, vPositionW.xz / (aceSkinInfo.x * 27.0), 9.0).rgb, vec3(2.2));
						aceC = mix(aceC, aceM, smoothstep(aceSkinInfo.w * 0.25, aceSkinInfo.w * 1.1, length(vEyePosition.xyz - vPositionW)));
						aceC = mix(aceC, vec3(dot(aceC, vec3(0.3, 0.59, 0.11))), aceSkinInfo.y) * vec3(0.88, 0.9, 0.97) * aceSkinInfo.z * aceSkinTint.rgb;
						surfaceAlbedo = aceC;
					`
				};
			}
		}

		new Skin(material);
	};

	const scatter = {

		type: "scatter",
		order: 6,

		onCreate: (context, instance) => {

			let object = {
				disposed: false,
				ready: false,
				models: [],
				buckets: new Map(),
				count: 0,
				frame: 0,
				last: null,
				node: H.nodeFor(context, instance.entity)
			};

			let data = instance.data;
			let locations = sourcesOf(data.table);

			/*

				A table that is a rule and not a file (`sample`): a disc of ground,
				`radius` across from `origin`, laid out on a grid of `spacing` with each
				place moved a random share of it, none within `inset` of the edge, each
				turned at random and made `scale[0]` plus up to `scale[1]` bigger. It is the
				same every time, from `seed`: grass on a floating island is a few
				numbers, not a hundred kilobytes.

			*/
			const sampled = () => {

				let sample = data.sample;
				let spacing = sample.spacing > 0 ? sample.spacing : 3;
				let origin = Array.isArray(sample.origin) ? sample.origin : [0, 0, 0];
				let size = Array.isArray(sample.scale) ? sample.scale : [0.85, 0.5];
				let reach = sample.radius - (sample.inset != null ? sample.inset : 0);
				let hole = sample.clear > 0 ? sample.clear : 0;
				let seed = (sample.seed != null ? Math.floor(sample.seed) : 0) + 1;
				let list = [];

				const random = () => {

					seed = (seed + 0x6D2B79F5) >>> 0;

					let t = seed;

					t = Math.imul(t ^ (t >>> 15), t | 1);
					t ^= t + Math.imul(t ^ (t >>> 7), t | 61);

					return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
				};

				for(let gz = -sample.radius; gz < sample.radius; gz += spacing) {

					for(let gx = -sample.radius; gx < sample.radius; gx += spacing) {

						let x = gx + random() * spacing;
						let z = gz + random() * spacing;

						if(Math.hypot(x, z) >= reach || (hole > 0 && Math.abs(x) < hole && Math.abs(z) < hole))
							continue;

						list.push(origin[0] + x, origin[1], origin[2] + z, random() * Math.PI * 2, size[0] + random() * size[1]);
					}
				}

				return { data: new Float32Array(list).buffer, location: "sample" };
			};

			if((locations.length === 0 && !isObject(data.sample)) || !Array.isArray(data.lods)) {

				ace.setState(context, instance.record, {
					loaded: false, error: "scatter needs data.table (or data.sample) and data.lods"
				});

				return object;
			}

			ace.setState(context, instance.record, { loaded: false });

			Promise.all([
				isObject(data.sample) && locations.length === 0 ? Promise.resolve(sampled()) : fetchFirst(locations, "arrayBuffer"),
				Promise.all(data.lods.map(lod => loadModel(context, sourcesOf(lod.source))))
			]).then(([table, models]) => {

				if(object.disposed) {

					models.forEach(model =>
						model.content.meshes.forEach(mesh => mesh.dispose()));

					return;
				}

				object.models = models;

				let records = new Float32Array(table.data);
				let chunk = data.chunk != null ? data.chunk : 256;

				object.count = Math.floor(records.length / RECORD);

				let groups = new Map();

				for(let index = 0; index < object.count; index++) {

					let x = records[index * RECORD];
					let z = records[index * RECORD + 2];
					let key = Math.floor(x / chunk) + "," + Math.floor(z / chunk);

					if(!groups.has(key))
						groups.set(key, []);

					groups.get(key).push(index);
				}

				groups.forEach((list, key) => {

					let [i, j] = key.split(",").map(Number);
					let sum = 0;

					let array = new Float32Array(list.length * RECORD);

					list.forEach((source, slot) => {

						for(let k = 0; k < RECORD; k++)
							array[slot * RECORD + k] = records[source * RECORD + k];

						sum += records[source * RECORD + 1];
					});

					object.buckets.set(key, {
						i,
						j,
						super: null,
						array,
						count: list.length,
						cx: (i + 0.5) * chunk,
						cz: (j + 0.5) * chunk,
						cy: sum / list.length,
						half: chunk / 2,
						lod: -1,
						meshes: []
					});
				});

				object.ready = true;

				ace.setState(context, instance.record, {
					loaded: true,
					source: table.location,
					instances: object.count,
					chunks: object.buckets.size
				});

			}).catch(error => {

				ace.setState(context, instance.record, {
					loaded: false, error: error.message
				});
			});

			return object;
		},

		onUpdate: (context, instance) => {

			let object = instance.object;

			if(!object.ready)
				return;

			/*

				A scatter whose entity is switched off (an island the viewer is far
				from, a world the viewer has left) lets go of everything it had
				built and does no work at all until it is switched on again.

			*/
			if(!object.node.isEnabled(true)) {

				if(!object.asleep) {

					object.buckets.forEach(bucket => {

						bucket.meshes.forEach(mesh => mesh.dispose());
						bucket.meshes = [];
						bucket.lod = -1;
						bucket.super = null;
					});

					if(object.supers != null) {

						object.supers.forEach(block => block.meshes.forEach(mesh => mesh.dispose()));
						object.supers.clear();
						object.dirty.clear();
					}

					object.asleep = true;
				}

				/* Nothing is waiting on a scatter that is asleep. */
				ace.setState(context, instance.record, { live: 0, queued: 0 });

				return;
			}

			if(object.asleep) {

				object.asleep = false;
				object.last = null;
			}

			let scene = context.meta.scene;
			let camera = scene.activeCamera;

			if(camera == null)
				return;

			object.frame++;

			let eye = camera.globalPosition;

			let moved = object.last == null ||
				Math.abs(eye.x - object.last.x) > 8 ||
				Math.abs(eye.z - object.last.z) > 8 ||
				Math.abs(eye.y - object.last.y) > 30;

			if(!moved && object.frame % 30 !== 0 && object.pending == null)
				return;

			object.last = { x: eye.x, y: eye.y, z: eye.z };

			object.node.computeWorldMatrix(true);

			let origin = object.node.absolutePosition;
			let lods = instance.data.lods;
			let pending = [];
			let live = 0;

			object.buckets.forEach(bucket => {

				let dx = Math.max(0, Math.abs(eye.x - origin.x - bucket.cx) - bucket.half);
				let dz = Math.max(0, Math.abs(eye.z - origin.z - bucket.cz) - bucket.half);
				let dy = Math.max(0, Math.abs(eye.y - origin.y - bucket.cy) - 20);
				let distance = Math.sqrt(dx * dx + dz * dz + dy * dy);

				let wanted = -1;

				for(let index = 0; index < lods.length; index++) {

					/* A little hysteresis, so a chunk on a boundary does not flicker between levels. */
					let range = lods[index].range * (bucket.lod === index ? 1.08 : 1);

					if(distance < range) {

						wanted = index;
						break;
					}
				}

				if(wanted !== bucket.lod)
					pending.push({ bucket, wanted, distance });

				if(bucket.lod >= 0)
					live += bucket.count;
			});

			pending.sort((a, b) => a.distance - b.distance);

			let started = now();
			let built = 0;
			let budget = object.frame < 60 ? 24 : 4;

			/*

				Merged levels. A level with `merge: N` (a number above 1) is not drawn
				a chunk at a time: the chunks that want it are drawn together, as one
				mesh for each block of N x N chunks, for what is far away and drawn
				coarsely, where a mesh to each chunk is more meshes (each a call to the
				graphics card) than the view needs. A block is made again when a chunk
				joins or leaves it, the old one being let go only when the new one is
				made, so that nothing blinks.

			*/
			if(object.dirty == null)
				object.dirty = new Set();

			if(object.supers == null)
				object.supers = new Map();

			const mergeOf = index => index >= 0 && lods[index].merge > 1 ? Math.floor(lods[index].merge) : 0;

			const leave = bucket => {

				if(bucket.super != null) {

					bucket.super.members.delete(bucket);
					object.dirty.add(bucket.super);
					bucket.super = null;
				}
			};

			const join = (bucket, index) => {

				let n = mergeOf(index);
				let key = index + "|" + Math.floor(bucket.i / n) + "," + Math.floor(bucket.j / n);
				let block = object.supers.get(key);

				if(block == null) {

					block = { key, lod: index, members: new Set(), meshes: [] };
					object.supers.set(key, block);
				}

				block.members.add(bucket);
				bucket.super = block;
				object.dirty.add(block);
			};

			let shadow = instance.data.shadow?.cast === true;

			/*

				Where each instance of a chunk stands, as a matrix. With `align` (0 to 1)
				an instance is also leaned to the ground it is on, that far from upright,
				so that something wide and flat at its foot (grass) lies on a slope and
				does not pass through it. Nothing here allocates: it runs for every
				instance of every chunk that is made.

			*/
			const placedFor = bucket => {

				let placedAll = new Float32Array(bucket.count * 16);
				let align = instance.data.align > 0 ? Math.min(1, instance.data.align) : 0;

				for(let index = 0; index < bucket.count; index++) {

					let record = index * RECORD;
					let size = bucket.array[record + 4];
					let x = bucket.array[record] + origin.x;
					let y = bucket.array[record + 1] + origin.y;
					let z = bucket.array[record + 2] + origin.z;

					scratch.scale.set(size, size, size);
					scratch.position.set(x, y, z);
					Quaternion.RotationAxisToRef(Axis.Y, bucket.array[record + 3], scratch.rotation);

					if(align > 0) {

						let ground = ace.adapter.groundAt(context, x, z, null, true);

						if(ground != null) {

							/* the normal, only part of the way from upright: align of the way */
							let nx = ground.normal[0] * align, nz = ground.normal[2] * align;
							let ny = ground.normal[1] * align + (1 - align);
							let length = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1;

							nx /= length; ny /= length; nz /= length;

							if(ny < 0.9999) {

								/* the turn that takes up to the normal: about the axis up x normal, by the angle between them */
								scratch.axis.set(nz, 0, -nx);
								let axis = Math.sqrt(nz * nz + nx * nx) || 1;

								scratch.axis.scaleInPlace(1 / axis);
								Quaternion.RotationAxisToRef(scratch.axis, Math.acos(Math.min(1, ny)), scratch.lean);

								/* the instance is turned about its own up first, and then leaned */
								scratch.lean.multiplyToRef(scratch.rotation, scratch.rotation);
							}
						}
					}

					Matrix.ComposeToRef(scratch.scale, scratch.rotation, scratch.position, scratch.placed);
					scratch.placed.copyToArray(placedAll, index * 16);
				}

				return placedAll;
			};

			/* the matrices of one part of a model for the places of a chunk, written into `into` from instance `offset` */
			const partMatrices = (part, placed, count, into, offset) => {

				for(let index = 0; index < count; index++) {

					Matrix.FromArrayToRef(placed, index * 16, scratch.placed);
					part.relative.multiplyToRef(scratch.placed, scratch.out);
					scratch.out.copyToArray(into, (offset + index) * 16);
				}
			};

			/* a mesh for one part of a model, drawn at the places in `matrices` */
			const partMesh = (part, name, matrices) => {

				let mesh = part.mesh.clone(name, null);

				/*

					A clone keeps its source's parent, and the model's root is
					disabled. The instance matrices already carry the whole path
					from the model's root to this mesh, so the clone itself sits at
					the origin.

				*/
				mesh.parent = null;

				if(isObject(instance.data.sway))
					swayed(mesh.material, instance.data.sway);

				if(isObject(instance.data.skin))
					skinned(mesh.material, instance.data.skin, scene);

				/*

					`lit: "up"`: the back of a surface is not lit as a back, but as the
					front is (a blade of grass faces the sky whichever side one sees).

				*/
				if(instance.data.lit === "up" && mesh.material != null && "twoSidedLighting" in mesh.material)
					mesh.material.twoSidedLighting = false;

				/*

					Clones of one model share its vertex data, and chunks of trees
					that share it with a sibling stop drawing: whole groves vanish
					the moment a neighbouring chunk is rebuilt, which, flying toward
					a forest, looks like flickering. Each chunk's meshes therefore
					own a copy of the geometry.

				*/
				if(typeof mesh.makeGeometryUnique === "function")
					mesh.makeGeometryUnique();

				mesh.position.set(0, 0, 0);
				mesh.rotationQuaternion = BABYLON.Quaternion.Identity();
				mesh.scaling.set(1, 1, 1);
				mesh.setEnabled(true);
				mesh.isPickable = false;
				mesh.alwaysSelectAsActiveMesh = false;

				/* (set first: with it set, giving the matrices does not have Babylon read every vertex and matrix to work the bounds out, as it otherwise does at once) */
				mesh.doNotSyncBoundingInfo = true;
				mesh.thinInstanceSetBuffer("matrix", matrices, 16, true);

				/*

					What the instances take up, for the view's culling: the sphere round the
					model's own vertices put at each place (its radius grown by the
					largest scale of the matrix), and the box round all of them. Babylon's
					own way (thinInstanceRefreshBoundingInfo) reads every vertex of the mesh
					and every matrix into new arrays, for every mesh made, which for
					thousands of chunks is gigabytes of garbage, and the pauses of the
					collector that goes with it.

				*/
				let local = mesh.getBoundingInfo().boundingSphere;
				let cx = local.center.x, cy = local.center.y, cz = local.center.z, radius = local.radius;
				let lowX = Infinity, lowY = Infinity, lowZ = Infinity, highX = -Infinity, highY = -Infinity, highZ = -Infinity;

				for(let at = 0; at < matrices.length; at += 16) {

					let s0 = matrices[at] * matrices[at] + matrices[at + 1] * matrices[at + 1] + matrices[at + 2] * matrices[at + 2];
					let s1 = matrices[at + 4] * matrices[at + 4] + matrices[at + 5] * matrices[at + 5] + matrices[at + 6] * matrices[at + 6];
					let s2 = matrices[at + 8] * matrices[at + 8] + matrices[at + 9] * matrices[at + 9] + matrices[at + 10] * matrices[at + 10];
					let reach = radius * Math.sqrt(Math.max(s0, s1, s2));

					/* the sphere's middle, carried by the matrix (row vectors: the translation is the fourth row) */
					let x = cx * matrices[at] + cy * matrices[at + 4] + cz * matrices[at + 8] + matrices[at + 12];
					let y = cx * matrices[at + 1] + cy * matrices[at + 5] + cz * matrices[at + 9] + matrices[at + 13];
					let z = cx * matrices[at + 2] + cy * matrices[at + 6] + cz * matrices[at + 10] + matrices[at + 14];

					if(x - reach < lowX) lowX = x - reach;
					if(y - reach < lowY) lowY = y - reach;
					if(z - reach < lowZ) lowZ = z - reach;
					if(x + reach > highX) highX = x + reach;
					if(y + reach > highY) highY = y + reach;
					if(z + reach > highZ) highZ = z + reach;
				}

				if(lowX <= highX)
					mesh.setBoundingInfo(new BABYLON.BoundingInfo(
						new BABYLON.Vector3(lowX, lowY, lowZ), new BABYLON.Vector3(highX, highY, highZ)));

				/* a chunk of plants is still: no world matrix to work out, and no bounds to follow, each frame */
				mesh.freezeWorldMatrix();
				mesh.doNotSyncBoundingInfo = true;

				if(shadow)
					H.shadowCaster?.(context, mesh);

				return mesh;
			};

			for(const entry of pending) {

				let { bucket, wanted } = entry;

				if(wanted >= 0 && mergeOf(wanted) === 0 && built > 0 && now() - started > budget)
					break;

				bucket.meshes.forEach(mesh => mesh.dispose());
				bucket.meshes = [];
				leave(bucket);
				bucket.lod = wanted;

				if(wanted < 0)
					continue;

				/* a merged level takes its chunk into a block, which is made below */
				if(mergeOf(wanted) > 0) {

					join(bucket, wanted);
					continue;
				}

				let model = object.models[wanted];
				let placed = placedFor(bucket);

				model.parts.forEach(part => {

					let matrices = new Float32Array(bucket.count * 16);

					partMatrices(part, placed, bucket.count, matrices, 0);
					bucket.meshes.push(partMesh(part, instance.path.join(".") + "." + bucket.cx + "." + bucket.cz, matrices));
				});

				built++;
			}

			/* the blocks that changed, made again (the nearest first would be best, but a block is a handful of triangles to a tree: any order) */
			for(const block of object.dirty) {

				if(built > 0 && now() - started > budget)
					break;

				object.dirty.delete(block);

				let members = [...block.members];
				let model = object.models[block.lod];
				let fresh = [];

				if(members.length > 0) {

					let total = members.reduce((sum, bucket) => sum + bucket.count, 0);
					let placedList = members.map(placedFor);

					model.parts.forEach(part => {

						let matrices = new Float32Array(total * 16);
						let offset = 0;

						members.forEach((bucket, index) => {

							partMatrices(part, placedList[index], bucket.count, matrices, offset);
							offset += bucket.count;
						});

						fresh.push(partMesh(part, instance.path.join(".") + ".block." + block.key, matrices));
					});
				}

				block.meshes.forEach(mesh => mesh.dispose());
				block.meshes = fresh;

				if(members.length === 0)
					object.supers.delete(block.key);

				built++;
			}

			object.pending = pending.length > built || object.dirty.size > 0 ? true : null;

			ace.setState(context, instance.record, {
				live,
				queued: Math.max(0, pending.length - built)
			});
		},

		onDestroy: (context, instance) => {

			let object = instance.object;

			object.disposed = true;

			object.buckets.forEach(bucket =>
				bucket.meshes.forEach(mesh => mesh.dispose()));

			if(object.supers != null)
				object.supers.forEach(block => block.meshes.forEach(mesh => mesh.dispose()));

			object.models.forEach(model =>
				model.content.meshes.forEach(mesh => mesh.dispose()));
		}
	};

	/*

		Scatter instances can be solid. `data.collide` gives a trunk as a cylinder
		and, optionally, a crown above it, in metres at unit scale:

			{ radius, height, base, crown: { radius, base, height } }

		Overlap queries ask here after they have asked the meshes. The answer has
		the same shape as any other overlap: the target entity, the nearest point,
		the normal from the thing toward the query centre, and how far the centre
		is from the surface (negative when inside).

	*/
	/*

		A surface is not drawn until the shader it is drawn with has been built,
		and building one stops everything for as long as it takes (a few tenths of a
		second, for the larger of them), at the moment the surface first comes into
		view: a flight over new ground, a monster coming near, a door opened. So
		that nothing waits for that, every material in the scene, with the meshes
		it is on, is built beforehand: here, a few at a time and not for longer
		than `limit` milliseconds, while the cover is still up. What loads later
		(a model, a texture) is loaded as it always was; only the building of its
		shaders is already done, when it is of a kind that has been seen.

	*/
	ace.adapter.warmUp = async (context, limit) => {

		let scene = context.meta.scene;

		if(scene == null)
			return 0;

		/*

			What a scatter's models are drawn with is not the same shader as a
			model drawn once: it is made for many copies placed by a buffer of
			matrices, with the wind or the ground's own paint if the scatter has
			them. So the materials of the scatter's models are given those, and are
			built as they will be used, with a place in the buffer, before the
			first chunk of them is drawn.

		*/
		let thin = new Set();

		scatterIds(context).forEach(id => {

			let instance = context.instances[id];

			if(instance.type !== "scatter" || instance.object == null || !Array.isArray(instance.object.models))
				return;

			instance.object.models.forEach(model => (model.parts || []).forEach(part => {

				let material = part.mesh.material;

				thin.add(part.mesh);

				if(material == null)
					return;

				if(isObject(instance.data.sway))
					swayed(material, instance.data.sway);

				if(isObject(instance.data.skin))
					skinned(material, instance.data.skin, scene);

				if(instance.data.lit === "up" && "twoSidedLighting" in material)
					material.twoSidedLighting = false;
			}));
		});

		let seen = new Map();

		scene.meshes.forEach(mesh => {

			let materials = mesh.material == null ? [] :
				(Array.isArray(mesh.material.subMaterials) ? mesh.material.subMaterials : [mesh.material]);

			materials.forEach(material => {

				if(material != null && !seen.has(material) && typeof material.forceCompilationAsync === "function")
					seen.set(material, mesh);
			});
		});

		let jobs = Array.from(seen.entries());
		let end = (root.performance != null ? root.performance.now() : Date.now()) + limit;
		let done = 0;

		const run = async ([material, mesh]) => {

			let probe = null;

			try {

				/* (a stand-in with a place in the buffer, for the model that is drawn in chunks: the model itself is left as it is, since it is what the chunks are copied from) */
				if(thin.has(mesh) && !mesh.hasThinInstances) {

					probe = mesh.clone(mesh.name + ".warm", null);
					probe.makeGeometryUnique();
					probe.thinInstanceSetBuffer("matrix", new Float32Array(BABYLON.Matrix.Identity().toArray()), 16, true);
				}

				let target = probe != null ? probe : mesh;

				await material.forceCompilationAsync(target, {
					useInstances: target.hasThinInstances === true || (target.instances != null && target.instances.length > 0)
				});

				done++;

			} catch(error) { }

			if(probe != null) {

				try { probe.dispose(); } catch(error) { }
			}
		};

		for(let index = 0; index < jobs.length && (root.performance != null ? root.performance.now() : Date.now()) < end; index += 6)
			await Promise.all(jobs.slice(index, index + 6).map(run));

		return done;
	};

	/*

		The scatters among the instances, kept as a list until an instance is made or
		destroyed (`context.instanceVersion`): the queries of a frame (what is solid
		near a point, what a body strikes) ask for them dozens of times, and a world
		of tens of thousands of instances cannot be walked, or filtered, each time.

	*/
	const scatterIds = context => {

		if(context.scatterList == null || context.scatterAt !== (context.instanceVersion || 0)) {

			context.scatterList = Object.keys(context.instances).filter(id => context.instances[id].type === "scatter");
			context.scatterAt = context.instanceVersion || 0;
		}

		return context.scatterList;
	};

	/*

		How high the terrain is at a point, and which way it faces there, read
		from the height grid itself. A ray that points straight down at the
		ground is answered from this: testing it against the triangles of the
		chunk below costs a great deal more, and a world full of things that keep
		to the ground asks dozens of times a frame.

	*/
	ace.adapter.groundAt = (context, x, z, allowed, light) => {

		let list = context.meta.terrains;

		if(list == null)
			return null;

		for(let index = 0; index < list.length; index++) {

			let entry = list[index], grid = entry.object.grid;

			if(grid == null || !entry.object.node.isEnabled(true) || (allowed != null && !allowed.has(entry.key)))
				continue;

			let origin = entry.object.node.getAbsolutePosition();
			let u = (x - origin.x) / grid.size[0] + 0.5;
			let v = 0.5 - (z - origin.z) / grid.size[1];

			if(u < 0 || v < 0 || u > 1 || v > 1)
				continue;

			let { heights, width, height, elevation } = grid;
			let rise = elevation[1] - elevation[0];

			const sample = (fi, fj) => {

				fi = Math.min(Math.max(fi, 0), width - 1.001);
				fj = Math.min(Math.max(fj, 0), height - 1.001);

				let i = Math.floor(fi), j = Math.floor(fj), tx = fi - i, tz = fj - j;
				let a = heights[j * width + i], b = heights[j * width + i + 1];
				let c = heights[(j + 1) * width + i], d = heights[(j + 1) * width + i + 1];

				return (a * (1 - tx) + b * tx) * (1 - tz) + (c * (1 - tx) + d * tx) * tz;
			};

			let fi = u * (width - 1), fj = v * (height - 1);
			let y = origin.y + elevation[0] + rise * sample(fi, fj);
			let cellX = grid.size[0] / (width - 1), cellZ = grid.size[1] / (height - 1);
			let dx = (sample(fi + 1, fj) - sample(fi - 1, fj)) * rise / (2 * cellX);
			let dz = (sample(fi, fj - 1) - sample(fi, fj + 1)) * rise / (2 * cellZ);
			let length = Math.sqrt(dx * dx + 1 + dz * dz);

			return {
				y,
				normal: [-dx / length, 1 / length, -dz / length],
				target: light === true ? null : JSON.parse(entry.key)
			};
		}

		return null;
	};

	/*

		The solid scatter instances within `reach` of a point, as the pieces a
		physics world would be made of: each is the trunk (and crown) of the
		`collide` spec, in world space, with a stable id.

	*/
	ace.adapter.solidsNear = (context, centre, reach) => {

		let found = [];

		scatterIds(context).forEach(id => {

			let instance = context.instances[id];

			if(instance.type !== "scatter")
				return;

			let spec = instance.data.collide;
			let object = instance.object;

			if(!isObject(spec) || !object.ready || object.asleep || !object.node.isEnabled(true))
				return;

			object.node.computeWorldMatrix(false);

			let origin = object.node.absolutePosition;
			let lx = centre.x - origin.x, lz = centre.z - origin.z;
			let parts = [{ radius: spec.radius, base: spec.base != null ? spec.base : 0, height: spec.height }];

			if(isObject(spec.crown))
				parts.push(spec.crown);

			object.buckets.forEach((bucket, key) => {

				if(Math.abs(lx - bucket.cx) > bucket.half + reach || Math.abs(lz - bucket.cz) > bucket.half + reach)
					return;

				for(let index = 0; index < bucket.count; index++) {

					let at = index * RECORD;
					let x = bucket.array[at], y = bucket.array[at + 1], z = bucket.array[at + 2], size = bucket.array[at + 4];
					let dx = lx - x, dz = lz - z;

					if(Math.abs(dx) > reach || Math.abs(dz) > reach)
						continue;

					found.push({
						id: id + "|" + key + "|" + index,
						distance: Math.hypot(dx, dz),
						x: x + origin.x,
						z: z + origin.z,
						parts: parts.map(part => ({
							radius: Math.max(0.05, part.radius * size),
							low: origin.y + y + (part.base != null ? part.base : 0) * size,
							high: origin.y + y + (part.base != null ? part.base : 0) * size + Math.max(0.1, part.height * size)
						}))
					});
				}
			});
		});

		return found;
	};

	ace.adapter.collide = (context, centre, radius, allowed, hits) => {

		scatterIds(context).forEach(id => {

			let instance = context.instances[id];

			if(instance.type !== "scatter")
				return;

			let spec = instance.data.collide;
			let object = instance.object;

			if(!isObject(spec) || !object.ready || object.asleep || !object.node.isEnabled(true))
				return;

			if(allowed != null && !allowed.has(instance.entityKey))
				return;

			object.node.computeWorldMatrix(false);

			let origin = object.node.absolutePosition;
			let lx = centre.x - origin.x, ly = centre.y - origin.y, lz = centre.z - origin.z;
			let reach = radius + (spec.reach != null ? spec.reach : 10);
			let parts = [{
				radius: spec.radius, base: spec.base != null ? spec.base : 0, height: spec.height
			}];

			if(isObject(spec.crown))
				parts.push(spec.crown);

			object.buckets.forEach(bucket => {

				if(Math.abs(lx - bucket.cx) > bucket.half + reach ||
					Math.abs(lz - bucket.cz) > bucket.half + reach) {

					return;
				}

				let target = null;

				for(let index = 0; index < bucket.count; index++) {

					let at = index * RECORD;
					let x = bucket.array[at], y = bucket.array[at + 1];
					let z = bucket.array[at + 2], size = bucket.array[at + 4];
					let dx = lx - x, dz = lz - z;

					if(Math.abs(dx) > reach || Math.abs(dz) > reach)
						continue;

					let flat = Math.sqrt(dx * dx + dz * dz);
					let best = null;

					parts.forEach(part => {

						let low = y + (part.base != null ? part.base : 0) * size;
						let high = low + part.height * size;

						if(ly + radius < low || ly - radius > high)
							return;

						let distance = flat - part.radius * size;

						if(distance < radius && (best == null || distance < best))
							best = distance;
					});

					if(best == null)
						continue;

					if(target == null)
						target = JSON.parse(instance.entityKey);

					let nx = flat > 1e-4 ? dx / flat : 1;
					let nz = flat > 1e-4 ? dz / flat : 0;

					hits.push({
						target,
						point: [lx - nx * best + origin.x, ly + origin.y, lz - nz * best + origin.z],
						normal: [nx, 0, nz],
						distance: best
					});
				}
			});
		});
	};

	// ================================================================ particles

	/*

		An emitter at its entity. Emission is a standing state rather than a
		command: `emitting` turns it on and off and `rate` is particles per
		second, so a document produces a burst by raising the flag for a
		moment, which keeps the component inside the data and state split.

	*/
	const particles = {

		type: "particles",

		onCreate: (context, instance) => {

			let scene = context.meta.scene;
			let data = instance.data;
			let node = H.nodeFor(context, instance.entity);

			let system = new BABYLON.ParticleSystem(
				instance.path.join("."),
				data.capacity != null ? data.capacity : 300,
				scene
			);

			/*

				Particles are drawn in a group of their own, after everything of the
				world and before the interface (which is 3; a scene has groups 0 to 3 only), with the world's depth
				kept. In the world's own group they are drawn before its translucent
				things (the sea, ground fading with distance, a body fading out),
				which, drawn over them, hide them.

			*/
			system.renderingGroupId = 2;
			scene.setRenderingAutoClearDepthStencil(2, false);

			let location = sourcesOf(instance.source)[0];

			if(location != null)
				system.particleTexture = new BABYLON.Texture(location, scene);

			let object = { system, node, position: new BABYLON.Vector3() };

			system.emitter = object.position;

			particles.apply(context, instance, object);

			system.start();

			ace.setState(context, instance.record, { loaded: true });

			return object;
		},

		apply: (context, instance, object) => {

			let data = instance.data;
			let system = object.system;

			const range = (value, fallback) =>
				Array.isArray(value) ? value : fallback;

			let size = range(data.size, [0.5, 1.5]);
			let life = range(data.life, [0.5, 1.2]);
			let power = range(data.speed, [1, 3]);

			system.minSize = size[0];
			system.maxSize = size[1];
			system.minLifeTime = life[0];
			system.maxLifeTime = life[1];
			system.minEmitPower = power[0];
			system.maxEmitPower = power[1];

			system.emitRate = data.emitting === false ? 0 :
				(data.rate != null ? data.rate : 60);

			let radius = data.radius != null ? data.radius : 0.2;
			let spread = data.spread != null ? data.spread : 1;

			system.minEmitBox = new BABYLON.Vector3(-radius, -radius, -radius);
			system.maxEmitBox = new BABYLON.Vector3(radius, radius, radius);

			system.direction1 = new BABYLON.Vector3(-spread, spread * 0.6, -spread);
			system.direction2 = new BABYLON.Vector3(spread, spread * 1.4, spread);

			if(Array.isArray(data.direction)) {

				let d = H.vector(data.direction);

				system.direction1 = d.add(new BABYLON.Vector3(-spread, -spread, -spread));
				system.direction2 = d.add(new BABYLON.Vector3(spread, spread, spread));
			}

			system.gravity = H.vector(data.gravity, [0, 0, 0]);

			system.color1 = H.color(data.color, [1, 0.8, 0.4, 1]);
			system.color2 = H.color(data.color2, [1, 0.4, 0.1, 1]);
			system.colorDead = H.color(data.fade, [0.2, 0.1, 0.1, 0]);

			system.blendMode = data.blend === "standard" ?
				BABYLON.ParticleSystem.BLENDMODE_STANDARD :
				BABYLON.ParticleSystem.BLENDMODE_ADD;

			system.updateSpeed = data.timeScale != null ? data.timeScale : 0.016;
			system.isLocal = data.local === true;
		},

		onChange: (context, instance) => {

			particles.apply(context, instance, instance.object);
		},

		onUpdate: (context, instance) => {

			let object = instance.object;

			/*

				A particle system is not a child of its entity's node, so
				disabling the entity would leave what it had already made
				hanging in the air, frozen. It is stopped and cleared instead,
				and started again when the entity returns.

			*/
			let shown = object.node.isEnabled(true);

			if(!shown && !object.hidden) {

				object.system.stop();
				object.system.reset();
				object.hidden = true;

			} else if(shown && object.hidden) {

				object.system.start();
				object.hidden = false;
			}

			object.node.computeWorldMatrix(true);
			object.position.copyFrom(object.node.absolutePosition);

			ace.setState(context, instance.record, {
				alive: object.system.getActiveCount()
			});
		},

		onDestroy: (context, instance) => {

			instance.object.system.dispose();
		}
	};

	// ================================================================ speech

	/*

		A voice. `revision` is the trigger: when it changes the component says
		`text`, cutting off whatever it was saying, and an empty text is silence.
		That keeps a spoken line a matter of data and state like everything else,
		without a command field. The adapter uses the host's speech synthesis, so
		which voices exist, and how good they are, depends on the machine.

		`voice` is a part of a voice's name ("Zira"), or the number of the nth
		voice in the language; `pitch` and `rate` shape it.

		`sources` is a list of locations of a recording of the line, tried in
		order: the first that can be played is played, in place of the host's
		voice, which says the line only if none can (the file is not there, or
		cannot be played yet). A location that failed is not tried again.

	*/
	const speech = {

		type: "speech",

		onCreate: (context, instance) => {

			let synth = root.speechSynthesis;

			ace.setState(context, instance.record, {
				supported: synth != null,
				speaking: false,
				voices: synth != null ? synth.getVoices().length : 0
			});

			return { synth, audio: null, token: 0, missing: new Set() };
		},

		onChange: (context, instance, previous) => {

			let object = instance.object;
			let synth = object.synth;
			let data = instance.data;

			if(data.revision === previous.data.revision)
				return;

			/* what was being said, by recording or by voice, is stopped, and whatever was on its way to being said is let go */
			let token = ++object.token;

			if(object.audio != null) {

				object.audio.pause();
				object.audio = null;
			}

			if(synth != null)
				synth.cancel();

			if(typeof data.text !== "string" || data.text === "" || data.mute === true)
				return;

			const say = () => {

				if(synth == null || token !== object.token)
					return;

				speak();
			};

			let sources = (Array.isArray(data.sources) ? data.sources : []).filter(
				location => typeof location === "string" && !object.missing.has(location)
			);

			const attempt = index => {

				if(token !== object.token)
					return;

				if(index >= sources.length || typeof root.Audio !== "function")
					return say();

				let audio = new root.Audio();
				let settled = false;

				audio.preload = "auto";
				audio.volume = data.volume != null ? Math.min(1, Math.max(0, data.volume)) : 1;

				audio.addEventListener("error", () => {

					if(settled)
						return;

					settled = true;
					object.missing.add(sources[index]);
					attempt(index + 1);

				}, { once: true });

				audio.addEventListener("canplay", () => {

					if(settled || token !== object.token)
						return;

					settled = true;
					object.audio = audio;

					/* a browser that will not play it yet (nothing has been clicked) lets the host's voice say it */
					audio.play().catch(() => {

						if(object.audio === audio)
							object.audio = null;

						say();
					});

				}, { once: true });

				audio.src = sources[index];
			};

			const speak = () => {

			let utterance = new root.SpeechSynthesisUtterance(data.text);
			let language = data.lang != null ? data.lang : "en";

			utterance.pitch = data.pitch != null ? data.pitch : 1;
			utterance.rate = data.rate != null ? data.rate : 1;
			utterance.volume = data.volume != null ? data.volume : 1;
			utterance.lang = language;

			let voices = synth.getVoices().filter(
				voice => voice.lang.toLowerCase().startsWith(language.toLowerCase())
			);

			let chosen = null;

			if(typeof data.voice === "string") {

				chosen = voices.find(voice =>
					voice.name.toLowerCase().includes(data.voice.toLowerCase())
				);

			} else if(typeof data.voice === "number" && voices.length > 0) {

				chosen = voices[data.voice % voices.length];
			}

			if(chosen != null)
				utterance.voice = chosen;

			synth.speak(utterance);
			};

			attempt(0);
		},

		onUpdate: (context, instance) => {

			let synth = instance.object.synth;
			let audio = instance.object.audio;

			ace.setState(context, instance.record, {
				speaking: (synth != null && synth.speaking === true) ||
					(audio != null && audio.paused === false && audio.ended === false)
			});
		},

		onDestroy: (context, instance) => {

			instance.object.token++;

			if(instance.object.audio != null)
				instance.object.audio.pause();

			if(instance.object.synth != null)
				instance.object.synth.cancel();
		}
	};

	// ================================================================ listen

	/*

		The player's speech, as text. The adapter uses the host's speech
		recognition (SpeechRecognition, which browsers have under their own
		name and which some of them do by sending the sound to a service). Every thing
		said and understood changes `state.revision` and is in
		`state.transcript`.

		`mute` (or `enabled: false`) lets the microphone go and throws away what
		was being said; a document sets it while it is itself speaking, so as
		not to hear itself.

	*/
	const listen = {

		type: "listen",

		language: data => {

			let lang = typeof data.lang === "string" && data.lang !== "" ? data.lang : "en";

			/* (a bare language is the commonest region of it: browsers want the region) */
			return { en: "en-US", de: "de-DE", fr: "fr-FR", es: "es-ES", it: "it-IT", pt: "pt-BR", ja: "ja-JP", ko: "ko-KR", zh: "zh-CN", ru: "ru-RU", nl: "nl-NL" }[lang.toLowerCase()] || lang;
		},

		wanted: instance => instance.data.enabled !== false && instance.data.mute !== true,

		onCreate: (context, instance) => {

			let Recognition = root.SpeechRecognition || root.webkitSpeechRecognition || null;

			let object = {
				Recognition, recognition: null, want: false, timer: null, revision: 0,
				blocked: false, failures: 0, lang: null, interim: null, record: instance.record, context, disposed: false, gesture: null
			};

			ace.setState(context, instance.record, {
				supported: Recognition != null, listening: false, transcript: "", confidence: 0, revision: 0, partial: ""
			});

			if(Recognition == null)
				ace.setState(context, instance.record, { error: "unsupported" });

			listen.sync(context, instance, object);

			return object;
		},

		onChange: (context, instance) => listen.sync(context, instance, instance.object),

		/* (the machine may refuse to listen before the player has done anything: it is asked again at the first thing they do) */
		sync: (context, instance, object) => {

			if(object == null || object.disposed || object.Recognition == null)
				return;

			let wanted = listen.wanted(instance), lang = listen.language(instance.data), interim = instance.data.interim === true;

			if(!wanted) {

				if(object.want)
					listen.stop(context, instance, object);

				return;
			}

			if(object.want && (object.lang !== lang || object.interim !== interim))
				listen.stop(context, instance, object);

			if(!object.want && !object.blocked)
				listen.start(context, instance, object, lang, interim);
		},

		start: (context, instance, object, lang, interim) => {

			let recognition;

			try {

				recognition = new object.Recognition();

			} catch(error) {

				return ace.setState(context, instance.record, { error: "unsupported" });
			}

			object.want = true;
			object.lang = lang;
			object.interim = interim;
			object.recognition = recognition;

			recognition.continuous = true;
			recognition.interimResults = interim;
			recognition.maxAlternatives = 1;
			recognition.lang = lang;

			recognition.onstart = () => {

				if(object.recognition !== recognition)
					return;

				object.failures = 0;
				ace.setState(context, instance.record, { listening: true, error: null });
			};

			recognition.onresult = event => {

				if(object.recognition !== recognition)
					return;

				let partial = "";

				for(let i = event.resultIndex; i < event.results.length; i++) {

					let result = event.results[i];
					let text = String(result[0] != null ? result[0].transcript : "").trim();

					if(result.isFinal) {

						if(text !== "") {

							object.revision++;

							ace.setState(context, instance.record, {
								transcript: text, confidence: result[0].confidence != null ? result[0].confidence : 0,
								revision: object.revision, partial: ""
							});
						}

					} else {

						partial += text;
					}
				}

				if(interim && partial !== "")
					ace.setState(context, instance.record, { partial });
			};

			recognition.onerror = event => {

				if(object.recognition !== recognition)
					return;

				let why = event != null ? event.error : "";

				if(why === "not-allowed" || why === "service-not-allowed") {

					/* said no, or has not yet been let (nothing done on the page): not asked again until the player does something */
					object.want = false;
					object.recognition = null;
					object.blocked = true;
					ace.setState(context, instance.record, { listening: false, error: "denied" });
					listen.again(context, instance, object);

				} else if(why === "audio-capture") {

					object.want = false;
					object.recognition = null;
					object.blocked = true;
					ace.setState(context, instance.record, { listening: false, error: "nomicrophone" });

				} else if(why === "network") {

					ace.setState(context, instance.record, { error: "network" });
				}

				/* "no-speech" and "aborted" are nothing wrong: it is begun again when it ends */
			};

			recognition.onend = () => {

				if(object.recognition !== recognition)
					return;

				ace.setState(context, instance.record, { listening: false, partial: "" });

				if(!object.want || object.disposed)
					return;

				/* it ends of itself after a silence or a pause in the network: begun again, more slowly the more often it fails at once */
				object.failures++;
				object.recognition = null;
				object.want = false;

				root.clearTimeout(object.timer);
				object.timer = root.setTimeout(() => {

					object.timer = null;
					listen.sync(context, instance, object);

				}, Math.min(5000, 150 * Math.pow(2, Math.min(object.failures - 1, 5))));
			};

			try {

				recognition.start();

			} catch(error) {

				object.want = false;
				object.recognition = null;
			}
		},

		stop: (context, instance, object) => {

			let recognition = object.recognition;

			object.want = false;
			object.recognition = null;

			root.clearTimeout(object.timer);
			object.timer = null;

			if(recognition != null)
				try { recognition.abort(); } catch(error) { }

			if(!object.disposed)
				ace.setState(context, instance.record, { listening: false, partial: "" });
		},

		/* a player who has not yet acted is asked again by the machine at the first thing they do */
		again: (context, instance, object) => {

			if(object.gesture != null || root.document == null)
				return;

			const retry = () => {

				root.document.removeEventListener("pointerdown", retry, true);
				root.document.removeEventListener("keydown", retry, true);
				object.gesture = null;
				object.blocked = false;
				listen.sync(context, instance, object);
			};

			object.gesture = retry;
			root.document.addEventListener("pointerdown", retry, true);
			root.document.addEventListener("keydown", retry, true);
		},

		onDestroy: (context, instance) => {

			let object = instance.object;

			if(object == null)
				return;

			listen.stop(context, instance, object);
			object.disposed = true;

			if(object.gesture != null && root.document != null) {

				root.document.removeEventListener("pointerdown", object.gesture, true);
				root.document.removeEventListener("keydown", object.gesture, true);
			}
		}
	};

	// ================================================================ capture

	/*

		The machine's own microphone, camera or screen, taken into the document (ACE Liberty 2.3.1). The page asks the player before it opens
		the device (`getUserMedia`, `getDisplayMedia`); what it is given is a MediaStream, which is put where a location can name it
		(`stream:<path of the entity>`, in `ace.streams`), so that an `audio` plays the microphone, a `texture` shows the camera or the screen, and a `socket`
		can send it. A picture (`snapshot`) is drawn from a video that shows the stream; a recording of a camera or a screen is the browser's own
		(MediaRecorder: video/webm or video/mp4, without sound), and of a microphone is a WAV (16 bit, one channel, at `state.rate`) that is
		made from what an audio context hears. `level` is the loudness of the last tenth of a second, each frame.

	*/
	const capture = {

		type: "capture",

		sources: { microphone: true, camera: true, screen: true },

		supported: source => {

			let devices = root.navigator != null ? root.navigator.mediaDevices : null;

			if(devices == null || capture.sources[source] !== true)
				return false;

			return source === "screen" ? typeof devices.getDisplayMedia === "function" : typeof devices.getUserMedia === "function";
		},

		/* the stream's address, as a location: the entity that has the capture */
		location: instance => "stream:" + instance.path.slice(0, -1).join("."),

		key: data => JSON.stringify([data.source, data.device, data.size, data.fps, data.rate, data.echo, data.noise, data.revision]),

		onCreate: (context, instance) => {

			let object = {
				stream: null, opened: null, token: 0, video: null, ctx: null, analyser: null, buffer: null, processor: null, silent: null,
				pcm: null, recorder: null, chunks: null, began: 0, seconds: 0, captured: 0, pending: [], disposed: false, revision: instance.data.revision
			};

			ace.setState(context, instance.record, { supported: capture.supported(instance.data.source), recording: false, captured: 0 });

			capture.sync(context, instance, object);

			return object;
		},

		onChange: (context, instance, previous) => {

			let object = instance.object;

			if(object == null)
				return;

			if(instance.data.revision !== object.revision) {

				object.revision = instance.data.revision;
				ace.setState(context, instance.record, { snapshot: null, clip: null });
			}

			capture.sync(context, instance, object);
		},

		/* open, change or let go of the device, as the data says */
		sync: (context, instance, object) => {

			let data = instance.data, source = data.source, wanted = data.enabled !== false && typeof source === "string" && source !== "";

			if(!wanted) {

				if(object.stream != null || object.opened != null)
					capture.release(context, instance, object);

				ace.setState(context, instance.record, { supported: capture.supported(source), status: "idle", error: null });
				return;
			}

			let key = capture.key(data);

			if(object.opened === key)
				return;

			capture.release(context, instance, object);
			object.opened = key;

			if(!capture.supported(source)) {

				ace.setState(context, instance.record, { supported: false, status: "failed", error: "unsupported" });
				return;
			}

			let size = Array.isArray(data.size) ? data.size : [640, 360], fps = data.fps != null ? data.fps : 24, rate = data.rate != null ? data.rate : 16000;
			let devices = root.navigator.mediaDevices, token = ++object.token, ask;

			ace.setState(context, instance.record, { supported: true, status: "asking", error: null });

			let video = () => ({ width: { ideal: size[0] }, height: { ideal: size[1] }, frameRate: { ideal: fps } });

			let open = async () => {

				if(source === "screen")
					return devices.getDisplayMedia({ video: video(), audio: false });

				let named = null;

				if(typeof data.device === "string" && data.device !== "" && !(source === "camera" && (data.device === "user" || data.device === "environment"))) {

					try {

						let all = await devices.enumerateDevices();
						let found = all.find(d => d.kind === (source === "camera" ? "videoinput" : "audioinput") && d.label.toLowerCase().indexOf(data.device.toLowerCase()) >= 0);

						named = found != null ? found.deviceId : null;

					} catch(error) { }
				}

				if(source === "camera") {

					let v = video();

					if(data.device === "user" || data.device === "environment")
						v.facingMode = { ideal: data.device };

					if(named != null)
						v.deviceId = { ideal: named };

					return devices.getUserMedia({ video: v, audio: false });
				}

				let a = { echoCancellation: data.echo !== false, noiseSuppression: data.noise !== false, channelCount: 1, sampleRate: { ideal: rate } };

				if(named != null)
					a.deviceId = { ideal: named };

				return devices.getUserMedia({ audio: a, video: false });
			};

			open().then(stream => {

				if(object.disposed || token !== object.token) {

					stream.getTracks().forEach(track => track.stop());
					return;
				}

				capture.live(context, instance, object, stream);

			}).catch(error => {

				if(object.disposed || token !== object.token)
					return;

				let name = error != null ? error.name : "";
				let why = name === "NotAllowedError" || name === "SecurityError" ? "denied" : name === "NotFoundError" || name === "OverconstrainedError" ? "nodevice" :
					name === "NotReadableError" || name === "AbortError" ? "busy" : (error != null && error.message ? String(error.message) : "failed");

				ace.setState(context, instance.record, { status: "failed", error: why });
			});
		},

		live: (context, instance, object, stream) => {

			let data = instance.data, source = data.source, state = { status: "live", error: null };

			object.stream = stream;
			ace.streams.set(capture.location(instance), stream);

			let track = (source === "microphone" ? stream.getAudioTracks() : stream.getVideoTracks())[0], settings = track != null && track.getSettings ? track.getSettings() : { };

			/* (the player may end a screen share, or take a device away, from the machine's own controls) */
			if(track != null)
				track.addEventListener("ended", () => {

					if(!object.disposed && object.stream === stream) {

						capture.release(context, instance, object);
						ace.setState(context, instance.record, { status: "failed", error: "busy" });
					}
				});

			if(source === "microphone") {

				let Context = root.AudioContext || root.webkitAudioContext;

				try {

					object.ctx = new Context({ sampleRate: data.rate != null ? data.rate : 16000 });

				} catch(error) {

					object.ctx = new Context();
				}

				try { object.ctx.resume(); } catch(error) { }

				let node = object.ctx.createMediaStreamSource(stream);

				object.analyser = object.ctx.createAnalyser();
				object.analyser.fftSize = 4096;
				object.buffer = new Float32Array(object.analyser.fftSize);
				node.connect(object.analyser);

				object.processor = object.ctx.createScriptProcessor(2048, 1, 1);
				object.silent = object.ctx.createGain();
				object.silent.gain.value = 0;
				node.connect(object.processor);
				object.processor.connect(object.silent);
				object.silent.connect(object.ctx.destination);
				object.processor.onaudioprocess = event => {

					if(object.pcm != null)
						object.pcm.push(new Float32Array(event.inputBuffer.getChannelData(0)));
				};

				state.rate = object.ctx.sampleRate;
				state.echo = settings.echoCancellation != null ? settings.echoCancellation === true : data.echo !== false;
				state.level = 0;

			} else {

				state.size = [settings.width || 0, settings.height || 0];
				state.fps = settings.frameRate != null ? Math.round(settings.frameRate) : (data.fps != null ? data.fps : 24);

				if(root.document != null) {

					object.video = root.document.createElement("video");
					object.video.muted = true;
					object.video.playsInline = true;
					object.video.srcObject = stream;
					object.video.play().catch(() => { });
					object.video.addEventListener("loadeddata", () => {

						if(object.video != null && object.video.videoWidth > 0)
							ace.setState(context, instance.record, { size: [object.video.videoWidth, object.video.videoHeight] });

						let waiting = object.pending.splice(0);

						waiting.forEach(format => capture.picture(context, instance, object, format));

						/* (a recording asked for before the first picture comes begins with it: it would be empty otherwise) */
						if(object.wantRecord != null && object.began === 0) {

							object.seconds = object.wantRecord;
							object.wantRecord = null;
							capture.begin(context, instance, object);
						}
					});
				}
			}

			ace.setState(context, instance.record, state);
		},

		/* the loudness of the last tenth of a second, each frame */
		onUpdate: (context, instance) => {

			let object = instance.object;

			if(object == null)
				return;

			/* (a recording ends by itself at the seconds asked, or at the limit) */
			if(object.began > 0 && (root.performance.now() - object.began) / 1000 >= object.seconds)
				capture.finish(context, instance, object);

			if(object.analyser == null)
				return;

			object.analyser.getFloatTimeDomainData(object.buffer);

			let count = Math.max(1, Math.min(object.buffer.length, Math.round(object.ctx.sampleRate * 0.1))), sum = 0;

			for(let i = object.buffer.length - count; i < object.buffer.length; i++)
				sum += object.buffer[i] * object.buffer[i];

			let level = +Math.min(1, Math.sqrt(sum / count)).toFixed(3);

			if(Math.abs(level - (instance.record.__level || 0)) > 0.001) {

				instance.record.__level = level;
				ace.setState(context, instance.record, { level });
			}
		},

		onConsume: (context, instance, field, value) => {

			let object = instance.object, source = instance.data.source;

			if(object == null || object.stream == null)
				return;

			if(field === "snapshot" && source !== "microphone" && value !== false)
				capture.picture(context, instance, object, value === "jpeg" ? "jpeg" : "png");

			if(field === "record" && value !== false && object.began === 0) {

				let limit = instance.data.limit != null ? instance.data.limit : 30;

				object.seconds = typeof value === "number" && value > 0 ? Math.min(value, limit) : limit;

				if(source !== "microphone" && object.video != null && !(object.video.videoWidth > 0))
					object.wantRecord = object.seconds;
				else
					capture.begin(context, instance, object);
			}

			if(field === "stop" && value !== false) {

				object.wantRecord = null;

				if(object.began > 0)
					capture.finish(context, instance, object);
			}
		},

		picture: (context, instance, object, format) => {

			let video = object.video;

			if(video == null)
				return;

			if(!(video.videoWidth > 0)) {

				object.pending.push(format);
				return;
			}

			let canvas = root.document.createElement("canvas");

			canvas.width = video.videoWidth;
			canvas.height = video.videoHeight;
			canvas.getContext("2d").drawImage(video, 0, 0);

			object.captured++;
			ace.setState(context, instance.record, { snapshot: canvas.toDataURL(format === "jpeg" ? "image/jpeg" : "image/png"), captured: object.captured });
		},

		begin: (context, instance, object) => {

			let source = instance.data.source;

			object.began = root.performance.now();

			if(source === "microphone") {

				object.pcm = [];

			} else if(typeof root.MediaRecorder === "function") {

				let kinds = ["video/webm;codecs=vp9", "video/webm;codecs=vp8", "video/webm", "video/mp4"];
				let mime = kinds.find(kind => root.MediaRecorder.isTypeSupported(kind));
				let recorder = new root.MediaRecorder(new root.MediaStream(object.stream.getVideoTracks()), mime != null ? { mimeType: mime } : { });

				object.chunks = [];
				recorder.ondataavailable = event => { if(event.data != null && event.data.size > 0) object.chunks.push(event.data); };
				recorder.onstop = () => {

					let type = String(recorder.mimeType || mime || "video/webm").split(";")[0], duration = +((root.performance.now() - object.recordedFrom) / 1000).toFixed(2), chunks = object.chunks;

					object.chunks = null;
					object.recorder = null;

					new root.Blob(chunks, { type }).arrayBuffer().then(buffer => {

						if(object.disposed)
							return;

						object.captured++;
						ace.setState(context, instance.record, {
							clip: { mime: type, data: capture.base64(new Uint8Array(buffer)), duration, bytes: buffer.byteLength }, captured: object.captured
						});
					});
				};

				object.recordedFrom = root.performance.now();
				recorder.start();
				object.recorder = recorder;

			} else {

				object.began = 0;
				return;
			}

			ace.setState(context, instance.record, { recording: true });
		},

		finish: (context, instance, object) => {

			let source = instance.data.source, duration = +((root.performance.now() - object.began) / 1000).toFixed(2);

			object.began = 0;

			if(source === "microphone" && object.pcm != null) {

				let chunks = object.pcm, rate = object.ctx.sampleRate, length = 0;

				object.pcm = null;
				chunks.forEach(chunk => { length += chunk.length; });

				let bytes = new Uint8Array(44 + length * 2), view = new DataView(bytes.buffer), at = 44;

				"RIFF".split("").forEach((c, i) => view.setUint8(i, c.charCodeAt(0)));
				view.setUint32(4, 36 + length * 2, true);
				"WAVEfmt ".split("").forEach((c, i) => view.setUint8(8 + i, c.charCodeAt(0)));
				view.setUint32(16, 16, true);
				view.setUint16(20, 1, true);
				view.setUint16(22, 1, true);
				view.setUint32(24, rate, true);
				view.setUint32(28, rate * 2, true);
				view.setUint16(32, 2, true);
				view.setUint16(34, 16, true);
				"data".split("").forEach((c, i) => view.setUint8(36 + i, c.charCodeAt(0)));
				view.setUint32(40, length * 2, true);

				chunks.forEach(chunk => {

					for(let i = 0; i < chunk.length; i++, at += 2)
						view.setInt16(at, Math.round(Math.max(-1, Math.min(1, chunk[i])) * 32767), true);
				});

				object.captured++;
				ace.setState(context, instance.record, {
					recording: false, clip: { mime: "audio/wav", data: capture.base64(bytes), duration: +(length / rate).toFixed(2), bytes: bytes.length }, captured: object.captured
				});

				return;
			}

			ace.setState(context, instance.record, { recording: false });

			if(object.recorder != null && object.recorder.state !== "inactive")
				object.recorder.stop();
		},

		base64: buffer => asked.base64(buffer),

		release: (context, instance, object) => {

			object.token++;
			object.opened = null;
			object.began = 0;
			object.pcm = null;
			object.pending = [];
			object.wantRecord = null;

			if(object.recorder != null) {

				object.recorder.onstop = null;

				try { object.recorder.stop(); } catch(error) { }

				object.recorder = null;
			}

			if(object.processor != null) { object.processor.onaudioprocess = null; try { object.processor.disconnect(); } catch(error) { } }
			if(object.ctx != null) { try { object.ctx.close(); } catch(error) { } }

			if(object.video != null) { object.video.pause(); object.video.srcObject = null; }

			if(object.stream != null) {

				object.stream.getTracks().forEach(track => track.stop());
				ace.streams.set(capture.location(instance), null);
			}

			object.stream = null; object.video = null; object.ctx = null; object.analyser = null; object.processor = null; object.silent = null;

			ace.setState(context, instance.record, { recording: false, level: 0 });
		},

		onDestroy: (context, instance) => {

			let object = instance.object;

			if(object == null)
				return;

			object.disposed = true;
			capture.release(context, instance, object);
		}
	};

	// ================================================================ storage

	/*

		Something that outlives the page: a value kept by the host under `key`.
		Writing is also a matter of revision. When `revision` changes, `value` is
		stored (an empty one removes the key); the stored value is always
		reflected in `state.value`, so a document reads its saved games from
		state and need keep a written value in its data for one frame only.

	*/
	const storage = {

		type: "storage",

		onCreate: (context, instance) => {

			let available = true;
			let value = "";

			try {

				let stored = root.localStorage.getItem(instance.data.key);

				value = stored != null ? stored : "";

			} catch(error) {

				available = false;
			}

			ace.setState(context, instance.record, {
				available, value, revision: instance.data.revision != null ?
					instance.data.revision : 0
			});

			return { available };
		},

		onChange: (context, instance, previous) => {

			let data = instance.data;

			if(!instance.object.available || data.revision === previous.data.revision)
				return;

			try {

				if(typeof data.value === "string" && data.value !== "")
					root.localStorage.setItem(data.key, data.value);
				else
					root.localStorage.removeItem(data.key);

			} catch(error) {

				instance.object.available = false;
			}

			ace.setState(context, instance.record, {
				available: instance.object.available,
				value: typeof data.value === "string" ? data.value : "",
				revision: data.revision
			});
		}
	};

	// ================================================================ http, command and socket

	/*

		Components that ask something outside the page for something and wait for the answer, which is
		said in state: `http` (a request to the network) and `command` (a command run on the machine, where the game is a program and
		not a page) are made when the component first appears and again when `revision` changes (ACE Liberty 2.3.31,
		2.3.32), and answer after the frame that made them: `status` is "pending" until then, and "complete" or "failed" after, and
		the answer (`response`, `result`) is only there when it is complete. `socket` (2.3.33) is a connection that stays open.

		A command is run by the host: a program that carries this engine provides `root.aceHost.command(request)`, which is given
		`{ command, args, cwd, env, stdin, timeout, encoding, signal }` (`signal` is an AbortSignal, aborted when the command is no
		longer wanted) and answers with a promise of `{ stdout, stderr, code, signal, truncated }`, or one that fails with an error
		whose `code` is "refused", "not found", "timeout" or "invalid" (or whose message is the host's own words). A page has no
		such host, and there a command fails as "unavailable". The "tcp" and "udp" transports of a socket are likewise the host's:
		`root.aceHost.connect(request)` answers with a promise of a link, `{ send(payload), close(code, reason), bufferedAmount,
		onmessage(payload), onclose(code, reason) }`, which a page does not have.

	*/
	const asked = {

		forbidden: new Set(["accept-charset", "accept-encoding", "access-control-request-headers", "access-control-request-method", "connection", "content-length", "cookie", "cookie2", "date", "dnt", "expect", "host", "keep-alive", "origin", "referer", "te", "trailer", "transfer-encoding", "upgrade", "via", "user-agent"]),

		bytes: text => {

			let binary = root.atob(text), out = new Uint8Array(binary.length);

			for(let i = 0; i < binary.length; i++)
				out[i] = binary.charCodeAt(i);

			return out;
		},

		base64: buffer => {

			let bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer), text = "";

			for(let i = 0; i < bytes.length; i += 0x8000)
				text += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));

			return root.btoa(text);
		},

		now: () => root.performance != null ? root.performance.now() : Date.now(),

		// stop what is under way and begin again (or begin nothing, when the data asks for nothing)
		restart: (context, instance, make) => {

			let object = instance.object;

			object.token++;

			if(object.controller != null) {

				try { object.controller.abort(); } catch(error) { }

				object.controller = null;
			}

			ace.clearState(context, instance.record);

			let revision = instance.data.revision != null ? instance.data.revision : 0;

			if(instance.data.enabled === false)
				return ace.setState(context, instance.record, Object.assign({ revision }, object.extra || { }));

			make(object.token, revision);
		},

		changed: (instance, previous) => instance.data.revision !== previous.data.revision ||
			(instance.data.enabled !== false) !== (previous.data.enabled !== false)
	};

	const http = {

		type: "http",

		onCreate: (context, instance) => {

			instance.object = { token: 0, controller: null, extra: null };
			http.start(context, instance);

			return instance.object;
		},

		onChange: (context, instance, previous) => {

			if(asked.changed(instance, previous))
				http.start(context, instance);
		},

		onDestroy: (context, instance) => {

			instance.object.token++;

			if(instance.object.controller != null)
				try { instance.object.controller.abort(); } catch(error) { }
		},

		start: (context, instance) => asked.restart(context, instance, (token, revision) => {

			let data = instance.data, object = instance.object, record = instance.record;

			if(typeof data.url !== "string" || data.url === "")
				return ace.setState(context, record, { revision });

			let began = asked.now(), method = String(data.method || "GET").toUpperCase(), headers = { }, ignored = [], body, timedOut = false;

			const fail = error => {

				if(object.token === token)
					ace.setState(context, record, { status: "failed", error, elapsed: +((asked.now() - began) / 1000).toFixed(3) });
			};

			Object.keys(isObject(data.headers) ? data.headers : { }).forEach(name => {

				let lower = name.toLowerCase();

				if(asked.forbidden.has(lower) || lower.startsWith("proxy-") || lower.startsWith("sec-"))
					ignored.push(name);
				else
					headers[name] = String(data.headers[name]);
			});

			try {

				if(typeof data.body === "string" && method !== "GET" && method !== "HEAD")
					body = data.bodyEncoding === "base64" ? asked.bytes(data.body) : data.body;

			} catch(error) {

				return ace.setState(context, record, { revision, status: "failed", error: "invalid" });
			}

			let state = { revision, status: "pending" };

			if(ignored.length > 0)
				state.ignored = ignored;

			ace.setState(context, record, state);

			let controller = typeof root.AbortController === "function" ? new root.AbortController() : null, limit = data.timeout != null ? data.timeout : 30;

			object.controller = controller;

			if(controller != null && limit > 0)
				root.setTimeout(() => { if(object.token === token) { timedOut = true; controller.abort(); } }, limit * 1000);

			root.fetch(data.url, { method, headers, body, redirect: data.redirect === "manual" ? "manual" : "follow", signal: controller != null ? controller.signal : undefined })
				.then(async reply => {

					let text = data.responseEncoding === "base64" ? asked.base64(await reply.arrayBuffer()) : await reply.text();

					if(object.token !== token)
						return;

					let answered = { };

					reply.headers.forEach((value, name) => { answered[name.toLowerCase()] = value; });

					ace.setState(context, record, {
						status: "complete", elapsed: +((asked.now() - began) / 1000).toFixed(3),
						response: { url: reply.url || data.url, status: reply.status, statusText: reply.statusText || "", headers: answered, body: text }
					});
				})
				.catch(error => fail(timedOut ? "timeout" : (error != null && error.name === "TypeError" ? "network" : (error != null && error.name === "AbortError" ? "refused" : String(error && error.message || error)))));
		})
	};

	const command = {

		type: "command",

		available: () => root.aceHost != null && typeof root.aceHost.command === "function",

		onCreate: (context, instance) => {

			instance.object = { token: 0, controller: null, extra: { available: command.available() } };
			command.start(context, instance);

			return instance.object;
		},

		onChange: (context, instance, previous) => {

			if(asked.changed(instance, previous))
				command.start(context, instance);
		},

		onDestroy: (context, instance) => {

			instance.object.token++;

			if(instance.object.controller != null)
				try { instance.object.controller.abort(); } catch(error) { }
		},

		start: (context, instance) => asked.restart(context, instance, (token, revision) => {

			let data = instance.data, object = instance.object, record = instance.record, available = command.available();

			if(typeof data.command !== "string" || data.command === "")
				return ace.setState(context, record, { revision, available });

			if(!available)
				return ace.setState(context, record, { revision, available, status: "failed", error: "unavailable" });

			ace.setState(context, record, { revision, available, status: "pending" });

			let began = asked.now(), controller = typeof root.AbortController === "function" ? new root.AbortController() : null;

			object.controller = controller;

			Promise.resolve().then(() => root.aceHost.command({
				command: data.command, args: Array.isArray(data.args) ? data.args : undefined, cwd: data.cwd, env: isObject(data.env) ? data.env : { },
				stdin: typeof data.stdin === "string" ? data.stdin : undefined, timeout: data.timeout != null ? data.timeout : 60,
				encoding: data.encoding === "base64" ? "base64" : "text", signal: controller != null ? controller.signal : undefined
			})).then(answer => {

				if(object.token !== token)
					return;

				let result = { stdout: String(answer.stdout || ""), stderr: String(answer.stderr || ""), code: answer.code != null ? answer.code : 0 };

				if(answer.signal)
					result.signal = answer.signal;

				if(answer.truncated)
					result.truncated = true;

				ace.setState(context, record, { status: "complete", elapsed: +((asked.now() - began) / 1000).toFixed(3), result });

			}).catch(error => {

				if(object.token === token)
					ace.setState(context, record, { status: "failed", elapsed: +((asked.now() - began) / 1000).toFixed(3), error: String(error && (error.code || error.message) || error) });
			});
		})
	};

	// ---------------------------------------------------------------- packs: layouts for compact messages (ACE Liberty 2.3.33)

	const SIZES = { B: [1, "Uint8", 0, 255], b: [1, "Int8", -128, 127], H: [2, "Uint16", 0, 65535], h: [2, "Int16", -32768, 32767], I: [4, "Uint32", 0, 4294967295], i: [4, "Int32", -2147483648, 2147483647] };

	const layout = format => {

		if(!Array.isArray(format))
			throw new Error("format is not a list");

		return format.map((item, place) => {

			if(Array.isArray(item)) {

				if(place !== format.length - 1)
					throw new Error("a record is only the last item");

				return { record: layout(item) };
			}

			let match = /^(?:([BbHhIi])(?:\/([0-9.]+))?|([fd?sy]))$/.exec(String(item));

			if(match == null)
				throw new Error("unknown format " + item);

			return match[3] != null ? { type: match[3] } : { type: match[1], divide: match[2] != null ? +match[2] : 1 };
		});
	};

	const pack = {

		write: (tag, format, values) => {

			let items = layout(format), parts = [new Uint8Array([tag])], at = 0;

			const put = (size, write) => { let chunk = new Uint8Array(size); write(new DataView(chunk.buffer)); parts.push(chunk); };

			const run = list => list.forEach(item => {

				if(item.record != null) {

					while(at < values.length)
						run(item.record);

					return;
				}

				if(at >= values.length)
					throw new Error("too few values");

				let value = values[at++];

				if(item.type === "f") put(4, view => view.setFloat32(0, +value));
				else if(item.type === "d") put(8, view => view.setFloat64(0, +value));
				else if(item.type === "?") put(1, view => view.setUint8(0, value ? 1 : 0));
				else if(item.type === "s" || item.type === "y") {

					let bytes = item.type === "s" ? new TextEncoder().encode(String(value)) : asked.bytes(String(value));

					if(bytes.length > 65535)
						throw new Error("too long");

					put(2, view => view.setUint16(0, bytes.length));
					parts.push(bytes);

				} else {

					let [size, name, low, high] = SIZES[item.type], number = Math.round(+value * item.divide);

					if(typeof value !== "number" || !Number.isFinite(number) || number < low || number > high)
						throw new Error("does not fit " + item.type);

					put(size, view => view["set" + name](0, number));
				}
			});

			run(items);

			if(at !== values.length)
				throw new Error("too many values");

			let total = parts.reduce((sum, part) => sum + part.length, 0), out = new Uint8Array(total), place = 0;

			parts.forEach(part => { out.set(part, place); place += part.length; });

			return out;
		},

		read: (bytes, format) => {

			let items = layout(format), view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), at = 1, out = [];

			const take = size => { if(at + size > bytes.length) throw new Error("short"); let place = at; at += size; return place; };

			const run = list => list.forEach(item => {

				if(item.record != null) {

					while(at < bytes.length)
						run(item.record);

					return;
				}

				if(item.type === "f") out.push(view.getFloat32(take(4)));
				else if(item.type === "d") out.push(view.getFloat64(take(8)));
				else if(item.type === "?") out.push(view.getUint8(take(1)) !== 0);
				else if(item.type === "s" || item.type === "y") {

					let size = view.getUint16(take(2)), place = take(size), part = bytes.subarray(place, place + size);

					out.push(item.type === "s" ? new TextDecoder().decode(part) : asked.base64(part));

				} else {

					let [size, name] = SIZES[item.type];

					out.push(view["get" + name](take(size)) / item.divide);
				}
			});

			run(items);

			return out;
		}
	};

	// ---------------------------------------------------------------- socket

	const socket = {

		type: "socket",

		available: transport => socket.isDevice(transport) ? socket.deviceApi(transport) : transport === "websocket" ? typeof root.WebSocket === "function" :
			transport === "peer" ? typeof root.WebSocket === "function" && typeof root.RTCPeerConnection === "function" :
			root.aceHost != null && typeof root.aceHost.connect === "function",

		onCreate: (context, instance) => {

			instance.object = {
				token: 0, ws: null, status: null, seq: 0, inbox: [], acked: 0, sent: 0, refused: 0, dropped: 0, lost: 0, attempts: 0, error: null, code: null, reason: null,
				protocol: null, latency: null, ignored: null, timers: { }, handled: new Set(), refusedKeys: new Set(), seen: new Map(), lastRecv: 0, pingAt: 0, dirty: true,
				self: null, peers: new Map(), local: { }, streams: { }, levels: { }, analysers: { }, revision: 0, opened: false, tags: null, tagsKey: "", lastQueued: 0
			};

			socket.connect(context, instance);

			return instance.object;
		},

		onChange: (context, instance, previous) => {

			if(asked.changed(instance, previous))
				socket.connect(context, instance);
		},

		onDestroy: (context, instance) => socket.close(context, instance, 1000),

		transport: instance => instance.data.transport || (instance.record.type === "serial" ? "serial" : "websocket"),

		peerMode: instance => socket.transport(instance) === "peer",

		/* the packs by tag, as the data names them */
		packs: instance => {

			let object = instance.object, key = JSON.stringify(instance.data.packs || { });

			if(object.tagsKey !== key) {

				object.tagsKey = key;
				object.tags = { };

				Object.keys(isObject(instance.data.packs) ? instance.data.packs : { }).forEach(name => {

					let one = instance.data.packs[name];

					if(isObject(one) && Number.isInteger(one.tag) && one.tag >= 0 && one.tag <= 255)
						object.tags[one.tag] = { name, tag: one.tag, format: one.format };
				});
			}

			return object.tags;
		},

		hasStreams: instance => Array.isArray(instance.data.streams) && instance.data.streams.length > 0,

		// everything the state says is made from what the object holds, whole, each time it changes (so that what no longer applies is gone)
		publish: (context, instance) => {

			let object = instance.object, data = instance.data, transport = socket.transport(instance), state = { available: socket.available(transport), revision: object.revision };

			if(object.status != null) state.status = object.status;
			if(object.error != null) state.error = object.error;
			if(object.code != null) state.code = object.code;
			if(object.reason != null) state.reason = object.reason;
			if(object.protocol) state.protocol = object.protocol;
			if(object.latency != null) state.latency = object.latency;
			if(object.ignored != null) state.ignored = object.ignored;

			state.attempts = object.attempts;
			state.sent = object.sent;
			state.refused = object.refused;
			state.dropped = object.dropped;
			state.lost = object.lost;
			state.inbox = object.inbox.slice();
			state.queued = socket.queued(object);
			if(!socket.isDevice(transport))
				state.delivery = transport === "peer" ? ["reliable", "unreliable"] : transport === "udp" ? ["unreliable"] : ["reliable"];

			if(object.device != null) state.device = object.device;
			if(object.services != null) state.services = object.services;

			if(transport === "peer" || transport === "udp")
				state.maxMessage = 1200;

			if(Array.isArray(data.streams)) {

				let streams = [];

				data.streams.forEach(entry => {

					if(!isObject(entry) || typeof entry.name !== "string")
						return;

					// what is sent is kept under ">name", what is received under "name@peer" (and "<name" before any has come)
					let sending = entry.direction !== "receive", keys = sending ? [">" + entry.name] : Object.keys(object.streams).filter(key => key.startsWith(entry.name + "@"));

					if(keys.length === 0)
						keys = [sending ? ">" + entry.name : "<" + entry.name];

					keys.forEach(key => streams.push(Object.assign({ name: key.replace(/^[<>]/, ""), status: "waiting" }, object.streams[key] || { }, { level: +(object.levels[key] || 0).toFixed(3) })));
				});

				state.streams = streams;
			}

			if(transport === "peer") {

				state.peers = Array.from(object.peers.entries()).map(([id, peer]) => ({ id, status: peer.status }));

				if(object.self != null)
					state.self = object.self;
			}

			ace.clearState(context, instance.record);
			ace.setState(context, instance.record, state);
			object.dirty = false;
		},

		queued: object => {

			let total = object.ws != null && object.ws.bufferedAmount != null ? object.ws.bufferedAmount : 0;

			object.peers.forEach(peer => {

				[peer.rel, peer.unrel].forEach(channel => { if(channel != null && channel.bufferedAmount != null) total += channel.bufferedAmount; });
			});

			return total;
		},

		close: (context, instance, code) => {

			let object = instance.object;

			object.token++;

			Object.keys(object.timers).forEach(name => { root.clearTimeout(object.timers[name]); root.clearInterval(object.timers[name]); });
			object.timers = { };

			let ws = object.ws;

			object.ws = null;

			if(ws != null) {

				ws.onopen = ws.onmessage = ws.onerror = ws.onclose = null;

				try { ws.close(code || 1000); } catch(error) { }
			}

			object.peers.forEach((peer, id) => socket.dropPeer(context, instance, id, true));
			object.peers.clear();

			Object.keys(object.local).forEach(name => { try { object.local[name].getTracks().forEach(track => track.stop()); } catch(error) { } });
			object.local = { };

			let base = "stream:" + instance.path.slice(0, -1).join(".") + "#";

			Object.keys(object.streams).forEach(name => {

				if(name.indexOf("@") > 0) {

					ace.streams.set(base + name, null);
					ace.streams.set(base + name.split("@")[0], null);
				}
			});

			if(object.actx != null) { try { object.actx.close(); } catch(error) { } object.actx = null; }

			object.streams = { };
			object.levels = { };
			object.analysers = { };
		},

		connect: (context, instance) => {

			let object = instance.object, data = instance.data, transport = socket.transport(instance);

			socket.close(context, instance, 1000);

			object.revision = data.revision != null ? data.revision : 0;
			object.status = null;
			object.error = object.code = object.reason = object.protocol = object.latency = object.ignored = null;
			object.attempts = 0;
			object.opened = false;
			object.dirty = true;

			object.chosen = null;
			object.device = null;
			object.services = null;

			if(data.enabled === false || (!socket.isDevice(transport) && instance.record.type !== "serial" && (typeof data.url !== "string" || data.url === "")))
				return;

			if(!socket.available(transport)) {

				object.status = "failed";
				object.error = "unavailable";
				return;
			}

			if(socket.isDevice(transport))
				socket.device(context, instance);
			else if(transport === "tcp" || transport === "udp")
				socket.viaHost(context, instance);
			else
				socket.open(context, instance);
		},

		// a transport that only a program has (tcp, udp): the host makes the connection and gives back the same few things a WebSocket does
		viaHost: (context, instance) => {

			let object = instance.object, data = instance.data, token = object.token;

			object.status = "connecting";
			object.attempts++;
			object.dirty = true;

			let controller = typeof root.AbortController === "function" ? new root.AbortController() : null;

			Promise.resolve().then(() => root.aceHost.connect({
				url: data.url, transport: socket.transport(instance), framing: data.framing || "length", headers: data.headers || { },
				signal: controller != null ? controller.signal : undefined
			})).then(link => {

				if(object.token !== token)
					return link.close != null && link.close(1000, "");

				object.ws = { send: payload => link.send(payload), close: (code, reason) => link.close(code, reason), get bufferedAmount() { return link.bufferedAmount || 0; }, host: true };
				object.status = "open";
				object.attempts = 0;
				object.opened = true;
				object.lastRecv = asked.now();
				object.dirty = true;

				link.onmessage = payload => socket.receive(context, instance, payload, socket.transport(instance) === "udp" ? "unreliable" : "reliable");
				link.onclose = (code, reason) => { if(object.token === token) socket.ended(context, instance, code, reason); };
			}).catch(error => {

				if(object.token === token)
					socket.failed(context, instance, String(error && (error.code || error.message) || error));
			});
		},

		/* ---- serial (2.3.5): a device joined to the machine, as a link of the same few things a WebSocket has. The player chooses it (when they have acted); what is read is `receive`d
		   as it comes, what is written is given the message (for `to` and `op`). Each of the browser's APIs is the browser's own and not every browser has each. */
		devices: ["serial", "bluetooth", "usb", "hid", "midi"],

		isDevice: transport => socket.devices.indexOf(transport) >= 0,

		deviceApi: transport => {

			let navigator = root.navigator;

			if(navigator == null || root.isSecureContext === false)
				return false;

			return transport === "serial" ? navigator.serial != null : transport === "bluetooth" ? navigator.bluetooth != null : transport === "usb" ? navigator.usb != null :
				transport === "hid" ? navigator.hid != null : transport === "midi" ? typeof navigator.requestMIDIAccess === "function" : false;
		},

		/* the reason a device would not open, in the words of the specification */
		deviceError: (error, transport) => {

			let name = error != null ? error.name : "";

			if(name === "NotAllowedError" || name === "SecurityError")
				return "refused";

			if(name === "NotFoundError")
				return transport === "midi" ? "nodevice" : "refused";

			if(name === "NetworkError" || name === "InvalidStateError" || name === "NotReadableError")
				return "busy";

			return error != null && error.message ? String(error.message) : "failed";
		},

		hex: number => ("0000" + (number >>> 0).toString(16)).slice(-4),

		bytesOf: view => view instanceof Uint8Array ? view : view != null && view.buffer != null ? new Uint8Array(view.buffer, view.byteOffset, view.byteLength) : new Uint8Array(view),

		/* a request that the machine makes of the player waits for the player to have acted */
		acted: (then) => {

			let activation = root.navigator != null ? root.navigator.userActivation : null;

			if(activation == null || activation.isActive || root.document == null)
				return then();

			let go = () => {

				root.document.removeEventListener("pointerdown", go, true);
				root.document.removeEventListener("keydown", go, true);
				then();
			};

			root.document.addEventListener("pointerdown", go, true);
			root.document.addEventListener("keydown", go, true);
		},

		device: (context, instance) => {

			let object = instance.object, data = instance.data, token = object.token, transport = socket.transport(instance);

			object.status = object.chosen != null ? "connecting" : "choosing";
			object.attempts++;
			object.dirty = true;

			let options = isObject(data.options) ? data.options : { }, filters = (Array.isArray(data.filter) ? data.filter : []).filter(isObject);
			let live = () => object.token === token;

			let opened = (link, device, services) => {

				if(!live()) {

					try { link.close(1000, ""); } catch(error) { }
					return;
				}

				object.ws = Object.assign({ host: true, bufferedAmount: 0 }, link);
				object.device = device;
				object.services = services != null ? services : null;
				object.status = "open";
				object.attempts = 0;
				object.opened = true;
				object.error = object.code = object.reason = null;
				object.lastRecv = asked.now();
				object.dirty = true;
			};

			let lost = () => { if(live() && object.opened) { socket.ended(context, instance, 1000, "", true); object.error = "lost"; object.dirty = true; } };
			let take = (payload, from) => { if(live()) socket.receive(context, instance, payload, "reliable", from); };
			let fail = error => { if(live()) socket.failed(context, instance, socket.deviceError(error, transport)); };

			let run = async () => {

				if(transport === "serial") {

					let port = object.chosen || await root.navigator.serial.requestPort(filters.length > 0 ? { filters: filters.map(f => ({ usbVendorId: f.usbVendorId, usbProductId: f.usbProductId })) } : { });

					object.chosen = port;
					object.status = "connecting";
					object.dirty = true;

					await port.open({
						baudRate: options.baudRate || 9600, dataBits: options.dataBits || 8, stopBits: options.stopBits || 1, parity: options.parity || "none", flowControl: options.flowControl || "none"
					});

					let info = port.getInfo ? port.getInfo() : { }, writer = port.writable.getWriter(), reader = port.readable.getReader(), line = data.framing === "line", decoder = new TextDecoder(), pending = "", closing = false;
					let name = info.usbVendorId != null ? "usb " + socket.hex(info.usbVendorId) + ":" + socket.hex(info.usbProductId) : "serial port";

					opened({
						send: payload => writer.write(typeof payload === "string" ? new TextEncoder().encode(line ? payload + "\n" : payload) : payload),
						close: () => {

							closing = true;

							reader.cancel().catch(() => { }).then(() => { try { reader.releaseLock(); } catch(error) { } return writer.close().catch(() => { }); })
								.then(() => { try { writer.releaseLock(); } catch(error) { } return port.close(); }).catch(() => { });
						}
					}, { name, id: name });

					(async () => {

						try {

							for(;;) {

								let { value, done } = await reader.read();

								if(done || closing)
									break;

								if(!line) {

									take(value);
									continue;
								}

								pending += decoder.decode(value, { stream: true });

								let parts = pending.split("\n");

								pending = parts.pop();
								parts.forEach(part => { part = part.replace(/\r$/, ""); if(part !== "") take(part); });
							}

						} catch(error) { }

						if(!closing)
							lost();
					})();

					return;
				}

				if(transport === "midi") {

					let access = await root.navigator.requestMIDIAccess({ sysex: options.sysex === true }), names = filters.map(f => String(f.name || "").toLowerCase());
					let fits = port => names.length === 0 || names.some(n => n === "" || String(port.name).toLowerCase().indexOf(n) >= 0);
					let input = Array.from(access.inputs.values()).find(fits), output = Array.from(access.outputs.values()).find(fits);

					if(input == null && output == null)
						throw Object.assign(new Error("no port"), { name: "NotFoundError" });

					if(input != null)
						input.onmidimessage = event => take(new Uint8Array(event.data));

					access.onstatechange = event => { if(event.port && (event.port === input || event.port === output) && event.port.state === "disconnected") lost(); };

					let name = (input || output).name;

					opened({
						send: payload => { if(output != null && typeof payload !== "string") output.send(Array.from(payload)); },
						close: () => { if(input != null) input.onmidimessage = null; access.onstatechange = null; }
					}, { name, id: (input || output).id });

					return;
				}

				if(transport === "bluetooth") {

					let wants = filters.map(f => { let one = { }; if(f.name != null) one.name = f.name; if(f.namePrefix != null) one.namePrefix = f.namePrefix; if(Array.isArray(f.services)) one.services = f.services; return one; });
					let allowed = [];

					filters.forEach(f => (f.services || []).forEach(s => allowed.push(s)));
					(Array.isArray(options.optional) ? options.optional : []).forEach(s => allowed.push(s));

					let device = object.chosen || await root.navigator.bluetooth.requestDevice(wants.length > 0 ? { filters: wants, optionalServices: allowed } : { acceptAllDevices: true, optionalServices: allowed });

					object.chosen = device;
					object.status = "connecting";
					object.dirty = true;

					let server = await device.gatt.connect(), have = { }, found = [];

					for(let id of allowed) {

						try { have[id] = await server.getPrimaryService(id); found.push(String(id)); } catch(error) { }
					}

					let characteristic = async to => {

						let [service, name] = String(to).split("/"), held = have[service] || have[isNaN(+service) ? service : +service];

						if(held == null)
							throw new Error("not allowed");

						return held.getCharacteristic(isNaN(+name) ? name : +name);
					};

					device.addEventListener("gattserverdisconnected", lost);

					for(let entry of (Array.isArray(data.subscribe) ? data.subscribe : []).filter(isObject)) {

						try {

							let one = await characteristic(entry.service + "/" + entry.characteristic), from = entry.service + "/" + entry.characteristic;

							one.addEventListener("characteristicvaluechanged", event => take(new Uint8Array(socket.bytesOf(event.target.value)), from));
							await one.startNotifications();

						} catch(error) { }
					}

					opened({
						send: async (payload, message) => {

							let one = await characteristic(message.to);

							if(message.op === "read")
								take(new Uint8Array(socket.bytesOf(await one.readValue())), message.to);
							else
								await one.writeValue(typeof payload === "string" ? new TextEncoder().encode(payload) : payload);
						},
						close: () => { device.removeEventListener("gattserverdisconnected", lost); try { device.gatt.disconnect(); } catch(error) { } }
					}, { name: device.name || "", id: device.id }, found);

					return;
				}

				if(transport === "usb") {

					let device = object.chosen || await root.navigator.usb.requestDevice({ filters: filters.map(f => ({ vendorId: f.vendorId, productId: f.productId, classCode: f.classCode })) });

					object.chosen = device;
					object.status = "connecting";
					object.dirty = true;

					await device.open();
					await device.selectConfiguration(options.configuration || 1);
					await device.claimInterface(options.interface || 0);

					let closing = false, inEndpoint = options.in, outEndpoint = options.out;

					if(inEndpoint != null)
						(async () => {

							try {

								while(!closing && live()) {

									let result = await device.transferIn(inEndpoint, 64);

									if(result.data != null && result.data.byteLength > 0)
										take(new Uint8Array(socket.bytesOf(result.data)), "endpoint:" + inEndpoint);
								}

							} catch(error) { }

							if(!closing)
								lost();
						})();

					opened({
						send: async (payload, message) => {

							let to = message.to != null ? Number(String(message.to).replace(/^endpoint:/, "")) : outEndpoint;

							await device.transferOut(to, typeof payload === "string" ? new TextEncoder().encode(payload) : payload);
						},
						close: () => { closing = true; device.close().catch(() => { }); }
					}, { name: device.productName || "", id: String(device.serialNumber || socket.hex(device.vendorId) + ":" + socket.hex(device.productId)) });

					return;
				}

				if(transport === "hid") {

					let device = object.chosen || (await root.navigator.hid.requestDevice({ filters: filters.map(f => ({ vendorId: f.vendorId, productId: f.productId, usagePage: f.usagePage, usage: f.usage })) }))[0];

					if(device == null)
						throw Object.assign(new Error("none chosen"), { name: "NotFoundError" });

					object.chosen = device;
					object.status = "connecting";
					object.dirty = true;

					if(!device.opened)
						await device.open();

					let report = event => take(new Uint8Array(socket.bytesOf(event.data)), "report:" + event.reportId);

					device.addEventListener("inputreport", report);

					opened({
						send: async (payload, message) => {

							let [kind, number] = String(message.to || "report:0").split(":"), id = Number(number) || 0;

							if(message.op === "read")
								take(new Uint8Array(socket.bytesOf(await device.receiveFeatureReport(id))), message.to);
							else if(kind === "feature")
								await device.sendFeatureReport(id, typeof payload === "string" ? new TextEncoder().encode(payload) : payload);
							else
								await device.sendReport(id, typeof payload === "string" ? new TextEncoder().encode(payload) : payload);
						},
						close: () => { device.removeEventListener("inputreport", report); device.close().catch(() => { }); }
					}, { name: device.productName || "", id: socket.hex(device.vendorId) + ":" + socket.hex(device.productId) });

					return;
				}
			};

			/* (the player has to have acted before the machine will show its list; a reconnect to the device already chosen needs no asking) */
			let begin = () => { if(live()) run().catch(fail); };

			if(object.chosen != null)
				begin();
			else
				socket.acted(begin);
		},

		open: (context, instance) => {

			let object = instance.object, data = instance.data, token = object.token, transport = socket.transport(instance), ws;

			object.status = "connecting";
			object.attempts++;
			object.dirty = true;

			let headers = Object.keys(isObject(data.headers) ? data.headers : { });

			object.ignored = headers.length > 0 ? headers : null;

			try {

				let address = String(data.url).replace(/^http/i, "ws");

				ws = Array.isArray(data.protocols) && data.protocols.length > 0 ? new root.WebSocket(address, data.protocols) : new root.WebSocket(address);

			} catch(error) {

				return socket.failed(context, instance, error != null && error.name === "SecurityError" ? "refused" : "invalid");
			}

			ws.binaryType = "arraybuffer";
			object.ws = ws;

			ws.onopen = () => {

				if(object.token !== token)
					return;

				object.status = "open";
				object.attempts = 0;
				object.opened = true;
				object.error = object.code = object.reason = null;
				object.protocol = ws.protocol || null;
				object.lastRecv = asked.now();
				object.dirty = true;

				if(data.heartbeat > 0) {

					object.timers.beat = root.setInterval(() => {

						if(object.token !== token || object.ws !== ws || ws.readyState !== 1)
							return;

						if(asked.now() - object.lastRecv > data.heartbeat * 3000)
							return ws.close(4000, "no answer");

						object.pingAt = asked.now();

						try { ws.send(""); } catch(error) { }
					}, data.heartbeat * 1000);
				}

				if(transport === "peer")
					socket.join(context, instance);
			};

			ws.onmessage = event => {

				if(object.token === token)
					socket.receive(context, instance, event.data, "reliable");
			};

			ws.onclose = event => {

				if(object.token !== token)
					return;

				if(!object.opened)
					socket.failed(context, instance, "network", event.code);
				else
					socket.ended(context, instance, event.code, event.reason, event.wasClean);
			};
		},

		failed: (context, instance, error, code) => {

			let object = instance.object;

			Object.keys(object.timers).forEach(name => root.clearInterval(object.timers[name]));
			object.status = "failed";
			object.error = error;

			if(code != null)
				object.code = code;

			object.ws = null;
			object.dirty = true;
			socket.again(context, instance);
		},

		ended: (context, instance, code, reason, clean) => {

			let object = instance.object;

			object.status = "closed";
			object.code = code != null ? code : 1006;
			object.reason = reason || "";

			if(clean === false || code === 1006)
				object.error = "network";

			object.ws = null;
			object.opened = false;
			object.dirty = true;

			Object.keys(object.timers).forEach(name => root.clearInterval(object.timers[name]));
			object.peers.forEach((peer, id) => socket.dropPeer(context, instance, id, true));
			object.peers.clear();
			socket.again(context, instance);
		},

		// the wish to try again (`reconnect`): after a while, and a longer while each time
		again: (context, instance) => {

			let object = instance.object, data = instance.data, token = object.token, wish = data.reconnect;

			if(!isObject(wish) || data.enabled === false || (wish.max > 0 && object.attempts >= wish.max))
				return;

			let delay = Math.min(30, (wish.delay != null ? wish.delay : 1) * Math.pow(wish.backoff != null ? wish.backoff : 2, Math.max(0, object.attempts - 1)));

			object.status = "waiting";
			object.dirty = true;
			object.timers.again = root.setTimeout(() => {

				if(object.token !== token)
					return;

				if(socket.isDevice(socket.transport(instance)))
					socket.device(context, instance);
				else if(socket.transport(instance) === "tcp" || socket.transport(instance) === "udp")
					socket.viaHost(context, instance);
				else
					socket.open(context, instance);
			}, delay * 1000);
		},

		// ---- what arrives
		push: (context, instance, entry) => {

			let object = instance.object, limit = instance.data.inboxLimit != null ? instance.data.inboxLimit : 256;

			entry.seq = ++object.seq;
			entry.at = +(context.meta.elapsed || 0).toFixed(4);
			object.inbox.push(entry);

			while(object.inbox.length > limit) {

				object.inbox.shift();
				object.dropped++;
			}

			object.dirty = true;
		},

		receive: (context, instance, payload, delivery, from) => {

			let object = instance.object, data = instance.data;

			object.lastRecv = asked.now();

			if(typeof payload === "string") {

				// in peer mode what arrives over the socket itself is signalling
				if(from == null && socket.peerMode(instance) && payload !== "") {

					try { socket.onSignal(context, instance, JSON.parse(payload)); } catch(error) { }

					return;
				}

				// an empty text is the runtime's own ping and its answer
				if(payload === "") {

					if(object.pingAt > 0) {

						object.latency = +((asked.now() - object.pingAt) / 1000).toFixed(4);
						object.pingAt = 0;
						object.dirty = true;
					}

					return;
				}

				let entry = { kind: "text", data: payload, delivery };

				if(!(isObject(data.receive) && data.receive.json === false) && /^\s*[\[{]/.test(payload)) {

					try { entry = { kind: "json", data: JSON.parse(payload), delivery }; } catch(error) { }
				}

				if(from != null)
					entry.from = from;

				return socket.push(context, instance, entry);
			}

			let bytes = payload instanceof Uint8Array ? payload : new Uint8Array(payload);

			if(bytes.length === 0)
				return;

			if(socket.hasStreams(instance) && !socket.peerMode(instance)) {

				if(bytes[0] === 1) {

					// a chunk of a stream: this engine has no way to play one that comes this way, and says so
					(data.streams || []).forEach(entry => {

						if(isObject(entry) && entry.direction === "receive" && typeof entry.name === "string")
							object.streams["<" + entry.name] = { status: "unsupported" };
					});

					object.dirty = true;
					return;
				}

				bytes = bytes.subarray(1);

				if(bytes.length === 0)
					return;
			}

			let tag = socket.packs(instance)[bytes[0]], entry;

			if(tag != null) {

				try {

					entry = { kind: "packed", pack: tag.name, data: pack.read(bytes, tag.format), delivery };

				} catch(error) {

					object.dropped++;
					object.dirty = true;
					return;
				}

			} else
				entry = { kind: "binary", data: asked.base64(bytes), delivery };

			if(from != null)
				entry.from = from;

			socket.push(context, instance, entry);
		},

		// ---- what goes out, and the rest of what a frame does
		wire: (instance, message, mux) => {

			let kind = message.kind || "text";

			if(kind === "text")
				return typeof message.data === "string" ? message.data : String(message.data);

			if(kind === "json")
				return JSON.stringify(message.data);

			let bytes;

			if(kind === "binary")
				bytes = asked.bytes(String(message.data));
			else if(kind === "packed") {

				let named = Object.values(socket.packs(instance)).find(one => one.name === message.pack);

				if(named == null)
					throw new Error("no such pack");

				bytes = pack.write(named.tag, named.format, Array.isArray(message.data) ? message.data : [message.data]);

			} else
				throw new Error("unknown kind");

			if(mux) {

				let framed = new Uint8Array(bytes.length + 1);

				framed.set(bytes, 1);
				bytes = framed;
			}

			return bytes;
		},

		onUpdate: (context, instance) => {

			let object = instance.object, data = instance.data, transport = socket.transport(instance), peer = transport === "peer";

			// acknowledged messages go
			let ack = Number.isInteger(data.ack) ? data.ack : 0;

			if(ack > object.acked) {

				object.acked = ack;
				object.inbox = object.inbox.filter(entry => entry.seq > ack);
				object.dirty = true;
			}

			// the outbox
			let list = Array.isArray(data.outbox) ? data.outbox : [], waiting = [], before = -Infinity, now = asked.now(), live = new Set();
			let open = object.status === "open" && object.ws != null && (object.ws.host === true || object.ws.readyState === 1);

			list.forEach((message, place) => {

				if(!isObject(message) || typeof message.id !== "number")
					return;

				let id = message.id, key = place + ":" + id;

				live.add(id);

				if(id <= before) {

					if(!object.refusedKeys.has(key)) {

						object.refusedKeys.add(key);
						object.refused++;
						object.dirty = true;
					}

					before = id;
					return;
				}

				before = id;

				if(id > object.sent && !object.handled.has(id))
					waiting.push(message);
			});

			object.handled.forEach(id => { if(!live.has(id)) object.handled.delete(id); });
			object.refusedKeys.forEach(key => { if(!live.has(+key.split(":")[1])) object.refusedKeys.delete(key); });
			object.seen.forEach((at, id) => { if(!live.has(id)) object.seen.delete(id); });

			if(waiting.length > 0) {

				let lastOfKey = { }, unreliable = message => message.delivery === "unreliable";

				waiting.forEach(message => { if(unreliable(message) && message.key != null) lastOfKey[message.key] = message.id; });

				for(let place = 0; place < waiting.length; place++) {

					let message = waiting[place], id = message.id;

					if(!object.seen.has(id))
						object.seen.set(id, now);

					if(unreliable(message) && message.key != null && lastOfKey[message.key] !== id) {

						object.handled.add(id);
						object.lost++;
						object.dirty = true;
						continue;
					}

					let congested = object.ws != null && (object.ws.bufferedAmount || 0) > 4 * 1024 * 1024;

					if(!open || congested) {

						if(unreliable(message) && message.ttl != null && (now - object.seen.get(id)) / 1000 > message.ttl) {

							object.handled.add(id);
							object.lost++;
							object.dirty = true;
							continue;
						}

						// a reliable message that cannot go holds those after it (they go in order); unreliable ones wait on their own
						if(!unreliable(message))
							break;

						continue;
					}

					let payload;

					try {

						payload = socket.wire(instance, message, socket.hasStreams(instance) && !peer);

						if(transport === "udp" && !unreliable(message))
							throw new Error("udp has no reliable delivery");

						if((peer || transport === "udp") && unreliable(message) && (typeof payload === "string" ? new TextEncoder().encode(payload).length : payload.length) > 1200)
							throw new Error("too long for a datagram");

					} catch(error) {

						object.handled.add(id);
						object.refused++;
						object.dirty = true;
						continue;
					}

					try {

						if(peer)
							object.peers.forEach(one => {

								let channel = unreliable(message) ? one.unrel : one.rel;

								if(channel != null && channel.readyState === "open")
									channel.send(payload);
							});
						else
							object.ws.send(payload, message);

					} catch(error) {

						object.handled.add(id);
						object.refused++;
						object.dirty = true;
						continue;
					}

					object.sent = Math.max(object.sent, id);
					object.seen.delete(id);
					object.dirty = true;
				}
			}

			// sound: how loud
			if(peer && now - (object.levelAt || 0) > 100) {

				object.levelAt = now;
				socket.levels(object);
			}

			let queued = socket.queued(object);

			if(queued !== object.lastQueued) {

				object.lastQueued = queued;
				object.dirty = true;
			}

			if(object.dirty)
				socket.publish(context, instance);
		},

		levels: object => {

			let changed = false;

			Object.keys(object.analysers).forEach(name => {

				let one = object.analysers[name], samples = one.samples;

				one.node.getByteTimeDomainData(samples);

				let sum = 0;

				for(let i = 0; i < samples.length; i++) {

					let sample = (samples[i] - 128) / 128;

					sum += sample * sample;
				}

				let level = Math.min(1, Math.sqrt(sum / samples.length) * 3);

				if(Math.abs(level - (object.levels[name] || 0)) > 0.02) {

					object.levels[name] = level;
					changed = true;
				}
			});

			if(changed)
				object.dirty = true;
		},

		// ---- peers (WebRTC), the signalling going over the socket itself
		signal: (instance, message) => {

			let object = instance.object;

			if(object.ws != null && object.ws.readyState === 1)
				object.ws.send(JSON.stringify(Object.assign({ room: instance.data.room, from: object.self }, message)));
		},

		attachLevel: (instance, name, stream) => {

			let object = instance.object;

			if(stream.getAudioTracks().length === 0 || typeof root.AudioContext !== "function")
				return;

			try {

				object.actx = object.actx || new root.AudioContext();

				let node = object.actx.createAnalyser();

				node.fftSize = 512;
				object.actx.createMediaStreamSource(stream).connect(node);
				object.analysers[name] = { node, samples: new Uint8Array(node.fftSize) };

			} catch(error) { }
		},

		sizeOf: stream => {

			let track = stream.getVideoTracks()[0], settings = track != null && track.getSettings != null ? track.getSettings() : null;

			return settings != null && settings.width ? [settings.width, settings.height] : null;
		},

		// the streams to send are made ready first, so that every connection is offered them from the start
		join: async (context, instance) => {

			let object = instance.object, data = instance.data, token = object.token, md = root.navigator != null ? root.navigator.mediaDevices : null;

			for(let entry of (Array.isArray(data.streams) ? data.streams : [])) {

				if(!isObject(entry) || typeof entry.name !== "string")
					continue;

				if(entry.direction === "receive") {

					object.streams["<" + entry.name] = object.streams["<" + entry.name] || { status: "waiting" };
					continue;
				}

				let size = Array.isArray(entry.size) ? entry.size : [640, 360], fps = entry.fps || 24, source = entry.source;

				try {

					if(md == null || (source !== "microphone" && source !== "camera" && source !== "screen"))
						throw Object.assign(new Error("unsupported"), { name: "NotSupportedError" });

					let stream = source === "screen" ? await md.getDisplayMedia({ video: true }) :
						await md.getUserMedia(entry.kind === "audio" ? { audio: true } : { video: { width: { ideal: size[0] }, height: { ideal: size[1] }, frameRate: { ideal: fps } } });

					if(object.token !== token) {

						stream.getTracks().forEach(track => track.stop());
						return;
					}

					object.local[entry.name] = stream;
					object.streams[">" + entry.name] = { status: "live" };

					if(socket.sizeOf(stream) != null)
						object.streams[">" + entry.name].size = socket.sizeOf(stream);

					socket.attachLevel(instance, ">" + entry.name, stream);

				} catch(error) {

					object.streams[">" + entry.name] = { status: error != null && (error.name === "NotAllowedError" || error.name === "SecurityError") ? "denied" : "unsupported" };
				}
			}

			object.dirty = true;

			if(object.token === token)
				socket.signal(instance, { t: "join" });
		},

		controlTracks: (instance, peer) => {

			let map = { };

			peer.senders.forEach((name, trackId) => { map[trackId] = name; });

			if(peer.rel != null && peer.rel.readyState === "open" && peer.senders.size > 0)
				peer.rel.send("\u0001ace:" + JSON.stringify({ tracks: map }));
		},

		bindTracks: (context, instance, id) => {

			let object = instance.object, peer = object.peers.get(id), base = "stream:" + instance.path.slice(0, -1).join(".") + "#";

			if(peer == null)
				return;

			peer.incoming.forEach((track, trackId) => {

				let name = peer.names[trackId];

				if(name == null || peer.bound.has(trackId))
					return;

				peer.bound.add(trackId);

				let stream = new root.MediaStream([track]), key = name + "@" + id;

				ace.streams.set(base + key, stream);
				ace.streams.set(base + name, stream);
				delete object.streams["<" + name];
				object.streams[key] = { status: "live" };

				if(socket.sizeOf(stream) != null)
					object.streams[key].size = socket.sizeOf(stream);

				socket.attachLevel(instance, key, stream);
				track.onended = () => { object.streams[key] = { status: "ended" }; object.dirty = true; };
				object.dirty = true;
			});
		},

		makePeer: (context, instance, id) => {

			let object = instance.object, data = instance.data, existing = object.peers.get(id);

			if(existing != null && existing.pc != null)
				return existing;

			let pc = new root.RTCPeerConnection({ iceServers: Array.isArray(data.ice) ? data.ice.map(one => typeof one === "string" ? { urls: one } : one) : [] });
			let peer = existing || { status: "connecting" };

			Object.assign(peer, { pc, senders: new Map(), incoming: new Map(), names: { }, bound: new Set() });
			object.peers.set(id, peer);

			peer.rel = pc.createDataChannel("rel", { negotiated: true, id: 0 });
			peer.unrel = pc.createDataChannel("unrel", { negotiated: true, id: 1, ordered: false, maxRetransmits: 0 });

			[peer.rel, peer.unrel].forEach(channel => {

				channel.binaryType = "arraybuffer";
				channel.onmessage = event => {

					if(typeof event.data === "string" && event.data.startsWith("\u0001ace:")) {

						try { Object.assign(peer.names, JSON.parse(event.data.slice(5)).tracks || { }); } catch(error) { }

						return socket.bindTracks(context, instance, id);
					}

					socket.receive(context, instance, event.data, channel === peer.rel ? "reliable" : "unreliable", id);
				};
			});

			peer.rel.onopen = () => {

				peer.status = "open";
				object.dirty = true;
				socket.controlTracks(instance, peer);
			};

			peer.rel.onclose = () => { if(peer.status !== "closed" && object.peers.get(id) === peer) { peer.status = "closed"; object.dirty = true; } };

			pc.onicecandidate = event => { if(event.candidate != null) socket.signal(instance, { t: "candidate", to: id, candidate: event.candidate }); };
			pc.ontrack = event => { peer.incoming.set(event.streams[0] != null ? event.streams[0].id : event.track.id, event.track); socket.bindTracks(context, instance, id); };
			pc.onconnectionstatechange = () => {

				if(pc.connectionState === "failed" || pc.connectionState === "closed") {

					peer.status = "closed";
					object.dirty = true;
				}
			};

			// what is sent to every connection
			Object.keys(object.local).forEach(name => object.local[name].getTracks().forEach(track => {

				pc.addTrack(track, object.local[name]);
				peer.senders.set(object.local[name].id, name);       // (the other end knows the stream by this, which is the one name that crosses the wire)
			}));

			object.dirty = true;

			return peer;
		},

		dropPeer: (context, instance, id, quiet) => {

			let object = instance.object, peer = object.peers.get(id), base = "stream:" + instance.path.slice(0, -1).join(".") + "#";

			if(peer == null)
				return;

			Object.keys(object.streams).filter(name => name.endsWith("@" + id)).forEach(name => {

				ace.streams.set(base + name, null);
				object.streams[name] = { status: "ended" };
			});

			try { if(peer.pc != null) peer.pc.close(); } catch(error) { }

			peer.status = "closed";

			if(!quiet) {

				object.peers.delete(id);
				object.dirty = true;
			}
		},

		onSignal: async (context, instance, message) => {

			let object = instance.object;

			try {

				if(message.t === "peers") {

					object.self = message.self != null ? String(message.self) : object.self;

					for(let id of (Array.isArray(message.peers) ? message.peers : [])) {

						id = String(id);

						let peer = socket.makePeer(context, instance, id), offer = await peer.pc.createOffer();

						await peer.pc.setLocalDescription(offer);
						socket.signal(instance, { t: "offer", to: id, sdp: offer.sdp });
					}

					object.dirty = true;

				} else if(message.t === "join" && message.from != null) {

					if(!object.peers.has(String(message.from)))
						object.peers.set(String(message.from), { status: "connecting", pc: null });

					object.dirty = true;

				} else if(message.t === "offer") {

					let id = String(message.from), peer = socket.makePeer(context, instance, id);

					await peer.pc.setRemoteDescription({ type: "offer", sdp: message.sdp });

					let answer = await peer.pc.createAnswer();

					await peer.pc.setLocalDescription(answer);
					socket.signal(instance, { t: "answer", to: id, sdp: answer.sdp });

				} else if(message.t === "answer") {

					let peer = object.peers.get(String(message.from));

					if(peer != null && peer.pc != null)
						await peer.pc.setRemoteDescription({ type: "answer", sdp: message.sdp });

				} else if(message.t === "candidate") {

					let peer = object.peers.get(String(message.from));

					if(peer != null && peer.pc != null && message.candidate != null)
						await peer.pc.addIceCandidate(message.candidate);

				} else if(message.t === "leave") {

					socket.dropPeer(context, instance, String(message.from), false);
				}

			} catch(error) {

				object.error = String(error && error.message || error);
				object.dirty = true;
			}
		}
	};

	// ================================================================ the sun, the sky and the haze, as the document set them

	const environment = scene => {

		let sun = null, sky = null;

		scene.lights.forEach(light => {

			if(light instanceof BABYLON.DirectionalLight && sun == null)
				sun = light;

			if(light instanceof BABYLON.HemisphericLight && sky == null)
				sky = light;
		});

		let direction = sun != null ? (
			sun.getAbsoluteDirection != null ? sun.getAbsoluteDirection() : sun.direction
		).scale(-1).normalize() : new BABYLON.Vector3(0.3, 0.8, 0.4).normalize();

		return {
			sunDir: direction,
			sunColor: sun != null ? sun.diffuse.scale(sun.intensity) : new BABYLON.Color3(0, 0, 0),
			skyColor: sky != null ? sky.diffuse.scale(sky.intensity) : new BABYLON.Color3(0.3, 0.3, 0.3),
			fogColor: scene.fogColor,
			fogDensity: scene.fogMode === BABYLON.Scene.FOGMODE_EXP2 ? scene.fogDensity : 0
		};
	};

	// ================================================================ water

	/*

		The sea. One surface, seen from both sides.

		Above it, the colour comes from how deep the water is, which the shader
		reads from the same height image the terrain is made from: pale and clear
		over the shoals, deep where the floor falls away, with foam where it
		meets the land and rolling in over the shallows. Two or three layers of
		ripples drift different ways at different scales (the fine ones fade out
		with distance so that the far water does not shimmer), and the sky is
		reflected in them by Fresnel's rule, with a glitter of sun.

		Below it, looking up, there is a bright window of sky about the width
		Snell's law allows, and beyond it only the colour of the water.

		The surface is a coarse grid rather than one quad: depth is interpolated
		across each triangle, and over a very large one the error at the
		shoreline is larger than anything the shader can hide.

	*/
	const WATER_VERTEX = `
		precision highp float;
		attribute vec3 position;
		uniform mat4 world;
		uniform mat4 viewProjection;
		varying vec3 vWorld;
		void main(void) {
			vec4 w = world * vec4(position, 1.0);
			vWorld = w.xyz;
			gl_Position = viewProjection * w;
		}
	`;

	/* the maps beyond the first two: a sea can know the shores of as many islands as it has samplers for (the map `terrain`, `terrain2`, and `maps[0..3]`) */
	const WATER_MORE = [3, 4, 5, 6];

	const WATER_SOURCE = `
		precision highp float;
		precision highp sampler2D;
		varying vec3 vWorld;
		uniform vec3 camPos;
		uniform vec3 sunDir;
		uniform vec3 sunColor;
		uniform vec3 fogColor;
		uniform float fogDensity;
		uniform float time;
		uniform float level;
		uniform vec3 shallowColor;
		uniform vec3 deepColor;
		uniform vec3 underColor;
		uniform vec4 rect;
		uniform vec4 hinfo;
		uniform vec4 rect2;
		uniform vec4 hinfo2;
		uniform vec2 fadeA, fadeB;
		uniform float under;
		uniform sampler2D heightMap, heightMap2, normA, normB;
		uniform samplerCube sky;
		// MORE-DECLS

		float decode(vec2 texel) {
			return texture2D(heightMap, texel / hinfo.x).r * hinfo.z + hinfo.y;
		}

		float decode2(vec2 texel) {
			return texture2D(heightMap2, texel / hinfo2.x).r * hinfo2.z + hinfo2.y;
		}

		// the ground's height under a point, interpolated by hand (the 16 bits are in two channels); a second map covers a second island
		float elevAt(vec2 xz) {
			vec2 uv = vec2(0.5 + (xz.x - rect.x) / rect.z, 0.5 + (xz.y - rect.y) / rect.w);
			if (uv.x < 0.0 || uv.y < 0.0 || uv.x > 1.0 || uv.y > 1.0) {
				vec2 uw = vec2(0.5 + (xz.x - rect2.x) / rect2.z, 0.5 + (xz.y - rect2.y) / rect2.w);
				if (rect2.z <= 0.0 || uw.x < 0.0 || uw.y < 0.0 || uw.x > 1.0 || uw.y > 1.0) {
					// MORE-ELEV
					return hinfo.w;
				}
				vec2 q = uw * hinfo2.x - 0.5;
				vec2 j = floor(q);
				vec2 g = fract(q);
				float a2 = decode2(j + vec2(0.5, 0.5));
				float b2 = decode2(j + vec2(1.5, 0.5));
				float c2 = decode2(j + vec2(0.5, 1.5));
				float d2 = decode2(j + vec2(1.5, 1.5));
				return mix(mix(a2, b2, g.x), mix(c2, d2, g.x), g.y);
			}
			vec2 p = uv * hinfo.x - 0.5;
			vec2 i = floor(p);
			vec2 f = fract(p);
			float a = decode(i + vec2(0.5, 0.5));
			float b = decode(i + vec2(1.5, 0.5));
			float c = decode(i + vec2(0.5, 1.5));
			float d = decode(i + vec2(1.5, 1.5));
			return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
		}

		// how much of an island is to be seen from here (the ground itself fades out by the same rule, far off): 1 whole, 0 gone
		float seenAt(vec2 xz, float dist) {
			vec2 uv = vec2(0.5 + (xz.x - rect.x) / rect.z, 0.5 + (xz.y - rect.y) / rect.w);
			if (uv.x >= 0.0 && uv.y >= 0.0 && uv.x <= 1.0 && uv.y <= 1.0)
				return fadeA.y > fadeA.x ? 1.0 - smoothstep(fadeA.x, fadeA.y, dist) : 1.0;
			vec2 uw = vec2(0.5 + (xz.x - rect2.x) / rect2.z, 0.5 + (xz.y - rect2.y) / rect2.w);
			if (rect2.z > 0.0 && uw.x >= 0.0 && uw.y >= 0.0 && uw.x <= 1.0 && uw.y <= 1.0)
				return fadeB.y > fadeB.x ? 1.0 - smoothstep(fadeB.x, fadeB.y, dist) : 1.0;
			// MORE-SEEN
			return 1.0;
		}

		void main(void) {
			vec3 toEye = camPos - vWorld;
			float dist = length(toEye);
			vec3 V = toEye / dist;
			vec2 xz = vWorld.xz;

			// ripples: large swell, a middle layer going the other way, and fine ones that fade with distance
			vec2 s1 = texture2D(normA, xz * 0.011 + vec2(time * 0.010, time * 0.006)).xy * 2.0 - 1.0;
			vec2 s2 = texture2D(normB, xz * 0.037 + vec2(-time * 0.017, time * 0.012)).xy * 2.0 - 1.0;
			vec2 s3 = texture2D(normA, xz * 0.121 + vec2(time * 0.031, -time * 0.026)).xy * 2.0 - 1.0;
			float fine = 1.0 / (1.0 + dist * 0.006);
			float calm = 1.0 / (1.0 + dist * 0.0006);
			vec2 slope = (s1 * 0.5 + s2 * 0.34) * calm + s3 * 0.2 * fine;
			vec3 N = normalize(vec3(slope.x * 0.42, 1.0, slope.y * 0.42));

			vec3 col;
			float alpha = 1.0;

			if (camPos.y >= level) {
				// ---- from above
				float elev = elevAt(xz);
				float depth = level - elev;
				float seen = seenAt(xz, dist);

				if (under > 0.5) {

					// the sheet laid under the islands: open sea, where there is land that is fading out, so that what shows through it is sea
					if (depth > 0.12 || seen > 0.995) discard;
					depth = 70.0;

				} else {

					if (depth < -0.3) discard;

					// far off, the shoals and the surf of an island go with it
					depth = mix(70.0, depth, seen);
				}

				float shoal = 1.0 - exp(-max(depth, 0.0) * 0.07);
				vec3 body = mix(shallowColor, deepColor, shoal);

				float F = 0.02 + 0.98 * pow(1.0 - max(dot(N, V), 0.0), 5.0);
				F = mix(F, 0.02 + 0.98 * pow(1.0 - max(V.y, 0.0), 5.0), clamp(dist * 0.0004, 0.0, 1.0));
				vec3 R = reflect(-V, N);
				R.y = abs(R.y);
				vec3 refl = textureCube(sky, R).rgb;

				float sd = max(dot(R, sunDir), 0.0);
				vec3 glitter = vec3(1.0, 0.93, 0.78) * (pow(sd, 500.0) * 7.0 + pow(sd, 36.0) * 0.28) * length(sunColor) * 0.33;
				col = mix(body, refl, F) + glitter;

				// foam: right at the shore, and breakers rolling in across the shallows
				float shore = 1.0 - smoothstep(0.0, 0.9, depth);
				float lap = 0.5 + 0.5 * sin(depth * 1.9 - time * 1.1 + s1.x * 4.0 + s2.y * 2.0);
				float lacy = texture2D(normB, xz * 0.19 + vec2(time * 0.004, -time * 0.003)).x;
				float band = (1.0 - smoothstep(0.6, 3.4, depth)) * smoothstep(0.55, 0.9, lap * 0.75 + lacy * 0.5);
				float foam = clamp(shore * (0.55 + lacy * 0.6) + band * 0.65, 0.0, 1.0);
				col = mix(col, vec3(0.94, 0.97, 0.99), foam * 0.92);

				alpha = 1.0 - exp(-max(depth, 0.0) * 0.26);
				alpha = mix(alpha, 1.0, F);
				alpha = max(alpha, foam * 0.95);
				alpha *= smoothstep(-0.3, 0.12, depth);
			} else {
				// ---- from below: a window of sky, then only water
				if (under > 0.5) discard;
				vec3 up = -V;
				up.xz += slope * 0.35;
				up = normalize(up);
				float cosi = abs(up.y);
				float sini = sqrt(max(1.0 - cosi * cosi, 0.0));
				float sint = sini * 1.333;
				vec2 horiz = normalize(up.xz + vec2(1e-5));
				vec3 outDir = normalize(vec3(horiz.x * min(sint, 0.999), sqrt(max(1.0 - min(sint * sint, 0.998), 0.0)), horiz.y * min(sint, 0.999)));
				vec3 seen = textureCube(sky, outDir).rgb * vec3(0.55, 0.85, 1.0);
				float window = 1.0 - smoothstep(0.72, 0.78, sint);
				float ring = smoothstep(0.55, 0.75, sint) * (1.0 - smoothstep(0.75, 0.9, sint));
				col = mix(underColor * 0.9, seen, window) + vec3(0.1, 0.22, 0.3) * ring * 0.5;
				float sd = max(dot(outDir, sunDir), 0.0);
				col += vec3(1.0, 0.95, 0.8) * pow(sd, 260.0) * 3.0 * window;
			}

			float fog = 1.0 - exp(-pow(dist * fogDensity, 2.0));
			col = mix(col, fogColor, clamp(fog, 0.0, 1.0));
			gl_FragColor = vec4(col, alpha);
		}
	`;

	const WATER_FRAGMENT = WATER_SOURCE
		.replace("// MORE-DECLS", WATER_MORE.map(n => `
		uniform vec4 rect${n};
		uniform vec4 hinfo${n};
		uniform vec2 fade${n};
		uniform sampler2D heightMap${n};
		float decode${n}(vec2 texel) {
			return texture2D(heightMap${n}, texel / hinfo${n}.x).r * hinfo${n}.z + hinfo${n}.y;
		}`).join("\n"))
		.replace("// MORE-ELEV", WATER_MORE.map(n => `
					{
						vec2 u${n} = vec2(0.5 + (xz.x - rect${n}.x) / rect${n}.z, 0.5 + (xz.y - rect${n}.y) / rect${n}.w);
						if (rect${n}.z > 0.0 && u${n}.x >= 0.0 && u${n}.y >= 0.0 && u${n}.x <= 1.0 && u${n}.y <= 1.0) {
							vec2 q${n} = u${n} * hinfo${n}.x - 0.5;
							vec2 j${n} = floor(q${n});
							vec2 g${n} = fract(q${n});
							return mix(
								mix(decode${n}(j${n} + vec2(0.5, 0.5)), decode${n}(j${n} + vec2(1.5, 0.5)), g${n}.x),
								mix(decode${n}(j${n} + vec2(0.5, 1.5)), decode${n}(j${n} + vec2(1.5, 1.5)), g${n}.x), g${n}.y);
						}
					}`).join("\n"))
		.replace("// MORE-SEEN", WATER_MORE.map(n => `
			{
				vec2 u${n} = vec2(0.5 + (xz.x - rect${n}.x) / rect${n}.z, 0.5 + (xz.y - rect${n}.y) / rect${n}.w);
				if (rect${n}.z > 0.0 && u${n}.x >= 0.0 && u${n}.y >= 0.0 && u${n}.x <= 1.0 && u${n}.y <= 1.0)
					return fade${n}.y > fade${n}.x ? 1.0 - smoothstep(fade${n}.x, fade${n}.y, dist) : 1.0;
			}`).join("\n"));

	const water = {

		type: "water",

		onCreate: (context, instance) => {

			let scene = context.meta.scene;
			let data = instance.data;
			let node = H.nodeFor(context, instance.entity);
			let name = instance.path.join(".");

			if(BABYLON.Effect.ShadersStore.aceWaterVertexShader == null) {

				BABYLON.Effect.ShadersStore.aceWaterVertexShader = WATER_VERTEX;
				BABYLON.Effect.ShadersStore.aceWaterFragmentShader = WATER_FRAGMENT;
			}

			let size = Array.isArray(data.size) ? data.size : [40000, 40000];

			let mesh = BABYLON.MeshBuilder.CreateGround(name, {
				width: size[0], height: size[1],
				subdivisions: data.segments != null ? data.segments : 300
			}, scene);

			mesh.parent = node;
			mesh.isPickable = false;
			mesh.alphaIndex = 5;
			H.own(mesh, instance.entityKey);

			let material = new BABYLON.ShaderMaterial(
				name + ".material", scene,
				ace.shaders.use("ace.water", { vertex: "aceWater", fragment: "aceWater" }),
				{
					attributes: ["position"],
					uniforms: [
						"world", "viewProjection", "camPos", "sunDir", "sunColor", "fogColor",
						"fogDensity", "time", "level", "shallowColor", "deepColor", "underColor",
						"rect", "hinfo", "rect2", "hinfo2", "fadeA", "fadeB", "under"
					].concat(WATER_MORE.flatMap(n => ["rect" + n, "hinfo" + n, "fade" + n])),
					samplers: ["heightMap", "heightMap2", "normA", "normB", "sky"].concat(WATER_MORE.map(n => "heightMap" + n))
				}
			);

			ace.shaders.guard(material, "ace.water");
			material.backFaceCulling = false;
			material.disableDepthWrite = true;
			material.needAlphaBlending = () => true;
			mesh.material = material;
			material.setFloat("under", 0);

			let layers = isObject(data.layers) ? data.layers : { };
			let terrain = isObject(data.terrain) ? data.terrain : { };
			let owned = [];

			const bind = (sampler, url, repeat, nearest) => {

				let texture = new BABYLON.Texture(
					url, scene, nearest === true, true,
					nearest === true ? BABYLON.Texture.NEAREST_SAMPLINGMODE :
						BABYLON.Texture.TRILINEAR_SAMPLINGMODE
				);

				texture.wrapU = texture.wrapV = repeat ?
					BABYLON.Texture.WRAP_ADDRESSMODE : BABYLON.Texture.CLAMP_ADDRESSMODE;

				if(repeat)
					texture.anisotropicFilteringLevel = 4;

				owned.push(texture);
				material.setTexture(sampler, texture);
			};

			bind("normA", layers.a != null ? layers.a : "assets/content/resources/textures/water_nor.png", true);
			bind("normB", layers.b != null ? layers.b : "assets/content/resources/textures/water_nor2.png", true);
			/*

				The heights are given to the shader as numbers, not as the two
				bytes of a picture: a float texture sampled without blending is
				the same on every machine, which a picture read through the
				browser's image handling is not.

			*/
			let sized = [];
			const blank = sampler => {

				let placeholder = BABYLON.RawTexture.CreateRTexture(
					new Float32Array([0]), 1, 1, scene, false, false,
					BABYLON.Texture.NEAREST_SAMPLINGMODE, BABYLON.Constants.TEXTURETYPE_FLOAT
				);

				owned.push(placeholder);
				material.setTexture(sampler, placeholder);
			};

			const height = (sampler, url) => {

				blank(sampler);

				loadHeights([url], "rg16").then(decoded => {

					if(object.disposed)
						return;

					/* rows are turned over: row 0 of the image is the far edge, which is the top of the texture */
					let turned = new Float32Array(decoded.heights.length);

					for(let row = 0; row < decoded.height; row++)
						turned.set(decoded.heights.subarray(row * decoded.width, (row + 1) * decoded.width), (decoded.height - 1 - row) * decoded.width);

					let texture = BABYLON.RawTexture.CreateRTexture(
						turned, decoded.width, decoded.height, scene, false, false,
						BABYLON.Texture.NEAREST_SAMPLINGMODE, BABYLON.Constants.TEXTURETYPE_FLOAT
					);

					texture.wrapU = texture.wrapV = BABYLON.Texture.CLAMP_ADDRESSMODE;
					owned.push(texture);
					[material].concat((object.sheets || []).map(entry => entry.material)).forEach(each => each.setTexture(sampler, texture));
					sized.push(decoded.exact);
				}).catch(error => context.errors.push({ type: "water", hook: sampler, message: error.message }));
			};

			let object = { disposed: false };

			height("heightMap", terrain.height != null ? terrain.height : "assets/content/resources/terrain/height.png");

			let second = isObject(data.terrain2) ? data.terrain2 : null;

			height("heightMap2", second != null ? second.height : (terrain.height != null ? terrain.height : "assets/content/resources/terrain/height.png"));

			let elevation = Array.isArray(terrain.elevation) ? terrain.elevation : [-80, 1500];
			let extent = terrain.size != null ? terrain.size : 8192;

			let middle = Array.isArray(terrain.center) ? terrain.center : [0, 0];

			material.setVector4("rect", new BABYLON.Vector4(middle[0], middle[1], extent, extent));
			material.setVector4("hinfo", new BABYLON.Vector4(
				terrain.resolution != null ? terrain.resolution : 2049,
				elevation[0], elevation[1] - elevation[0],
				terrain.floor != null ? terrain.floor : -72
			));

			if(second != null) {

				let c2 = Array.isArray(second.center) ? second.center : [0, 0];
				let e2 = Array.isArray(second.elevation) ? second.elevation : [-80, 1500];

				material.setVector4("rect2", new BABYLON.Vector4(c2[0], c2[1], second.size, second.size));
				material.setVector4("hinfo2", new BABYLON.Vector4(second.resolution, e2[0], e2[1] - e2[0], 0));

			} else {

				material.setVector4("rect2", new BABYLON.Vector4(0, 0, 0, 0));
				material.setVector4("hinfo2", new BABYLON.Vector4(2, 0, 1, 0));
			}

			material.setColor3("shallowColor", H.color3(data.shallow, [0.1, 0.5, 0.52]));
			material.setColor3("deepColor", H.color3(data.deep, [0.01, 0.12, 0.24]));
			material.setColor3("underColor", H.color3(data.under, [0.02, 0.2, 0.32]));

			const span = value => Array.isArray(value) && value.length > 1 ? new BABYLON.Vector2(value[0], value[1]) : new BABYLON.Vector2(0, 0);

			material.setVector2("fadeA", span(terrain.fade));
			material.setVector2("fadeB", second != null ? span(second.fade) : span(null));

			object.mesh = mesh; object.material = material; object.owned = owned; object.node = node;
			object.sheets = [];

			/*

				Where an island fades with distance, the sea is laid under it as well: a flat sheet of open sea over the whole of the island's map, drawn
				before the island is, so that what the fading ground lets through is sea and not the sky behind it.

			*/
			const sheet = (map, index) => {

				if(map == null || !Array.isArray(map.fade) || map.fade.length < 2)
					return;

				node.computeWorldMatrix(true);

				let at = Array.isArray(map.center) ? map.center : [0, 0];
				let flat = BABYLON.MeshBuilder.CreateGround(name + ".sheet" + index, { width: map.size, height: map.size, subdivisions: 1 }, scene);

				flat.parent = node;
				flat.position.set(at[0] - node.absolutePosition.x, 0.02, at[1] - node.absolutePosition.z);
				flat.isPickable = false;
				flat.alphaIndex = 0;
				H.own(flat, instance.entityKey);

				/* a copy of the sea's own material that is told it is the sheet; its textures and colours are the same ones */
				let copy = material.clone(name + ".sheet" + index + ".material");

				copy.backFaceCulling = false;
				copy.disableDepthWrite = true;
				copy.needAlphaBlending = () => true;
				copy.setFloat("under", 1);
				flat.material = copy;
				object.sheets.push({ mesh: flat, material: copy });
			};

			/* the maps after the second (`maps`, a list of the same shape as `terrain2`): each its own sampler, its own box, its own fade, and its own sheet */
			let more = Array.isArray(data.maps) ? data.maps.filter(isObject).slice(0, WATER_MORE.length) : [];

			WATER_MORE.forEach((n, k) => {

				let map = more[k];

				if(map == null) {

					blank("heightMap" + n);
					material.setVector4("rect" + n, new BABYLON.Vector4(0, 0, 0, 0));
					material.setVector4("hinfo" + n, new BABYLON.Vector4(2, 0, 1, 0));
					material.setVector2("fade" + n, span(null));
					return;
				}

				let c = Array.isArray(map.center) ? map.center : [0, 0];
				let e = Array.isArray(map.elevation) ? map.elevation : [-80, 1500];

				height("heightMap" + n, map.height);
				material.setVector4("rect" + n, new BABYLON.Vector4(c[0], c[1], map.size, map.size));
				material.setVector4("hinfo" + n, new BABYLON.Vector4(map.resolution, e[0], e[1] - e[0], 0));
				material.setVector2("fade" + n, span(map.fade));
			});

			sheet(terrain.fade != null ? Object.assign({ center: middle, size: extent }, { fade: terrain.fade }) : null, 0);
			sheet(second, 1);

			WATER_MORE.forEach((n, k) => {

				if(more[k] != null)
					sheet(more[k], n);
			});


			return object;
		},

		onUpdate: (context, instance) => {

			reportShader(context, instance, instance.object, "ace.water");
			let object = instance.object;
			let scene = context.meta.scene;
			let camera = scene.activeCamera;

			if(camera == null)
				return;

			let env = environment(scene);

			object.node.computeWorldMatrix(true);

			[object.material].concat(object.sheets.map(entry => entry.material)).forEach(material => {

				material.setVector3("camPos", camera.globalPosition);
				material.setVector3("sunDir", env.sunDir);
				material.setColor3("sunColor", env.sunColor);
				material.setColor3("fogColor", env.fogColor);
				material.setFloat("fogDensity", env.fogDensity);
				material.setFloat("time", (root.performance.now() % 3600000) / 1000);
				material.setFloat("level", object.node.absolutePosition.y);

				let sky = scene.environmentTexture;

				if(sky != null)
					material.setTexture("sky", sky);
			});
		},

		onChange: (context, instance) => {

			water.onDestroy(context, instance);
			instance.object = water.onCreate(context, instance);
		},

		onDestroy: (context, instance) => {

			instance.object.disposed = true;
			instance.object.sheets.forEach(entry => { entry.mesh.dispose(); entry.material.dispose(); });
			instance.object.owned.forEach(texture => texture.dispose());
			instance.object.material.dispose();
			instance.object.mesh.dispose();
		}
	};

	// ================================================================ clouds

	/*

		Clouds that are somewhere, not painted on the sky: heaps of soft puffs
		arranged in three dimensions, so that the viewer can fly round one, over
		it, or into it.

		A cloud is a flat-bottomed cluster of puffs, bigger and lower at the base,
		smaller and higher toward the top. Each puff is a billboard (a quad that
		always faces the viewer) shaded as if it were a sphere lit from the sun,
		its edge eaten away by noise so that it is billowy and not round, and
		brighter toward the top of its cloud. Thousands are drawn as thin
		instances of one quad, in a single call, and the instances are put in
		order from far to near now and then, because translucent things only
		blend properly in that order.

		The field is made around the viewer from a hash of where each cell is, so
		it is the same every time, extends as far as the viewer goes, and drifts
		with the wind as a whole. The cells nearest are rich; the far ones are a
		few big puffs each. A puff the viewer is inside fades out as it is
		approached, so passing through is a thickening of the air.

	*/
	const PUFF_VERTEX = `
		precision highp float;
		attribute vec3 position;
		attribute vec4 world0;
		attribute vec4 world1;
		attribute vec4 world2;
		attribute vec4 world3;
		uniform mat4 viewProjection;
		uniform vec3 camPos;
		uniform vec3 camRight;
		uniform vec3 camUp;
		uniform vec3 drift;
		uniform float spin;
		uniform vec2 spinAt;
		uniform vec4 clearAt[16];
		uniform float base;
		uniform float tall;
		varying vec2 vP;
		varying float vSeed;
		varying float vHeight;
		varying float vDist;
		varying float vSize;
		varying float vFade;
		void main(void) {
			float size = world0.x;
			vec3 centre = world3.xyz + drift;
			float cs = cos(spin), sn = sin(spin);
			vec2 rel = centre.xz - spinAt;
			centre.xz = vec2(rel.x * cs - rel.y * sn, rel.x * sn + rel.y * cs) + spinAt;
			/* a puff gives way to what is to be kept clear of cloud (a rock): it is gone where it would cut into it, and the more so the larger it is */
			float fade = 1.0;
			for(int i = 0; i < 16; i++) {
				vec4 s = clearAt[i];
				if(s.w > 0.0) fade = min(fade, smoothstep(0.0, size * 0.9 + 30.0, distance(centre, s.xyz) - s.w - size * 0.75));
			}
			vFade = fade;
			vec3 corner = centre + (camRight * position.x + camUp * position.y) * size;
			vP = position.xy;
			vSeed = world3.w;
			vHeight = clamp((centre.y - base) / tall, 0.0, 1.0);
			vDist = length(centre - camPos);
			vSize = size;
			gl_Position = viewProjection * vec4(corner, 1.0);
		}
	`;

	const PUFF_FRAGMENT = `
		precision highp float;
		varying vec2 vP;
		varying float vSeed;
		varying float vHeight;
		varying float vDist;
		varying float vSize;
		varying float vFade;
		uniform vec3 camPos;
		uniform vec3 sunView;
		uniform vec3 sunColor;
		uniform vec3 fogColor;
		uniform float fogDensity;
		uniform float time;
		uniform float opacity;
		uniform vec3 litColor;
		uniform vec3 shadeColor;
		uniform sampler2D cloudMap;

		void main(void) {
			float r2 = dot(vP, vP);
			if (r2 >= 1.0) discard;

			vec2 nuv = vP * 0.45 + vec2(vSeed * 7.13, vSeed * 3.71) + vec2(time * 0.0016, 0.0);
			float n = texture2D(cloudMap, nuv).r * 0.5 + texture2D(cloudMap, nuv * 2.9 + 0.31).r * 0.32 + texture2D(cloudMap, nuv * 7.3 + 0.7).r * 0.18;

			float body = 1.0 - r2;                          // thick in the middle, nothing at the rim
			float dens = body * 1.15 - (1.0 - n) * 0.95;     // the noise eats the rim away, so it is not a circle
			if (dens <= 0.0) discard;
			float alpha = smoothstep(0.0, 0.3, dens);

			// shaded as a sphere with a rough skin, lit from the sun's side
			vec3 nrm = normalize(vec3(vP + (n - 0.5) * 0.7, sqrt(max(1.0 - r2, 0.02))));
			float facing = dot(nrm, normalize(sunView)) * 0.5 + 0.5;
			float core = clamp(dens * 1.4, 0.0, 1.0);
			float lit = clamp(facing * 1.3 - core * 0.28 + vHeight * 0.45 - 0.1, 0.0, 1.0);
			vec3 col = mix(shadeColor, litColor, lit);
			col *= 0.6 + 0.4 * clamp(length(sunColor) * 0.33, 0.0, 1.5);

			// near: a puff the viewer is in or near gives way; far: it thins into the haze
			float nearFade = smoothstep(vSize * 0.12, vSize * 0.9, vDist);
			float farFade = 1.0 - smoothstep(6500.0, 9500.0, vDist);
			alpha *= nearFade * farFade * opacity * vFade;
			if (alpha < 0.004) discard;

			float fog = 1.0 - exp(-pow(vDist * fogDensity, 2.0));
			col = mix(col, fogColor, clamp(fog, 0.0, 1.0));
			gl_FragColor = vec4(col, alpha);
		}
	`;

	// tileable value noise, in one channel: the skin of a puff
	const cloudNoise = size => {

		let seed = 12345;
		const random = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
		let data = new Uint8Array(size * size * 4);
		let field = new Float32Array(size * size);

		for(let octave = 0, amplitude = 0.5, frequency = 4, total = 0; octave < 5; octave++) {

			let n = frequency, grid = new Float32Array(n * n);

			for(let index = 0; index < grid.length; index++)
				grid[index] = random();

			for(let y = 0; y < size; y++) {

				let fy = y / size * n, y0 = Math.floor(fy), ty = fy - y0;
				ty = ty * ty * (3 - 2 * ty);

				for(let x = 0; x < size; x++) {

					let fx = x / size * n, x0 = Math.floor(fx), tx = fx - x0;
					tx = tx * tx * (3 - 2 * tx);

					let a = grid[(y0 % n) * n + (x0 % n)], b = grid[(y0 % n) * n + ((x0 + 1) % n)];
					let c = grid[((y0 + 1) % n) * n + (x0 % n)], d = grid[((y0 + 1) % n) * n + ((x0 + 1) % n)];

					field[y * size + x] += amplitude *
						((a + (b - a) * tx) * (1 - ty) + (c + (d - c) * tx) * ty);
				}
			}

			total += amplitude;
			amplitude *= 0.5;
			frequency *= 2;

			if(octave === 4) {

				for(let index = 0; index < field.length; index++) {

					let v = Math.min(1, Math.max(0, (field[index] / total - 0.2) / 0.62));

					data[index * 4] = data[index * 4 + 1] = data[index * 4 + 2] = Math.round(v * 255);
					data[index * 4 + 3] = 255;
				}
			}
		}

		return data;
	};

	const hash2 = (x, z, s) => {

		let h = (Math.imul(x, 374761393) + Math.imul(z, 668265263) + Math.imul(s, 1442695041)) | 0;

		h = Math.imul(h ^ (h >>> 13), 1274126177);
		h ^= h >>> 16;

		return (h >>> 0) / 4294967296;
	};

	/* Where cloud is, as a smooth field over the cells: a few cells wide, with a little finer grain. */
	const coverAt = (x, z, s) => {

		const lattice = (scale, salt) => {

			let fx = x / scale, fz = z / scale;
			let ix = Math.floor(fx), iz = Math.floor(fz);
			let tx = fx - ix, tz = fz - iz;

			tx = tx * tx * (3 - 2 * tx);
			tz = tz * tz * (3 - 2 * tz);

			let a = hash2(ix, iz, s + salt), b = hash2(ix + 1, iz, s + salt);
			let c = hash2(ix, iz + 1, s + salt), d = hash2(ix + 1, iz + 1, s + salt);

			return (a + (b - a) * tx) * (1 - tz) + (c + (d - c) * tx) * tz;
		};

		return lattice(4.2, 11) * 0.72 + lattice(1.6, 23) * 0.28;
	};

	/* The puffs of every cloud within range of a point, as [x, y, z, size, seed], near cells fully and far ones coarsely. */
	const cloudField = (data, cx, cz) => {

		let cell = data.cell != null ? data.cell : 1500;
		let range = data.range != null ? data.range : 9500;
		let base = data.altitude != null ? data.altitude : 1400;
		let tall = data.thickness != null ? data.thickness : 520;
		let cover = data.cover != null ? data.cover : 0.5;
		let seed = data.seed != null ? data.seed : 7;
		let puffs = [];

		let reach = Math.ceil(range / cell);
		let i0 = Math.floor(cx / cell), j0 = Math.floor(cz / cell);

		for(let dj = -reach; dj <= reach; dj++) {

			for(let di = -reach; di <= reach; di++) {

				let ci = i0 + di, cj = j0 + dj;

				if(coverAt(ci, cj, seed) < cover)
					continue;

				let rand = (k) => hash2(ci * 31 + k, cj * 17 - k, seed + k * 7);
				let x = (ci + 0.5 + (rand(1) - 0.5) * 0.6) * cell;
				let z = (cj + 0.5 + (rand(2) - 0.5) * 0.6) * cell;
				let distance = Math.hypot(x - cx, z - cz);

				if(distance > range)
					continue;

				let radius = 240 + rand(3) * 340;
				let height = tall * (0.35 + rand(4) * rand(4) * 0.85);
				let floor = base + (rand(5) - 0.5) * 140;
				let far = distance > 6000;
				let count = Math.round((30 + radius / 9) * (far ? 0.3 : 1));
				let grow = far ? 1.9 : 1;

				for(let k = 0; k < count; k++) {

					let r = (k + 1) * 977 + ci * 3 + cj * 5;
					let u = hash2(r, 1, seed), v = hash2(r, 2, seed), w = hash2(r, 3, seed), q = hash2(r, 4, seed);
					let t = Math.pow(u, 1.8);                               // heaped toward the bottom
					let flatBase = k < count * 0.3;
					let level = flatBase ? v * 0.12 : t;
					let spread = radius * Math.sqrt(v) * (1 - 0.62 * level) * (flatBase ? 1.1 : 0.9);
					let angle = w * Math.PI * 2;
					let size = (55 + q * 100) * (1 - 0.4 * level) * (0.7 + radius / 800) * grow * (flatBase ? 1.25 : 1);

					puffs.push(
						x + Math.cos(angle) * spread,
						floor + level * height + (flatBase ? 0 : size * 0.15),
						z + Math.sin(angle) * spread,
						size,
						hash2(r, 5, seed)
					);
				}
			}
		}

		return puffs;
	};

	const clouds = {

		type: "clouds",

		onCreate: (context, instance) => {

			let scene = context.meta.scene;
			let data = instance.data;
			let node = H.nodeFor(context, instance.entity);
			let name = instance.path.join(".");

			if(BABYLON.Effect.ShadersStore.acePuffVertexShader == null) {

				BABYLON.Effect.ShadersStore.acePuffVertexShader = PUFF_VERTEX;
				BABYLON.Effect.ShadersStore.acePuffFragmentShader = PUFF_FRAGMENT;
			}

			let mesh = BABYLON.MeshBuilder.CreatePlane(name, { size: 2, sideOrientation: BABYLON.Mesh.DOUBLESIDE }, scene);

			mesh.parent = node;
			mesh.isPickable = false;
			mesh.alphaIndex = 8;
			mesh.alwaysSelectAsActiveMesh = true;
			H.own(mesh, instance.entityKey);

			let material = new BABYLON.ShaderMaterial(
				name + ".material", scene,
				ace.shaders.use("ace.puff", { vertex: "acePuff", fragment: "acePuff" }),
				{
					attributes: ["position", "world0", "world1", "world2", "world3"],
					uniforms: [
						"viewProjection", "camPos", "camRight", "camUp", "drift", "spin", "spinAt", "clearAt", "base", "tall", "sunView", "sunColor",
						"fogColor", "fogDensity", "time", "opacity", "litColor", "shadeColor"
					],
					samplers: ["cloudMap"]
				}
			);

			ace.shaders.guard(material, "ace.puff");
			material.backFaceCulling = false;
			material.disableDepthWrite = true;
			material.needAlphaBlending = () => true;
			mesh.material = material;

			let size = 256;
			let texture = new BABYLON.RawTexture(
				cloudNoise(size), size, size, BABYLON.Engine.TEXTUREFORMAT_RGBA,
				scene, true, false, BABYLON.Texture.TRILINEAR_SAMPLINGMODE
			);

			texture.wrapU = texture.wrapV = BABYLON.Texture.WRAP_ADDRESSMODE;
			material.setTexture("cloudMap", texture);

			material.setFloat("base", data.altitude != null ? data.altitude : 1400);
			material.setFloat("tall", data.thickness != null ? data.thickness : 520);
			material.setFloat("opacity", data.opacity != null ? data.opacity : 1);
			material.setColor3("litColor", H.color3(data.lit, [1, 0.98, 0.94]));
			material.setColor3("shadeColor", H.color3(data.shade, [0.66, 0.71, 0.8]));

			/* A thin instance with no matrices yet draws nothing; the first update fills them. */
			mesh.thinInstanceSetBuffer("matrix", new Float32Array(16), 16, false);

			return {
				mesh, material, texture, node,
				field: null, built: null, sorted: null, order: null, count: 0
			};
		},

		onUpdate: (context, instance) => {

			reportShader(context, instance, instance.object, "ace.puff");
			let object = instance.object;
			let scene = context.meta.scene;
			let camera = scene.activeCamera;

			if(camera == null)
				return;

			let data = instance.data;
			let env = environment(scene);
			let material = object.material;
			let eye = camera.globalPosition;
			let wind = Array.isArray(data.wind) ? data.wind : [6, 2.5];
			let seconds = (root.performance.now() % 36000000) / 1000;

			/* The whole field drifts; the viewer's place in it is what the field is built around. */
			let drift = new BABYLON.Vector3(wind[0] * seconds, 0, wind[1] * seconds);
			let cell = data.cell != null ? data.cell : 1500;
			let fx = eye.x - drift.x, fz = eye.z - drift.z;

			/*
				`spin` (radians a second, about `centre`, [x, z]): the whole field is turned about the centre, which makes it swirl, a puff at a greater distance going faster.
				The field is laid out in its own frame, so the viewer's place in it is the viewer's place turned back by as much.
			*/
			let angle = 0, pivot = Array.isArray(data.centre) ? data.centre : [0, 0];

			if(typeof data.spin === "number" && data.spin !== 0) {

				angle = (data.spin * seconds) % (Math.PI * 2);

				let cs = Math.cos(angle), sn = Math.sin(angle);
				let ex = eye.x - pivot[0], ez = eye.z - pivot[1];

				fx = ex * cs + ez * sn + pivot[0] - drift.x;
				fz = -ex * sn + ez * cs + pivot[1] - drift.z;
			}

			/*
				Fields are drawn one after another, and the puffs of each far to near, but the fields among themselves in no order that is the sky's (all of them hang from the same place, so they tie, and the one that was made
				first is drawn first, whatever is nearer): the nearer deck would be drawn under a farther one. A field is drawn after those whose middle is farther from the viewer's height than its own.
			*/
			let middle = (data.altitude != null ? data.altitude : 1400) + (data.thickness != null ? data.thickness : 520) * 0.4;

			object.mesh.alphaIndex = 8 + 1 / (1 + Math.abs(eye.y - middle) / 400);

			object.mesh.setEnabled(env.fogDensity < 0.004);

			if(object.built == null || Math.hypot(fx - object.built[0], fz - object.built[1]) > cell * 1.2) {

				object.field = cloudField(data, fx, fz);
				object.built = [fx, fz];
				object.sorted = null;
			}

			let puffs = object.field;
			let count = puffs.length / 5;

			/* Far to near, so that they blend over one another correctly; redone when the viewer has gone some way. */
			if(object.sorted == null || Math.hypot(fx - object.sorted[0], eye.y - object.sorted[1], fz - object.sorted[2]) > 60) {

				let order = new Array(count);
				let distance = new Float32Array(count);

				for(let index = 0; index < count; index++) {

					order[index] = index;

					let dx = puffs[index * 5] - fx, dy = puffs[index * 5 + 1] - eye.y, dz = puffs[index * 5 + 2] - fz;

					distance[index] = dx * dx + dy * dy + dz * dz;
				}

				order.sort((a, b) => distance[b] - distance[a]);

				let matrices = new Float32Array(Math.max(count, 1) * 16);

				for(let slot = 0; slot < count; slot++) {

					let at = order[slot] * 5, m = slot * 16, size = puffs[at + 3];

					matrices[m] = size;
					matrices[m + 5] = size;
					matrices[m + 10] = size;
					matrices[m + 12] = puffs[at];
					matrices[m + 13] = puffs[at + 1];
					matrices[m + 14] = puffs[at + 2];
					matrices[m + 15] = puffs[at + 4];
				}

				object.mesh.thinInstanceSetBuffer("matrix", matrices, 16, false);
				object.sorted = [fx, eye.y, fz];
				object.count = count;
			}

			let view = camera.getViewMatrix().m;
			let right = new BABYLON.Vector3(view[0], view[4], view[8]);
			let up = new BABYLON.Vector3(view[1], view[5], view[9]);
			let toward = new BABYLON.Vector3(-view[2], -view[6], -view[10]);

			material.setVector3("camPos", eye);
			material.setVector3("camRight", right);
			material.setVector3("camUp", up);
			/* what is to be kept clear (`clear`: a tag, such as "moving"): the bounds of every mesh of an entity that has it, the nearest sixteen, looked for a few times a second */
			if(typeof data.clear === "string") {

				if(object.spheres == null || context.frame % 6 === 0) {

					if(object.clearKeys == null || object.clearCount !== context.resolved.entities.length) {

						object.clearKeys = new Set(context.resolved.entities.filter(entity => entity.tags.includes(data.clear)).map(entity => entity.key));
						object.clearCount = context.resolved.entities.length;
					}

					let found = [];

					scene.meshes.forEach(mesh => {

						let key = mesh.metadata != null ? mesh.metadata.aceEntity : null;

						if(key == null || !object.clearKeys.has(key) || !mesh.isEnabled() || mesh.getTotalVertices() === 0)
							return;

						let sphere = mesh.getBoundingInfo().boundingSphere;

						found.push({ x: sphere.centerWorld.x, y: sphere.centerWorld.y, z: sphere.centerWorld.z, r: sphere.radiusWorld, d: BABYLON.Vector3.DistanceSquared(sphere.centerWorld, eye) });
					});

					found.sort((a, b) => a.d - b.d);

					let list = new Float32Array(64);

					found.slice(0, 16).forEach((f, index) => { list[index * 4] = f.x; list[index * 4 + 1] = f.y; list[index * 4 + 2] = f.z; list[index * 4 + 3] = f.r; });
					object.spheres = list;
				}

				material.setArray4("clearAt", object.spheres);

			} else if(object.spheres == null) {

				object.spheres = new Float32Array(64);
				material.setArray4("clearAt", object.spheres);
			}

			material.setVector3("drift", drift);
			material.setFloat("spin", angle);
			material.setVector2("spinAt", new BABYLON.Vector2(pivot[0], pivot[1]));
			material.setVector3("sunView", new BABYLON.Vector3(
				BABYLON.Vector3.Dot(env.sunDir, right),
				BABYLON.Vector3.Dot(env.sunDir, up),
				BABYLON.Vector3.Dot(env.sunDir, toward)
			));
			material.setColor3("sunColor", env.sunColor);
			material.setColor3("fogColor", env.fogColor);
			material.setFloat("fogDensity", env.fogDensity);
			material.setFloat("time", seconds);

			ace.setState(context, instance.record, { puffs: object.count });
		},

		onChange: (context, instance) => {

			clouds.onDestroy(context, instance);
			instance.object = clouds.onCreate(context, instance);
		},

		onDestroy: (context, instance) => {

			instance.object.texture.dispose();
			instance.object.material.dispose();
			instance.object.mesh.dispose();
		}
	};

	/* serial (2.3.5) is the same standing connection, to a device joined to the machine: what `socket` does with the outbox and the inbox is what it does */
	const serial = Object.assign({ }, socket, { type: "serial" });

	ace.register([terrain, scatter, particles, speech, listen, capture, storage, http, command, socket, serial, water, clouds].map(operator => [terrain, water, clouds].indexOf(operator) >= 0 ? ace.shaders.wrap(operator) : [scatter, particles].indexOf(operator) >= 0 ? ace.shaders.declines(operator) : operator));

	/* ================================================================ boot

		What a document wants of the page that runs it, it says itself, in the world's settings (`boot`, §2.3.1), and `ace.run` sees to it:
		the title of the page, the fonts that text is to be drawn in (text is drawn once, in whatever face is there when it is drawn), the
		physics that has to be fetched before the world is made, and a cover that stays solid until the world has been made. The page that
		hosts a document is therefore nothing but a stage, the engine files and a call to `ace.run`.

		The address can ask for a lighter picture, which belongs to the machine and not to the document:
			?detail=0.6    pulls the ranges of terrain and scatter in to 60% (a headset does this by itself, to half)
			?xrscale=0.8   the fraction of a headset's own resolution to draw at (0.7 by itself, on a Quest)
			?post=0        no final image pass
			?shaders=off  none of the game's own shaders (assets/content/resources/shaders): the engine's are used
			?physics=off   no character collision
	*/

	const run = ace.run;

	const loadScript = source => new Promise(resolve => {

		let element = root.document.createElement("script");

		element.src = source;
		element.onload = element.onerror = () => resolve();
		root.document.head.appendChild(element);
	});

	const make = (tag, css, text) => {

		let element = root.document.createElement(tag);

		if(css) element.style.cssText = css;
		if(text) element.textContent = text;

		return element;
	};

	/* Every component, wherever it is in the document. */
	const each = (entity, visit) => {

		Object.keys(entity.utilities || { }).forEach(name => visit(entity.utilities[name]));
		Object.keys(entity.packages || { }).forEach(name => each(entity.packages[name], visit));
	};

	ace.run = (selector, scene) => {

		const params = new root.URLSearchParams(root.location != null ? root.location.search : "");
		const settings = (((scene.packages || { }).world || { }).utilities || { }).settings;
		const data = settings != null && settings.properties != null && settings.properties.data != null ? settings.properties.data : { };
		const boot = isObject(data.boot) ? data.boot : { };
		const quest = /OculusBrowser|Quest/i.test(root.navigator != null ? root.navigator.userAgent : "");

		if(boot.title && root.document != null)
			root.document.title = boot.title;

		/* `?strict=1`: scripts that take the document as a structure are held to not changing it (§2.4.5); for finding the fault, and slow */
		if(params.get("strict") === "1")
			ace.strict = true;

		/* where the game's shaders are (ACE Liberty 2.8): beside the page, in `assets/content/resources/shaders/`, unless `boot.shaders` says another place or `false`; `?shaders=off` for none */
		if(boot.shaders === false || typeof boot.shaders === "string" || params.get("shaders") === "off")
			ace.shaders.folder = params.get("shaders") === "off" || boot.shaders === false ? false :
				(boot.shaders.endsWith("/") ? boot.shaders : boot.shaders + "/");

		/* the lighter picture, made by changing what is about to be run */
		if(params.get("post") === "0" && isObject(data.post))
			delete data.post.finish;

		const xrscale = parseFloat(params.get("xrscale")) || (quest ? 0.7 : null);
		const detail = params.has("detail") ? parseFloat(params.get("detail")) : (quest ? 0.5 : 1);

		each(scene, component => {

			let tags = (component.properties || { }).tags || [];
			let own = (component.properties || { }).data;

			if(own == null)
				return;

			if(xrscale && tags[0] === "camera" && isObject(own.xr))
				own.xr.scale = xrscale;

			if(detail > 0 && detail !== 1 && (tags[0] === "scatter" || tags[0] === "terrain") && Array.isArray(own.lods))
				own.lods.forEach(level => { if(level.range < 1e8) level.range *= detail; });
		});

		/* the cover */
		let overlay = null, bar = null, status = null;
		const cover = isObject(boot.loading) ? boot.loading : null;

		if(cover != null) {

			overlay = make("div", "position:absolute;inset:0;z-index:10;display:flex;align-items:center;justify-content:center;flex-direction:column;pointer-events:none;letter-spacing:.1em;line-height:1.1;font-weight:700;font-size:clamp(28px,5vw,64px);" +
				"background:" + (cover.background || "#000") + ";color:" + (cover.color || "#fff") + ";font-family:" + (cover.titleFont ? "\"" + cover.titleFont + "\"," : "") + "serif", cover.title || "");

			let track = make("div", "width:min(320px,60vw);height:3px;margin-top:1em;border-radius:2px;overflow:hidden;background:" + (cover.track || "#333"));

			bar = make("div", "height:100%;width:0;transition:width .3s;background:" + (cover.bar || cover.color || "#fff"));
			track.appendChild(bar);

			status = make("small", "font-weight:400;font-size:15px;line-height:1.5;letter-spacing:.08em;margin-top:1.4em;color:" + (cover.muted || cover.color || "#aaa") + ";font-family:" +
				(cover.bodyFont ? "\"" + cover.bodyFont + "\"," : "") + "system-ui,sans-serif", cover.status || "");

			overlay.appendChild(track);
			overlay.appendChild(status);
			overlay.id = "loading";
			root.document.body.appendChild(overlay);
		}

		/* The world is made at once, and held still until what it needs has arrived. */
		const context = run(selector, scene);

		context.running = false;
		root.origins = root.angaia = root.ace_context = context;

		if(root.addEventListener != null)
			root.addEventListener("contextmenu", event => event.preventDefault());

		context.booting = (async () => {

			await Promise.all((Array.isArray(boot.fonts) ? boot.fonts : []).map(font => {

				try {

					let face = new root.FontFace(font.family, "url(" + font.src + ")", { weight: font.weight || "400" });

					return face.load().then(loaded => root.document.fonts.add(loaded)).catch(() => { });

				} catch(error) {

					return null;
				}
			}));

			if(data.gravity != null && root.CANNON === undefined)
				await loadScript("https://cdn.babylonjs.com/cannon.js");

			/* a document that asks for Havok gets it; if it cannot be had the document keeps to what it did without */
			if(data.physics === "character" && params.get("physics") !== "off" && root.havokInstance == null) {

				await loadScript("https://cdn.babylonjs.com/havok/HavokPhysics_umd.js");

				try {

					root.havokInstance = await root.HavokPhysics();

				} catch(error) {

					root.console.warn("Havok did not load: " + error.message);
				}
			}

			/* what the document names by location from its start (a package of its own, ACE Liberty 2.7) is waited for: the first frame has it in the document */
			await new Promise(ready => {

				const wait = () => {

					context.resolved = ace.collect(context, context.data);

					if(Object.keys(context.referenceState || { }).some(location => context.referenceState[location] === "loading"))
						root.setTimeout(wait, 20);
					else
						ready();
				};

				wait();
			});

			context.running = true;

			if(overlay == null)
				return context;

			/*
				The cover stays solid until the world is made: the terrain (if there is one) is there, every model and texture has arrived,
				nothing is waiting to be built, and that has held for a moment.
			*/
			const started = root.performance.now();
			const minimum = (cover.minimum != null ? cover.minimum : 3) * 1000;
			const timeout = (cover.timeout != null ? cover.timeout : 60) * 1000;

			let quiet = 0, warming = 0, latched = false;      // (0 not begun, 1 under way, 2 done)

			const timer = root.setInterval(() => {

				let total = 0, done = 0, waiting = 0;

				Object.keys(context.state).forEach(id => {

					let st = context.state[id];

					if(st == null || typeof st !== "object")
						return;

					if(st.loaded !== undefined) {

						total++;

						if(st.loaded === true) done++;
						else waiting++;
					}

					if(st.queued > 0) waiting++;
					if(st.error) status.textContent = "Problem: " + st.error;
				});

				let terrainRecord = context.resolved.components.find(component => component.type === "terrain");
				let terrainState = terrainRecord != null && context.instances[ace.identity(terrainRecord)] ? context.state[ace.identity(terrainRecord)] : null;
				let ready = (terrainRecord == null || (terrainState != null && terrainState.loaded)) && context.frame > 120 && waiting === 0;

				quiet = ready ? quiet + 1 : 0;

				if(total > 0)
					bar.style.width = Math.round(100 * done / total) + "%";

				/* once the world has been seen to be ready the words for it stay (a moment of something waiting again must not take them away and bring them back) */
				latched = latched || ready;

				if(!status.textContent.startsWith("Problem"))
					status.textContent = latched ? (cover.ready || "") : (cover.status || "") + (cover.status ? ": " : "") + (cover.percent ? (total > 0 ? Math.floor(100 * done / total) : 0) + "%" : done + " of " + total + ".");

				if(quiet >= 8 && root.performance.now() - started > minimum && warming < 2 && root.performance.now() - started < timeout) {

					/* the world is made; its shaders are built before the cover goes (for no more than a few seconds) */
					if(warming === 0) {

						warming = 1;

						let limit = cover.warm != null ? cover.warm * 1000 : 6000;

						ace.adapter.warmUp(context, limit).then(() => { warming = 2; }, () => { warming = 2; });
					}

					return;
				}

				if((quiet >= 8 && root.performance.now() - started > minimum) || root.performance.now() - started > timeout) {

					root.clearInterval(timer);

					const leave = () => {

						overlay.style.transition = "opacity 1.2s";
						overlay.style.opacity = 0;
						overlay.style.pointerEvents = "none";
						root.setTimeout(() => overlay.remove(), 1400);
					};

					/*
						A cover with `start` waits for a click on a button: a browser will not play sound until the page has been
						clicked or a key pressed, and a world that was made without that would be silent when it was shown.
					*/
					if(typeof cover.start === "string") {

						bar.style.width = "100%";
						status.textContent = "";

						let button = make("button", "pointer-events:auto;cursor:pointer;margin-top:1.6em;padding:.55em 2.4em;font-size:20px;letter-spacing:.2em;font-weight:700;background:transparent;border:1px solid " +
							(cover.color || "#fff") + ";border-radius:6px;color:" + (cover.color || "#fff") + ";font-family:" + (cover.titleFont ? "\"" + cover.titleFont + "\"," : "") + "serif", cover.start);

						button.addEventListener("click", leave);
						overlay.style.pointerEvents = "auto";
						overlay.appendChild(button);
						status.textContent = cover.done || "";

						if(button.focus != null)
							button.focus();

					} else
						leave();
				}

			}, 250);

			return context;
		})();

		return context;
	};


	};

	/* (`ace.adapter` is an empty object until the operators make the real one: it is the helpers that say it is there) */
	if(root.ace.adapter != null && root.ace.adapter.helpers != null)
		extension();
	else
		(root.ace.deferred = root.ace.deferred || []).push(extension);

})(typeof globalThis !== "undefined" ? globalThis : this);
