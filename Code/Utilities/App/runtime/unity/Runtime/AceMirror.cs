// ACE Liberty on Unity: the script engine's copy of the document.
// Scripts that take the document as an object used to be handed it whole, serialised and parsed again at every phase. The copy is kept instead, and brought up to
// date: the document is walked, each block (an entity's data, state and tags, a component's data, state, tags, source and content) is hashed, and only the blocks
// that differ from what the copy was last given are sent, in one call. The copy is a plain JavaScript object, as before.
using System;
using System.Collections.Generic;
using System.Runtime.CompilerServices;
using System.Text;
using Jint;
using Jint.Native;

namespace Ace
{
	public class Mirror
	{
		enum Mode { Doc, Packages, Pkg, Props, Meta, Utils, Util, Leaf }

		class N
		{
			public ulong H;
			public int Gen;
			public bool Init;
			public Dictionary<string, N> Kids;
		}

		sealed class RefEq : IEqualityComparer<string>
		{
			public bool Equals(string a, string b) { return ReferenceEquals(a, b); }
			public int GetHashCode(string s) { return RuntimeHelpers.GetHashCode(s); }
		}

		readonly Engine eng;
		readonly JsValue fnApply;
		N tree = new N();
		int gen;
		readonly Dictionary<string, ulong> big = new Dictionary<string, ulong>(new RefEq());
		public JsValue Root { get; private set; }
		public double WalkMs, ApplyMs, Sent;
		readonly System.Diagnostics.Stopwatch sw = new System.Diagnostics.Stopwatch();

		public Mirror(Engine eng)
		{
			this.eng = eng;
			eng.Execute(@"
				globalThis.__apply = function(root, text) {
					var items = JSON.parse(text);
					for (var n = 0; n < items.length; n++) {
						var it = items[n], p = it.p, o = root, i;
						if (it.d) {
							for (i = 0; i < p.length - 1 && o; i++) o = o[p[i]];
							if (o && typeof o === 'object') delete o[p[p.length - 1]];
							continue;
						}
						for (i = 0; i < p.length - 1; i++) {
							if (typeof o[p[i]] !== 'object' || o[p[i]] === null) o[p[i]] = {};
							o = o[p[i]];
						}
						var last = p[p.length - 1];
						if (it.o) { if (typeof o[last] !== 'object' || o[last] === null) o[last] = {}; }
						else o[last] = it.v;
					}
					return root;
				};
			");
			fnApply = eng.GetValue("__apply");
			Reset();
		}

		/// <summary>Forget what the copy holds: the next sync sends the whole document.</summary>
		public void Reset()
		{
			tree = new N();
			Root = eng.Evaluate("({})");
		}

		// ------------------------------------------------------------ hashing

		static ulong Mix(ulong h, ulong v) { h ^= v + 0x9E3779B97F4A7C15UL + (h << 6) + (h >> 2); return h * 0x100000001B3UL; }

		static ulong Fnv(string s)
		{
			ulong h = 1469598103934665603UL;
			for (int i = 0; i < s.Length; i++) { h ^= s[i]; h *= 1099511628211UL; }
			return Mix(h, (ulong)s.Length);
		}

		ulong HashString(string s)
		{
			if (s.Length < 200) return Fnv(s);
			ulong h;
			if (big.TryGetValue(s, out h)) return h;
			if (big.Count > 4000) big.Clear();
			h = Fnv(s);
			big[s] = h;
			return h;
		}

		ulong Hash(object v)
		{
			if (v == null) return 11;
			if (v is string s) return Mix(13, HashString(s));
			if (v is double d) return Mix(17, (ulong)BitConverter.DoubleToInt64Bits(d));
			if (v is bool b) return b ? 19UL : 23UL;
			if (v is Dictionary<string, object> o)
			{
				ulong h = 29;
				foreach (var kv in o) h = Mix(Mix(h, Fnv(kv.Key)), Hash(kv.Value));
				return h;
			}
			if (v is List<object> l)
			{
				ulong h = 31;
				for (int i = 0; i < l.Count; i++) h = Mix(h, Hash(l[i]));
				return h;
			}
			if (v is int n) return Mix(17, (ulong)BitConverter.DoubleToInt64Bits(n));
			if (v is long ln) return Mix(17, (ulong)BitConverter.DoubleToInt64Bits(ln));
			if (v is float f) return Mix(17, (ulong)BitConverter.DoubleToInt64Bits(f));
			return Mix(37, (ulong)v.GetHashCode());
		}

		// ------------------------------------------------------------ the walk

		static void Open(StringBuilder b, List<string> path)
		{
			if (b.Length > 1) b.Append(',');
			b.Append("{\"p\":[");
			for (int i = 0; i < path.Count; i++) { if (i > 0) b.Append(','); Json.Put(b, path[i]); }
			b.Append(']');
		}

		static Mode Child(Mode m, string key, object value)
		{
			if (!(value is Dictionary<string, object>)) return Mode.Leaf;
			switch (m)
			{
				case Mode.Doc: return key == "packages" ? Mode.Packages : Mode.Leaf;
				case Mode.Packages: return Mode.Pkg;
				case Mode.Pkg: return key == "properties" ? Mode.Props : key == "utilities" ? Mode.Utils : key == "packages" ? Mode.Packages : Mode.Leaf;
				case Mode.Props: return key == "meta" ? Mode.Meta : Mode.Leaf;
				case Mode.Utils: return Mode.Util;
				case Mode.Util: return key == "properties" ? Mode.Meta : Mode.Leaf;
				default: return Mode.Leaf;
			}
		}

		void Walk(StringBuilder b, List<string> path, N node, object value, Mode mode)
		{
			node.Gen = gen;
			if (mode == Mode.Leaf)
			{
				ulong h = Hash(value);
				if (node.Init && node.H == h && node.Kids == null) return;
				node.H = h; node.Init = true; node.Kids = null;
				Open(b, path);
				b.Append(",\"v\":");
				Json.Put(b, value);
				b.Append('}');
				return;
			}
			var dict = (Dictionary<string, object>)value;
			if (!node.Init || node.Kids == null)
			{
				node.Init = true; node.Kids = new Dictionary<string, N>();
				Open(b, path);
				b.Append(",\"o\":1}");
			}
			foreach (var kv in dict)
			{
				N kid;
				if (!node.Kids.TryGetValue(kv.Key, out kid)) { kid = new N(); node.Kids[kv.Key] = kid; }
				path.Add(kv.Key);
				Walk(b, path, kid, kv.Value, Child(mode, kv.Key, kv.Value));
				path.RemoveAt(path.Count - 1);
			}
			if (node.Kids.Count > dict.Count)
			{
				List<string> stale = null;
				foreach (var kv in node.Kids) if (kv.Value.Gen != gen) (stale ?? (stale = new List<string>())).Add(kv.Key);
				if (stale != null)
					foreach (var k in stale)
					{
						node.Kids.Remove(k);
						path.Add(k);
						Open(b, path);
						b.Append(",\"d\":1}");
						path.RemoveAt(path.Count - 1);
					}
			}
		}

		/// <summary>Brings the copy up to date with the document, and returns it.</summary>
		public JsValue Sync(Dictionary<string, object> doc)
		{
			sw.Restart();
			gen++;
			var b = new StringBuilder(4096);
			b.Append('[');
			Walk(b, new List<string>(), tree, doc, Mode.Doc);
			b.Append(']');
			WalkMs += sw.Elapsed.TotalMilliseconds; Sent += b.Length; sw.Restart();
			if (b.Length > 2) eng.Invoke(fnApply, JsValue.Undefined, new[] { Root, new JsString(b.ToString()) });
			ApplyMs += sw.Elapsed.TotalMilliseconds;
			return Root;
		}
	}
}
