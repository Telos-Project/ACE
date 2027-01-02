// ACE Liberty on Unity: world, camera, light, mesh, material, texture and text (2.3.1 to 2.3.7).
using System;
using System.Collections.Generic;
using System.IO;
using UnityEngine;
using UnityEngine.Rendering;
using UnityEngine.Video;

namespace Ace
{
	public static class Operators
	{
		public static List<Op> All()
		{
			return new List<Op> {
				new WorldOp(), new TextureOp(), new MaterialOp(), new MeshOp(), new TextOp(), new CameraOp(), new LightOp(),
				new ColliderOp(), new BodyOp(), new JointOp(), new CharacterOp(), new ObstacleOp(), new QueryOp(),
				new AudioOp(), new ParticlesOp(), new TerrainOp(), new StarOp(), new PlanetOp(), new StarfieldOp(),
				new HttpOp(), new StorageOp(), new CommandOp(), new SocketOp(), new SpeechOp(), new ListenOp(), new CaptureOp(), new SerialOp(), new UnsupportedOp("water"), new UnsupportedOp("clouds"),
				new ScatterOp(), new AnimationOp()
			};
		}
	}

	/// <summary>A component this adapter does not yet make: it says so in its state, and does nothing.</summary>
	public class UnsupportedOp : Op
	{
		readonly string type;
		public UnsupportedOp(string t) { type = t; }
		public override string Type { get { return type; } }
		public override object Create(Rt rt, Rec r) { r.Set("loaded", false); r.Set("error", "unsupported by this adapter"); return null; }
		public override void Change(Rt rt, Rec r, Inst i) { }
	}

	// ============================================================ textures and the pictures a material shows

	public static class Tex
	{
		static readonly Dictionary<string, Texture2D> cache = new Dictionary<string, Texture2D>();
		public static readonly Dictionary<string, Texture> Made = new Dictionary<string, Texture>();

		public static bool IsVideo(string s)
		{
			s = s.ToLowerInvariant();
			return s.EndsWith(".mp4") || s.EndsWith(".webm") || s.EndsWith(".ogv") || s.EndsWith(".m4v");
		}

		public static Texture2D File(Rt rt, string location, bool nearest, bool normal = false)
		{
			string k = location + (nearest ? "#n" : "");
			Texture2D t;
			if (cache.TryGetValue(k, out t)) return t;
			string path = rt.Resolve(location);
			if (!System.IO.File.Exists(path)) { cache[k] = null; return null; }
			t = new Texture2D(2, 2, TextureFormat.RGBA32, !nearest, normal);
			t.LoadImage(System.IO.File.ReadAllBytes(path));
			t.wrapMode = nearest ? TextureWrapMode.Clamp : TextureWrapMode.Repeat;
			t.filterMode = nearest ? FilterMode.Point : FilterMode.Trilinear;
			cache[k] = t;
			return t;
		}
	}

	public class TextureOp : Op
	{
		public override string Type { get { return "texture"; } }
		public override int Order { get { return -20; } }
		public override object Create(Rt rt, Rec r)
		{
			Texture made = null;
			if (r.Bool("cube", false))
			{
				var named = J.StrList(J.Get(r.Data, "faces"));
				Cubemap cm = null;
				// the first location whose six faces are all there; faces not named are the common ones (JPEG, or PNG for an .env or .hdr, which the exporter made into six)
				foreach (var loc in r.Sources())
				{
					string kind = (loc.Split('?')[0].ToLowerInvariant().EndsWith(".env") || loc.Split('?')[0].ToLowerInvariant().EndsWith(".hdr")) ? "png" : "jpg";
					var faces = named.Count == 6 ? named : new List<string> { "_px." + kind, "_py." + kind, "_pz." + kind, "_nx." + kind, "_ny." + kind, "_nz." + kind };
					string stem = rt.Resolve(loc);
					var pics = new Texture2D[6];
					for (int f = 0; f < 6; f++) pics[f] = Tex.File(rt, stem + faces[f], false);
					if (System.Array.IndexOf(pics, null) >= 0) continue;
					cm = new Cubemap(pics[0].width, TextureFormat.RGBA32, true);
					for (int f = 0; f < 6; f++)
					{
						// (a cube's faces are read from the bottom row up, the way a picture is not)
						var px = pics[f].GetPixels(); int n = pics[f].width, h = pics[f].height; var up = new Color[px.Length];
						for (int y = 0; y < h; y++) System.Array.Copy(px, y * n, up, (h - 1 - y) * n, n);
						cm.SetPixels(up, (CubemapFace)new[] { 0, 2, 4, 1, 3, 5 }[f]);
					}
					cm.Apply();
					r.Set("source", loc);
					break;
				}
				made = cm;
			}
			else if (r.Content is List<object> px)
			{
				var size = J.Vec(J.Get(r.Data, "size"), 2) ?? new double[] { 1, 1 };
				int w = (int)size[0], h = (int)size[1];
				var t = new Texture2D(w, h, TextureFormat.RGBA32, false);
				var c = new Color32[w * h];
				for (int i = 0; i < c.Length && i * 4 + 3 < px.Count; i++) c[i] = new Color32((byte)(double)px[i * 4], (byte)(double)px[i * 4 + 1], (byte)(double)px[i * 4 + 2], (byte)(double)px[i * 4 + 3]);
				t.SetPixels32(c); t.Apply();
				if (r.Str("filter", "linear") == "nearest") t.filterMode = FilterMode.Point;
				made = t;
			}
			else
			{
				foreach (var s in r.Sources()) { made = Tex.File(rt, s, r.Str("filter", "linear") == "nearest"); if (made != null) { r.Set("source", s); break; } }
			}
			if (made != null)
			{
				// how a sample beyond the edge is read (2.2.20)
				string wrap = r.Str("wrap", "repeat");
				made.wrapMode = wrap == "clamp" ? TextureWrapMode.Clamp : wrap == "mirror" ? TextureWrapMode.Mirror : TextureWrapMode.Repeat;
			}
			if (made != null) Tex.Made[r.Key] = made;
			r.Set("loaded", made != null);
			if (made != null) r.Set("size", J.Arr(made.width, made.height)); else r.Set("error", "no texture");
			return made;
		}
		public override void Destroy(Rt rt, Inst i) { Tex.Made.Remove(i.Rec.Key); }
	}

	// ============================================================ the world

	public class WorldOp : Op
	{
		public static Color Background = Color.black;   // what is behind everything, unless the document says: pure black (#000000)
		public static Material Sky;                       // the cube a world's background names, once it is made
		static string skyName;
		public override string Type { get { return "world"; } }
		public override int Order { get { return -100; } }
		public override object Create(Rt rt, Rec r) { Apply(rt, r); return null; }
		public override void Change(Rt rt, Rec r, Inst i) { Apply(rt, r); }
		void Apply(Rt rt, Rec r)
		{
			var g = J.Vec3(r.Data, "gravity", new double[] { 0, -9.81, 0 });
			Physics.gravity = r.Data.ContainsKey("gravity") && r.Data["gravity"] == null ? Vector3.zero : Cv.P(g);
			double step = r.Num("step", 1.0 / 60);
			rt.Step = step;
			var amb = J.Vec3(r.Data, "ambient", null);
			if (amb != null) { RenderSettings.ambientMode = AmbientMode.Flat; RenderSettings.ambientLight = new Color((float)amb[0], (float)amb[1], (float)amb[2]); }
			// what is behind everything: a colour (the sky of a document that has one is drawn by the world's own sky)
			var bg = J.Get(r.Data, "background");
			if (bg is string || bg is List<object>) Background = Cv.C(bg, Background);
			foreach (var cam in Camera.allCameras) if (cam.clearFlags == CameraClearFlags.SolidColor) cam.backgroundColor = Background;
			var fog = J.Obj(r.Data, "fog");
			RenderSettings.fog = fog != null;
			if (fog != null)
			{
				RenderSettings.fogMode = FogMode.ExponentialSquared;
				RenderSettings.fogColor = Cv.C(J.Get(fog, "color"), Color.gray);
				RenderSettings.fogDensity = (float)J.Num(fog, "density", 0.001);
			}
			var caps = new List<object> { "audio", "physics" };
			r.Set("capabilities", caps);
			var need = J.StrList(J.Get(r.Data, "requires"));
			foreach (var n in need) if (!caps.Contains(n)) rt.Errors.Add("unmet capability " + n);
			r.Set("ready", rt.Frame >= 2);
		}
		public override void Update(Rt rt, Rec r, Inst i) { if (rt.Frame >= 3) r.Set("ready", true); BindSky(r); }

		/// <summary>A background that names a texture is a sky; the textures are made after the world is, so it is bound when its cube is there.</summary>
		static void BindSky(Rec r)
		{
			var bg = J.Obj(r.Data, "background");
			string name = bg == null ? null : J.Str(bg, "texture", "");
			if (name == skyName && (name == null || Sky != null)) return;
			skyName = name;
			Sky = null;
			Texture t;
			if (!string.IsNullOrEmpty(name) && Tex.Made.TryGetValue(name, out t) && t is Cubemap)
			{
				var sh = Shader.Find("Skybox/Cubemap");
				if (sh != null) { Sky = new Material(sh); Sky.SetTexture("_Tex", t); }
			}
			else if (!string.IsNullOrEmpty(name)) skyName = null;   // not made yet: looked for again
			RenderSettings.skybox = Sky;
			foreach (var cam in Camera.allCameras) if (cam.clearFlags == CameraClearFlags.SolidColor || cam.clearFlags == CameraClearFlags.Skybox) cam.clearFlags = Sky != null ? CameraClearFlags.Skybox : CameraClearFlags.SolidColor;
		}
	}

	// ============================================================ the mesh, and the material it wears

	/// <summary>Marks the trigger a tagged mesh is given so that queries can find it; a collider component takes its place.</summary>
	public class AceProxy : MonoBehaviour { }

	public class MeshObj
	{
		public GameObject Go;
		public MeshRenderer R;
		public bool ShaderHidden;
		public MeshFilter F;
		public Mesh M;
		public string GeomSig;
		public Material Mat;
		public string Billboard = "none";
		public string Shape;
		public double Opacity = 1;
		public GameObject Model;
		public int Token;
	}

	public class MeshOp : Op
	{
		public override string Type { get { return "mesh"; } }
		public override int Order { get { return 0; } }

		public override object Create(Rt rt, Rec r)
		{
			var go = new GameObject("mesh");
			go.transform.SetParent(rt.GoOf(r.Ent).transform, false);
			var o = new MeshObj { Go = go };
			o.F = go.AddComponent<MeshFilter>();
			o.R = go.AddComponent<MeshRenderer>();
			Build(rt, r, o);
			Visuals.Apply(rt, r.Ent, o);
			Proxy(rt, r, o);
			return o;
		}

		static readonly HashSet<string> Convex = new HashSet<string> { "box", "sphere", "cylinder", "capsule", "cone" };

		/// <summary>A drawn thing answers a query without being a collider (2.3.14): a fixed mesh that carries a tag, and no collider of its own, gets a trigger the queries can see and a body passes through.</summary>
		static void Proxy(Rt rt, Rec r, MeshObj o)
		{
			if (o.M == null || o.Shape == null || !Convex.Contains(o.Shape) || r.Ent.Tags.Count == 0 || r.Ent.Comp("collider") != null) return;
			var eg = rt.GoOf(r.Ent);
			var c = eg.GetComponent<MeshCollider>();
			if (c == null) { if (eg.GetComponent<Collider>() != null) return; c = eg.AddComponent<MeshCollider>(); eg.AddComponent<AceProxy>(); }
			else if (eg.GetComponent<AceProxy>() == null) return;
			c.sharedMesh = null; c.convex = true; c.isTrigger = true; c.sharedMesh = o.M;
		}

		static string GeomKey(Rec r)
		{
			var copy = new Dictionary<string, object>(r.Data);
			copy.Remove("opacity");
			var side = r.Ent.Comp("material");
			return Json.Write(copy) + "|" + (side != null ? side.Str("side", "front") : "") + "|" + (r.Content is string s ? s.Length.ToString() : "");
		}

		public override void Change(Rt rt, Rec r, Inst i)
		{
			var o = (MeshObj)i.Obj;
			if (GeomKey(r) != o.GeomSig || !ReferenceEquals(i.ContentRef, r.Content)) { Build(rt, r, o); Proxy(rt, r, o); }
			Visuals.Apply(rt, r.Ent);
		}

		public override void Update(Rt rt, Rec r, Inst i)
		{
			var o = (MeshObj)i.Obj;
			if (o.Billboard != "none" && rt.MainCamera != null)
			{
				var cam = rt.MainCamera.transform;
				var f = o.Go.transform.parent.position - cam.position;
				if (o.Billboard == "y") f.y = 0;
				if (f.sqrMagnitude > 1e-6) o.Go.transform.rotation = Quaternion.LookRotation(f.normalized, Vector3.up) * Quaternion.Euler(0, 180, 0);
			}
		}

		public override void Destroy(Rt rt, Inst i)
		{
			var o = i.Obj as MeshObj;
			if (o != null && o.Go != null) UnityEngine.Object.Destroy(o.Go);
		}

		void Build(Rt rt, Rec r, MeshObj o)
		{
			o.GeomSig = GeomKey(r);
			string shape = r.Str("shape", "box");
			o.Shape = shape;
			o.Billboard = r.Str("billboard", "none");
			var size = r.Data.ContainsKey("size") ? J.Vec(J.Get(r.Data, "size"), 3) : new double[] { 1, 1, 1 };
			bool single = J.Get(r.Data, "size") is double;
			int seg = (int)r.Num("segments", 16);
			var mat = r.Ent.Comp("material");
			string side = mat != null ? mat.Str("side", "front") : "front";
			Geom g;
			if (r.Source != null && !(r.Source is List<object> sl && sl.Count == 0) && r.Content == null && shape != "heightmap")
			{
				g = Geom.Box(0.0001, 0.0001, 0.0001);
				o.M = g.ToMesh(r.Key); o.F.sharedMesh = o.M;
				if (o.Model == null) Models.Load(rt, r, o);
				return;
			}
			if (r.Content is string cs && shape != "heightmap")
			{
				g = Geom.Manual((Dictionary<string, object>)Json.Parse(cs));
			}
			else
			{
				double sx = size[0], sy = size.Length > 1 ? size[1] : size[0], sz = size.Length > 2 ? size[2] : size[0];
				if (single) { sy = sz = sx; }
				switch (shape)
				{
					case "sphere": g = Geom.Sphere(sx, sy, sz, seg); break;
					case "plane": g = Geom.Plane(sx, single ? sx : sy); break;
					case "ground": g = Geom.Ground(sx, single ? sx : sy, seg); break;
					case "cylinder": g = Geom.Cylinder(sx, single ? sx : sy, seg); break;
					case "capsule": g = Geom.Capsule(sx, single ? sx * 2 : sy, seg); break;
					case "torus": g = Geom.Torus(sx, single ? sx / 4 : sy, seg); break;
					case "lathe":
						{
							var pts = new List<double[]>();
							foreach (var p in J.L(J.Get(r.Data, "profile")) ?? new List<object>()) pts.Add(J.Vec(p, 2));
							var rim = J.Obj(r.Data, "rim");
							g = Geom.Revolve(pts, r.Has("segments") ? (int)r.Num("segments", 32) : 32, null, J.Num(rim, "seed", 0), J.Num(rim, "amount", 0));
							break;
						}
					case "heightmap":
						{
							var el = J.Vec(J.Get(r.Data, "elevation"), 2) ?? new double[] { 0, size[1] };
							double[] h = null; int cols = 0, rows = 0;
							if (r.Content is string hs)
							{
								var c = (Dictionary<string, object>)Json.Parse(hs);
								var hl = J.L(J.Get(c, "heights")); var res = J.Vec(J.Get(c, "resolution"), 2);
								cols = (int)res[0]; rows = (int)res[1];
								h = new double[hl.Count];
								for (int k = 0; k < h.Length; k++) h[k] = (double)hl[k];
							}
							if (h == null)
							{
								// heights from a picture: the first row of the picture is the map's far edge in rows, as the standard has it (columns along +X, rows along -Z)
								foreach (var s0 in r.Sources())
								{
									var img = Tex.File(rt, s0, true);
									if (img == null) continue;
									var px = img.GetPixels32(); int iw = img.width, ih = img.height;
									cols = rows = Math.Max(2, seg) + 1;
									h = new double[cols * rows];
									for (int j = 0; j < rows; j++)
										for (int i = 0; i < cols; i++)
											h[j * cols + i] = px[(ih - 1 - j * (ih - 1) / (rows - 1)) * iw + i * (iw - 1) / (cols - 1)].r / 255.0;
									break;
								}
							}
							g = Geom.Heightmap(sx, size.Length > 2 ? sz : sy, el[0], el[1], seg, h, cols, rows);
							break;
						}
					default: g = Geom.Box(sx, sy, sz); break;
				}
			}
			if (shape == "plane" || side == "double") g = Visuals.Doubled(g);
			var inst = J.L(J.Get(r.Data, "instances"));
			if (inst != null && inst.Count > 0) g = Visuals.Instanced(g, inst);
			if (o.M != null) UnityEngine.Object.Destroy(o.M);
			o.M = g.ToMesh(r.Key);
			o.F.sharedMesh = o.M;
			bool cast = J.Bool(J.Obj(r.Data, "shadow"), "cast", true), recv = J.Bool(J.Obj(r.Data, "shadow"), "receive", true);
			o.R.shadowCastingMode = cast ? ShadowCastingMode.On : ShadowCastingMode.Off;
			o.R.receiveShadows = recv;
			var b = o.M.bounds;
			r.Set("loaded", true);
			r.State.Remove("error");
			r.Set("bounds", new Dictionary<string, object> { { "min", J.Arr(b.min.x, b.min.y, -b.max.z) }, { "max", J.Arr(b.max.x, b.max.y, -b.min.z) } });
			Visuals.Collide(rt, r, o);
		}
	}

	/// <summary>The shaders a game keeps (Liberty 2.1.6): this host draws with none of them (it has no variant in a language it takes), so what a manifest says to do without one is done, and said.</summary>
	public static class Shaders
	{
		static Dictionary<string, Dictionary<string, object>> manifests;
		static void Load(Rt rt)
		{
			if (manifests != null) return;
			manifests = new Dictionary<string, Dictionary<string, object>>();
			try
			{
				string folder = "assets/content/resources/shaders/";
				string index = rt.Resolve(folder + "index.json");
				if (!File.Exists(index)) return;
				var list = J.Get(Json.Parse(File.ReadAllText(index)), "shaders") as List<object>;
				if (list == null) return;
				foreach (var entry in list)
				{
					string file = entry as string; if (file == null) continue;
					string path = rt.Resolve(folder + file);
					if (!File.Exists(path)) continue;
					var m = Json.Parse(File.ReadAllText(path)) as Dictionary<string, object>;
					string name = m != null ? (J.Get(m, "name") as string ?? J.Get(m, "role") as string) : null;
					if (name != null) manifests[name] = m;
				}
			}
			catch (Exception) { }
		}

		/// <summary>The data a material is drawn from: its own, or (with a shader that cannot be used) the manifest's fallback material over it. Says what it did in the material's state.</summary>
		public static Dictionary<string, object> Effective(Rt rt, Rec r, out bool none)
		{
			none = false;
			string name = J.Get(r.Data, "shader") as string;
			if (string.IsNullOrEmpty(name)) { r.State.Remove("shader"); return r.Data; }
			Load(rt);
			Dictionary<string, object> m; manifests.TryGetValue(name, out m);
			var report = new Dictionary<string, object> { { "name", name }, { "level", "builtin" } };
			Dictionary<string, object> data = r.Data;
			if (m == null) report["error"] = "there is no shader of this name in the shaders folder";
			else
			{
				report["error"] = J.Get(m, "displacement") != null ? "this host does not give the displacement of a shader to its physics" : "no variant of this shader is for this host's graphics interface";
				var fb = J.Obj(m, "fallback");
				var mat = fb != null ? J.Obj(fb, "material") : null;
				if (mat != null)
				{
					data = new Dictionary<string, object>(r.Data);
					foreach (var kv in mat) data[kv.Key] = kv.Value;
					report["level"] = "fallback";
				}
				else if (fb != null && J.Bool(fb, "none", false) && !J.Bool(fb, "builtin", false)) { none = true; report["level"] = "fallback"; }
			}
			r.Set("shader", report);
			return data;
		}
	}

	public static class Visuals
	{
		public static Geom Doubled(Geom g)
		{
			int n = g.V.Count, t = g.T.Count;
			for (int i = 0; i < n; i++) g.Add(g.V[i], -g.N[i], g.U[i]);
			for (int i = 0; i + 2 < t; i += 3) g.Tri(g.T[i] + n, g.T[i + 2] + n, g.T[i + 1] + n);
			return g;
		}

		public static Geom Instanced(Geom g, List<object> inst)
		{
			var r = new Geom();
			foreach (var x in inst)
			{
				var p = J.Vec3(x, "position", new double[] { 0, 0, 0 });
				var q = Cv.Q(J.Get(x, "rotation"));
				var s = Cv.S(J.Get(x, "scale"));
				// the standard's own space: a rotation turned back from Unity's
				var m = Matrix4x4.TRS(new Vector3((float)p[0], (float)p[1], (float)p[2]), new Quaternion(-q.x, -q.y, q.z, q.w), s);
				int b = r.V.Count;
				for (int i = 0; i < g.V.Count; i++) r.Add(m.MultiplyPoint3x4(g.V[i]), m.MultiplyVector(g.N[i]).normalized, g.U[i]);
				foreach (var t in g.T) r.T.Add(t + b);
			}
			return r;
		}

		/// <summary>Every mesh answers a query (it is drawn): a collider of its own on a layer nothing collides with. What is solid is what the document tags, or gives a collider.</summary>
		public static void Collide(Rt rt, Rec r, MeshObj o)
		{
			foreach (var c in o.Go.GetComponents<Collider>()) UnityEngine.Object.Destroy(c);
			if (o.Billboard != "none" || r.Ent.Comp("body") != null) return;
			var tags = r.Ent.Tags;
			bool solid = tags.Contains("solid") || tags.Contains("ground");
			if (r.Ent.Comp("collider") != null && !solid) return;
			if (o.M == null || o.M.vertexCount < 3) return;
			var mc = o.Go.AddComponent<MeshCollider>();
			mc.sharedMesh = o.M;
			o.Go.layer = solid ? 0 : Ace.Layers.Query;
		}

		static readonly HashSet<string> logged = new HashSet<string>();
		public static Material Default(string shader)
		{
			if (!logged.Contains(shader)) { logged.Add(shader); var f = Shader.Find(shader); UnityEngine.Debug.Log("[ace] shader " + shader + " -> " + (f == null ? "missing" : f.name + " supported=" + f.isSupported)); }
			var sh = Shader.Find(shader) ?? Shader.Find("Standard") ?? Shader.Find("Sprites/Default") ?? Shader.Find("Hidden/InternalErrorShader");
			return new Material(sh);
		}

		/// <summary>The entity's material, made again, on its mesh.</summary>
		public static void Apply(Rt rt, Ent e, MeshObj made = null)
		{
			var mi = rt.InstOf(e.Comp("mesh"));
			var mo = made ?? (mi != null ? mi.Obj as MeshObj : null);
			if (mo == null) return;
			var mr = e.Comp("material");
			var md = e.Comp("mesh").Data;
			double opacity = J.Num(md, "opacity", 1);
			bool fades = md.ContainsKey("opacity");
			Color col = Color.white;
			bool unlit = false, texAlpha = false;
			string blend = "opaque", filter = "linear";
			double metallic = 0, rough = 1, cutoff = 0.5;
			Color emis = Color.black;
			Vector2 tiling = Vector2.one, offset = Vector2.zero, regionO = Vector2.zero, regionS = Vector2.one;
			Dictionary<string, object> maps = null;
			bool drawn = true;
			var keptData = mr != null ? mr.Data : null;
			if (mr != null) { bool none; mr.Data = Shaders.Effective(rt, mr, out none); drawn = !none; }
			try {
			if (mr != null)
			{
				col = Cv.C(J.Get(mr.Data, "color"), Color.white);
				metallic = mr.Num("metallic", 0); rough = mr.Num("roughness", 1);
				var em = J.Get(mr.Data, "emissive"); if (em != null) emis = Cv.C(em, Color.black);
				unlit = mr.Bool("unlit", false); blend = mr.Str("blend", "opaque"); texAlpha = mr.Str("alpha", "") == "texture"; filter = mr.Str("filter", "linear");
				cutoff = mr.Num("cutoff", 0.5);
				var t = J.Vec(J.Get(mr.Data, "tiling"), 2); if (t != null) tiling = new Vector2((float)t[0], (float)t[1]);
				var of = J.Vec(J.Get(mr.Data, "offset"), 2); if (of != null) offset = new Vector2((float)of[0], (float)of[1]);
				var rg = J.Vec(J.Get(mr.Data, "region"), 4); if (rg != null) { regionO = new Vector2((float)rg[0], (float)rg[1]); regionS = new Vector2((float)rg[2], (float)rg[3]); }
				maps = J.Obj(mr.Data, "maps");
			}
			if (fades && !J.Bool(md, "dither", false) && blend == "opaque" && opacity < 1) blend = "blend";
			if (fades && blend == "opaque") blend = "blend";
			var m = unlit ? Default("Ace/Unlit") : Default("Standard");
			bool loaded = true;
			bool video = false;
			if (maps != null)
			{
				object b = J.Get(maps, "base");
				Texture bt = null;
				if (b is string bs)
				{
					if (Tex.IsVideo(bs)) { bt = VideoMap.For(rt, bs, mr, ref loaded); video = true; }
					else { bt = Tex.File(rt, bs, filter == "nearest"); if (bt == null) loaded = false; }
				}
				else if (b is Dictionary<string, object> br)
				{
					Texture tt; if (Tex.Made.TryGetValue(J.Str(br, "texture", ""), out tt)) bt = tt; else loaded = false;
				}
				if (bt != null) m.mainTexture = bt;
				if (!unlit)
				{
					if (J.Get(maps, "normal") is string ns) { var nt = Tex.File(rt, ns, false, true); if (nt != null) { m.SetTexture("_BumpMap", nt); m.SetFloat("_BumpScale", (float)(mr != null ? mr.Num("bump", 1) : 1)); m.EnableKeyword("_NORMALMAP"); } }
				}
			}
			m.mainTextureScale = new Vector2(tiling.x * regionS.x, tiling.y * regionS.y);
			m.mainTextureOffset = new Vector2(offset.x + regionO.x, offset.y + regionO.y);
			col.a *= (float)opacity;
			m.color = col;
			if (!unlit)
			{
				m.SetFloat("_Metallic", (float)metallic);
				m.SetFloat("_Glossiness", (float)(1 - rough));
				if (emis.maxColorComponent > 0) { m.EnableKeyword("_EMISSION"); m.SetColor("_EmissionColor", emis); }
				if (blend == "blend")
				{
					m.SetFloat("_Mode", 3); m.SetInt("_SrcBlend", (int)BlendMode.SrcAlpha); m.SetInt("_DstBlend", (int)BlendMode.OneMinusSrcAlpha); m.SetInt("_ZWrite", 0);
					m.EnableKeyword("_ALPHABLEND_ON"); m.renderQueue = 3000;
				}
				else if (blend == "mask")
				{
					m.SetFloat("_Mode", 1); m.SetFloat("_Cutoff", (float)cutoff); m.EnableKeyword("_ALPHATEST_ON"); m.renderQueue = 2450;
				}
			}
			else
			{
				if (blend == "blend") { m.SetFloat("_Src", (float)BlendMode.SrcAlpha); m.SetFloat("_Dst", (float)BlendMode.OneMinusSrcAlpha); m.SetFloat("_ZW", 0); m.renderQueue = 3000; }
				else if (blend == "mask") { m.EnableKeyword("ACE_CUTOUT"); m.SetFloat("_Cutoff", (float)cutoff); m.renderQueue = 2450; }
				if (emis.maxColorComponent > 0) m.color = new Color(col.r * 0 + Mathf.Max(col.r, emis.r), Mathf.Max(col.g, emis.g), Mathf.Max(col.b, emis.b), col.a);
			}
			if (mo.Mat != null) UnityEngine.Object.Destroy(mo.Mat);
			mo.Mat = m;
			mo.R.sharedMaterial = m;
			mo.Opacity = opacity;
			if (!drawn) { mo.R.enabled = false; mo.ShaderHidden = true; } else if (mo.ShaderHidden) { mo.R.enabled = true; mo.ShaderHidden = false; }
			if (mr != null) mr.Set("loaded", loaded);
			}
			finally { if (mr != null) mr.Data = keptData; }
		}
	}

	public class MaterialOp : Op
	{
		public override string Type { get { return "material"; } }
		public override int Order { get { return -10; } }
		public override object Create(Rt rt, Rec r) { r.Set("loaded", true); Visuals.Apply(rt, r.Ent); return null; }
		public override void Change(Rt rt, Rec r, Inst i) { Visuals.Apply(rt, r.Ent); }
	}

	public static class Layers { public const int Query = 9; }

	/// <summary>A picture that moves: a material map that is a video.</summary>
	public static class VideoMap
	{
		static readonly Dictionary<string, RenderTexture> made = new Dictionary<string, RenderTexture>();
		static readonly Dictionary<string, string> status = new Dictionary<string, string>();
		public static Texture For(Rt rt, string location, Rec mat, ref bool loaded)
		{
			RenderTexture t;
			if (made.TryGetValue(location, out t)) { loaded = status[location] != "preparing"; return t; }
			t = new RenderTexture(640, 360, 0);
			made[location] = t; status[location] = "preparing";
			var go = new GameObject("video " + location);
			go.transform.SetParent(rt.transform, false);
			var vp = go.AddComponent<VideoPlayer>();
			vp.source = VideoSource.Url;
			vp.url = "file://" + rt.Resolve(location);
			vp.renderMode = VideoRenderMode.RenderTexture;
			vp.targetTexture = t;
			vp.isLooping = true;
			vp.audioOutputMode = VideoAudioOutputMode.None;
			vp.prepareCompleted += p => { status[location] = "playing"; p.Play(); mat.Set("loaded", true); mat.State.Remove("error"); };
			vp.errorReceived += (p, m) => { status[location] = "failed"; mat.Set("error", "video: " + m); UnityEngine.Debug.LogWarning("[ace] video " + location + ": " + m); };
			vp.Prepare();
			loaded = false;
			return t;
		}
		public static string Status(string location) { string s; return status.TryGetValue(location, out s) ? s : null; }
	}

	// ============================================================ text

	public class TextOp : Op
	{
		public override string Type { get { return "text"; } }
		public override object Create(Rt rt, Rec r)
		{
			var go = new GameObject("text");
			go.transform.SetParent(rt.GoOf(r.Ent).transform, false);
			var tm = go.AddComponent<TextMesh>();
			tm.font = Resources.GetBuiltinResource<Font>("LegacyRuntime.ttf");
			go.GetComponent<MeshRenderer>().sharedMaterial = tm.font.material;
			Apply(rt, r, tm);
			return tm;
		}
		public override void Change(Rt rt, Rec r, Inst i) { Apply(rt, r, (TextMesh)i.Obj); }
		public override void Destroy(Rt rt, Inst i) { var tm = i.Obj as TextMesh; if (tm != null) UnityEngine.Object.Destroy(tm.gameObject); }
		public override void Update(Rt rt, Rec r, Inst i)
		{
			var tm = (TextMesh)i.Obj;
			string bb = r.Str("billboard", "none");
			if (bb != "none" && rt.MainCamera != null)
			{
				var f = tm.transform.position - rt.MainCamera.transform.position;
				if (bb == "y") f.y = 0;
				if (f.sqrMagnitude > 1e-6) tm.transform.rotation = Quaternion.LookRotation(f.normalized, Vector3.up);
			}
		}
		void Apply(Rt rt, Rec r, TextMesh tm)
		{
			string text = r.ContentText ?? "";
			double size = r.Num("size", 0.5), leading = r.Num("leading", 1.2);
			// a long line is broken to fit `width`; a newline always starts a line (2.2.19)
			if (r.Bool("wrap", false) && r.Has("width") && r.Num("width", 0) > 0)
			{
				int fit = Math.Max(1, (int)Math.Floor(r.Num("width", 0) / (size * 0.55)));
				var lines2 = new List<string>();
				foreach (var line in text.Split('\n'))
				{
					var words = line.Split(' '); var cur2 = "";
					foreach (var wd in words)
					{
						if (cur2.Length == 0) cur2 = wd;
						else if (cur2.Length + 1 + wd.Length <= fit) cur2 += " " + wd;
						else { lines2.Add(cur2); cur2 = wd; }
					}
					lines2.Add(cur2);
				}
				text = string.Join("\n", lines2);
			}
			tm.lineSpacing = (float)(leading / 1.2);
			tm.text = text;
			tm.fontSize = 64;
			tm.characterSize = (float)(size / 6.4);
			tm.color = Cv.C(J.Get(r.Data, "color"), Color.white);
			string anchor = r.Str("anchor", "center"), align = r.Str("align", "center");
			bool top = anchor.Contains("top"), left = anchor.Contains("left");
			tm.anchor = top ? (left ? TextAnchor.UpperLeft : TextAnchor.UpperCenter) : (left ? TextAnchor.MiddleLeft : TextAnchor.MiddleCenter);
			tm.alignment = align == "left" ? TextAlignment.Left : align == "right" ? TextAlignment.Right : TextAlignment.Center;
			int lines = 1; int longest = 0, cur = 0;
			foreach (char c in text) { if (c == '\n') { lines++; longest = Math.Max(longest, cur); cur = 0; } else cur++; }
			longest = Math.Max(longest, cur);
			double w = longest * size * 0.55, h = lines * size * leading;
			r.Set("lines", (double)lines);
			r.Set("loaded", true);
			r.Set("bounds", new Dictionary<string, object> { { "min", J.Arr(-w / 2, -h / 2, 0) }, { "max", J.Arr(w / 2, h / 2, 0) } });
		}
	}

	// ============================================================ camera and light

	public class CameraOp : Op
	{
		public override string Type { get { return "camera"; } }
		public override object Create(Rt rt, Rec r)
		{
			var go = new GameObject("camera");
			go.transform.SetParent(rt.GoOf(r.Ent).transform, false);
			var c = go.AddComponent<Camera>();
			go.AddComponent<AudioListener>().enabled = false;
			Apply(rt, r, c);
			r.Set("supported", new List<object>()); r.Set("presenting", false);
			return c;
		}
		public override void Change(Rt rt, Rec r, Inst i) { Apply(rt, r, (Camera)i.Obj); }
		public override void Destroy(Rt rt, Inst i) { var c = i.Obj as Camera; if (c != null) UnityEngine.Object.Destroy(c.gameObject); }
		void Apply(Rt rt, Rec r, Camera c)
		{
			bool ortho = r.Str("projection", "perspective") == "orthographic";
			c.orthographic = ortho;
			if (ortho) c.orthographicSize = (float)(r.Num("size", 10) / 2);
			else c.fieldOfView = (float)(r.Num("fov", 1.05) * 180 / Math.PI);
			c.nearClipPlane = (float)Math.Max(0.01, r.Num("near", 0.1));
			c.farClipPlane = (float)r.Num("far", 1000);
			var v = J.Vec(J.Get(r.Data, "viewport"), 4);
			c.rect = v != null ? new Rect((float)v[0], (float)v[1], (float)v[2], (float)v[3]) : new Rect(0, 0, 1, 1);
			c.depth = (float)r.Num("order", 0);
			c.clearFlags = r.Num("order", 0) > 0 ? CameraClearFlags.Depth : WorldOp.Sky != null ? CameraClearFlags.Skybox : CameraClearFlags.SolidColor;
			c.backgroundColor = WorldOp.Background;
		}
		public override void Update(Rt rt, Rec r, Inst i)
		{
			// the first of the cameras that are switched on, by order, is the view
			if (rt.MainCamera == null || !rt.MainCamera.gameObject.activeInHierarchy || (r.Num("order", 0) < rt.MainCameraRec.Num("order", 0) && ((Camera)i.Obj).gameObject.activeInHierarchy))
			{
				var c = (Camera)i.Obj;
				if (c.gameObject.activeInHierarchy) { rt.MainCamera = c; rt.MainCameraRec = r; }
			}
			var al = ((Camera)i.Obj).GetComponent<AudioListener>();
			if (al != null) al.enabled = rt.MainCamera == (Camera)i.Obj;
		}
	}

	public class LightOp : Op
	{
		public override string Type { get { return "light"; } }
		public override object Create(Rt rt, Rec r)
		{
			var go = new GameObject("light");
			go.transform.SetParent(rt.GoOf(r.Ent).transform, false);
			var l = go.AddComponent<Light>();
			Apply(rt, r, l);
			return l;
		}
		public override void Change(Rt rt, Rec r, Inst i) { Apply(rt, r, (Light)i.Obj); }
		public override void Destroy(Rt rt, Inst i) { var l = i.Obj as Light; if (l != null) UnityEngine.Object.Destroy(l.gameObject); }
		void Apply(Rt rt, Rec r, Light l)
		{
			string type = r.Str("type", "directional");
			var col = Cv.C(J.Get(r.Data, "color"), Color.white);
			float intensity = (float)r.Num("intensity", 1);
			if (type == "ambient")
			{
				l.enabled = false;
				RenderSettings.ambientMode = AmbientMode.Trilight;
				var sky = col * intensity * 0.5f; var ground = Cv.C(J.Get(r.Data, "ground"), col) * intensity * 0.5f;
				RenderSettings.ambientSkyColor = sky; RenderSettings.ambientEquatorColor = (sky + ground) * 0.5f; RenderSettings.ambientGroundColor = ground;
				return;
			}
			l.type = type == "point" ? LightType.Point : type == "spot" ? LightType.Spot : LightType.Directional;
			l.color = col;
			l.intensity = type == "directional" ? intensity * 0.45f : intensity * 0.4f;
			l.range = (float)r.Num("range", 10);
			l.spotAngle = (float)(r.Num("angle", 0.7) * 2 * 180 / Math.PI);
			l.enabled = r.Bool("on", true);
			l.shadows = r.Data.ContainsKey("shadow") ? LightShadows.Soft : LightShadows.None;
		}
	}
}
