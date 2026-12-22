// ACE Liberty on Unity: the document as plain objects (Dictionary<string, object>, List<object>, double, string, bool, null), and JSON to and from them.
// The document is what the game is; nothing here knows of Unity.
using System;
using System.Collections.Generic;
using System.Globalization;
using System.Text;

namespace Ace
{
	public static class Json
	{
		public static object Parse(string s)
		{
			int i = 0;
			object v = Value(s, ref i);
			return v;
		}

		static void Skip(string s, ref int i) { while (i < s.Length && char.IsWhiteSpace(s[i])) i++; }

		static object Value(string s, ref int i)
		{
			Skip(s, ref i);
			char c = s[i];
			if (c == '{')
			{
				i++;
				var d = new Dictionary<string, object>();
				Skip(s, ref i);
				if (s[i] == '}') { i++; return d; }
				while (true)
				{
					Skip(s, ref i);
					string k = Text(s, ref i);
					Skip(s, ref i);
					i++; // :
					d[k] = Value(s, ref i);
					Skip(s, ref i);
					if (s[i] == ',') { i++; continue; }
					i++; // }
					return d;
				}
			}
			if (c == '[')
			{
				i++;
				var l = new List<object>();
				Skip(s, ref i);
				if (s[i] == ']') { i++; return l; }
				while (true)
				{
					l.Add(Value(s, ref i));
					Skip(s, ref i);
					if (s[i] == ',') { i++; continue; }
					i++; // ]
					return l;
				}
			}
			if (c == '"') return Text(s, ref i);
			if (c == 't') { i += 4; return true; }
			if (c == 'f') { i += 5; return false; }
			if (c == 'n') { i += 4; return null; }
			int start = i;
			while (i < s.Length && (char.IsDigit(s[i]) || s[i] == '-' || s[i] == '+' || s[i] == '.' || s[i] == 'e' || s[i] == 'E')) i++;
			return double.Parse(s.Substring(start, i - start), CultureInfo.InvariantCulture);
		}

		static string Text(string s, ref int i)
		{
			i++; // opening quote
			int start = i;
			while (s[i] != '"' && s[i] != '\\') i++;
			if (s[i] == '"') { string plain = s.Substring(start, i - start); i++; return plain; }
			var b = new StringBuilder();
			b.Append(s, start, i - start);
			while (s[i] != '"')
			{
				if (s[i] == '\\')
				{
					i++;
					char e = s[i];
					if (e == 'n') b.Append('\n');
					else if (e == 't') b.Append('\t');
					else if (e == 'r') b.Append('\r');
					else if (e == 'b') b.Append('\b');
					else if (e == 'f') b.Append('\f');
					else if (e == 'u') { b.Append((char)Convert.ToInt32(s.Substring(i + 1, 4), 16)); i += 4; }
					else b.Append(e);
					i++;
				}
				else b.Append(s[i++]);
			}
			i++;
			return b.ToString();
		}

		public static string Write(object v)
		{
			var b = new StringBuilder();
			Put(b, v);
			return b.ToString();
		}

		public static void Put(StringBuilder b, object v)
		{
			if (v == null) { b.Append("null"); return; }
			if (v is string s) { Quote(b, s); return; }
			if (v is bool t) { b.Append(t ? "true" : "false"); return; }
			if (v is double d) { Number(b, d); return; }
			if (v is float f) { Number(b, f); return; }
			if (v is int n) { b.Append(n.ToString(CultureInfo.InvariantCulture)); return; }
			if (v is long ln) { b.Append(ln.ToString(CultureInfo.InvariantCulture)); return; }
			if (v is Dictionary<string, object> o)
			{
				b.Append('{');
				bool first = true;
				foreach (var kv in o)
				{
					if (!first) b.Append(',');
					first = false;
					Quote(b, kv.Key);
					b.Append(':');
					Put(b, kv.Value);
				}
				b.Append('}');
				return;
			}
			if (v is List<object> l)
			{
				b.Append('[');
				for (int i = 0; i < l.Count; i++) { if (i > 0) b.Append(','); Put(b, l[i]); }
				b.Append(']');
				return;
			}
			if (v is double[] da)
			{
				b.Append('[');
				for (int i = 0; i < da.Length; i++) { if (i > 0) b.Append(','); Number(b, da[i]); }
				b.Append(']');
				return;
			}
			if (v is IEnumerable<string> ss)
			{
				b.Append('[');
				bool first = true;
				foreach (var x in ss) { if (!first) b.Append(','); first = false; Quote(b, x); }
				b.Append(']');
				return;
			}
			Quote(b, v.ToString());
		}

		static void Number(StringBuilder b, double d)
		{
			if (double.IsNaN(d) || double.IsInfinity(d)) { b.Append("null"); return; }
			if (d == Math.Floor(d) && Math.Abs(d) < 1e15) { b.Append(((long)d).ToString(CultureInfo.InvariantCulture)); return; }
			b.Append(d.ToString("R", CultureInfo.InvariantCulture));
		}

		static void Quote(StringBuilder b, string s)
		{
			b.Append('"');
			foreach (char c in s)
			{
				if (c == '"') b.Append("\\\"");
				else if (c == '\\') b.Append("\\\\");
				else if (c == '\n') b.Append("\\n");
				else if (c == '\r') b.Append("\\r");
				else if (c == '\t') b.Append("\\t");
				else if (c < ' ') b.Append("\\u").Append(((int)c).ToString("x4"));
				else b.Append(c);
			}
			b.Append('"');
		}
	}

	/// <summary>Short ways to read the document's loosely typed values.</summary>
	public static class J
	{
		public static Dictionary<string, object> O(object v) { return v as Dictionary<string, object>; }
		public static List<object> L(object v) { return v as List<object>; }

		public static object Get(object o, string k)
		{
			var d = o as Dictionary<string, object>;
			object v;
			return d != null && d.TryGetValue(k, out v) ? v : null;
		}

		public static Dictionary<string, object> Obj(object o, string k) { return Get(o, k) as Dictionary<string, object>; }

		/// <summary>An object kept at the key, made if it is not there.</summary>
		public static Dictionary<string, object> Ensure(Dictionary<string, object> o, string k)
		{
			object v;
			if (o.TryGetValue(k, out v) && v is Dictionary<string, object> d) return d;
			var n = new Dictionary<string, object>();
			o[k] = n;
			return n;
		}

		public static double Num(object o, string k, double def)
		{
			object v = Get(o, k);
			if (v is double d) return d;
			if (v is bool b) return b ? 1 : 0;
			return def;
		}

		public static string Str(object o, string k, string def)
		{
			var v = Get(o, k);
			return v is string s ? s : def;
		}

		public static bool Bool(object o, string k, bool def)
		{
			var v = Get(o, k);
			return v is bool b ? b : def;
		}

		public static bool Has(object o, string k) { var d = o as Dictionary<string, object>; return d != null && d.ContainsKey(k); }

		public static double[] Vec(object v, int n)
		{
			var l = v as List<object>;
			if (l == null) { if (v is double d) { var r = new double[n]; for (int i = 0; i < n; i++) r[i] = d; return r; } return null; }
			var a = new double[Math.Max(n, l.Count)];
			for (int i = 0; i < l.Count; i++) a[i] = l[i] is double x ? x : 0;
			return a;
		}

		public static double[] Vec3(object o, string k, double[] def)
		{
			var v = Get(o, k);
			if (v == null) return def;
			var a = Vec(v, 3);
			return a ?? def;
		}

		public static List<object> Arr(params double[] v)
		{
			var l = new List<object>(v.Length);
			foreach (var x in v) l.Add(x);
			return l;
		}

		public static List<object> Strs(IEnumerable<string> v)
		{
			var l = new List<object>();
			foreach (var x in v) l.Add(x);
			return l;
		}

		public static List<string> StrList(object v)
		{
			var r = new List<string>();
			var l = v as List<object>;
			if (l != null) foreach (var x in l) if (x is string s) r.Add(s);
			return r;
		}

		/// <summary>A copy that shares nothing with the original.</summary>
		public static object Clone(object v)
		{
			if (v is Dictionary<string, object> d)
			{
				var n = new Dictionary<string, object>(d.Count);
				foreach (var kv in d) n[kv.Key] = Clone(kv.Value);
				return n;
			}
			if (v is List<object> l)
			{
				var n = new List<object>(l.Count);
				foreach (var x in l) n.Add(Clone(x));
				return n;
			}
			return v;
		}

		/// <summary>RFC 7386: objects merge, null deletes, anything else replaces.</summary>
		/// <summary>Set by Merge when it added or removed a key, or changed what the entity tree is read from: clear it before a merge to test.</summary>
		public static bool MergeStructural;

		public static void Merge(Dictionary<string, object> target, Dictionary<string, object> patch)
		{
			foreach (var kv in patch)
			{
				if (kv.Value == null) { if (target.Remove(kv.Key)) MergeStructural = true; continue; }
				if (kv.Value is Dictionary<string, object> p)
				{
					object cur;
					if (target.TryGetValue(kv.Key, out cur) && cur is Dictionary<string, object> c) Merge(c, p);
					else
					{
						MergeStructural = true;
						var n = new Dictionary<string, object>();
						Merge(n, p);
						target[kv.Key] = n;
					}
				}
				else
				{
					object old;
					if (!target.TryGetValue(kv.Key, out old) || old is Dictionary<string, object> || kv.Key == "tags" || kv.Key == "source" || kv.Key == "content") MergeStructural = true;
					target[kv.Key] = Clone(kv.Value);
				}
			}
		}
	}
}
