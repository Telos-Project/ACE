// ACE Liberty on Unity: scripts (2.4). The language every adapter has is JavaScript, and here it is run by Jint, a JavaScript interpreter written in C# (BSD-2).
// A script is the body of a function of (state, path); with `input: "object"` the state is the document as an object, and what comes back is a patch (RFC 7386).
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Text;
using Jint;
using Jint.Native;

namespace Ace
{
	public class Scripts
	{
		readonly Rt rt;
		readonly Engine eng;
		readonly JsValue fnParse, fnStr, fnMerge, fnLaunch;
		readonly Mirror mirror;
		readonly Dictionary<string, KeyValuePair<string, JsValue>> compiled = new Dictionary<string, KeyValuePair<string, JsValue>>();

		public Scripts(Rt rt)
		{
			this.rt = rt;
			eng = new Engine(o => o.Strict(false));
			eng.SetValue("__say", new Action<string, string>((level, text) =>
			{
				if (level == "error") UnityEngine.Debug.LogError("[script] " + text);
				else if (level == "warn") UnityEngine.Debug.LogWarning("[script] " + text);
				else UnityEngine.Debug.Log("[script] " + text);
			}));
			eng.Execute(@"
				globalThis.__parse = function(s) { return JSON.parse(s); };
				globalThis.__str = function(v) { return JSON.stringify(v); };
				globalThis.__merge = function merge(t, p) {
					for (var k in p) {
						var v = p[k];
						if (v === null) { delete t[k]; continue; }
						if (typeof v === 'object' && !Array.isArray(v)) {
							if (typeof t[k] !== 'object' || t[k] === null || Array.isArray(t[k])) t[k] = {};
							merge(t[k], v);
						} else t[k] = v;
					}
					return t;
				};
				globalThis.__launch = function(s, l) {
					var p = s.packages = s.packages || {}; var e = p.engine = p.engine || {}; var o = e.properties = e.properties || {};
					var m = o.meta = o.meta || {}; var t = m.state = m.state || {}; t.launch = l;
				};
				globalThis.console = (function() {
						function say(level) { return function() {
							var p = [];
							for (var i = 0; i < arguments.length; i++) {
								var a = arguments[i];
								if (typeof a === 'string') { p.push(a); continue; }
								try { var j = JSON.stringify(a); p.push(j === undefined ? String(a) : j); } catch (e) { p.push(String(a)); }
							}
							__say(level, p.join(' '));
						}; }
						return { log: say('log'), info: say('log'), debug: say('log'), warn: say('warn'), error: say('error') };
					})();
			");
			fnParse = eng.GetValue("__parse");
			fnStr = eng.GetValue("__str");
			fnMerge = eng.GetValue("__merge");
			fnLaunch = eng.GetValue("__launch");
			mirror = new Mirror(eng);
		}

		JsValue Call(JsValue fn, params JsValue[] args) { return eng.Invoke(fn, JsValue.Undefined, args); }
		static JsValue S(string s) { return new JsString(s); }

		/// <summary>Runs the scripts of a phase. With `again`, the state the last run left is used as it is: a fixed step that follows another in one frame sees the document the previous step left.</summary>
		public bool Run(string phase, bool again = false)
		{
			var scripts = new List<Rec>();
			var helpers = new List<Rec>();
			foreach (var r in rt.Recs)
			{
				if (r.Type != "script" || !r.Bool("enabled", true) || r.Str("language", "js").ToLowerInvariant() != "js") continue;
				if (r.Bool("helper", false)) { helpers.Add(r); continue; }
				if (r.Str("phase", "update") == phase) scripts.Add(r);
			}
			if (scripts.Count == 0) return false;
			Comparison<Rec> byOrder = (a, b) => { int c = a.Num("order", 0).CompareTo(b.Num("order", 0)); return c != 0 ? c : string.CompareOrdinal(a.Key, b.Key); };
			scripts.Sort(byOrder);
			helpers.Sort(byOrder);
			var hb = new StringBuilder();
			foreach (var h in helpers) if (h.ContentText != null) hb.Append(h.ContentText).Append('\n');
			string helperText = hb.ToString();

			var lapw = Stopwatch.StartNew();
			Action<string> lap = k => { double t = lapw.Elapsed.TotalMilliseconds; double v; rt.Prof.TryGetValue(k, out v); rt.Prof[k] = v + t; lapw.Restart(); };
			string text = null;
			JsValue state = null;
			bool dirty = false;
			foreach (var r in scripts)
			{
				var sw = Stopwatch.StartNew();
				string err = null;
				try
				{
					if (r.ContentText == null) throw new Exception("no code");
					string input = r.Str("input", "string").ToLowerInvariant();
					JsValue arg;
					if (input == "object")
					{
						if (state == null) { state = mirror.Sync(rt.Root); lap("js.sync"); rt.Prof["mirror.walk"] = mirror.WalkMs; rt.Prof["mirror.apply"] = mirror.ApplyMs; rt.Prof["mirror.sentKB"] = mirror.Sent / 1024; }
						arg = state;
					}
					else
					{
						if (text == null || dirty) { text = Json.Write(rt.Root); dirty = false; lap("js.write"); }
						arg = S(text);
					}
					JsValue fn = Compile(r, helperText + r.ContentText);
					var path = new List<object>(r.Ent.Path); path.Add(r.Name);
					JsValue pathJs = Call(fnParse, S(Json.Write(path)));
					lap("js.prep");
					JsValue ret = Call(fn, arg, pathJs);
					lap("js.call");
					Keep(state);
					string patchText = null;
					if (ret.IsString()) patchText = ret.AsString();
					else if (!ret.IsUndefined() && !ret.IsNull()) patchText = Call(fnStr, ret).AsString();
					bool structural = true;
					if (!string.IsNullOrEmpty(patchText))
					{
						var parsed = Json.Parse(patchText) as Dictionary<string, object>;
						if (parsed != null)
						{
							if (r.Str("output", "patch") == "override") { rt.Root.Clear(); foreach (var kv in parsed) rt.Root[kv.Key] = kv.Value; state = null; mirror.Reset(); }
							else
							{
								J.MergeStructural = false;
								J.Merge(rt.Root, parsed);
								structural = J.MergeStructural;
								if (state != null) Call(fnMerge, state, Call(fnParse, S(patchText)));
							}
							Keep(state);
							dirty = true;
							lap("js.patch");
							if (structural) rt.Collect();
							lap("js.collect");
						}
					}
				}
				catch (Exception ex) { err = ex.Message; }
				sw.Stop();
				// the script's own state; it was collected before the patch, so its record may have been made again: write where the document keeps it now
				Rec now;
				var target = rt.RecByKey.TryGetValue(r.Key, out now) ? now : r;
				target.State["error"] = err;
				target.State["runs"] = target.State.ContainsKey("runs") && target.State["runs"] is double d ? d + 1 : 1.0;
				target.State["duration"] = sw.Elapsed.TotalSeconds;
				if (err != null && rt.Frame < 4) UnityEngine.Debug.LogWarning("[ace] script " + r.Key + ": " + err);
			}
			return true;
		}

		/// <summary>What `launch` says is fixed for the run (spec 2.1.3): put back as it was in the document, and in the mirror a script was given, after each script.</summary>
		void Keep(JsValue state)
		{
			rt.KeepLaunch();
			if (state != null && rt.LaunchText != null) Call(fnLaunch, state, Call(fnParse, S(rt.LaunchText)));
		}

		JsValue Compile(Rec r, string code)
		{
			KeyValuePair<string, JsValue> c;
			if (compiled.TryGetValue(r.Key, out c) && c.Key == code) return c.Value;
			JsValue fn = eng.Evaluate("(function(state, path) {\n" + code + "\n})");
			compiled[r.Key] = new KeyValuePair<string, JsValue>(code, fn);
			return fn;
		}
	}
}
