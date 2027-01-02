// ACE Liberty on Unity: the runtime. It owns the document, runs the scripts (Jint), and each frame makes the Unity scene what the document says (ACE Liberty 2.2.6).
//
// Coordinates: the standard is right-handed, Y up, -Z forward; Unity is left-handed, Y up, +Z forward. Everything that crosses between them goes through Cv (z is negated, a
// rotation (x, y, z, w) becomes (-x, -y, z, w), and a triangle's winding is turned round), so that a document means the same in both.
using System;
using System.Collections.Generic;
using System.IO;
using System.Text;
using UnityEngine;

namespace Ace
{
	public static class Cv
	{
		public static Vector3 P(double[] v) { return new Vector3((float)v[0], (float)v[1], -(float)v[2]); }
		public static double[] P(Vector3 v) { return new double[] { v.x, v.y, -v.z }; }
		public static Vector3 D(double[] v) { return P(v); }
		public static Quaternion Q(object rot)
		{
			var a = J.Vec(rot, 3);
			if (a == null) return Quaternion.identity;
			if (rot is List<object> l && l.Count == 4) return new Quaternion(-(float)a[0], -(float)a[1], (float)a[2], (float)a[3]);
			// yaw about Y, then pitch about the turned X, then roll about the turned Z: q = qy * qx * qz, made in the standard's own space
			double[] qy = Axis(1, a[1]), qx = Axis(0, a[0]), qz = Axis(2, a[2]);
			double[] q = Mul(Mul(qy, qx), qz);
			return new Quaternion(-(float)q[0], -(float)q[1], (float)q[2], (float)q[3]);
		}
		public static double[] QOut(Quaternion q) { return new double[] { -q.x, -q.y, q.z, q.w }; }
		static double[] Axis(int axis, double angle)
		{
			double s = Math.Sin(angle / 2), c = Math.Cos(angle / 2);
			var q = new double[] { 0, 0, 0, c };
			q[axis] = s;
			return q;
		}
		static double[] Mul(double[] a, double[] b)
		{
			return new double[] {
				a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
				a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
				a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
				a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2] };
		}
		public static Vector3 S(object s)
		{
			if (s is double d) return new Vector3((float)d, (float)d, (float)d);
			var a = J.Vec(s, 3);
			return a == null ? Vector3.one : new Vector3((float)a[0], (float)a[1], (float)a[2]);
		}
		public static Color C(object c, Color def)
		{
			if (c is string s)
			{
				Color k;
				if (s.StartsWith("#") && ColorUtility.TryParseHtmlString(s, out k)) return QualitySettings.activeColorSpace == ColorSpace.Linear ? k.linear : k;
				return def;
			}
			var a = J.Vec(c, 3);
			if (a == null) return def;
			var l = c as List<object>;
			return new Color((float)a[0], (float)a[1], (float)a[2], l != null && l.Count > 3 ? (float)a[3] : 1f);
		}
	}

	/// <summary>An entity of the document, as found in this frame.</summary>
	public class Ent
	{
		public string Key;
		public List<string> Path;
		public Dictionary<string, object> Pkg, Data, State;
		public Ent Parent;
		public HashSet<string> Tags = new HashSet<string>();
		public List<Rec> Comps = new List<Rec>();
		public List<Ent> Kids = new List<Ent>();
		public bool Scene;
		public GameObject Go { get { GameObject g; return Rt.I.Gos.TryGetValue(Key, out g) ? g : null; } }
		public Rec Comp(string type) { foreach (var c in Comps) if (c.Type == type) return c; return null; }
	}

	/// <summary>A component of the document, as found in this frame.</summary>
	public class Rec
	{
		public string Key, Type, Name;
		public Ent Ent;
		public Dictionary<string, object> Node, Props, Data, State;
		public object Source, Content;
		public string ContentText { get { return Content as string; } }
		public void Set(string k, object v) { State[k] = v; }
		public bool Has(string k) { return Data.ContainsKey(k); }
		public double Num(string k, double d) { return J.Num(Data, k, d); }
		public string Str(string k, string d) { return J.Str(Data, k, d); }
		public bool Bool(string k, bool d) { return J.Bool(Data, k, d); }
		public List<string> Sources()
		{
			var r = new List<string>();
			if (Source is string s) r.Add(s);
			else r.AddRange(J.StrList(Source));
			return r;
		}
	}

	public class Inst
	{
		public Rec Rec;
		public Op Op;
		public object Obj;
		public string Sig;
		public object ContentRef;
		public object SourceRef;
		public bool Seen, Seen2;
	}

	public abstract class Op
	{
		public abstract string Type { get; }
		public virtual int Order { get { return 0; } }
		public abstract object Create(Rt rt, Rec r);
		public virtual void Change(Rt rt, Rec r, Inst i) { Destroy(rt, i); i.Obj = Create(rt, r); }
		public virtual void Update(Rt rt, Rec r, Inst i) { }
		public virtual void Destroy(Rt rt, Inst i) { }
	}

	public class Rt : MonoBehaviour
	{
		public static Rt I;

		public Dictionary<string, object> Root;
		public Dictionary<string, GameObject> Gos = new Dictionary<string, GameObject>();
		public Dictionary<string, Inst> Insts = new Dictionary<string, Inst>();
		public Dictionary<string, Rec> RecByKey = new Dictionary<string, Rec>();
		public Dictionary<string, Ent> EntByKey = new Dictionary<string, Ent>();
		public List<Rec> Recs = new List<Rec>();
		public List<Ent> Ents = new List<Ent>();
		public List<Op> Ops = new List<Op>();
		public Dictionary<string, Op> OpByType = new Dictionary<string, Op>();
		public Dictionary<string, string> Refs = new Dictionary<string, string>();
		public Dictionary<string, string> Located = new Dictionary<string, string>();
		public Scripts Js;
		public string Base;                 // where the game's files are
		public int Frame;
		public double Elapsed;
		public double Delta;
		public double Step = 1.0 / 60.0;
		public double Spent;
		public List<string> Errors = new List<string>();
		public Camera MainCamera;
		public Rec MainCameraRec;
		public bool Running = true;
		public readonly HashSet<string> Keys = new HashSet<string>();
		public readonly HashSet<string> KeysPressed = new HashSet<string>();
		public readonly HashSet<string> KeysReleased = new HashSet<string>();
		public readonly HashSet<string> Virtual = new HashSet<string>();
		HashSet<string> keysBefore = new HashSet<string>();
		Dictionary<string, string> loading = new Dictionary<string, string>();
		public Action<Rt> OnFrame;
		public string StorageDir = Application.persistentDataPath;

		// What kind of host this is (spec 2.1.7), and whether what the host adds may be trusted (2.1.7.2). A player gives the game everything in it.
		public bool Dependent = false, TrustExternal = false;
		// What `launch` says, as text: fixed for the run, and put back after each script (2.1.3).
		public string LaunchText;
		static readonly HashSet<string> Dangerous = new HashSet<string> { "script", "capture", "command", "http", "listen", "serial", "socket", "speech", "storage" };
		bool Foreign(ICollection<string> tags)
		{
			bool only = tags.Contains("dependent"), never = tags.Contains("independent");
			return (only && never) || (only && !Dependent) || (never && Dependent);
		}
		HashSet<string> known;
		public void KeepLaunch()
		{
			if (LaunchText == null) return;
			var l = Json.Parse(LaunchText) as Dictionary<string, object>;
			var st = J.Ensure(J.Ensure(J.Ensure(J.Ensure(J.O(Root["packages"]), "engine"), "properties"), "meta"), "state");
			st["launch"] = l;
		}
		public readonly Queue<Action> Late = new Queue<Action>();

		public void Load(string gamePath)
		{
			I = this;
			Base = Path.GetDirectoryName(gamePath);
			// the places the document names on the web were fetched when the game was built
			string remoteFile = Path.Combine(Base, "assets", "remote.json");
			if (File.Exists(remoteFile)) foreach (var kv in (Dictionary<string, object>)Json.Parse(File.ReadAllText(remoteFile))) Remote[kv.Key] = Convert.ToString(kv.Value);
			Root = (Dictionary<string, object>)Json.Parse(File.ReadAllText(gamePath));
			if (!Root.ContainsKey("packages")) Root["packages"] = new Dictionary<string, object>();
			var pk = J.O(Root["packages"]);
			pk.Remove("engine");
			Js = new Scripts(this);
			foreach (var op in Operators.All()) { Ops.Add(op); OpByType[op.Type] = op; }
			Ops.Sort((a, b) => a.Order.CompareTo(b.Order));
			Physics.simulationMode = SimulationMode.Script;
			Physics.autoSyncTransforms = false;
		}

		/// <summary>How long each frame took, in milliseconds (a drive reports how even the frame rate was).</summary>
		public readonly List<float> FrameMs = new List<float>();

		void Update()
		{
			if (Root == null || !Running) return;
			if (Frame > 60) FrameMs.Add(Time.unscaledDeltaTime * 1000f);
			Delta = Math.Min(Math.Max(Time.unscaledDeltaTime, 0.0005), 0.1);
			Tick(Delta);
		}

		double smoothFps = 0;
		public readonly Dictionary<string, string> Remote = new Dictionary<string, string>();   // a place on the web -> the file saved for it
		public string Resolve(string location)
		{
			string saved;
			if (Remote.TryGetValue(location, out saved)) return Resolve(saved);
			if (location.StartsWith("http://") || location.StartsWith("https://") || Path.IsPathRooted(location)) return location;
			return Path.Combine(Base, location).Replace('\\', '/');
		}

		// ------------------------------------------------------------ the frame

		public readonly Dictionary<string, double> Prof = new Dictionary<string, double>();
		System.Diagnostics.Stopwatch sw = new System.Diagnostics.Stopwatch();
		public void Mark(string k) { double t = sw.Elapsed.TotalMilliseconds; double v; Prof.TryGetValue(k, out v); Prof[k] = v + t; sw.Restart(); }

		public void Tick(double dt)
		{
			sw.Restart();
			Frame++;
			Elapsed += dt;
			Errors.Clear();
			lock (this) { while (Late.Count > 0) Late.Dequeue()(); }
			ReadKeys();
			WriteReserved(dt); Mark("reserved");
			if (NeedCollect) { NeedCollect = false; Collect(); }
			Mark("collect");
			if (Frame == 1) Js.Run("start");
			Js.Run("update"); Mark("script");
			Reconcile(); Mark("reconcile");
			foreach (var e in Ents) WriteEntityState(e);
			Mark("entstate");
			foreach (var op in Ops)
				foreach (var r in Recs)
					if (r.Type == op.Type)
					{
						Inst i;
						if (Insts.TryGetValue(r.Key, out i)) { try { op.Update(this, r, i); } catch (Exception ex) { Fail(r, "update", ex); } }
					}
			Mark("ops");
			foreach (var e in Ents) WriteEntityState(e);
			Simulate(dt); Mark("simulate");
			if (OnFrame != null) OnFrame(this);
		}

		public void Fail(Rec r, string hook, Exception ex)
		{
			string m = (r != null ? r.Type + " " + r.Key : "runtime") + " " + hook + ": " + ex.Message + "\n" + ex.StackTrace;
			if (Errors.Count < 20) Errors.Add(m);
			if (r != null && r.State != null) r.State["error"] = ex.Message;
			if (loggedErrors.Add(r != null ? r.Key + hook : hook)) Debug.LogError("[ace] " + m);
		}
		HashSet<string> loggedErrors = new HashSet<string>();

		void UpdateBodies()
		{
			foreach (var op in Ops)
			{
				if (!(op is BodyOp)) continue;
				foreach (var r in Recs)
					if (r.Type == op.Type)
					{
						Inst i;
						if (Insts.TryGetValue(r.Key, out i)) { try { op.Update(this, r, i); } catch (Exception ex) { Fail(r, "update", ex); } }
					}
			}
		}

		void Simulate(double dt)
		{
			Spent = Math.Min(Spent + dt, Step * 4);
			bool again = false;
			while (Spent >= Step - 1e-9)
			{
				Spent -= Step;
				bool ran = Js.Run("step", again); again = true;
				// what the step scripts changed reaches the bodies, and the consumables are spent, before the step is taken; the bodies are reported again after it (2.1.2.6)
				if (ran) { Reconcile(); UpdateBodies(); foreach (var e in Ents) WriteEntityState(e); }
				Physics.SyncTransforms();
				Physics.Simulate((float)Step);
				if (ran) { UpdateBodies(); foreach (var e in Ents) WriteEntityState(e); }
			}
		}

		// ------------------------------------------------------------ the reserved entity

		void ReadKeys()
		{
			keysBefore = new HashSet<string>(Keys);
			Keys.Clear();
			try
			{
				foreach (var kv in KeyMap.Table)
					if (Input.GetKey(kv.Value)) Keys.Add(kv.Key);
			}
			catch (Exception) { /* no input system of that kind */ }
			foreach (var v in Virtual) Keys.Add(v);
			KeysPressed.Clear();
			KeysReleased.Clear();
			foreach (var k in Keys) if (!keysBefore.Contains(k)) KeysPressed.Add(k);
			foreach (var k in keysBefore) if (!Keys.Contains(k)) KeysReleased.Add(k);
		}

		void WriteReserved(double dt)
		{
			var pk = J.O(Root["packages"]);
			var eng = J.Ensure(pk, "engine");
			var props = J.Ensure(eng, "properties");
			var meta = J.Ensure(props, "meta");
			var st = J.Ensure(meta, "state");
			var refs = new Dictionary<string, object>();
			foreach (var kv in Refs) refs[kv.Key] = kv.Value;
			st["references"] = refs;
			// what the game runs in and how it was started (spec 2.1.3): the engine, and the command line as process.argv has it
			var argv = new List<object>(); foreach (var a in Environment.GetCommandLineArgs()) argv.Add(a);
			var launch = new Dictionary<string, object> { { "engine", "unity" }, { "dependent", Dependent }, { "trustExternal", TrustExternal }, { "arguments", argv } };
			LaunchText = Json.Write(launch);
			st["launch"] = launch;
			var uts = J.Ensure(eng, "utilities");
			var time = J.Ensure(J.Ensure(J.Ensure(uts, "time"), "properties"), "state");
			double scale = J.Num(J.Obj(J.Obj(uts["time"], "properties"), "data"), "scale", 1.0);
			time["delta"] = dt * scale; time["unscaled"] = dt; time["elapsed"] = Elapsed; time["frame"] = (double)Frame; time["step"] = Step; time["scale"] = scale;
			var disp = J.Ensure(J.Ensure(J.Ensure(uts, "display"), "properties"), "state");
			int w = Screen.width > 0 ? Screen.width : 1280, h = Screen.height > 0 ? Screen.height : 720;
			disp["size"] = J.Arr(w, h); disp["aspect"] = (double)w / h; disp["pixelRatio"] = 1.0; disp["gesture"] = true; disp["fullscreen"] = false;
			disp["locked"] = Cursor.lockState == CursorLockMode.Locked; disp["focused"] = true; disp["ratio"] = 1.0;
			if (dt > 1e-4) smoothFps = smoothFps <= 0 ? 1.0 / dt : smoothFps * 0.9 + (1.0 / dt) * 0.1;
			disp["fps"] = Math.Round(smoothFps);
			disp["xr"] = new Dictionary<string, object> { { "presenting", false } };
			var dispData = J.Ensure(J.Ensure(J.Ensure(uts, "display"), "properties"), "data");
			bool lockCursor = J.Str(dispData, "cursor", "default") == "locked";
			try { Cursor.lockState = lockCursor ? CursorLockMode.Locked : CursorLockMode.None; Cursor.visible = !lockCursor; } catch (Exception) { }
			var ctl = J.Ensure(J.Ensure(eng, "packages"), "controllers");
			var cu = J.Ensure(ctl, "utilities");
			WritePad(cu, "keyboard-0", "keyboard", Keys, KeysPressed, KeysReleased);
			var pad = J.Ensure(J.Ensure(J.Ensure(cu, "pointer-0"), "properties"), "state");
			Vector3 m = Vector3.zero;
			try { m = Input.mousePosition; } catch (Exception) { }
			var digital = new List<object>();
			try { for (int b = 0; b < 3; b++) if (Input.GetMouseButton(b)) digital.Add("button" + b); } catch (Exception) { }
			pad["digital"] = digital; pad["pressed"] = new List<object>(); pad["released"] = new List<object>();
			var an = new Dictionary<string, object>();
			an["x"] = (double)(m.x / w); an["y"] = (double)(m.y / h);
			// how far it moved since the last frame, in shares of the screen (up is positive)
			// a locked cursor stays put, so the position says nothing; the device's own motion counts do
			double ddx = HavePointer ? (double)((m.x - PrevPointer.x) / w) : 0.0, ddy = HavePointer ? (double)((m.y - PrevPointer.y) / h) : 0.0;
			if (Cursor.lockState == CursorLockMode.Locked) { try { ddx = Input.GetAxisRaw("Mouse X") * 10.0 / w; ddy = Input.GetAxisRaw("Mouse Y") * 10.0 / h; } catch (Exception) { } }   // the stock axes scale a count by 0.1
			an["dx"] = ddx; an["dy"] = ddy;
			PrevPointer = m; HavePointer = true;
			pad["analog"] = an;
			J.Ensure(J.Ensure(cu["pointer-0"] as Dictionary<string, object>, "properties"), "tags");
		}

		void WritePad(Dictionary<string, object> cu, string name, string kind, HashSet<string> down, HashSet<string> pressed, HashSet<string> released)
		{
			var st = J.Ensure(J.Ensure(J.Ensure(cu, name), "properties"), "state");
			st["kind"] = kind;
			st["digital"] = J.Strs(down); st["pressed"] = J.Strs(pressed); st["released"] = J.Strs(released);
			st["analog"] = new Dictionary<string, object>();
		}

		// ------------------------------------------------------------ the document, as entities and components

		/// <summary>The entity tree is gathered again at the start of a frame when this is set: by a new external package, or a document change that added or removed something.</summary>
		public bool NeedCollect = true;
		Vector3 PrevPointer; bool HavePointer;

		bool trustRead;

		/// <summary>Whether what the host adds is trusted is what the document said when it was loaded: the `trustExternal` of its `world` (2.2.22). Read once, not again.</summary>
		static Dictionary<string, object> WorldIn(Dictionary<string, object> utilities)
		{
			if (utilities == null) return null;
			foreach (var u in utilities)
			{
				var props = J.Obj(u.Value, "properties");
				if (props == null) continue;
				var tags = J.StrList(J.Get(props, "tags"));
				if (tags.Contains("telos-ace") && tags.Contains("world")) return props;
			}
			return null;
		}

		/// <summary>The `world` of 2.2.22: in the root entity or in a package directly in the root, the first found.</summary>
		bool Trusts()
		{
			var found = WorldIn(J.Obj(Root, "utilities"));
			var pks = J.Obj(Root, "packages");
			if (found == null && pks != null)
				foreach (var kv in pks)
				{
					if (kv.Key == "engine" || kv.Key == "external") continue;
					var pkg = kv.Value as Dictionary<string, object>;
					if (pkg == null) continue;
					var meta = J.Obj(J.Obj(pkg, "properties"), "meta");
					if (Foreign(meta == null ? new List<string>() : J.StrList(J.Get(meta, "tags")))) continue;
					found = WorldIn(J.Obj(pkg, "utilities"));
					if (found != null) break;
				}
			var data = found == null ? null : J.Obj(found, "data");
			return data != null && data.ContainsKey("trustExternal") && data["trustExternal"] is bool && (bool)data["trustExternal"];
		}

		public void Collect()
		{
			if (!trustRead) { trustRead = true; TrustExternal = Trusts(); }
			Recs.Clear(); Ents.Clear(); RecByKey.Clear(); EntByKey.Clear();
			var pk = J.O(Root["packages"]);
			// what a host adds is its own: a package of that name in the document is discarded on load (2.1.7.2)
			if (!Dependent) pk.Remove("external");
			var top = new List<string>(pk.Keys);
			foreach (var k in top)
			{
				if (k == "engine") continue;
				Walk(pk, k, new List<string>(), null);
			}
		}

		bool Walk(Dictionary<string, object> parentPkgs, string key, List<string> basePath, Ent parent, bool hidden = false, bool external = false)
		{
			object v = parentPkgs[key];
			var path = new List<string>(basePath) { key };
			string loc = v as string;
			if (loc != null) { Locate(loc, key, parentPkgs); return false; }
			var pkg = v as Dictionary<string, object>;
			if (pkg == null) return false;
			var e = new Ent { Key = string.Join(".", path), Path = path, Pkg = pkg, Parent = parent };
			var props = J.Ensure(pkg, "properties");
			var meta = J.Ensure(props, "meta");
			e.Data = J.Ensure(meta, "data");
			e.State = J.Ensure(meta, "state");
			foreach (var t in J.StrList(J.Get(meta, "tags"))) e.Tags.Add(t);
			// a thing tagged for one kind of host is not acknowledged on the other; the tag holds for all beneath it (2.1.7.1)
			hidden = hidden || Foreign(e.Tags);
			external = external || e.Tags.Contains("external");
			var uts = J.Obj(pkg, "utilities");
			if (uts != null)
			{
				foreach (var kv in uts)
				{
					var node = kv.Value as Dictionary<string, object>;
					if (node == null) continue;
					var p = J.Ensure(node, "properties");
					var tags = J.StrList(J.Get(p, "tags"));
					if (!tags.Contains("telos-ace")) continue;
					string type = null;
					foreach (var t in tags) if (t != "telos-ace") { type = t; break; }
					if (type == null) continue;
					// not acknowledged here: a utility without the tag (2.1.1.1), still in the document
					if (hidden || Foreign(tags)) continue;
					if ((external || tags.Contains("external")) && Dangerous.Contains(type) && !TrustExternal) continue;
					var r = new Rec { Key = e.Key + "." + kv.Key, Type = type, Name = kv.Key, Ent = e, Node = node, Props = p, Data = J.Ensure(p, "data"), State = J.Ensure(p, "state"), Source = J.Get(node, "source"), Content = J.Get(node, "content") };
					e.Comps.Add(r);
				}
			}
			e.Scene = true;
			if (parent != null) parent.Kids.Add(e);
			Ents.Add(e); EntByKey[e.Key] = e;      // a parent is before its children, so that its node is made first
			foreach (var r in e.Comps) { Recs.Add(r); RecByKey[r.Key] = r; }
			var kids = J.Obj(pkg, "packages");
			if (kids != null)
				foreach (var k in new List<string>(kids.Keys)) Walk(kids, k, path, e, hidden, external);
			return true;
		}

		// ------------------------------------------------------------ packages that are named by location (2.7)

		void Locate(string location, string key, Dictionary<string, object> into)
		{
			string state;
			if (!Refs.TryGetValue(location, out state))
			{
				Refs[location] = "loading";
				try
				{
					string path = Resolve(location);
					var text = File.ReadAllText(path);
					var parsed = Json.Parse(text) as Dictionary<string, object>;
					if (parsed != null) { into[key] = parsed; Refs[location] = "loaded"; Located[key + "@" + location] = location; NeedCollect = true; }
					else Refs[location] = "failed";
				}
				catch (Exception) { Refs[location] = "failed"; }
				return;
			}
			if (state == "loaded")
			{
				// the document names it again after it was let go of: it is loaded again
				Refs.Remove(location);
			}
		}

		public void Release()
		{
			// a location nobody names any more is let go of: its state entry goes
			var named = new HashSet<string>();
			foreach (var kv in Located) named.Add(kv.Value);
		}

		// ------------------------------------------------------------ entities and components that are made, changed and let go of

		void Reconcile()
		{
			foreach (var i in Insts.Values) i.Seen = false;
			// a type this host does not know has no effect, and says so (2.1.1.1)
			if (known == null) { known = new HashSet<string> { "script" }; foreach (var op in Ops) known.Add(op.Type); }
			foreach (var r in Recs) if (!known.Contains(r.Type)) r.State["supported"] = false;
			var seenGo = new HashSet<string>();
			foreach (var e in Ents)
			{
				seenGo.Add(e.Key);
				Entity(e);
			}
			foreach (var op in Ops)
			{
				foreach (var r in Recs)
				{
					if (r.Type != op.Type) continue;
					string sig = Signature(r);
					Inst inst;
					try
					{
						if (!Insts.TryGetValue(r.Key, out inst))
						{
							inst = new Inst { Rec = r, Op = op, Sig = sig, ContentRef = r.Content, SourceRef = r.Source };
							Insts[r.Key] = inst;
							inst.Obj = op.Create(this, r);
						}
						else if (inst.Sig != sig || !ReferenceEquals(inst.ContentRef, r.Content) || !SameSource(inst.SourceRef, r.Source))
						{
							inst.Rec = r; inst.Sig = sig; inst.ContentRef = r.Content; inst.SourceRef = r.Source;
							op.Change(this, r, inst);
						}
						inst.Rec = r;
						inst.Seen = true;
					}
					catch (Exception ex) { Fail(r, "create", ex); if (Insts.TryGetValue(r.Key, out inst)) inst.Seen = true; }
				}
			}
			var gone = new List<string>();
			foreach (var kv in Insts) if (!kv.Value.Seen) gone.Add(kv.Key);
			foreach (var k in gone)
			{
				var i = Insts[k];
				try { i.Op.Destroy(this, i); } catch (Exception ex) { Fail(i.Rec, "destroy", ex); }
				Insts.Remove(k);
			}
			var goneGo = new List<string>();
			foreach (var kv in Gos) if (!seenGo.Contains(kv.Key)) goneGo.Add(kv.Key);
			foreach (var k in goneGo) { if (Gos[k] != null) Destroy(Gos[k]); Gos.Remove(k); lastTf.Remove(k); }
		}

		static bool SameSource(object a, object b)
		{
			if (ReferenceEquals(a, b)) return true;
			return Json.Write(a) == Json.Write(b);
		}

		string Signature(Rec r)
		{
			return Json.Write(r.Data);
		}

		// ------------------------------------------------------------ entities: a transform node each

		Dictionary<string, string> lastTf = new Dictionary<string, string>();
		public Dictionary<string, Rigidbody> Dynamic = new Dictionary<string, Rigidbody>();

		void Entity(Ent e)
		{
			GameObject go;
			bool made = false;
			if (!Gos.TryGetValue(e.Key, out go) || go == null)
			{
				go = new GameObject(e.Key);
				Gos[e.Key] = go;
				made = true;
				if (e.Parent != null && Gos.ContainsKey(e.Parent.Key)) go.transform.SetParent(Gos[e.Parent.Key].transform, false);
			}
			string space = J.Str(e.Data, "space", "parent");
			string tf = Json.Write(new List<object> { J.Get(e.Data, "position"), J.Get(e.Data, "rotation"), J.Get(e.Data, "scale"), space });
			string old;
			lastTf.TryGetValue(e.Key, out old);
			bool dynamic = Dynamic.ContainsKey(e.Key);
			if (made || old != tf)
			{
				lastTf[e.Key] = tf;
				if (space == "camera" || space == "screen") Space(e, go, space);
				else if (!dynamic || made)
				{
					var p = J.Vec3(e.Data, "position", new double[] { 0, 0, 0 });
					var t = go.transform;
					if (space == "world") { t.position = Cv.P(p); t.rotation = Cv.Q(J.Get(e.Data, "rotation")); }
					else { t.localPosition = Cv.P(p); t.localRotation = Cv.Q(J.Get(e.Data, "rotation")); }
					t.localScale = Cv.S(J.Get(e.Data, "scale"));
				}
				else
				{
					// a dynamic body: writing the pose is a teleport that keeps the velocity (2.2.2); the value is used and cleared (2.2.4)
					var rb = Dynamic[e.Key];
					var p = J.Vec3(e.Data, "position", null);
					if (p != null) rb.position = Cv.P(p);
					if (J.Has(e.Data, "rotation")) rb.rotation = Cv.Q(J.Get(e.Data, "rotation"));
					go.transform.position = rb.position; go.transform.rotation = rb.rotation;
				}
			}
			else if (space == "camera" || space == "screen") Space(e, go, space);
			// a body that is apart from its parent in the scene still goes with it when the parent is switched off (2.2.2)
			bool on = true;
			for (var a = e; a != null; a = a.Parent) if (!J.Bool(a.Data, "enabled", true)) { on = false; break; }
			if (go.activeSelf != on) go.SetActive(on);
		}

		/// <summary>An entity of the camera's or the screen's own frame: a heads-up display. It is placed in the frame of the camera's entity.</summary>
		void Space(Ent e, GameObject go, string space)
		{
			Transform cam = MainCamera != null ? MainCamera.transform.parent != null ? MainCamera.transform.parent : MainCamera.transform : null;
			if (cam == null) return;
			if (go.transform.parent != cam) go.transform.SetParent(cam, false);
			var p = J.Vec3(e.Data, "position", new double[] { 0, 0, 0 });
			if (space == "camera") go.transform.localPosition = Cv.P(p);
			else
			{
				// screen: [0,0] is the lower left and [1,1] the upper right of the view, one metre in front of it
				double h = 2 * Math.Tan(MainCamera.fieldOfView * Math.PI / 360.0), w = h * MainCamera.aspect;
				go.transform.localPosition = new Vector3((float)((p[0] - 0.5) * w), (float)((p[1] - 0.5) * h), 1f);
			}
			go.transform.localRotation = Cv.Q(J.Get(e.Data, "rotation"));
			go.transform.localScale = Cv.S(J.Get(e.Data, "scale"));
		}

		void WriteEntityState(Ent e)
		{
			GameObject go;
			if (!Gos.TryGetValue(e.Key, out go) || go == null) return;
			var t = go.transform;
			e.State["position"] = J.Arr(Cv.P(t.position));
			e.State["rotation"] = J.Arr(Cv.QOut(t.rotation));
			var s = t.lossyScale;
			e.State["scale"] = J.Arr(s.x, s.y, s.z);
		}

		// ------------------------------------------------------------ small things the operators share

		public Inst InstOf(Rec r) { Inst i; return r != null && Insts.TryGetValue(r.Key, out i) ? i : null; }
		public Rec Sibling(Ent e, string type) { return e.Comp(type); }
		public Ent EntityByPath(object path)
		{
			string key = path is string s ? s : path is List<object> ? string.Join(".", J.StrList(path)) : null;
			Ent e;
			return key != null && EntByKey.TryGetValue(key, out e) ? e : null;
		}
		public Ent EntityOf(GameObject go)
		{
			while (go != null)
			{
				var tag = go.GetComponent<AceTag>();
				if (tag != null) { Ent e; if (EntByKey.TryGetValue(tag.Key, out e)) return e; return null; }
				go = go.transform.parent != null ? go.transform.parent.gameObject : null;
			}
			return null;
		}
		public GameObject GoOf(Ent e)
		{
			GameObject go = e.Go;
			if (go != null && go.GetComponent<AceTag>() == null) go.AddComponent<AceTag>().Key = e.Key;
			return go;
		}
		public Dictionary<string, object> DocData(string path)
		{
			Ent e;
			return EntByKey.TryGetValue(path, out e) ? e.Data : null;
		}
	}

	public class AceTag : MonoBehaviour { public string Key; }

	/// <summary>Names of keys in the standard's controller state ("KeyW", "Space", ...), and Unity's for them.</summary>
	public static class KeyMap
	{
		public static readonly Dictionary<string, KeyCode> Table = Make();
		static Dictionary<string, KeyCode> Make()
		{
			var t = new Dictionary<string, KeyCode>();
			for (char c = 'A'; c <= 'Z'; c++) t["Key" + c] = (KeyCode)Enum.Parse(typeof(KeyCode), c.ToString());
			for (int d = 0; d <= 9; d++) t["Digit" + d] = (KeyCode)Enum.Parse(typeof(KeyCode), "Alpha" + d);
			t["Space"] = KeyCode.Space; t["Tab"] = KeyCode.Tab; t["Enter"] = KeyCode.Return; t["Escape"] = KeyCode.Escape;
			t["ShiftLeft"] = KeyCode.LeftShift; t["ShiftRight"] = KeyCode.RightShift; t["ControlLeft"] = KeyCode.LeftControl;
			t["ArrowLeft"] = KeyCode.LeftArrow; t["ArrowRight"] = KeyCode.RightArrow; t["ArrowUp"] = KeyCode.UpArrow; t["ArrowDown"] = KeyCode.DownArrow;
			return t;
		}
	}
}
