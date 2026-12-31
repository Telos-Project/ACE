/*

	jsToGd — turns an ACE agnostic script written in JavaScript into one
	written in GDScript.

	An agnostic script is the body of a function taking a serialisation of the
	document and the path of the script within it, and returning either nothing
	or a patch. Nothing in that contract mentions a language, and Godot has no
	JavaScript engine on the desktop, so the honest way to run a JavaScript
	document there is to translate it at export and let GDScript run it.

	This covers the language the ACE demos are written in and nothing more. It
	refuses anything it does not understand rather than guessing, because a
	translation that is quietly wrong is worse than one that did not happen:
	the export says which construct it could not take, and the script is left
	in JavaScript for a bridge to run.

	What it does not do is check that the result behaves the same. The emitted
	GDScript is parsed and scope checked, so it is known to be a program; that
	it is the same program is argued for below, construct by construct, and not
	demonstrated.

*/

const acorn = require("acorn");

const KEYWORDS = new Set([
	"if", "elif", "else", "for", "while", "match", "return", "var", "const",
	"func", "static", "class", "class_name", "extends", "enum", "signal",
	"and", "or", "not", "in", "is", "as", "pass", "break", "continue",
	"await", "self", "super", "null", "true", "false", "void", "when",
	"assert", "breakpoint", "range", "load", "preload", "print"
]);

/*

	Every name is prefixed. JavaScript and GDScript do not reserve the same
	words, and a script is free to call a variable `range` or `in`.

*/
const local = (name) => "_v_" + name;
const method = (name) => "_fn_" + name;

const MATH = {
	min: "min", max: "max", abs: "abs", floor: "floor", ceil: "ceil",
	round: "round", sqrt: "sqrt", sin: "sin", cos: "cos", tan: "tan",
	atan2: "atan2", pow: "pow", sign: "sign", log: "log", exp: "exp",
	acos: "acos", asin: "asin", atan: "atan", trunc: "trunc", sinh: "sinh", cosh: "cosh", tanh: "tanh"
};

/* the names that a script of the browser reaches for and that have no meaning here: they read as nothing */
const ABSENT = new Set(["document", "window", "navigator", "location", "localStorage", "performance"]);

/* a value that is certainly a number, whatever the document holds: arithmetic and the Math library make numbers */
const isNum = (node) => {

	switch(node.type) {

		case "Literal": return typeof node.value === "number";
		case "UnaryExpression": return node.operator === "-" || node.operator === "+" || (node.operator === "~");
		case "UpdateExpression": return true;
		case "BinaryExpression":

			if(["-", "*", "/", "%", "&", "|", "^", "<<", ">>", ">>>"].includes(node.operator)) return true;
			if(node.operator === "+") return isNum(node.left) && isNum(node.right);

			return false;

		case "MemberExpression": return !node.computed && node.property.name === "length";
		case "CallExpression":

			if(node.callee.type === "MemberExpression" && node.callee.object.type === "Identifier" && node.callee.object.name === "Math" &&
				node.callee.property.name !== "random" || (node.callee.type === "MemberExpression" && node.callee.property.name === "random"))
				return true;

			return node.callee.type === "Identifier" && ["parseInt", "parseFloat", "Number"].includes(node.callee.name);

		case "ConditionalExpression": return isNum(node.consequent) && isNum(node.alternate);
	}

	return false;
};

/* one count for the whole script, so that a name made for a callback is not made again inside the function that holds it */
let tempCount = 0;

/* a value that is read twice without being read twice: it is only names and fields and arithmetic, which has no effect to repeat */
const pure = (node) => {

	switch(node.type) {

		case "Identifier": case "Literal": return true;
		case "MemberExpression": return pure(node.object) && (!node.computed || pure(node.property));
		case "UnaryExpression": return node.operator !== "delete" && pure(node.argument);
		case "BinaryExpression": case "LogicalExpression": return pure(node.left) && pure(node.right);
		case "ConditionalExpression": return pure(node.test) && pure(node.consequent) && pure(node.alternate);
	}

	return false;
};

class Unsupported extends Error {

	constructor(node, why) {

		super(why + " (" + node.type + ")");

		this.node = node;
	}
}

/*

	Names. A script is read once before it is translated, to say what each name
	in it is: which declaration it comes from (by the rules of JavaScript's
	scopes), whether that is a function or a value, and whether a function
	written inside another needs it. Every declaration is given a name of its
	own in the whole script, so that a name used again in another block, or
	inside a function, or one that hides a function of the same name, is not
	confused with the first.

	What a named function (a method, here) uses from the function around it
	cannot be a local, so it is held on the object. What is only used by a
	callback written in place, which GDScript captures by value, stays a local
	unless the callback changes it.

*/
const analyse = (program) => {

	let used = new Map();

	const unique = (name) => {

		let count = (used.get(name) || 0) + 1;

		used.set(name, count);

		return count === 1 ? name : name + "_" + count;
	};

	class Scope {

		constructor(parent, fn) {

			this.parent = parent;
			this.fn = fn;
			this.names = new Map();
		}

		find(name) {

			for(let scope = this; scope != null; scope = scope.parent) {

				if(scope.names.has(name))
					return scope.names.get(name);
			}

			return null;
		}
	}

	const declare = (scope, id, isFn) => {

		if(scope.names.has(id.name)) {

			id.__b = scope.names.get(id.name);

			return id.__b;
		}

		let binding = { name: id.name, gd: unique(id.name), fn: scope.fn, isFn: isFn === true, member: false };

		scope.names.set(id.name, binding);
		id.__b = binding;

		return binding;
	};

	const patternNames = (pattern, found) => {

		if(pattern == null)
			return found;

		switch(pattern.type) {

			case "Identifier": found.push(pattern); break;
			case "ArrayPattern": pattern.elements.forEach(entry => patternNames(entry, found)); break;
			case "ObjectPattern": pattern.properties.forEach(entry => patternNames(entry.type === "RestElement" ? entry.argument : entry.value, found)); break;
			case "AssignmentPattern": patternNames(pattern.left, found); break;
			case "RestElement": patternNames(pattern.argument, found); break;
		}

		return found;
	};

	const isInlineCallback = (node, parent) =>
		parent != null && parent.type === "CallExpression" && parent.arguments.length === 1 && parent.arguments[0] === node &&
		parent.callee.type === "MemberExpression" && !parent.callee.computed && parent.callee.property.name === "forEach";

	const isMethodInit = (node, parent) =>
		parent != null && parent.type === "VariableDeclarator" && parent.init === node && parent.id.type === "Identifier";

	/* the declarations a block holds directly, which are there before the statements run */
	const hoist = (statements, scope, functionScope) => {

		const visit = (node, top) => {

			if(node == null)
				return;

			if(node.type === "VariableDeclaration") {

				node.declarations.forEach(entry => {

					patternNames(entry.id, []).forEach(id => {

						if(node.kind === "var" && !top)
							declare(functionScope, id, false);
						else if(top)
							declare(scope, id, entry.init != null && entry.id.type === "Identifier" &&
								(entry.init.type === "ArrowFunctionExpression" || entry.init.type === "FunctionExpression"));
					});
				});

				return;
			}

			if(node.type === "FunctionDeclaration" && top) {

				declare(scope, node.id, true);

				return;
			}

			/* var, in a nested block, belongs to the function */
			if(["IfStatement", "ForStatement", "ForOfStatement", "ForInStatement", "WhileStatement", "BlockStatement", "TryStatement", "SwitchStatement"].includes(node.type)) {

				Object.keys(node).forEach(key => {

					let value = node[key];

					if(Array.isArray(value))
						value.forEach(entry => entry != null && typeof entry.type === "string" && visit(entry, false));
					else if(value != null && typeof value.type === "string" && key !== "test" && key !== "discriminant")
						visit(value, false);
				});
			}
		};

		statements.forEach(statement => visit(statement, true));
	};

	/* who is the function that a place belongs to, for the purpose of what it can see: a callback written in place for forEach is part of the function around it */
	const owner = (fn) => { while(fn != null && fn.inline) fn = fn.parent; return fn; };

	const reference = (id, scope, assigned) => {

		let binding = scope.find(id.name);

		if(binding == null)
			return;

		id.__b = binding;

		let here = owner(scope.fn);
		let home = owner(binding.fn);

		if(here === home)
			return;

		/* declared outside the function that uses it: the functions between decide whether it can stay a local */
		for(let fn = here; fn != null && fn !== home; fn = owner(fn.parent)) {

			if(fn.method) {

				binding.member = true;

				return;
			}

			if(assigned)
				binding.member = true;
		}
	};

	const walk = (node, scope, parent, assigned) => {

		if(node == null || typeof node.type !== "string")
			return;

		switch(node.type) {

			case "Identifier":

				reference(node, scope, assigned === true);

				return;

			case "MemberExpression":

				walk(node.object, scope, node, false);

				if(node.computed)
					walk(node.property, scope, node, false);

				return;

			case "Property":

				if(node.computed)
					walk(node.key, scope, node, false);

				walk(node.value, scope, node, false);

				return;

			case "AssignmentExpression":

				walk(node.left, scope, node, node.left.type === "Identifier");
				walk(node.right, scope, node, false);

				return;

			case "UpdateExpression":

				walk(node.argument, scope, node, node.argument.type === "Identifier");

				return;

			case "FunctionDeclaration":
			case "FunctionExpression":
			case "ArrowFunctionExpression": {

				let inline = isInlineCallback(node, parent);
				let method = node.type === "FunctionDeclaration" || isMethodInit(node, parent);
				let fn = { inline, method, parent: owner(scope.fn), node };
				let inner = new Scope(scope, fn);

				if(inline)
					fn.parent = scope.fn;

				node.params.forEach(param => patternNames(param, []).forEach(id => declare(inner, id, false)));

				/* defaults are read inside */
				node.params.forEach(param => { if(param.type === "AssignmentPattern") walk(param.right, inner, node, false); });

				if(node.body.type === "BlockStatement") {

					hoist(node.body.body, inner, inner);
					node.body.body.forEach(statement => walk(statement, inner, node.body, false));

				} else
					walk(node.body, inner, node, false);

				return;
			}

			case "BlockStatement": {

				let inner = new Scope(scope, scope.fn);

				hoist(node.body, inner, functionScopeOf(scope));
				node.body.forEach(statement => walk(statement, inner, node, false));

				return;
			}

			case "ForStatement":
			case "ForOfStatement":
			case "ForInStatement": {

				let inner = new Scope(scope, scope.fn);
				let head = node.type === "ForStatement" ? node.init : node.left;

				if(head != null && head.type === "VariableDeclaration")
					head.declarations.forEach(entry => patternNames(entry.id, []).forEach(id => declare(inner, id, false)));

				if(node.type === "ForStatement") {

					walkDeclarationOrExpression(node.init, inner, node);
					walk(node.test, inner, node, false);
					walk(node.update, inner, node, false);

				} else {

					if(head != null && head.type !== "VariableDeclaration")
						walk(head, inner, node, true);

					walk(node.right, inner, node, false);
				}

				walk(node.body, inner, node, false);

				return;
			}

			case "VariableDeclaration":

				node.declarations.forEach(entry => {

					patternNames(entry.id, []).forEach(id => {

						if(id.__b == null)
							declare(scope, id, false);
					});

					walk(entry.init, scope, entry, false);
				});

				return;

			case "TryStatement":

				walk(node.block, scope, node, false);

				if(node.handler != null) {

					let inner = new Scope(scope, scope.fn);

					if(node.handler.param != null)
						patternNames(node.handler.param, []).forEach(id => declare(inner, id, false));

					walk(node.handler.body, inner, node, false);
				}

				walk(node.finalizer, scope, node, false);

				return;
		}

		Object.keys(node).forEach(key => {

			if(key === "type" || key === "start" || key === "end")
				return;

			let value = node[key];

			if(Array.isArray(value))
				value.forEach(entry => entry != null && typeof entry.type === "string" && walk(entry, scope, node, false));
			else if(value != null && typeof value.type === "string")
				walk(value, scope, node, false);
		});
	};

	const walkDeclarationOrExpression = (node, scope, parent) => {

		if(node == null)
			return;

		walk(node, scope, parent, false);
	};

	const functionScopeOf = (scope) => {

		let found = scope;

		while(found.parent != null && found.parent.fn === scope.fn)
			found = found.parent;

		return found;
	};

	let root = new Scope(null, { inline: false, method: false, parent: null, node: program });
	let wrapper = program.body[0];

	/* the script is the body of the function that was wrapped round it, and its own names are the function's */
	let top = new Scope(root, { inline: false, method: false, parent: null, node: wrapper });

	hoist(wrapper.body.body, top, top);
	wrapper.body.body.forEach(statement => walk(statement, top, wrapper.body, false));
};

class Translator {

	constructor() {

		this.lines = [];
		this.methods = [];
		this.members = new Set();
		this.depth = 1;
		this.pre = [];
		this.statementNode = null;
		this.callback = 0;
		this.loops = [];
	}

	/* the name a declaration or a use has in the translation */
	nm(id) {

		return local(id.__b != null ? id.__b.gd : id.name);
	}

	// ------------------------------------------------------------- writing

	write(text) {

		/* what an expression needed done before it (a value made ahead, a callback written out) comes first */
		let ahead = this.pre;

		this.pre = [];
		ahead.forEach(line => this.lines.push("\t".repeat(this.depth) + line));

		this.lines.push("\t".repeat(this.depth) + text);
	}

	blank() {

		this.lines.push("");
	}

	temp() {

		tempCount++;

		return "_t" + tempCount;
	}

	/* One function, however it was written: declared, or an arrow given a name. */
	define(id, node) {

		let name = id.__b != null ? id.__b.gd : id.name;


		if(node.async || node.generator)
			throw new Unsupported(node, "an async or generator function is not translated");

		let inner = new Translator();

		inner.top = false;
		inner.members = this.members;
		inner.functions = this.functions;
		inner.depth = 1;

		let params = inner.parameters(node);

		if(node.body.type === "BlockStatement")
			inner.block(node.body.body);
		else if(!inner.forEachLoop(node.body))
			inner.write("return " + inner.expression(node.body));

		this.methods.push({
			name: method(name),
			params,
			lines: inner.lines,
			methods: inner.methods
		});
	}

	/*

		Parameters. A call in JavaScript may give fewer than are named, so each
		is nothing unless given, and a default is put in where nothing came. A
		rest parameter takes what is left.

	*/
	parameters(node) {

		let names = [];

		node.params.forEach(entry => {

			if(entry.type === "Identifier") {

				if(entry.__b != null && entry.__b.member && !entry.__b.isFn) {

					/* a function written inside this one uses it: it is held on the object */
					names.push("_p" + local(entry.__b.gd) + " = null");
					this.members.add(this.nm(entry));
					this.write(this.nm(entry) + " = _p" + local(entry.__b.gd));

				} else
					names.push(this.nm(entry) + " = null");

			} else if(entry.type === "RestElement" && entry.argument.type === "Identifier")
				names.push("..." + this.nm(entry.argument));
			else if(entry.type === "AssignmentPattern" && entry.left.type === "Identifier") {

				names.push(this.nm(entry.left) + " = null");
				this.write("if " + this.nm(entry.left) + " == null:");
				this.depth++;
				this.write(this.nm(entry.left) + " = " + this.expression(entry.right));
				this.depth--;

			} else if(entry.type === "ArrayPattern" || entry.type === "ObjectPattern") {

				/* `([a, b]) => ...`: the argument is taken whole, and the names are made from it */
				let held = this.temp();

				names.push(held + " = null");
				this.destructure(entry, held);

			} else
				throw new Unsupported(entry, "only plain parameters are taken");
		});

		return names;
	}

	/* A name declared: at the top of the script it is the object's, so that a function can see it, and elsewhere it is the function's own. */
	declare(id, value) {

		let name = this.nm(id);

		if(id.__b != null && id.__b.member) {

			this.members.add(name);
			this.write(name + " = " + value);

			return;
		}

		this.write("var " + name + " = " + value);
	}

	/* `[a, b] = list` and `{ a, b } = thing`, of plain names. */
	destructure(pattern, value) {

		let held = this.temp();

		this.write("var " + held + " = " + value);

		if(pattern.type === "ArrayPattern") {

			pattern.elements.forEach((entry, index) => {

				if(entry == null)
					return;

				if(entry.type !== "Identifier")
					throw new Unsupported(entry, "only plain names may be declared");

				this.declare(entry, "_js_get(" + held + ", " + index + ")");
			});

			return;
		}

		pattern.properties.forEach(entry => {

			if(entry.type !== "Property" || entry.computed || entry.value.type !== "Identifier")
				throw new Unsupported(entry, "only plain names may be declared");

			this.declare(entry.value, "_js_get(" + held + ", " + JSON.stringify(entry.key.name) + ")");
		});
	}

	// ---------------------------------------------------------- statements

	block(body) {

		if(body.length === 0) {

			this.write("pass");

			return;
		}

		body.forEach(node => this.statement(node));
	}

	statement(node) {

		switch(node.type) {

			case "VariableDeclaration":

				node.declarations.forEach(entry => {

					if(entry.id.type === "ArrayPattern" || entry.id.type === "ObjectPattern") {

						this.destructure(entry.id, entry.init != null ? this.expression(entry.init) : "null");

						return;
					}

					if(entry.id.type !== "Identifier")
						throw new Unsupported(entry, "only plain names may be declared");

					/*

						An arrow given a name is a function. Written in place it
						is a lambda, and the difference is what a script means
						by it: a named one is called, and the ones written in
						place are handed to filter and its kin.

					*/
					if(entry.init != null &&
						(entry.init.type === "ArrowFunctionExpression" ||
							entry.init.type === "FunctionExpression")) {

						this.define(entry.id, entry.init);

						return;
					}

					/* what a function written inside another uses is held on the object, and the rest are the function's own */
					this.declare(entry.id, entry.init ? this.expression(entry.init) : "null");
				});

				return;

			case "ExpressionStatement":

				/* A callback that mutates what it can see is a loop, not a
				   lambda: GDScript captures by value and the writes would be
				   lost. */
				if(this.forEachLoop(node.expression))
					return;

				this.statementNode = node.expression;

				this.write(this.expression(node.expression));

				return;

			case "ReturnStatement":

				/* in a callback that became a loop, to return is to go on to the next */
				if(this.callback > 0) {

					this.write("continue");

					return;
				}

				this.write("return " + (node.argument
					? this.expression(node.argument) : "null"));

				return;

			case "IfStatement": {

				this.write("if " + this.truthy(node.test) + ":");
				this.depth++;
				this.block(node.consequent.type === "BlockStatement"
					? node.consequent.body : [node.consequent]);
				this.depth--;

				if(node.alternate == null)
					return;

				this.write("else:");
				this.depth++;
				this.block(node.alternate.type === "BlockStatement"
					? node.alternate.body : [node.alternate]);
				this.depth--;

				return;
			}

			case "ForOfStatement": {

				if(node.left.type !== "VariableDeclaration")
					throw new Unsupported(node, "a for of loop must declare its name");

				let target = node.left.declarations[0].id;
				let name = target.type === "Identifier" ? this.nm(target) : this.temp();
				let kept = target.type === "Identifier" && target.__b != null && target.__b.member ? this.temp() : null;

				this.write("for " + (kept || name) + " in " + this.expression(node.right) + ":");
				this.depth++;
				this.loops.push([]);

				if(kept != null) {

					this.members.add(name);
					this.write(name + " = " + kept);
				}

				if(target.type !== "Identifier")
					this.destructure(target, name);

				this.block(node.body.type === "BlockStatement"
					? node.body.body : [node.body]);
				this.loops.pop();
				this.depth--;

				return;
			}

			case "ForStatement": {

				/* GDScript counts over a range, so a general loop is a while
				   with its step at the end. */
				if(node.init != null)
					this.statement(node.init.type === "VariableDeclaration"
						? node.init
						: { type: "ExpressionStatement", expression: node.init });

				this.write("while " + (node.test
					? this.truthy(node.test) : "true") + ":");

				this.depth++;

				/* `continue` goes on to the step, which a while does not know: it is written out before it */
				let step = [];

				if(node.update != null) {

					let held = this.lines, depth = this.depth;

					this.lines = [];
					this.depth = 0;
					this.statementNode = node.update;
					this.write(this.expression(node.update));
					step = this.lines.map(line => line.trim());
					this.lines = held;
					this.depth = depth;
				}

				this.loops.push(step);

				this.block(node.body.type === "BlockStatement"
					? node.body.body : [node.body]);

				this.loops.pop();

				step.forEach(line => this.write(line));
				this.depth--;

				return;
			}

			case "WhileStatement":

				this.write("while " + this.truthy(node.test) + ":");
				this.depth++;
				this.loops.push([]);
				this.block(node.body.type === "BlockStatement"
					? node.body.body : [node.body]);
				this.loops.pop();
				this.depth--;

				return;

			case "BreakStatement":

				this.write("break");

				return;

			case "ContinueStatement":

				(this.loops.length > 0 ? this.loops[this.loops.length - 1] : []).forEach(line => this.write(line));
				this.write("continue");

				return;

			case "BlockStatement":

				this.block(node.body);

				return;

			case "FunctionDeclaration":

				this.define(node.id, node);

				return;

			case "EmptyStatement":

				return;

			case "TryStatement":

				/* nothing here fails by throwing: what is tried is done, and what is to be done in any case after it */
				this.block(node.block.body);

				if(node.finalizer != null)
					this.block(node.finalizer.body);

				return;
		}

		throw new Unsupported(node, "this kind of statement is not translated");
	}

	/*

		forEach with a callback written in place becomes a loop. Everything
		else in the callback family becomes a lambda, which GDScript captures
		by value — safe for a predicate, wrong for anything that assigns
		outward, and forEach is where that is done.

	*/
	forEachLoop(node) {

		if(node.type !== "CallExpression")
			return false;

		let callee = node.callee;

		if(callee.type !== "MemberExpression" || callee.computed)
			return false;

		if(callee.property.name !== "forEach" || node.arguments.length !== 1)
			return false;

		let fn = node.arguments[0];

		if(fn.type !== "ArrowFunctionExpression" &&
			fn.type !== "FunctionExpression") {

			return false;
		}

		let over = this.expression(callee.object);
		let name = fn.params.length > 0
			? this.nm(fn.params[0]) : this.temp();

		if(fn.params.length > 1) {

			/* An index is asked for, so the loop counts and reads. */
			let held = this.temp();
			let index = this.nm(fn.params[1]);

			this.write("var " + held + " = " + over);
			this.write("for " + index + " in range(_js_len(" + held + ")):");
			this.depth++;
			this.write("var " + name + " = _js_get(" + held + ", " + index + ")");

		} else {

			this.write("for " + name + " in " + over + ":");
			this.depth++;
		}

		this.callback++;
		this.loops.push([]);

		this.block(fn.body.type === "BlockStatement"
			? fn.body.body : [{ type: "ExpressionStatement", expression: fn.body }]);

		this.loops.pop();
		this.callback--;
		this.depth--;

		return true;
	}

	// --------------------------------------------------------- expressions

	truthy(node) {

		/* A comparison is already a bool; anything else is measured the way
		   JavaScript measures it. */
		if(node.type === "BinaryExpression" &&
			["===", "!==", "==", "!=", "<", ">", "<=", ">=", "instanceof", "in"]
				.includes(node.operator)) {

			return this.expression(node);
		}

		if(node.type === "LogicalExpression" && node.operator === "&&")
			return "(" + this.truthy(node.left) + " and " + this.truthy(node.right) + ")";

		if(node.type === "LogicalExpression" && node.operator === "||")
			return "(" + this.truthy(node.left) + " or " + this.truthy(node.right) + ")";

		if(node.type === "LogicalExpression" && node.operator !== "??")
			return "_js_truthy(" + this.expression(node) + ")";

		if(node.type === "UnaryExpression" && node.operator === "!")
			return "not " + this.truthy(node.argument);

		return "_js_truthy(" + this.expression(node) + ")";
	}

	expression(node) {

		switch(node.type) {

			case "Literal":

				if(node.value === null) return "null";
				if(typeof node.value === "string") return JSON.stringify(node.value);
				if(typeof node.value === "boolean") return node.value ? "true" : "false";
				if(node.regex != null)
					return "_js_re(" + JSON.stringify(node.regex.pattern) + ", " + JSON.stringify(node.regex.flags) + ")";

				if(typeof node.value === "number") {

					return Number.isInteger(node.value)
						? String(node.value) : String(node.value);
				}

				throw new Unsupported(node, "this kind of value is not translated");

			case "Identifier":

				if(node.__b != null && node.__b.isFn)
					return "Callable(self, \"" + method(node.__b.gd) + "\")";

				if(node.name === "undefined") return "null";
				if(node.__b == null && node.name === "state") return "_state";
				if(node.__b == null && node.name === "path") return "_path";
				if(node.__b == null && ABSENT.has(node.name)) return "null";
				if(node.name === "NaN") return "NAN";
				if(node.name === "Infinity") return "INF";

				if(node.__b != null && node.__b.member)
					this.members.add(this.nm(node));

				return this.nm(node);

			case "ThisExpression":

				throw new Unsupported(node, "this is not translated");

			case "TemplateLiteral": {

				let parts = [];

				node.quasis.forEach((quasi, index) => {

					if(quasi.value.cooked !== "")
						parts.push(JSON.stringify(quasi.value.cooked));

					if(index < node.expressions.length)
						parts.push("_js_text(" + this.expression(node.expressions[index]) + ")");
				});

				return parts.length === 0 ? '""' : "(" + parts.join(" + ") + ")";
			}

			case "NewExpression":

				if(node.callee.type === "Identifier" && node.callee.name === "Date")
					return "_js_date(" + (node.arguments.length > 0 ? this.expression(node.arguments[0]) : "null") + ")";

				if(node.callee.type === "Identifier" && node.callee.name === "Object")
					return "{}";

				if(node.callee.type === "Identifier" && node.callee.name === "Set")
					return "_js_new_set(" + (node.arguments.length > 0 ? this.expression(node.arguments[0]) : "null") + ")";

				if(node.callee.type === "Identifier" && node.callee.name === "Array")
					return node.arguments.length === 1 ? "_js_new_array(" + this.expression(node.arguments[0]) + ")" : "[" + node.arguments.map(entry => this.expression(entry)).join(", ") + "]";

				throw new Unsupported(node, "new is only taken of Date, Object and Array");

			case "ArrayExpression":

				if(node.elements.some(entry => entry != null && entry.type === "SpreadElement"))
					return "_js_flat([" + node.elements.map(entry =>
						entry.type === "SpreadElement" ? "_js_spread(" + this.expression(entry.argument) + ")" : "[" + this.expression(entry) + "]").join(", ") + "])";

				return "[" + node.elements.map(entry =>
					entry == null ? "null" : this.expression(entry)).join(", ") + "]";

			case "ObjectExpression":

				return "{" + node.properties.map(entry => {

					if(entry.type !== "Property" || entry.kind !== "init")
						throw new Unsupported(entry, "only plain fields are taken");

					let key = entry.computed
						? this.expression(entry.key)
						: (entry.key.type === "Identifier"
							? JSON.stringify(entry.key.name)
							: JSON.stringify(String(entry.key.value)));

					return key + ": " + this.expression(entry.value);

				}).join(", ") + "}";

			case "MemberExpression":

				return this.member(node);

			case "CallExpression":

				return this.call(node);

			case "UnaryExpression": {

				if(node.operator === "!")
					return "(not " + this.truthy(node.argument) + ")";

				if(node.operator === "-")
					return "(-" + this.num(node.argument, this.expression(node.argument)) + ")";

				if(node.operator === "+")
					return this.num(node.argument, this.expression(node.argument));

				if(node.operator === "~")
					return "(~int(" + this.expression(node.argument) + "))";

				if(node.operator === "void")
					return "null";

				if(node.operator === "typeof")
					return "_js_typeof(" + this.expression(node.argument) + ")";

				if(node.operator === "delete") {

					let target = node.argument;

					if(target.type !== "MemberExpression")
						throw new Unsupported(node, "only a field may be deleted");

					return "_js_erase(" + this.expression(target.object) + ", "
						+ this.key(target) + ")";
				}

				throw new Unsupported(node, "this operator is not translated");
			}

			case "UpdateExpression": {

				let step = node.operator === "++" ? "+" : "-";
				let here = node === this.statementNode;

				if(node.argument.type === "Identifier") {

					let name = this.expression(node.argument);

					if(here)
						return name + " " + step + "= 1";

					/* used for its value: made ahead, where the statement is */
					if(node.prefix) {

						this.pre.push(name + " " + step + "= 1");

						return name;
					}

					let old = this.temp();

					this.pre.push("var " + old + " = " + name);
					this.pre.push(name + " " + step + "= 1");

					return old;
				}

				if(node.argument.type === "MemberExpression") {

					let object = this.expression(node.argument.object);
					let key = this.key(node.argument);

					return "_js_bump(" + object + ", " + key + ", " + (step === "+" ? "1" : "-1") + ", " + (node.prefix ? "true" : "false") + ")";
				}

				throw new Unsupported(node, "this update is not translated");
			}

			case "BinaryExpression":

				return this.binary(node);

			case "LogicalExpression":

				return this.logical(node);

			case "ConditionalExpression":

				return "(" + this.expression(node.consequent) + " if "
					+ this.truthy(node.test) + " else "
					+ this.expression(node.alternate) + ")";

			case "AssignmentExpression":

				return this.assign(node);

			case "ArrowFunctionExpression":
			case "FunctionExpression":

				return this.lambda(node);

			case "SequenceExpression":

				throw new Unsupported(node, "a comma expression is not translated");
		}

		throw new Unsupported(node, "this kind of expression is not translated");
	}

	key(node) {

		return node.computed
			? this.expression(node.property)
			: JSON.stringify(node.property.name);
	}

	member(node) {

		let object = node.object;

		/* The libraries a script may name. */
		if(object.type === "Identifier" && !node.computed) {

			if(object.name === "Number" && (node.property.name === "isFinite" || node.property.name === "isInteger"))
				return "Callable(self, \"_js_" + (node.property.name === "isFinite" ? "finite" : "integer") + "\")";

			if(object.name === "Math") {

				if(node.property.name === "PI") return "PI";
				if(node.property.name === "E") return "exp(1.0)";
			}
		}

		if(!node.computed && node.property.name === "length")
			return "_js_len(" + this.expression(object) + ")";

		if(!node.computed && node.property.name === "size")
			return "_js_size(" + this.expression(object) + ")";

		/*

			A field that is not there reads as nothing in JavaScript, and a
			subscript that is not there is an error in GDScript, so every read
			goes through a lookup that answers null.

		*/
		return "_js_get(" + this.expression(object) + ", " + this.key(node) + ")";
	}

	binary(node) {

		let left = this.expression(node.left);
		let right = this.expression(node.right);

		switch(node.operator) {

			case "+":
				/* Either side may be a string, and GDScript will not add a
				   string to a number. */
				return "_js_add(" + left + ", " + right + ")";

			case "-": case "*":
				return "(" + this.num(node.left, left) + " " + node.operator + " " + this.num(node.right, right) + ")";

			case "/":
				/* Two integers divide to an integer in GDScript and to a
				   number in JavaScript. */
				return "(" + this.num(node.left, left) + " / " + this.floating(node.right, right) + ")";

			case "%":
				return "_js_mod(" + left + ", " + right + ")";

			case "===": case "==":
				if(isNum(node.left) && isNum(node.right)) return "(" + left + " == " + right + ")";
				return "_js_eq(" + left + ", " + right + ")";

			case "!==": case "!=":
				if(isNum(node.left) && isNum(node.right)) return "(" + left + " != " + right + ")";
				return "(not _js_eq(" + left + ", " + right + "))";

			case "<": case ">": case "<=": case ">=":

				if(isNum(node.left) && isNum(node.right))
					return "(" + left + " " + node.operator + " " + right + ")";

				return "_js_" + { "<": "lt", ">": "gt", "<=": "le", ">=": "ge" }[node.operator] + "(" + left + ", " + right + ")";

			case "in":
				return "_js_has(" + right + ", " + left + ")";

			case "&": case "|": case "^": case "<<": case ">>":
				return "(int(" + left + ") " + node.operator + " int(" + right + "))";

			case ">>>":
				return "((int(" + left + ") & 0xFFFFFFFF) >> int(" + right + "))";

			case "instanceof":
				throw new Unsupported(node, "instanceof is not translated");
		}

		throw new Unsupported(node, "this operator is not translated");
	}

	/* an operand as a number: as it is when it certainly is one, and made one otherwise (nothing is NaN, as in JavaScript) */
	num(node, text) {

		return isNum(node) ? text : "_js_n(" + text + ")";
	}

	/* a divisor: a float, so that two whole numbers divide to a fraction */
	floating(node, text) {

		return isNum(node) && node.type !== "Literal" ? "float(" + text + ")" : (node.type === "Literal" ? String(node.value) + (Number.isInteger(node.value) ? ".0" : "") : "_js_n(" + text + ")");
	}

	/*

		JavaScript's and and or answer with one of their operands rather than
		with a bool, and they do not evaluate the second unless they must.
		Wrapping the right hand side in a lambda keeps both of those true.

	*/
	logical(node) {

		let left = this.expression(node.left);

		/* a plain value is read once, ahead, and the other side is only reached when it is wanted */
		if(pure(node.left) && node.operator !== "??") {

			let held = node.left.type === "Identifier" ? left : this.temp();

			if(held !== left)
				this.pre.push("var " + held + " = " + left);

			let right = this.expression(node.right);

			return node.operator === "||"
				? "(" + held + " if _js_truthy(" + held + ") else " + right + ")"
				: "(" + right + " if _js_truthy(" + held + ") else " + held + ")";
		}

		let right = "func(): return " + this.expression(node.right);

		if(node.operator === "||")
			return "_js_or(" + left + ", " + right + ")";

		if(node.operator === "&&")
			return "_js_and(" + left + ", " + right + ")";

		if(node.operator === "??")
			return "_js_nullish(" + left + ", " + right + ")";

		throw new Unsupported(node, "this operator is not translated");
	}

	assign(node) {

		let target = node.left;

		if(target.type === "Identifier") {

			let name = this.expression(target);

			let line = node.operator === "=" ? name + " = " + this.expression(node.right) :
				name + " = " + this.compound(node.operator, name, this.expression(node.right));

			if(node === this.statementNode)
				return line;

			/* used for its value: done ahead, where the statement is, and the name is the value */
			this.pre.push(line);

			return name;
		}

		if(target.type !== "MemberExpression")
			throw new Unsupported(node, "only a name or a field may be assigned");

		let object = this.expression(target.object);
		let key = this.key(target);

		if(node.operator === "=") {

			return "_js_put(" + object + ", " + key + ", "
				+ this.expression(node.right) + ")";
		}

		return "_js_put(" + object + ", " + key + ", " + this.compound(
			node.operator, "_js_get(" + object + ", " + key + ")",
			this.expression(node.right)) + ")";
	}

	compound(operator, left, right) {

		switch(operator) {

			case "+=": return "_js_add(" + left + ", " + right + ")";
			case "-=": return "(_js_n(" + left + ") - _js_n(" + right + "))";
			case "*=": return "(_js_n(" + left + ") * _js_n(" + right + "))";
			case "/=": return "_js_div(" + left + ", " + right + ")";
			case "%=": return "_js_mod(" + left + ", " + right + ")";
			case "|=": return "(int(" + left + ") | int(" + right + "))";
			case "&=": return "(int(" + left + ") & int(" + right + "))";
			case "^=": return "(int(" + left + ") ^ int(" + right + "))";
			case "<<=": return "(int(" + left + ") << int(" + right + "))";
			case ">>=": return "(int(" + left + ") >> int(" + right + "))";
		}

		throw new Error("this assignment is not translated: " + operator);
	}

	/*

		A callback. One that is only an expression is a lambda in place; one of
		several lines is written out ahead as a lambda of its own and named,
		which GDScript allows and which keeps what it sees (by value, which is
		all a callback that only reads needs).

	*/
	lambda(node) {

		if(node.async || node.generator)
			throw new Unsupported(node, "an async or generator function is not translated");

		let inner = new Translator();

		inner.top = false;
		inner.members = this.members;
		inner.functions = this.functions;
		inner.depth = this.depth + 1;

		let params = inner.parameters(node);

		if(node.body.type === "BlockStatement") {

			inner.block(node.body.body);

		} else if(!inner.forEachLoop(node.body)) {

			let value = inner.expression(node.body);

			inner.write("return " + value);
		}

		/* a lambda that holds a method of its own (a function inside the callback) cannot be one: it is a method of the object */
		if(inner.methods.length > 0)
			inner.methods.forEach(entry => this.methods.push(entry));

		let plain = inner.lines.length === 1 && inner.lines[0].trim().startsWith("return ");

		if(plain)
			return "func(" + params.join(", ") + "): " + inner.lines[0].trim();

		let name = this.temp();

		this.pre.push("var " + name + " = func(" + params.join(", ") + "):");
		inner.lines.forEach(line => this.pre.push(line.slice(this.depth)));
		this.pre.push("\t" + "return null");

		return name;
	}

	call(node) {

		let callee = node.callee;
		let args = node.arguments.map(entry => this.expression(entry));

		if(node.arguments.some(entry => entry.type === "SpreadElement"))
			throw new Unsupported(node, "spread is not translated");

		if(callee.type === "Identifier") {

			if(callee.name === "parseInt") return "floor(_js_n(" + args[0] + "))";
			if(callee.name === "parseFloat") return "_js_n(" + args[0] + ")";
			if(callee.name === "isNaN") return "is_nan(_js_n(" + args[0] + "))";
			if(callee.name === "isFinite") return "is_finite(_js_n(" + args[0] + "))";
			if(callee.name === "String") return "_js_text(" + args[0] + ")";
			if(callee.name === "Number") return "_js_n(" + args[0] + ")";
			if(callee.name === "Boolean") return "_js_truthy(" + args[0] + ")";

			if(callee.__b != null && callee.__b.isFn)
				return method(callee.__b.gd) + "(" + args.join(", ") + ")";

			/* a name that holds a function it was given */
			if(callee.__b != null)
				return this.nm(callee) + ".call(" + args.join(", ") + ")";

			throw new Unsupported(node,
				"nothing named " + callee.name + " is defined in this script");
		}

		/* a function written where it is called */
		if(callee.type === "ArrowFunctionExpression" || callee.type === "FunctionExpression")
			return this.lambda(callee) + ".call(" + args.join(", ") + ")";

		if(callee.type !== "MemberExpression")
			throw new Unsupported(node, "this call is not translated");

		/* a function taken out of a list or a table by a key, and called */
		if(callee.computed)
			return this.expression(callee) + ".call(" + args.join(", ") + ")";

		let name = callee.computed ? null : callee.property.name;
		let host = callee.object;

		/* what the page has (its document, its window) is not here: it answers nothing */
		if(host.type === "Identifier" && ABSENT.has(host.name))
			return "null";

		if(host.type === "Identifier" && host.name === "Date" && name === "now")
			return "_js_now()";

		if(host.type === "Identifier" && host.name === "Object" && name === "entries")
			return "_js_entries(" + args[0] + ")";

		if(host.type === "Identifier" && host.name === "Object" && name === "fromEntries")
			return "_js_from_entries(" + args[0] + ")";

		if(host.type === "Identifier" && host.name === "Number" && (name === "isFinite" || name === "isInteger"))
			return "_js_" + (name === "isFinite" ? "finite" : "integer") + "(" + args[0] + ")";

		if(host.type === "Identifier" && !callee.computed) {

			if(host.name === "console" && ["log", "info", "debug", "warn", "error"].includes(name))
				return "_js_console(\"" + (name === "warn" || name === "error" ? name : "log") + "\", [" + args.join(", ") + "])";

			if(host.name === "Math" && MATH[name] != null) {

				let given = node.arguments.map((entry, index) => this.num(entry, args[index]));

				if(name === "round")
					return "floor(" + given[0] + " + 0.5)";

				return MATH[name] + "(" + given.join(", ") + ")";
			}

			if(host.name === "Math" && name === "hypot")
				return "_js_hypot([" + node.arguments.map((entry, index) => this.num(entry, args[index])).join(", ") + "])";

			if(host.name === "Math" && name === "random")
				return "randf()";

			if(host.name === "JSON" && name === "parse")
				return "JSON.parse_string(" + args[0] + ")";

			if(host.name === "JSON" && name === "stringify")
				return "_js_json(" + args[0] + ")";

			if(host.name === "Object" && name === "keys")
				return "_js_keys(" + args[0] + ")";

			if(host.name === "Object" && name === "values")
				return "_js_values(" + args[0] + ")";

			if(host.name === "Object" && name === "assign")
				return "_js_assign([" + args.join(", ") + "])";

			if(host.name === "Array" && name === "isArray")
				return "(" + args[0] + " is Array)";
		}

		let object = this.expression(host);

		/* An object the script made may carry a function of the same name as a built-in (L.fill, set.add): when the object holds one, that is what is called. */
		const OWN = ["push", "pop", "add", "has", "fill", "shift", "indexOf", "includes", "join", "slice", "concat", "replace", "test", "trim"];

		if(OWN.includes(name) && /^_v_\w+$|^_js_get\((_v_\w+|_js_get\([^()]*\)), "\w+"\)$/.test(object)) {

			let builtIn = this.builtInMethod(object, name, args, node);

			if(builtIn != null)
				return "(_js_invoke(" + object + ", " + JSON.stringify(name) + ", [" + args.join(", ") + "]) if _js_has_fn(" + object + ", " + JSON.stringify(name) + ") else " + builtIn + ")";
		}

		return this.builtInMethod(object, name, args, node);
	}

	builtInMethod(object, name, args, node) {

		switch(name) {

			case "push": return "_js_push(" + object + ", " + args.join(", ") + ")";
			case "pop": return "_js_pop(" + object + ")";
			case "add": return "_js_set_add(" + object + ", " + args[0] + ")";
			case "has": return "_js_set_has(" + object + ", " + args[0] + ")";
			case "fill": return "_js_fill(" + object + ", " + args[0] + ", " + (args[1] || "0") + ", " + (args[2] != null ? args[2] : "null") + ")";
			case "shift": return "_js_shift(" + object + ")";
			case "indexOf": return "_js_index_of(" + object + ", " + args[0] + (args[1] != null ? ", " + args[1] : "") + ")";
			case "includes": return "(_js_index_of(" + object + ", " + args[0] + ") >= 0)";
			case "trim": return "str(" + object + ").strip_edges()";
			case "padStart": return "_js_pad(" + object + ", " + args[0] + ", " + (args[1] || '" "') + ", true)";
			case "padEnd": return "_js_pad(" + object + ", " + args[0] + ", " + (args[1] || '" "') + ", false)";
			case "repeat": return "str(" + object + ").repeat(int(" + args[0] + "))";
			case "charAt": return "_js_char(" + object + ", " + args[0] + ")";
			case "startsWith": return "str(" + object + ").begins_with(" + args[0] + ")";
			case "endsWith": return "str(" + object + ").ends_with(" + args[0] + ")";
			case "toLocaleString": return "_js_locale(" + object + ")";
			case "test": return "_js_re_test(" + object + ", " + args[0] + ")";
			case "replace": return "_js_replace(" + object + ", " + args[0] + ", " + args[1] + ")";
			case "join": return "_js_join(" + object + ", " + (args[0] || '""') + ")";
			case "slice": return "_js_slice(" + object + ", " + (args[0] || "0")
				+ ", " + (args[1] != null ? args[1] : "null") + ")";
			case "concat": return "_js_concat(" + object + ", " + args[0] + ")";
			case "toFixed": return "_js_fixed(" + object + ", " + (args[0] || "0") + ")";
			case "toExponential": return "_js_exponential(" + object + ", " + (args[0] || "6") + ")";
			case "toString": return "_js_text(" + object + ")";
			case "toLowerCase": return "str(" + object + ").to_lower()";
			case "toUpperCase": return "str(" + object + ").to_upper()";
			case "map": return "_js_map(" + object + ", " + args[0] + ")";
			case "filter": return "_js_filter(" + object + ", " + args[0] + ")";
			case "some": return "_js_some(" + object + ", " + args[0] + ")";
			case "every": return "_js_every(" + object + ", " + args[0] + ")";
			case "find": return "_js_find(" + object + ", " + args[0] + ")";
			case "findIndex": return "_js_find_index(" + object + ", " + args[0] + ")";
			case "sort": return "_js_sort(" + object + ", " + (args[0] || "null") + ")";
			case "reverse": return "_js_reverse(" + object + ")";
			case "reduce": return "_js_reduce(" + object + ", " + args[0]
				+ ", " + (args[1] != null ? args[1] : "null") + ")";
			case "split": return "_js_split(" + object + ", " + args[0] + ")";
			case "substring": return "_js_slice(" + object + ", " + args[0]
				+ ", " + (args[1] != null ? args[1] : "null") + ")";
			case "forEach":

				throw new Unsupported(node,
					"forEach is only taken where its result is not used");
		}

		/* a function the document keeps in an object of its own (L.set(x, y, c)) is called by its name */
		if(!node.callee.computed || node.callee.property.type === "Literal")
			return "_js_invoke(" + object + ", " + JSON.stringify(name) + ", [" + args.join(", ") + "])";

		throw new Unsupported(node, "the method " + name + " is not translated");
	}
}

/*

	The helpers every translated script carries. They are what makes the
	emitted code mean what the JavaScript meant: a lookup that answers nothing
	rather than failing, an addition that knows about strings, a division that
	does not round, and an or that answers with a value.

*/
const HELPERS = `

## --- what JavaScript means by these, written out once ---

func _js_truthy(v) -> bool:
	if v == null:
		return false
	if v is bool:
		return v
	if v is int or v is float:
		return v != 0
	if v is String:
		return v != ""
	if v is Array or v is Dictionary:
		return true
	return true


func _js_or(a, b: Callable):
	return a if _js_truthy(a) else b.call()


func _js_and(a, b: Callable):
	return b.call() if _js_truthy(a) else a


func _js_nullish(a, b: Callable):
	return b.call() if a == null else a


## A number used to name a field names it by its text: table[1] is table["1"].
func _js_key(k):
	if k is int:
		return str(k)
	if k is float:
		return str(int(k)) if k == floorf(k) and absf(k) < 1e15 else str(k)
	return k


func _js_get(o, k):
	if o == null:
		return null
	if o is Dictionary:
		return o.get(_js_key(k))
	if o is Array:
		var i = int(k) if (k is int or k is float) else -1
		return o[i] if i >= 0 and i < o.size() else null
	if o is String:
		var i = int(k) if (k is int or k is float) else -1
		return o[i] if i >= 0 and i < o.length() else null
	return null


func _js_put(o, k, value):
	if o is Dictionary:
		o[_js_key(k)] = value
	elif o is Array and (k is int or k is float):
		var i = int(k)
		while o.size() <= i:
			o.append(null)
		o[i] = value
	return value


func _js_erase(o, k) -> bool:
	if o is Dictionary:
		return o.erase(_js_key(k))
	return false


func _js_has(o, k) -> bool:
	if o is Dictionary:
		return o.has(_js_key(k))
	if o is Array:
		return o.has(k)
	return false


func _js_len(o) -> int:
	if o == null:
		return 0
	if o is String:
		return o.length()
	if o is Array or o is Dictionary:
		return o.size()
	return 0


func _js_n(v) -> float:
	if v is float:
		return v
	if v is int:
		return float(v)
	if v == null:
		return NAN
	if v is bool:
		return 1.0 if v else 0.0
	if v is String:
		var t = v.strip_edges()
		if t == "":
			return 0.0
		return float(t) if t.is_valid_float() else NAN
	return NAN


func _js_add(a, b):
	if a is String or b is String:
		return _js_text(a) + _js_text(b)
	if (a is Array or a is Dictionary) or (b is Array or b is Dictionary):
		return _js_text(a) + _js_text(b)
	return _js_n(a) + _js_n(b)


func _js_lt(a, b) -> bool:
	if a is String and b is String:
		return a < b
	return _js_n(a) < _js_n(b)


func _js_gt(a, b) -> bool:
	if a is String and b is String:
		return a > b
	return _js_n(a) > _js_n(b)


func _js_le(a, b) -> bool:
	if a is String and b is String:
		return a <= b
	return _js_n(a) <= _js_n(b)


func _js_ge(a, b) -> bool:
	if a is String and b is String:
		return a >= b
	return _js_n(a) >= _js_n(b)


func _js_text(v) -> String:
	if v == null:
		return "null"
	if v is bool:
		return "true" if v else "false"
	if v is float and v == floor(v) and abs(v) < 1000000000000000.0:
		return str(int(v))
	return str(v)


func _js_div(a, b):
	return _js_n(a) / _js_n(b)


func _js_mod(a, b):
	return fmod(_js_n(a), _js_n(b))


func _js_typeof(v) -> String:
	if v == null:
		return "undefined"
	if v is bool:
		return "boolean"
	if v is int or v is float:
		return "number"
	if v is String:
		return "string"
	return "object"


func _js_keys(o) -> Array:
	if o is Dictionary:
		return o.keys()
	if o is Array:
		var out = []
		for i in range(o.size()):
			out.append(str(i))
		return out
	return []


func _js_values(o) -> Array:
	if o is Dictionary:
		return o.values()
	if o is Array:
		return o.duplicate()
	return []


func _js_assign(parts: Array):
	var out = parts[0] if parts.size() > 0 and parts[0] is Dictionary else {}
	for i in range(1, parts.size()):
		var each = parts[i]
		if each is Dictionary:
			for k in each.keys():
				out[k] = each[k]
	return out


func _js_has_fn(o, name) -> bool:
	return o is Dictionary and o.has(name) and o[name] is Callable


func _js_invoke(o, name, args):
	if o is Dictionary and o.has(name) and o[name] is Callable:
		return o[name].callv(args)
	push_warning("ACE: " + str(name) + " is not a function of that object")
	return null


## Equal as JavaScript has it: numbers by value, other things only when they are of one kind (GDScript refuses to compare a number with a string at all).
func _js_eq(a, b):
	var ta = typeof(a)
	var tb = typeof(b)
	if ta == tb:
		return a == b
	if (ta == TYPE_INT or ta == TYPE_FLOAT) and (tb == TYPE_INT or tb == TYPE_FLOAT):
		return float(a) == float(b)
	if (ta == TYPE_STRING or ta == TYPE_STRING_NAME) and (tb == TYPE_STRING or tb == TYPE_STRING_NAME):
		return str(a) == str(b)
	return false


## A Set is a dictionary whose keys are its members.
func _js_new_set(from):
	var made = {}
	if from is Array:
		for v in from:
			made[v] = true
	return made


func _js_set_add(o, v):
	if o is Dictionary:
		o[v] = true
	return o


func _js_set_has(o, v):
	if o is Dictionary:
		return o.has(v)
	if o is Array:
		return o.has(v)
	return false


func _js_size(o):
	if o is Dictionary:
		return o["size"] if o.has("size") else o.size()
	if o is Array:
		return o.size()
	return null


func _js_spread(o):
	if o is Dictionary:
		return o.keys()
	if o is Array:
		return o
	return []


func _js_flat(parts):
	var made = []
	for part in parts:
		made.append_array(part)
	return made


func _js_new_array(n):
	var made = []
	made.resize(int(n))
	return made


func _js_fill(o, value, from = 0, to = null):
	var end = o.size() if to == null else mini(int(to), o.size())
	for index in range(maxi(int(from), 0), end):
		o[index] = value
	return o


func _js_push(o, ...values):
	if o is Array:
		for v in values:
			o.append(v)
		return o.size()
	return 0


func _js_pop(o):
	if o is Array and o.size() > 0:
		return o.pop_back()
	return null


func _js_shift(o):
	if o is Array and o.size() > 0:
		return o.pop_front()
	return null


func _js_index_of(o, v, from = 0) -> int:
	var start = maxi(0, int(_js_n(from)))

	if o is Array:
		return o.find(v, start)
	if o is String:
		return o.find(str(v), start)
	return -1


func _js_join(o, sep) -> String:
	if not (o is Array):
		return ""
	var parts = []
	for each in o:
		parts.append(_js_text(each))
	return sep.join(parts)


func _js_slice(o, from, upto):
	var size = _js_len(o)
	var a = int(from)
	if a < 0:
		a = max(0, size + a)
	var b = size if upto == null else int(upto)
	if b < 0:
		b = max(0, size + b)
	b = min(b, size)
	if a >= b:
		return "" if o is String else []
	if o is String:
		return o.substr(a, b - a)
	if o is Array:
		return o.slice(a, b)
	return []


func _js_concat(o, other):
	if o is Array and other is Array:
		return o + other
	if o is Array:
		return o + [other]
	return o


func _js_fixed(v, places) -> String:
	return String.num(_js_n(v), int(places))


func _js_exponential(v, places) -> String:
	var x = _js_n(v)
	if x == 0.0:
		return String.num(0.0, int(places)) + "e+0"
	var e = int(floor(log(absf(x)) / log(10.0)))
	var s = String.num(x / pow(10.0, e), int(places))
	if absf(float(s)) >= 10.0:
		e += 1
		s = String.num(x / pow(10.0, e), int(places))
	return s + "e" + ("+" if e >= 0 else "-") + str(absi(e))


func _js_split(o, sep) -> Array:
	if not (o is String):
		return []
	return Array(o.split(str(sep)))


func _js_map(o, fn: Callable) -> Array:
	var out = []
	if o is Array:
		var two = fn.get_argument_count() > 1
		var at = 0
		for each in o:
			out.append(fn.call(each, at) if two else fn.call(each))
			at += 1
	return out


func _js_filter(o, fn: Callable) -> Array:
	var out = []
	if o is Array:
		var two = fn.get_argument_count() > 1
		var at = 0
		for each in o:
			if _js_truthy(fn.call(each, at) if two else fn.call(each)):
				out.append(each)
			at += 1
	return out


func _js_some(o, fn: Callable) -> bool:
	if o is Array:
		var two = fn.get_argument_count() > 1
		var at = 0
		for each in o:
			if _js_truthy(fn.call(each, at) if two else fn.call(each)):
				return true
			at += 1
	return false


func _js_every(o, fn: Callable) -> bool:
	if o is Array:
		var two = fn.get_argument_count() > 1
		var at = 0
		for each in o:
			if not _js_truthy(fn.call(each, at) if two else fn.call(each)):
				return false
			at += 1
	return true


func _js_find(o, fn: Callable):
	if o is Array:
		var two = fn.get_argument_count() > 1
		var at = 0
		for each in o:
			if _js_truthy(fn.call(each, at) if two else fn.call(each)):
				return each
			at += 1
	return null


func _js_find_index(o, fn: Callable) -> int:
	if o is Array:
		for i in range(o.size()):
			if _js_truthy(fn.call(o[i])):
				return i
	return -1


func _js_sort(o, fn):
	if not (o is Array):
		return o
	if fn == null:
		o.sort()
	else:
		o.sort_custom(func(a, b): return float(fn.call(a, b)) < 0.0)
	return o


func _js_reverse(o):
	if o is Array:
		o.reverse()
	return o


func _js_reduce(o, fn: Callable, start):
	var total = start
	if o is Array:
		var first = 0
		if total == null and o.size() > 0:
			total = o[0]
			first = 1
		for i in range(first, o.size()):
			total = fn.call(total, o[i])
	return total


func _js_hypot(parts: Array) -> float:
	var total = 0.0
	for each in parts:
		total += _js_n(each) * _js_n(each)
	return sqrt(total)


func _js_console(level: String, parts: Array):
	var words = []
	for each in parts:
		words.append(each if each is String else _js_json(each))
	var line = "[script] " + " ".join(words)
	if level == "error":
		push_error(line)
	elif level == "warn":
		push_warning(line)
	else:
		print(line)
	return null


## --- what scripts of the page needed besides ---

var _re_cache = {}


func _js_re(pattern: String, flags: String):
	var key = flags + "/" + pattern

	if not _re_cache.has(key):
		var made = RegEx.new()
		made.compile(("(?i)" if flags.contains("i") else "") + pattern)
		_re_cache[key] = {"re": made, "global": flags.contains("g")}

	return _re_cache[key]


func _js_re_test(re, v) -> bool:
	return re is Dictionary and re.has("re") and re["re"].search(str(v)) != null


func _js_replace(o, what, by):
	var text = str(o)

	if what is Dictionary and what.has("re"):
		return what["re"].sub(text, str(by), what["global"])

	var at = text.find(str(what))

	return text if at < 0 else text.substr(0, at) + str(by) + text.substr(at + str(what).length())


func _js_pad(o, n, fill, left: bool) -> String:
	var text = _js_text(o)
	var want = int(n)

	if text.length() >= want or str(fill) == "":
		return text

	var pad = ""

	while pad.length() < want - text.length():
		pad += str(fill)

	pad = pad.substr(0, want - text.length())

	return pad + text if left else text + pad


func _js_char(o, i) -> String:
	var text = str(o)
	var at = int(i)

	return text[at] if at >= 0 and at < text.length() else ""


func _js_locale(v) -> String:
	if v is Dictionary and v.has("t"):
		return Time.get_datetime_string_from_unix_time(int(float(v["t"]) / 1000.0), true)

	if v is int or v is float:
		var whole = str(int(v))
		var out = ""

		for i in range(whole.length()):
			if i > 0 and (whole.length() - i) % 3 == 0 and whole[i - 1] != "-":
				out += ","

			out += whole[i]

		return out

	return str(v)


func _js_date(v):
	return {"t": float(v) if v != null else _js_now()}


func _js_now() -> float:
	return Time.get_unix_time_from_system() * 1000.0


func _js_entries(o) -> Array:
	var out = []

	if o is Dictionary:
		for k in o.keys():
			out.append([k, o[k]])

	return out


func _js_from_entries(list) -> Dictionary:
	var out = {}

	if list is Array:
		for pair in list:
			if pair is Array and pair.size() > 1:
				out[pair[0]] = pair[1]

	return out


func _js_finite(v) -> bool:
	return (v is int or v is float) and not is_nan(float(v)) and not is_inf(float(v))


func _js_integer(v) -> bool:
	return _js_finite(v) and float(v) == floor(float(v))


func _js_json(v):
	if v == null:
		return "null"
	if v is bool:
		return "true" if v else "false"
	if v is int or v is float:
		if v is float and (is_nan(v) or is_inf(v)):
			return "null"
		return _js_text(v)
	if v is String:
		return JSON.stringify(v)
	if v is Array:
		var parts = []
		for each in v:
			parts.append("null" if each == null else _js_json(each))
		return "[" + ",".join(parts) + "]"
	if v is Dictionary:
		var parts = []
		for k in v.keys():
			if v[k] != null:
				parts.append(JSON.stringify(str(k)) + ":" + _js_json(v[k]))
		return "{" + ",".join(parts) + "}"
	return "null"


func _js_bump(o, k, delta, prefix: bool):
	var old = _js_get(o, k)
	var now = (0.0 if old == null else float(old)) + delta

	_js_put(o, k, now)

	return now if prefix else old
`;

/*

	Translates one script body. Returns the GDScript that the runtime's script
	host expects: a class with a run of state and path.

*/
const translate = (source) => {

	let tree;

	try {

		tree = acorn.parse("function __ace(state, path) {\n" + source + "\n}", {
			ecmaVersion: 2022
		});

	} catch(error) {

		throw new Error("could not read the JavaScript: " + error.message);
	}

	analyse(tree);

	let body = tree.body[0].body.body;

	/*

		Gathered first, so that a script may call a function written further
		down, as JavaScript allows.

	*/
	let functions = new Set();

	const gather = (node) => {

		if(node == null || typeof node !== "object")
			return;

		if(Array.isArray(node))
			return node.forEach(gather);

		if(node.type === "FunctionDeclaration" && node.id != null)
			functions.add(node.id.name);

		if(node.type === "VariableDeclarator" && node.id.type === "Identifier" &&
			node.init != null &&
			(node.init.type === "ArrowFunctionExpression" ||
				node.init.type === "FunctionExpression")) {

			functions.add(node.id.name);
		}

		Object.keys(node).forEach(key => gather(node[key]));
	};

	/* (names are resolved by `analyse`) */

	let translator = new Translator();

	translator.top = true;
	translator.depth = 1;

	translator.block(body);

	let out = ["extends RefCounted", ""];

	if(translator.members.size > 0) {

		out.push("## The script's own names, held on the object so that a");
		out.push("## function written inside it can see them, as it could in");
		out.push("## JavaScript.");

		[...translator.members].forEach(name => out.push("var " + name + " = null"));

		out.push("");
	}

	out.push("var _state = null");
	out.push("var _path = null");
	out.push("");
	out.push("func run(state, path) -> Variant:");
	out.push("\t_state = state");
	out.push("\t_path = path");
	out.push(...translator.lines);
	out.push("\treturn null");

	const emit = (holder) => {

		holder.methods.forEach(entry => {

			out.push("");
			out.push("");
			out.push("func " + entry.name + "(" + entry.params.join(", ") + ") -> Variant:");

			if(entry.lines.length === 0)
				out.push("\tpass");
			else
				out.push(...entry.lines);

			out.push("\treturn null");

			emit(entry);
		});
	};

	emit(translator);

	out.push(HELPERS);

	return out.join("\n");
};

module.exports = { translate, Unsupported };
