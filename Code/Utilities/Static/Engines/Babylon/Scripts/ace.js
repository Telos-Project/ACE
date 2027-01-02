/*

	ACE - Telos ACE core.

	Adapter-agnostic. Resolves APInt documents into a component set, reconciles
	that set against live instances, hosts scripts, and mediates the data/state
	authority split. Contains no engine-specific code.

*/

(function(root, factory) {

	let ace = factory();

	if(typeof module === "object" && module.exports != null)
		module.exports = ace;

	root.ace = ace;

})(typeof globalThis !== "undefined" ? globalThis : this, function() {

	const TAG = "telos-ace";
	const RESERVED = "engine";

	/* the components that run code or reach beyond the scene: not acknowledged on what the host adds, unless `launch.trustExternal` (§2.1.7.2) */
	const DANGEROUS = ["script", "capture", "command", "http", "listen", "serial", "socket", "speech", "storage"];

	/*

		Fields the engine is permitted to write to a data object. This is the
		sole exception to the authority rule; see standard section 2.2.4.

	*/
	const CONSUMABLE = {
		"": ["position", "rotation", "scale"], // entity meta, dynamic bodies only
		body: ["impulse", "torque", "teleport"],
		audio: ["play", "stop", "seek"],
		animation: ["play", "stop", "seek"],
		controller: ["haptic"],
		capture: ["record", "stop", "snapshot"],
		display: ["fullscreen", "capture"]
	};

	const isObject = value =>
		value != null && typeof value === "object" && !Array.isArray(value);

	const clone = value =>
		value == null ? value : JSON.parse(JSON.stringify(value));

	let ace = {

		version: "0.2.0",

		TAG,
		RESERVED,
		CONSUMABLE,

		/* What kind of host this is (§2.1.7): a browser gives the game everything in it, so it is independent. */
		host: {
			dependent: false
		},

		/*

			Operators implement component types. Hooks:

				onCreate  (context, instance) -> object | null
				onDestroy (context, instance)
				onChange  (context, instance, previous)
				onUpdate  (context, instance)
				onConsume (context, instance, field, value)

			An operator claims a component by declaring `type`, or by declaring
			`types` as a list. Exactly one operator may claim a given type.

		*/
		operators: [],

		/*

			Adapters register frame hooks here:

				onSync    (context) - poll input/time/display, write reserved entity
				onReflect (context) - flush engine state into the document
				onRender  (context)
				onDispose (context)

		*/
		adapter: { },

		/* Script language compilers. A compiler returns fn(state, path). */
		languages: {

			js: code => new Function("state", "path", code)
		},

		/*

			The languages whose scripts may be given the document itself, and not
			its text, with `input: "object"` (§2.4.5). Any language may be added to
			the registry above; it is only added here if a call can be made to it
			with a structure.

		*/
		objects: { js: true },

		/*

			A check, not a mode: with `ace.strict` true (or `strict: true` in a script's
			data) a script that takes the document as a structure is given a frozen copy
			of it, and, in a language that has the notion, is held to strict rules, so
			that a script which changes what it was given fails (§2.4.5) and its error
			is recorded. A copy of the document is made and frozen every time, so this
			is for finding the fault, and not for leaving on.

		*/
		strict: false,

		/*

			Resolver for string package references (APInt 2.1.2).
			Signature: (location) -> Promise<packageObject>. Where the host has
			`fetch`, the default reads the location as a JSON file, relative to the
			page; a host may replace it (or, where there is no `fetch`, supply one:
			documents using string references without a resolver are reported as
			errors rather than silently dropped).

		*/
		resolve: typeof fetch === "function" ? location => fetch(location).then(response => {

			if(!response.ok)
				throw new Error("HTTP " + response.status);

			return response.json();
		}) : null,

		// ---------------------------------------------------------------- paths

		pathKey: path => JSON.stringify(path),

		/* Accepts a list of aliases or a period-delimited string. */
		parsePath: path =>
			Array.isArray(path) ? path.slice() :
			typeof path === "string" ? path.split(".") : [],

		/*

			Resolves an APInt element path against a package. Adjacent aliases
			need not be immediate parent and child (APInt 2.1.4), so each alias
			is searched for breadth-first among descendants. Honours the ID
			property protocol (APInt 2.2.1).

		*/
		getElement: (pkg, path) => {

			path = ace.parsePath(path);

			let current = { element: pkg, path: [] };

			for(const alias of path) {

				let found = null;
				let queue = [current];

				while(queue.length > 0 && found == null) {

					let node = queue.shift();
					let element = node.element;

					if(!isObject(element))
						continue;

					for(const field of ["utilities", "packages"]) {

						if(!isObject(element[field]))
							continue;

						for(const key of Object.keys(element[field])) {

							let child = element[field][key];
							let entry = {
								element: child,
								path: node.path.concat([key])
							};

							if(key === alias || ace.hasId(child, alias)) {

								found = entry;
								break;
							}

							queue.push(entry);
						}

						if(found != null)
							break;
					}
				}

				if(found == null)
					return null;

				current = found;
			}

			return current;
		},

		hasId: (element, alias) => {

			let id = isObject(element?.properties) ?
				(element.properties.id != null ?
					element.properties.id :
					element.properties.meta?.id) :
				null;

			return Array.isArray(id) ? id.includes(alias) : id === alias;
		},

		// ---------------------------------------------------- JSON merge patch

		/*

			RFC 7386. Objects merge recursively, null deletes, arrays and
			primitives replace wholesale.

		*/
		merge: (target, patch) => {

			if(!isObject(patch))
				return clone(patch);

			if(!isObject(target))
				target = { };

			Object.keys(patch).forEach(key => {

				if(patch[key] === null) {

					delete target[key];
					return;
				}

				target[key] = ace.merge(target[key], patch[key]);
			});

			return target;
		},

		/* A copy of a document that nothing can write to, all the way down. */
		frozen: value => {

			const freeze = item => {

				if(item !== null && typeof item === "object" && !Object.isFrozen(item)) {

					Object.keys(item).forEach(key => freeze(item[key]));
					Object.freeze(item);
				}

				return item;
			};

			return freeze(JSON.parse(JSON.stringify(value)));
		},

		// ------------------------------------------------ document resolution

		/*

			Walks the document and returns every component and entity, with
			package properties bubbled down to descendants per APInt 2.1.2.
			The `meta` field is excluded from bubbling per APInt 2.2.3.

		*/
		collect: (context, doc) => {

			let components = [];
			let entities = [];
			let errors = [];

			/*

				A path's key is JSON.stringify of the path (see pathKey): made here a
				piece at a time, from the key of the path above, which is much less
				work than writing every path out in full (an entity, each of its
				components and each of the parents of each component all want one,
				a document has thousands, and this runs twice a frame). The pieces
				of a key are the same strings as JSON.stringify gives.

			*/
			const quoted = new Map();
			const quote = text => {

				let piece = quoted.get(text);

				if(piece === undefined) {

					piece = JSON.stringify(text);
					quoted.set(text, piece);
				}

				return piece;
			};

			/* an entity's key to the key of the entity above it (none, for the top ones) */
			const parents = new Map();

			/* the locations that the document names, in this walk (what is not named any more is let go of, at the end of it) */
			const named = new Set();

			const inherit = (parent, own) => {

				if(own == null)
					return parent;

				let result = null;

				for(const key in own) {

					if(key === "meta")
						continue;

					/* (a copy only when there is something to add: most packages say nothing but their `meta`) */
					if(result === null)
						result = Object.assign({ }, parent);

					result[key] = own[key];
				}

				return result === null ? parent : result;
			};

			/* §2.1.7.1: a thing tagged for one kind of host is not acknowledged on the other, and one tagged for both on neither */
			const dependent = ace.host.dependent === true;
			const foreign = tags => {

				let only = tags.includes("dependent"), never = tags.includes("independent");

				return (only && never) || (only && !dependent) || (never && dependent);
			};

			/* §2.2.22: whether what the host adds is trusted is what the document said when it was loaded (the `world`'s `trustExternal`), and is not read again */
			if(context.trustExternal === undefined) {

				context.trustExternal = false;

				/* the `world` of §2.2.22: in the root entity or in a package directly in the root, the first one found; not one a tag hides */
				const world = utilities => {

					for(const name in (isObject(utilities) ? utilities : { })) {

						const node = utilities[name];
						const props = isObject(node) ? node.properties : null;

						if(isObject(props) && Array.isArray(props.tags) && props.tags.includes(TAG) && props.tags.includes("world"))
							return props;
					}

					return null;
				};

				let found = isObject(doc) ? world(doc.utilities) : null;

				if(found === null && isObject(doc) && isObject(doc.packages))
					for(const key in doc.packages) {

						const pkg = doc.packages[key];

						if(key === "engine" || key === "external" || !isObject(pkg))
							continue;

						const meta = isObject(pkg.properties) && isObject(pkg.properties.meta) ? pkg.properties.meta : { };

						if(foreign(Array.isArray(meta.tags) ? meta.tags : [ ]))
							continue;

						found = world(pkg.utilities);

						if(found !== null)
							break;
					}

				context.trustExternal = found !== null && isObject(found.data) && found.data.trustExternal === true;
			}

			/* §2.1.7.2: what a host adds is its own, and a document that brings a package of that name has it discarded on load */
			if(!dependent && isObject(doc) && isObject(doc.packages) && "external" in doc.packages)
				delete doc.packages.external;

			const walk = (pkg, path, inherited, reserved, inner, parentKey, hidden, external) => {

				/* a package that arrived from a location, and stands in the document as any other does (§2.7): while it does, the location is named */
				if(context != null && context.located != null && isObject(pkg) && context.located.has(pkg))
					named.add(context.located.get(pkg));

				if(typeof pkg === "string") {

					named.add(pkg);

					let resolved = context != null ?
						context.references[pkg] : null;

					if(resolved === undefined) {

						errors.push({
							path,
							message: "unresolved package reference: " + pkg
						});

						if(context != null)
							ace.request(context, pkg);

						return;
					}

					if(resolved === null)
						return;

					pkg = resolved;
				}

				if(!isObject(pkg))
					return;

				let props = inherit(inherited, pkg.properties);
				let meta = isObject(pkg.properties?.meta) ?
					pkg.properties.meta : { };

				let ownTags = Array.isArray(meta.tags) ? meta.tags : [];

				hidden = hidden === true || foreign(ownTags);
				external = external === true || ownTags.includes("external");

				let key = "[" + inner + "]";
				let ownKeyOf = key;

				if(path.length > 0) {

					parents.set(key, parentKey);

					entities.push({
						kind: "entity",
						path,
						key,
						id: Array.isArray(meta.id) ? meta.id[0] : meta.id,
						element: pkg,
						meta,
						tags: Array.isArray(meta.tags) ? meta.tags : [],
						data: isObject(meta.data) ? meta.data : { },
						reserved
					});
				}

				Object.keys(
					isObject(pkg.utilities) ? pkg.utilities : { }
				).forEach(key => {

					let utility = pkg.utilities[key];

					if(!isObject(utility))
						return;

					let ownKey = "[" + inner + "]";
					let uprops = inherit(props, utility.properties);
					let tags = Array.isArray(uprops.tags) ? uprops.tags : null;

					if(tags == null || !tags.includes(TAG) || tags.length === 0)
						return;

					let type = tags[0] === TAG ? null : tags[0];

					if(type == null) {

						errors.push({
							path: path.concat([key]),
							message: "component has no primary tag"
						});

						return;
					}

					/* a thing not acknowledged here is a utility without the tag (§2.1.1.1): still in the document, and not a component */
					if(hidden || foreign(tags))
						return;

					if((external || tags.includes("external")) && DANGEROUS.includes(type) && context.trustExternal !== true)
						return;

					components.push({
						kind: "component",
						type,
						path: path.concat([key]),
						key: "[" + (inner.length > 0 ? inner + "," : "") + quote(key) + "]",
						id: Array.isArray(uprops.id) ? uprops.id[0] : uprops.id,
						entity: path,
						entityKey: ownKey,
						element: utility,
						properties: uprops,
						tags,
						data: isObject(uprops.data) ? uprops.data : { },
						reserved
					});
				});

				Object.keys(
					isObject(pkg.packages) ? pkg.packages : { }
				).forEach(key => {

					/*

						A location that has been answered is integrated as the package it
						stands for (APInt 2.1.2): the document is given a copy of it in the
						place of the string, and it is a package of the document from then
						on, seen and patched by scripts as any other. The location is kept
						beside it, so that it can be let go of when the package is.

					*/
					if(context != null && typeof pkg.packages[key] === "string" &&
						isObject(context.references[pkg.packages[key]])) {

						let location = pkg.packages[key];
						let copy = JSON.parse(JSON.stringify(context.references[location]));

						if(context.located == null)
							context.located = new WeakMap();

						context.located.set(copy, location);
						pkg.packages[key] = copy;
					}

					walk(
						pkg.packages[key],
						path.concat([key]),
						props,
						reserved || (path.length === 0 && key === RESERVED),
						inner.length > 0 ? inner + "," + quote(key) : quote(key),
						path.length > 0 ? ownKeyOf : null,
						hidden,
						external
					);
				});
			};

			walk(doc, [], { }, false, "", null);

			/*

				A reference is held for as long as the document names it: one that
				is named no more is released (the package, and the record of its
				state), and naming it again asks for it anew (§2.7 of the spec).

			*/
			if(context != null)
				Object.keys(context.references).forEach(location => {

					if(!named.has(location))
						ace.release(context, location);
				});

			/*

				A package is part of the scene only if something beneath it is a
				component. APInt utilities without the tag are data — world
				content, tables, saved state — and the packages holding them are
				a filing system, not a place. Marking them keeps an adapter from
				building a transform for every row of a table.

			*/
			let scene = { };

			components.forEach(record => {

				/* up from the component's entity, through the entities above it, until one already known (the root is not one of them) */
				for(let up = record.entityKey; up != null && parents.has(up) && scene[up] !== true; up = parents.get(up))
					scene[up] = true;
			});

			entities.forEach(record => {

				record.scene = scene[record.key] === true;
			});

			return { components, entities, errors };
		},

		/* Identity is the declared id where present, else the element path. */
		identity: record =>
			record.id != null ? "#" + record.id : record.key,

		/*

			The life of a reference: named by the document, it is requested; it is
			`loading` until the resolver answers, then `loaded` (and its package is
			in the document's place) or `failed` (and nothing is); when the
			document stops naming it, it is released, whatever it was doing, and an
			answer that comes after is let fall. `context.referenceState` holds the
			state of each, by location, and is written into the reserved entity
			by the adapter (§2.5, §2.7).

		*/
		request: (context, location) => {

			if(context.references[location] !== undefined)
				return;

			if(context.referenceState == null)
				context.referenceState = { };

			context.references[location] = null;

			if(typeof ace.resolve !== "function") {

				context.referenceState[location] = "failed";
				return;
			}

			context.referenceState[location] = "loading";

			let ask = { };

			(context.asked = context.asked != null ? context.asked : { })[location] = ask;

			Promise.resolve().then(() => ace.resolve(location)).then(pkg => {

				if(context.asked[location] !== ask)
					return;

				delete context.asked[location];

				if(pkg == null || typeof pkg !== "object")
					throw new Error("no package");

				context.references[location] = pkg;
				context.referenceState[location] = "loaded";

			}).catch(() => {

				if(context.asked[location] !== ask)
					return;

				delete context.asked[location];
				context.references[location] = null;
				context.referenceState[location] = "failed";
			});
		},

		release: (context, location) => {

			delete context.references[location];

			if(context.referenceState != null)
				delete context.referenceState[location];

			if(context.asked != null)
				delete context.asked[location];
		},


		// ------------------------------------------------------- engine state

		/*

			Adapters and operators write reflected data points here. The core
			flushes them into the document once per frame, after scripts have
			run, so that script writes to a state object are discarded.

		*/
		/* What `launch` says is fixed for the run (§2.1.3): put back as it was, after each script. */
		keepLaunch: context => {

			if(context == null || context.launch == null || !isObject(context.data))
				return;

			const into = (holder, name) => isObject(holder[name]) ? holder[name] : (holder[name] = { });

			let packages = into(context.data, "packages");
			let state = into(into(into(into(packages, RESERVED), "properties"), "meta"), "state");

			state.launch = clone(context.launch);
		},

		setState: (context, target, state) => {

			let key = typeof target === "string" ?
				target : ace.identity(target);

			context.state[key] = Object.assign(
				context.state[key] != null ? context.state[key] : { }, state
			);
		},

		clearState: (context, target) => {

			delete context.state[
				typeof target === "string" ? target : ace.identity(target)
			];
		},

		flush: context => {

			const write = record => {

				/*

					The adapter rewrites the reserved entity wholesale at the
					top of each frame, so its state must not be flushed over.

				*/
				if(record.reserved)
					return;

				let state = context.state[ace.identity(record)];

				if(record.kind === "entity") {

					if(state == null) {

						if(record.meta.state != null)
							delete record.meta.state;

						return;
					}

					record.element.properties =
						isObject(record.element.properties) ?
							record.element.properties : { };

					record.element.properties.meta =
						isObject(record.element.properties.meta) ?
							record.element.properties.meta : { };

					record.element.properties.meta.state = state;

					return;
				}

				if(state == null) {

					if(record.element.properties?.state != null)
						delete record.element.properties.state;

					return;
				}

				record.element.properties =
					isObject(record.element.properties) ?
						record.element.properties : { };

				record.element.properties.state = state;
			};

			context.resolved.entities.forEach(write);
			context.resolved.components.forEach(write);
		},

		// -------------------------------------------------------- consumables

		/*

			Applies and clears one-shot command fields. Runs after the changes
			are applied (§2.1.2.6), so a consumed field never registers as
			a change.

		*/
		consume: context => {

			const fire = (record, fields, dataObject, owner) => {

				owner = owner != null ? owner : record;

				fields.forEach(field => {

					if(!(field in dataObject))
						return;

					let value = dataObject[field];
					let instance = context.instances[ace.identity(owner)];

					ace.dispatch(
						context,
						owner.type,
						"onConsume",
						[
							context,
							instance != null ? instance : owner,
							field,
							value
						]
					);

					delete dataObject[field];

					/*

						The reconciler's snapshot was taken while the field was
						still present. Clearing it there too keeps the two in
						agreement, so consuming a command never registers as a
						change on the following frame.

					*/
					if(owner === record && instance != null && instance.data != null)
						delete instance.data[field];
				});
			};

			context.resolved.components.forEach(record => {

				let fields = CONSUMABLE[record.type];

				if(fields != null)
					fire(record, fields, record.data);
			});

			/*

				Entity transform fields are consumable only where the entity
				carries a dynamic body; otherwise they are ordinary authored
				state and must persist.

			*/
			/* (the bodies are found once, and not by a search of every component for every entity) */
			let bodies = new Map();

			context.resolved.components.forEach(component => {

				if(component.type === "body" && !bodies.has(component.entityKey))
					bodies.set(component.entityKey, component);
			});

			context.resolved.entities.forEach(record => {

				let body = bodies.get(record.key);

				if(body == null)
					return;

				let mode = body.data.mode != null ? body.data.mode : "dynamic";

				if(mode !== "dynamic")
					return;

				fire(record, CONSUMABLE[""], record.data, body);
			});
		},

		// ------------------------------------------------------------ scripts

		runScripts: (context, phase) => {

			let scripts = context.resolved.components.filter(record =>
				record.type === "script" &&
				!record.reserved &&
				(record.data.enabled !== false) &&
				((record.data.phase != null ? record.data.phase : "update")
					=== phase)
			).sort((a, b) => {

				let order = (a.data.order != null ? a.data.order : 0) -
					(b.data.order != null ? b.data.order : 0);

				return order !== 0 ? order :
					a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
			});

			/*

				The document is turned to text when a script is to be given it and has
				not been since it last changed, and not for every script of the frame:
				a script that changes nothing leaves the text as it was, and one that
				takes the document as a structure (`input: "object"`) is given no text
				at all (§2.4.5).

			*/
			let serial = null;
			const serialize = () => serial != null ? serial : (serial = JSON.stringify(context.data));

			/* Helpers (`helper: true`, §2.4.6) are not run: their code is put before that of every other script of their language, in their order. */
			let helperMemo = { };
			const helpersOf = language => helperMemo[language] != null ? helperMemo[language] : (helperMemo[language] = context.resolved.components.filter(record =>
				record.type === "script" && !record.reserved && record.data.helper === true &&
				record.data.enabled !== false &&
				(record.data.language != null ? record.data.language : "js").toLowerCase() === language &&
				typeof record.element.content === "string"
			).sort((a, b) => {

				let order = (a.data.order != null ? a.data.order : 0) -
					(b.data.order != null ? b.data.order : 0);

				return order !== 0 ? order :
					a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
			}).map(record => record.element.content));

			scripts = scripts.filter(record => record.data.helper !== true);

			/*

				After a script's patch the document is walked again for what is in it,
				because the patch may have added, removed, switched off or changed a
				script that is still to run. When it plainly has not (it touched only the
				data of things that are not scripts) the walk waits until it is wanted:
				after the last script, once, and not between each pair of them.

			*/
			let stale = false;

			const touchesScripts = (patch, at) => {

				if(!isObject(patch))
					return true;

				if(!isObject(at))
					at = { };

				return Object.keys(patch).some(key => {

					let value = patch[key];

					if(key === "properties") {

						/* (what a package says of itself, bar `meta`, is inherited by what is in it, scripts among it) */
						return !isObject(value) || Object.keys(value).some(name => name !== "meta");
					}

					if(key === "utilities") {

						if(!isObject(value))
							return true;

						return Object.keys(value).some(name => {

							let utility = value[name];
							let existing = isObject(at.utilities) ? at.utilities[name] : null;

							if(utility === null || !isObject(utility))
								return !isObject(existing) || !isObject(existing.properties) ||
									!Array.isArray(existing.properties.tags) || existing.properties.tags[0] === "script";

							/* a change of tags, or of a script's code, source or data, is a change to a script */
							let tags = isObject(utility.properties) && Array.isArray(utility.properties.tags) ? utility.properties.tags :
								(isObject(existing) && isObject(existing.properties) && Array.isArray(existing.properties.tags) ? existing.properties.tags : null);

							if(isObject(utility.properties) && utility.properties.tags !== undefined)
								return true;

							return tags == null || tags[0] === "script";
						});
					}

					if(key === "packages") {

						if(!isObject(value))
							return true;

						return Object.keys(value).some(name => {

							let child = value[name];

							if(!isObject(child))
								return true;

							return touchesScripts(child, isObject(at.packages) ? at.packages[name] : null);
						});
					}

					/* anything else at a package (a field this does not know) is not taken to be harmless */
					return true;
				});
			};

			/*

				Does a patch change the shape of the document (a package, a component,
				a field a package passes down), or only what is in the data of
				something that is already there? The walk's result holds the data
				of each entity and component itself, not a copy, so a change that
				goes into data in place leaves the result as true as it was, and it
				need not be made again. Asked of a patch before it is merged, against
				the document as it was.

			*/
			const reshapes = (patch, at) => {

				if(!isObject(patch) || !isObject(at))
					return true;

				return Object.keys(patch).some(key => {

					let value = patch[key];

					if(key === "properties") {

						if(!isObject(value) || !isObject(at.properties))
							return true;

						return Object.keys(value).some(name => {

							if(name !== "meta")
								return true;

							let meta = value.meta;
							let held = at.properties.meta;

							if(!isObject(meta) || !isObject(held))
								return true;

							return Object.keys(meta).some(field =>
								field !== "data" || !isObject(meta.data) || !isObject(held.data));
						});
					}

					if(key === "utilities") {

						if(!isObject(value) || !isObject(at.utilities))
							return true;

						return Object.keys(value).some(name => {

							let utility = value[name];
							let held = at.utilities[name];

							if(!isObject(utility) || !isObject(held) || !isObject(held.properties))
								return true;

							return Object.keys(utility).some(field => {

								if(field !== "properties" || !isObject(utility.properties))
									return true;

								return Object.keys(utility.properties).some(name =>
									name !== "data" || !isObject(utility.properties.data) || !isObject(held.properties.data));
							});
						});
					}

					if(key === "packages") {

						if(!isObject(value) || !isObject(at.packages))
							return true;

						return Object.keys(value).some(name => reshapes(value[name], at.packages[name]));
					}

					return true;
				});
			};

			scripts.forEach(record => {

				let id = ace.identity(record);

				/*

					An earlier script in this frame may have removed or disabled
					this one; the schedule was fixed before any of them ran.

				*/
				let current = context.resolved.components.find(
					candidate => candidate.type === "script" && ace.identity(candidate) === id
				);

				if(current == null || current.type !== "script" ||
					current.data.enabled === false) {

					return;
				}

				record = current;

				let compiled = context.scripts[id];
				let language0 = (record.data.language != null ? record.data.language : "js").toLowerCase();
				let helpers = helpersOf(language0);
				let text = helpers.length > 0 && typeof record.element.content === "string" ?
					helpers.join("\n") + "\n" + record.element.content : record.element.content;
				let held = (record.data.strict === true || ace.strict === true) &&
					String(record.data.input).toLowerCase() === "object" && language0 === "js" && typeof text === "string";

				if(held)
					text = '"use strict";\n' + text;

				if(compiled == null || compiled.source !== text) {

					let language = (
						record.data.language != null ? record.data.language : "js"
					).toLowerCase();

					let compiler = ace.languages[language];

					if(compiler == null) {

						ace.setState(context, record, {
							error: "unsupported script language: " + language
						});

						return;
					}

					if(typeof record.element.content !== "string") {

						ace.setState(context, record, {
							error: record.element.source != null ?
								"script source has not been loaded" :
								"script has no content"
						});

						return;
					}

					try {

						compiled = {
							source: text,
							fn: compiler(text),
							runs: compiled != null ? compiled.runs : 0
						};

					} catch(error) {

						ace.setState(context, record, {
							error: "compile: " + error.message
						});

						return;
					}

					context.scripts[id] = compiled;
				}

				let mode = (
					record.data.mode != null ? record.data.mode : "blunt"
				).toLowerCase();

				if(mode !== "blunt") {

					ace.setState(context, record, {
						error: "unimplemented script mode: " + mode
					});

					return;
				}

				let started = Date.now();
				let output;

				let input = (
					record.data.input != null ? record.data.input : "string"
				).toLowerCase();

				if(input !== "string" && !(input === "object" && ace.objects[language0] === true)) {

					ace.setState(context, record, {
						error: "unsupported input for language " + language0 + ": " + input
					});

					return;
				}

				try {

					output = input === "object" ?
						compiled.fn(held ? ace.frozen(context.data) : context.data, record.path) :
						compiled.fn(serialize(), JSON.stringify(record.path));

				} catch(error) {

					ace.keepLaunch(context);

					ace.setState(context, record, {
						error: error.message,
						runs: compiled.runs,
						duration: (Date.now() - started) / 1000
					});

					return;
				}

				compiled.runs++;

				ace.keepLaunch(context);

				ace.setState(context, record, {
					error: null,
					runs: compiled.runs,
					duration: (Date.now() - started) / 1000
				});

				if(output == null || output === "")
					return;

				let parsed;

				try {

					/* (a script that takes the document as a structure may give its answer as one, too) */
					parsed = typeof output === "object" ? output : JSON.parse(output);

				} catch(error) {

					ace.setState(context, record, {
						error: "output is not valid JSON: " + error.message
					});

					return;
				}

				let outputMode = (
					record.data.output != null ? record.data.output : "patch"
				).toLowerCase();

				let reshaped = outputMode === "override" || reshapes(parsed, context.data);

				if(outputMode === "override")
					context.data = parsed;
				else
					ace.merge(context.data, parsed);

				serial = null;

				ace.keepLaunch(context);

				/* The document changed underneath us; re-resolve for the next script, unless the change cannot be to one. */
				if(outputMode === "override" || touchesScripts(parsed, context.data)) {

					context.resolved = ace.collect(context, context.data);
					stale = false;

				} else if(reshaped)
					stale = true;
			});

			if(stale)
				context.resolved = ace.collect(context, context.data);
		},

		// -------------------------------------------------------- reconciler

		dispatch: (context, type, hook, args) => {

			let operator = context.registry[type];

			if(operator == null || operator[hook] == null)
				return undefined;

			try {

				return operator[hook](...args);

			} catch(error) {

				context.errors.push({
					type,
					hook,
					message: error.message,
					stack: error.stack
				});

				return undefined;
			}
		},

		reconcile: context => {

			let present = { };

			context.resolved.components.filter(
				record => !record.reserved && record.type !== "script"
			).forEach(record => {

				present[ace.identity(record)] = record;
			});

			/* Destroy instances whose components have left the document. */
			Object.keys(context.instances).forEach(id => {

				if(present[id] != null)
					return;

				let instance = context.instances[id];

				ace.dispatch(
					context, instance.type, "onDestroy", [context, instance]
				);

				delete context.instances[id];
				context.instanceVersion = (context.instanceVersion || 0) + 1;
				ace.clearState(context, id);
			});

			/*

				Create in operator-declared order so that dependencies such as
				physics world initialisation precede the components that need
				them, rather than depending on key iteration order.

			*/
			let pending = Object.keys(present).filter(
				id => context.instances[id] == null
			).sort((a, b) => {

				let ranked = record => {

					let operator = context.registry[record.type];

					return operator != null && operator.order != null ?
						operator.order : 0;
				};

				let order = ranked(present[a]) - ranked(present[b]);

				return order !== 0 ? order : a < b ? -1 : a > b ? 1 : 0;
			});

			pending.forEach(id => {

				let record = present[id];

				let instance = {
					id,
					type: record.type,
					path: record.path,
					key: record.key,
					entity: record.entity,
					entityKey: record.entityKey,
					record,
					data: clone(record.data),
					source: clone(record.element.source),
					content: record.element.content,
					/* (what they were as text, kept: the check for a change below then writes the new out and compares, and does not write the old out again as well, for every component of every frame) */
					dataText: JSON.stringify(record.data),
					sourceText: JSON.stringify(record.element.source),
					object: null
				};

				let object = ace.dispatch(
					context, record.type, "onCreate", [context, instance]
				);

				if(object === undefined) {

					if(context.registry[record.type] == null) {

						/* §2.1.1.1: a type this host does not know has no effect, and says so */
						ace.setState(context, record, { supported: false });
						context.errors.push({
							type: record.type,
							hook: "onCreate",
							message: "no operator registered for component type"
						});
					}

					return;
				}

				instance.object = object;
				context.instances[id] = instance;
				context.instanceVersion = (context.instanceVersion || 0) + 1;
			});

			/* Fire change against the snapshot, then resynchronise it. */
			Object.keys(context.instances).forEach(id => {

				let instance = context.instances[id];
				let record = present[id];

				if(record == null)
					return;

				instance.record = record;

				let dataText = JSON.stringify(record.data);
				let sourceText = JSON.stringify(record.element.source);

				let changed =
					dataText !== instance.dataText ||
					sourceText !== instance.sourceText ||
					record.element.content !== instance.content;

				if(!changed)
					return;

				let previous = {
					data: instance.data,
					source: instance.source,
					content: instance.content
				};

				instance.data = clone(record.data);
				instance.source = clone(record.element.source);
				instance.dataText = dataText;
				instance.sourceText = sourceText;
				instance.content = record.element.content;

				ace.dispatch(
					context, instance.type, "onChange", [context, instance, previous]
				);
			});
		},

		update: context => {

			Object.keys(context.instances).forEach(id => {

				let instance = context.instances[id];

				ace.dispatch(
					context, instance.type, "onUpdate", [context, instance]
				);
			});
		},

		// ------------------------------------------------------------- frame

		step: context => {

			context.errors = [];
			context.frame++;

			if(ace.adapter.onSync != null)
				ace.adapter.onSync(context);

			context.resolved = ace.collect(context, context.data);

			if(context.frame === 1)
				ace.runScripts(context, "start");

			ace.runScripts(context, "update");

			/*

				Scripts of the phase "step" run once for each fixed step of the
				simulation (§2.2.5, §2.3.13): the time that has passed is carried
				over and spent in whole steps, at most four in a frame, so that a
				stall does not compound.

			*/
			let size = context.meta.step != null ? context.meta.step : 1 / 60;

			context.meta.stepSpent = Math.min(
				(context.meta.stepSpent != null ? context.meta.stepSpent : 0) +
				(context.meta.frame != null ? context.meta.frame : size), size * 4
			);

			while(context.meta.stepSpent >= size - 1e-9) {

				context.meta.stepSpent -= size;
				ace.runScripts(context, "step");
			}

			ace.reconcile(context);
			ace.consume(context);

			if(ace.adapter.onReflect != null)
				ace.adapter.onReflect(context);

			ace.update(context);
			ace.flush(context);

			context.errors = context.errors.concat(context.resolved.errors);

			return context;
		},

		// ------------------------------------------------------------ context

		register: operators => {

			(Array.isArray(operators) ? operators : [operators]).forEach(
				operator => ace.operators.push(operator)
			);
		},

		context: (data, meta) => {

			let registry = { };

			ace.operators.forEach(operator => {

				let types = operator.types != null ?
					operator.types : [operator.type];

				types.filter(type => type != null).forEach(type => {

					registry[type] = operator;
				});
			});

			return {
				meta: meta != null ? meta : { },
				data: data != null ? data : { },
				registry,
				instances: { },
				scripts: { },
				state: { },
				references: { },
				resolved: { components: [], entities: [], errors: [] },
				errors: [],
				frame: 0,
				running: false
			};
		},

		dispose: context => {

			context.running = false;

			Object.keys(context.instances).forEach(id => {

				let instance = context.instances[id];

				ace.dispatch(
					context, instance.type, "onDestroy", [context, instance]
				);
			});

			context.instances = { };
			context.instanceVersion = (context.instanceVersion || 0) + 1;
			context.state = { };
			context.scripts = { };

			if(ace.adapter.onDispose != null)
				ace.adapter.onDispose(context);

			return context;
		}
	};

	return ace;
});
