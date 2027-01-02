// ACE Liberty on Unity: audio, particles, terrain, star/planet/starfield, speech and the network-facing components (http, storage, command, socket).
using System;
using System.Collections;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Net.WebSockets;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using UnityEngine;
using UnityEngine.Networking;

namespace Ace
{
	// ============================================================ audio

	public class AudioObj { public AudioSource S; public bool Want; public double WantAt; public bool Playing; public double Started, Offset; public bool Loaded; }

	public class AudioOp : Op
	{
		public override string Type { get { return "audio"; } }
		public override object Create(Rt rt, Rec r)
		{
			var go = new GameObject("audio");
			go.transform.SetParent(rt.GoOf(r.Ent).transform, false);
			var s = go.AddComponent<AudioSource>();
			var o = new AudioObj { S = s };
			Apply(r, s);
			r.Set("loaded", false); r.Set("playing", false); r.Set("time", 0.0); r.Set("duration", 0.0); r.Set("blocked", false);
			if (r.Bool("autoplay", false)) { o.Want = true; }
			rt.StartCoroutine(Load(rt, r, o));
			return o;
		}
		static void Apply(Rec r, AudioSource s)
		{
			s.spatialBlend = r.Bool("spatial", false) ? 1f : 0f;
			s.volume = (float)r.Num("volume", 1);
			s.pitch = (float)r.Num("rate", 1);
			s.loop = r.Bool("loop", false);
			var d = J.Vec(J.Get(r.Data, "distance"), 2);
			s.minDistance = d != null ? (float)d[0] : 1; s.maxDistance = d != null ? (float)d[1] : 100;
			s.playOnAwake = false;
		}
		IEnumerator Load(Rt rt, Rec r, AudioObj o)
		{
			foreach (var src in r.Sources())
			{
				string path = rt.Resolve(src);
				var ext = Path.GetExtension(path).ToLowerInvariant();
				var type = ext == ".mp3" ? AudioType.MPEG : ext == ".ogg" ? AudioType.OGGVORBIS : AudioType.WAV;
				string url = path.StartsWith("http") ? path : "file:///" + path;
				using (var req = UnityWebRequestMultimedia.GetAudioClip(url, type))
				{
					yield return req.SendWebRequest();
					if (req.result == UnityWebRequest.Result.Success)
					{
						var clip = DownloadHandlerAudioClip.GetContent(req);
						if (o.S == null) yield break;
						o.S.clip = clip; o.Loaded = true;
						var rec = rt.RecByKey.ContainsKey(r.Key) ? rt.RecByKey[r.Key] : r;
						rec.Set("loaded", true); rec.Set("duration", (double)clip.length); rec.Set("source", src); rec.State.Remove("error");
						yield break;
					}
				}
			}
			var rr = rt.RecByKey.ContainsKey(r.Key) ? rt.RecByKey[r.Key] : r;
			rr.Set("error", "no source could be loaded"); rr.Set("loaded", false);
		}
		public override void Change(Rt rt, Rec r, Inst i) { Apply(r, ((AudioObj)i.Obj).S); }
		public override void Destroy(Rt rt, Inst i) { var o = i.Obj as AudioObj; if (o != null && o.S != null) UnityEngine.Object.Destroy(o.S.gameObject); }
		public override void Update(Rt rt, Rec r, Inst i)
		{
			var o = (AudioObj)i.Obj;
			bool consumed = false;
			if (r.Data.ContainsKey("play")) { var p = r.Data["play"]; o.Want = true; o.WantAt = p is double d ? d : 0; r.Data.Remove("play"); consumed = true; }
			if (r.Data.ContainsKey("stop")) { r.Data.Remove("stop"); consumed = true; if (o.Playing) { o.S.Stop(); o.Playing = false; } o.Want = false; }
			if (r.Data.ContainsKey("seek")) { double t = r.Num("seek", 0); r.Data.Remove("seek"); consumed = true; if (o.S.clip != null) { o.S.time = (float)Math.Min(t, o.S.clip.length - 0.01); o.Offset = t - (rt.Elapsed - o.Started); } }
			if (consumed) i.Sig = Json.Write(r.Data);
			if (o.Want && o.Loaded)
			{
				o.Want = false; o.Playing = true; o.Started = rt.Elapsed; o.Offset = o.WantAt;
				if (o.WantAt > 0) o.S.time = (float)Math.Min(o.WantAt, o.S.clip.length - 0.01);
				o.S.Play();
			}
			double dur = o.S.clip != null ? o.S.clip.length : 0;
			double time = o.Playing ? o.Offset + (rt.Elapsed - o.Started) : 0;
			if (o.Playing && !o.S.loop && time >= dur) { o.Playing = false; time = dur; }
			if (o.Playing && o.S.loop && dur > 0) time %= dur;
			r.Set("playing", o.Playing); r.Set("time", time); r.Set("blocked", false);
			// a spoken cone is not modelled: the whole sound is heard
		}
	}

	// ============================================================ particles

	public class ParticlesOp : Op
	{
		public override string Type { get { return "particles"; } }
		public override object Create(Rt rt, Rec r)
		{
			var go = new GameObject("particles");
			go.transform.SetParent(rt.GoOf(r.Ent).transform, false);
			var ps = go.AddComponent<ParticleSystem>();
			var rend = go.GetComponent<ParticleSystemRenderer>();
			string blend = r.Str("blend", "add");
			var sh = Shader.Find(blend == "add" ? "Legacy Shaders/Particles/Additive" : "Legacy Shaders/Particles/Alpha Blended") ?? Shader.Find("Sprites/Default");
			var m = new Material(sh);
			foreach (var s in r.Sources()) { var t = Tex.File(rt, s, false); if (t != null) { m.mainTexture = t; break; } }
			rend.sharedMaterial = m;
			ps.Stop(true, ParticleSystemStopBehavior.StopEmittingAndClear);
			Apply(r, ps);
			r.Set("loaded", true);
			return ps;
		}
		static Vector2 Range(object v, float a, float b) { var x = J.Vec(v, 2); return x != null ? new Vector2((float)x[0], (float)x[1]) : new Vector2(a, b); }
		static void Apply(Rec r, ParticleSystem ps)
		{
			var main = ps.main;
			main.maxParticles = (int)r.Num("capacity", 300);
			var life = Range(J.Get(r.Data, "life"), 0.5f, 1.2f); main.startLifetime = new ParticleSystem.MinMaxCurve(life.x, life.y);
			var sp = Range(J.Get(r.Data, "speed"), 1, 3); main.startSpeed = new ParticleSystem.MinMaxCurve(sp.x, sp.y);
			var sz = Range(J.Get(r.Data, "size"), 0.5f, 1.5f); main.startSize = new ParticleSystem.MinMaxCurve(sz.x, sz.y);
			main.startColor = new ParticleSystem.MinMaxGradient(Cv.C(J.Get(r.Data, "color"), Color.white), Cv.C(J.Get(r.Data, "color2"), Color.white));
			// 2.2.14: `local` moves the particles with the entity; `timeScale` is the simulation seconds per frame (0.016 is real time)
			main.simulationSpace = r.Bool("local", false) ? ParticleSystemSimulationSpace.Local : ParticleSystemSimulationSpace.World;
			main.simulationSpeed = (float)Math.Max(0.0001, r.Num("timeScale", 0.016) / 0.016);
			main.loop = true;
			var g = J.Vec3(r.Data, "gravity", new double[] { 0, 0, 0 });
			var f = ps.forceOverLifetime; f.enabled = true; f.space = ParticleSystemSimulationSpace.World;
			f.x = (float)g[0]; f.y = (float)g[1]; f.z = -(float)g[2];
			// born in a box of half-side `radius`; launched in directions spread about `direction` (up, if none is given), at the launch speed
			double rad = r.Num("radius", 0.2), spread = r.Num("spread", 1);
			var sh = ps.shape; sh.shapeType = ParticleSystemShapeType.Box; sh.scale = new Vector3((float)(rad * 2), (float)(rad * 2), (float)(rad * 2));
			var dir = J.Vec3(r.Data, "direction", null);
			double mean = (sp.x + sp.y) / 2, cx = dir != null ? dir[0] : 0, cy = dir != null ? dir[1] : spread, cz = dir != null ? -dir[2] : 0;
			main.startSpeed = 0f;
			var vel = ps.velocityOverLifetime; vel.enabled = true; vel.space = ParticleSystemSimulationSpace.World;
			vel.x = new ParticleSystem.MinMaxCurve((float)((cx - spread) * mean), (float)((cx + spread) * mean));
			vel.y = new ParticleSystem.MinMaxCurve((float)((cy - spread * 0.4) * mean), (float)((cy + spread * 0.4) * mean));
			vel.z = new ParticleSystem.MinMaxCurve((float)((cz - spread) * mean), (float)((cz + spread) * mean));
			// the colour at death: the colour at birth is carried over the life to it
			var fade = J.Get(r.Data, "fade");
			var col = ps.colorOverLifetime;
			if (fade != null)
			{
				var born = Cv.C(J.Get(r.Data, "color"), Color.white); var to = Cv.C(fade, Color.clear);
				Func<float, float, float> ratio = (a, b) => a > 0.001f ? Mathf.Clamp01(b / a) : 0f;
				var end = new Color(ratio(born.r, to.r), ratio(born.g, to.g), ratio(born.b, to.b), ratio(born.a, to.a));
				var gr = new Gradient();
				gr.SetKeys(new[] { new GradientColorKey(Color.white, 0), new GradientColorKey(end, 1) }, new[] { new GradientAlphaKey(1, 0), new GradientAlphaKey(end.a, 1) });
				col.enabled = true; col.color = new ParticleSystem.MinMaxGradient(gr);
			}
			else col.enabled = false;
			var em = ps.emission; em.enabled = true; em.rateOverTime = r.Bool("emitting", true) ? (float)r.Num("rate", 60) : 0f;
			if (r.Bool("emitting", true)) { if (!ps.isPlaying) ps.Play(); } else if (ps.isPlaying) ps.Stop(false, ParticleSystemStopBehavior.StopEmitting);
		}
		public override void Change(Rt rt, Rec r, Inst i) { Apply(r, (ParticleSystem)i.Obj); }
		public override void Destroy(Rt rt, Inst i) { var p = i.Obj as ParticleSystem; if (p != null) UnityEngine.Object.Destroy(p.gameObject); }
		public override void Update(Rt rt, Rec r, Inst i)
		{
			var ps = (ParticleSystem)i.Obj;
			r.Set("alive", (double)ps.particleCount);
			r.Set("emitting", r.Bool("emitting", true));
		}
	}

	// ============================================================ terrain: a height field from an image

	public class TerrainOp : Op
	{
		public override string Type { get { return "terrain"; } }
		public override object Create(Rt rt, Rec r)
		{
			string src = null; Texture2D img = null;
			foreach (var s in r.Sources()) { img = Tex.File(rt, s, true); if (img != null) { src = s; break; } }
			if (img == null) { r.Set("loaded", false); r.Set("error", "the height image could not be read"); return null; }
			int n = img.width;
			var px = img.GetPixels32();
			var size = J.Vec(J.Get(r.Data, "size"), 2) ?? new double[] { 1000, 1000 };
			var el = J.Vec(J.Get(r.Data, "elevation"), 2) ?? new double[] { 0, 100 };
			bool rg16 = r.Str("encoding", "rg16") == "rg16";
			var heights = new float[n, n];
			for (int j = 0; j < n; j++)
				for (int i = 0; i < n; i++)
				{
					var c = px[(n - 1 - j) * n + i];
					heights[j, i] = rg16 ? (c.r * 256 + c.g) / 65535f : c.r / 255f;
				}
			var td = new TerrainData();
			td.heightmapResolution = n;
			td.size = new Vector3((float)size[0], (float)(el[1] - el[0]), (float)size[1]);
			td.SetHeights(0, 0, heights);
			var go = new GameObject("terrain");
			go.transform.SetParent(rt.GoOf(r.Ent).transform, false);
			go.transform.localPosition = new Vector3((float)(-size[0] / 2), (float)el[0], (float)(-size[1] / 2));
			var t = go.AddComponent<Terrain>();
			t.terrainData = td;
			var tpl = Resources.Load<Material>("AceVariants/terrain");
			if (tpl != null) t.materialTemplate = tpl;
			TexLayers(rt, r, td, size);
			var tc = go.AddComponent<TerrainCollider>();
			tc.terrainData = td;
			int chunk = (int)r.Num("chunk", 128);
			int per = Math.Max(1, (n - 1) / chunk);
			r.Set("loaded", true); r.Set("exact", true); r.Set("chunks", (double)(per * per)); r.Set("live", (double)(per * per)); r.Set("queued", 0.0);
			r.Set("resolution", J.Arr(n, n)); r.Set("source", src);
			return go;
		}
		/// <summary>The fine layers (grass, dirt, rock, sand, snow) and the image of weights that says where each shows: red rock, green sand, blue snow, alpha dirt, the rest grass.</summary>
		static void TexLayers(Rt rt, Rec r, TerrainData td, double[] size)
		{
			var ly = J.Obj(r.Data, "layers");
			if (ly == null) return;
			var names = new[] { "grass", "dirt", "rock", "sand", "snow" };
			var list = new List<TerrainLayer>();
			double tile = r.Num("tile", 6);
			foreach (var n in names)
			{
				var b = J.Get(J.Get(ly, n), "base") as string;
				var tex = b != null ? Tex.File(rt, b, false) : null;
				list.Add(new TerrainLayer { diffuseTexture = tex, tileSize = new Vector2((float)tile, (float)tile) });
			}
			td.terrainLayers = list.ToArray();
			var sp = J.Get(ly, "splat") as string;
			var img = sp != null ? Tex.File(rt, sp, false) : null;
			int res = 256;
			td.alphamapResolution = res;
			var maps = new float[res, res, 5];
			Color32[] px = img != null ? img.GetPixels32() : null;
			for (int y = 0; y < res; y++)
				for (int x = 0; x < res; x++)
				{
					float rk = 0, sd = 0, sn = 0, dt = 0;
					if (px != null)
					{
						// an image of pixels reads from its lower left, as the map does
						int ix = x * img.width / res, iy = y * img.height / res;
						var c = px[iy * img.width + ix];
						rk = c.r / 255f; sd = c.g / 255f; sn = c.b / 255f; dt = c.a / 255f;
					}
					float sum = rk + sd + sn + dt;
					float gr = Mathf.Max(0, 1 - sum);
					float tot = Mathf.Max(1e-4f, sum + gr);
					maps[y, x, 0] = gr / tot; maps[y, x, 1] = dt / tot; maps[y, x, 2] = rk / tot; maps[y, x, 3] = sd / tot; maps[y, x, 4] = sn / tot;
				}
			td.SetAlphamaps(0, 0, maps);
		}

		public override void Destroy(Rt rt, Inst i) { var g = i.Obj as GameObject; if (g != null) UnityEngine.Object.Destroy(g); }
	}

	// ============================================================ stars and planets: their state (they are not yet drawn)

	public class StarOp : Op
	{
		public override string Type { get { return "star"; } }
		public override object Create(Rt rt, Rec r) { Apply(r); return null; }
		public override void Change(Rt rt, Rec r, Inst i) { Apply(r); }
		static void Apply(Rec r)
		{
			double T = r.Num("temperature", 5778), R = r.Num("radius", 6.96e8);
			// a colour of a black body: Tanner Helland's fit, in linear light
			double t = T / 100, red, green, blue;
			red = t <= 66 ? 255 : 329.698727446 * Math.Pow(t - 60, -0.1332047592);
			green = t <= 66 ? 99.4708025861 * Math.Log(t) - 161.1195681661 : 288.1221695283 * Math.Pow(t - 60, -0.0755148492);
			blue = t >= 66 ? 255 : t <= 19 ? 0 : 138.5177312231 * Math.Log(t - 10) - 305.0447927307;
			Func<double, double> c = v => Math.Min(1, Math.Max(0, v / 255));
			r.Set("color", J.Arr(c(red), c(green), c(blue)));
			r.Set("luminosity", Math.Pow(R / 6.96e8, 2) * Math.Pow(T / 5778, 4));
			r.Set("radius", R);
		}
	}

	public class PlanetOp : Op
	{
		public override string Type { get { return "planet"; } }
		public override object Create(Rt rt, Rec r) { r.Set("chunks", 0.0); r.Set("queued", 0.0); return null; }
		public override void Change(Rt rt, Rec r, Inst i) { }
		public override void Update(Rt rt, Rec r, Inst i)
		{
			if (rt.MainCamera == null) return;
			var go = r.Ent.Go; if (go == null) return;
			var rel = rt.MainCamera.transform.position - go.transform.position;
			double d = rel.magnitude, R = r.Num("radius", 1e6);
			var up = d > 0 ? rel / (float)d : Vector3.up;
			r.Set("altitude", d - R); r.Set("height", 0.0); r.Set("surface", R);
			r.Set("up", J.Arr(Cv.P(up)));
			r.Set("latitude", Math.Asin(Math.Max(-1, Math.Min(1, up.y)))); r.Set("longitude", Math.Atan2(-up.z, up.x));
		}
	}

	public class StarfieldOp : Op
	{
		public override string Type { get { return "starfield"; } }
		public override object Create(Rt rt, Rec r) { r.Set("loaded", false); r.Set("error", "not drawn by this adapter yet"); return null; }
		public override void Change(Rt rt, Rec r, Inst i) { }
	}

	public class SpeechOp : Op
	{
		public override string Type { get { return "speech"; } }
		public override object Create(Rt rt, Rec r) { r.Set("supported", false); r.Set("speaking", false); r.Set("voices", 0.0); return null; }
		public override void Change(Rt rt, Rec r, Inst i) { }
	}

	// listen, capture and serial (ACE Liberty 2.3.4, 2.3.1, 2.3.5): Unity gives a document no speech recognition, no microphone or camera capture
	// and no serial or Bluetooth device, and each says so in its state.

	public class ListenOp : Op
	{
		public override string Type { get { return "listen"; } }
		public override object Create(Rt rt, Rec r)
		{
			r.Set("supported", false); r.Set("listening", false); r.Set("transcript", ""); r.Set("confidence", 0.0); r.Set("revision", 0.0); r.Set("partial", ""); r.Set("error", "unsupported");
			return null;
		}
		public override void Change(Rt rt, Rec r, Inst i) { }
	}

	public class CaptureOp : Op
	{
		public override string Type { get { return "capture"; } }
		public override object Create(Rt rt, Rec r)
		{
			r.Set("supported", false); r.Set("recording", false); r.Set("captured", 0.0);
			bool wanted = r.Bool("enabled", true) && r.Str("source", "") != "";
			r.Set("status", wanted ? "failed" : "idle");
			if (wanted) r.Set("error", "unsupported");
			return null;
		}
		public override void Change(Rt rt, Rec r, Inst i) { }
	}

	public class SerialOp : Op
	{
		public override string Type { get { return "serial"; } }
		public override object Create(Rt rt, Rec r)
		{
			r.Set("available", false); r.Set("revision", r.Num("revision", 0)); r.Set("attempts", 0.0); r.Set("sent", 0.0); r.Set("refused", 0.0); r.Set("dropped", 0.0); r.Set("queued", 0.0);
			r.Set("inbox", new List<object>());
			if (r.Bool("enabled", true)) { r.Set("status", "failed"); r.Set("error", "unavailable"); }
			return null;
		}
		public override void Change(Rt rt, Rec r, Inst i) { }
	}

	// ============================================================ http

	public class HttpObj { public double Rev = double.NaN; public int Token; public bool Enabled; }

	public class HttpOp : Op
	{
		public override string Type { get { return "http"; } }
		public override object Create(Rt rt, Rec r) { return new HttpObj(); }
		public override void Change(Rt rt, Rec r, Inst i) { }
		public override void Update(Rt rt, Rec r, Inst i)
		{
			var o = (HttpObj)i.Obj;
			bool en = r.Bool("enabled", true) && r.Has("url");
			double rev = r.Num("revision", 0);
			if (!en) { if (o.Enabled) { o.Token++; o.Enabled = false; } return; }
			if (!o.Enabled || rev != o.Rev)
			{
				o.Enabled = true; o.Rev = rev; o.Token++;
				r.State.Remove("response"); r.State.Remove("error"); r.State.Remove("elapsed");
				r.Set("status", "pending"); r.Set("revision", rev);
				rt.StartCoroutine(Go(rt, r, o, o.Token));
			}
		}
		IEnumerator Go(Rt rt, Rec r, HttpObj o, int token)
		{
			yield return null;      // answered after the frame that made it, never within it (2.7.4)
			double t0 = Time.realtimeSinceStartupAsDouble;
			string url = r.Str("url", "");
			string method = r.Str("method", "GET").ToUpperInvariant();
			string full = url.StartsWith("http://") || url.StartsWith("https://") ? url : null;
			string status = "failed", error = null, body = null; int code = 0;
			Dictionary<string, object> headers = new Dictionary<string, object>();
			if (full == null)
			{
				string path = rt.Resolve(url);
				string clean = Path.GetFullPath(path).Replace('\\', '/');
				if (File.Exists(clean)) { body = r.Str("responseEncoding", "text") == "base64" ? Convert.ToBase64String(File.ReadAllBytes(clean)) : File.ReadAllText(clean); code = 200; status = "complete"; }
				else { code = 404; body = ""; status = "complete"; }
			}
			else
			{
				var req = new UnityWebRequest(full, method);
				if (method != "GET" && method != "HEAD" && r.Has("body"))
				{
					// `bodyEncoding`: text is sent as UTF-8, base64 is decoded and its bytes are sent (2.3.3)
					byte[] bytes; try { bytes = r.Str("bodyEncoding", "text") == "base64" ? Convert.FromBase64String(r.Str("body", "")) : Encoding.UTF8.GetBytes(r.Str("body", "")); } catch (FormatException) { bytes = new byte[0]; }
					req.uploadHandler = new UploadHandlerRaw(bytes);
				}
				if (r.Str("redirect", "follow") == "manual") req.redirectLimit = 0;
				req.downloadHandler = new DownloadHandlerBuffer();
				req.timeout = (int)r.Num("timeout", 30);
				var hd = J.Obj(r.Data, "headers");
				if (hd != null) foreach (var kv in hd) if (kv.Value is string hv) req.SetRequestHeader(kv.Key, hv);
				yield return req.SendWebRequest();
				if (req.result == UnityWebRequest.Result.ConnectionError) { error = "network"; }
				else if (req.result == UnityWebRequest.Result.DataProcessingError && req.responseCode == 0) { error = "invalid"; }
				else { code = (int)req.responseCode; body = r.Str("responseEncoding", "text") == "base64" ? Convert.ToBase64String(req.downloadHandler.data ?? new byte[0]) : req.downloadHandler.text; status = "complete"; var hs = req.GetResponseHeaders(); if (hs != null) foreach (var kv in hs) headers[kv.Key.ToLowerInvariant()] = kv.Value; }
				req.Dispose();
			}
			if (token != o.Token) yield break;
			var rec = rt.RecByKey.ContainsKey(r.Key) ? rt.RecByKey[r.Key] : r;
			rec.Set("status", status);
			if (status == "complete") rec.Set("response", new Dictionary<string, object> { { "url", url }, { "status", (double)code }, { "statusText", code == 200 ? "OK" : "" }, { "headers", headers }, { "body", body ?? "" } });
			else rec.Set("error", error ?? "network");
			rec.Set("elapsed", Time.realtimeSinceStartupAsDouble - t0);
		}
	}

	// ============================================================ storage

	public class StoreObj { public double Rev; public string Path; }

	public class StorageOp : Op
	{
		public override string Type { get { return "storage"; } }
		public override object Create(Rt rt, Rec r)
		{
			string dir = Path.Combine(rt.StorageDir, "ace-storage");
			try { Directory.CreateDirectory(dir); } catch (Exception) { r.Set("available", false); return null; }
			string key = r.Str("key", "");
			var safe = new StringBuilder();
			foreach (char c in key) safe.Append(char.IsLetterOrDigit(c) || c == '-' || c == '_' ? c : '_');
			var o = new StoreObj { Rev = r.Num("revision", 0), Path = Path.Combine(dir, safe + ".txt") };
			r.Set("available", true);
			r.Set("value", File.Exists(o.Path) ? File.ReadAllText(o.Path) : "");
			r.Set("revision", o.Rev);
			return o;
		}
		public override void Change(Rt rt, Rec r, Inst i)
		{
			var o = i.Obj as StoreObj;
			if (o == null) return;
			double rev = r.Num("revision", 0);
			if (rev == o.Rev) return;
			o.Rev = rev;
			string v = r.Str("value", "");
			if (v == "") { if (File.Exists(o.Path)) File.Delete(o.Path); } else File.WriteAllText(o.Path, v);
			r.Set("value", v); r.Set("revision", rev);
		}
	}

	// ============================================================ command

	public class CmdObj { public double Rev = double.NaN; public Task<Dictionary<string, object>> Job; public double T0; public bool Enabled; }

	public class CommandOp : Op
	{
		public override string Type { get { return "command"; } }
		public override object Create(Rt rt, Rec r) { r.Set("available", true); return new CmdObj(); }
		public override void Change(Rt rt, Rec r, Inst i) { }
		public override void Update(Rt rt, Rec r, Inst i)
		{
			var o = (CmdObj)i.Obj;
			bool en = r.Bool("enabled", true) && r.Has("command");
			double rev = r.Num("revision", 0);
			if (o.Job != null && o.Job.IsCompleted)
			{
				var res = o.Job.Result; o.Job = null;
				if (res.ContainsKey("error")) { r.Set("status", "failed"); r.Set("error", res["error"]); }
				else { r.Set("status", "complete"); r.Set("result", res); }
				r.Set("elapsed", rt.Elapsed - o.T0);
			}
			if (!en) { o.Enabled = false; return; }
			if (!o.Enabled || rev != o.Rev)
			{
				o.Enabled = true; o.Rev = rev; o.T0 = rt.Elapsed;
				r.State.Remove("result"); r.State.Remove("error"); r.State.Remove("elapsed");
				r.Set("status", "pending"); r.Set("revision", rev);
				string cmd = r.Str("command", ""); var args = J.StrList(J.Get(r.Data, "args")); bool direct = r.Has("args");
				string cwd = r.Str("cwd", rt.Base); double timeout = r.Num("timeout", 60);
				string stdin = r.Has("stdin") ? r.Str("stdin", "") : null;
				o.Job = Task.Run(() => Run(cmd, args, direct, cwd, timeout, stdin));
			}
		}
		static Dictionary<string, object> Run(string cmd, List<string> args, bool direct, string cwd, double timeout, string stdin)
		{
			var res = new Dictionary<string, object>();
			try
			{
				var psi = new ProcessStartInfo { UseShellExecute = false, RedirectStandardOutput = true, RedirectStandardError = true, RedirectStandardInput = true, CreateNoWindow = true, WorkingDirectory = cwd };
				bool win = Application.platform == RuntimePlatform.WindowsPlayer || Application.platform == RuntimePlatform.WindowsEditor;
				if (direct) { psi.FileName = cmd; foreach (var a in args) psi.ArgumentList.Add(a); }
				else if (win) { psi.FileName = "cmd.exe"; psi.ArgumentList.Add("/c"); psi.ArgumentList.Add(cmd); }
				else { psi.FileName = "/bin/sh"; psi.ArgumentList.Add("-c"); psi.ArgumentList.Add(cmd); }
				using (var p = Process.Start(psi))
				{
					if (stdin != null) p.StandardInput.Write(stdin);
					p.StandardInput.Close();
					var so = p.StandardOutput.ReadToEndAsync(); var se = p.StandardError.ReadToEndAsync();
					if (!p.WaitForExit(timeout > 0 ? (int)(timeout * 1000) : int.MaxValue)) { try { p.Kill(); } catch (Exception) { } res["error"] = "timeout"; return res; }
					p.WaitForExit();
					res["stdout"] = so.Result; res["stderr"] = se.Result; res["code"] = (double)p.ExitCode;
				}
			}
			catch (System.ComponentModel.Win32Exception) { res["error"] = "not found"; }
			catch (Exception e) { res["error"] = e.Message; }
			return res;
		}
	}

	// ============================================================ socket

	public class SockObj { public ClientWebSocket Ws; public double Rev = double.NaN; public bool Started; }

	public class SocketOp : Op
	{
		public override string Type { get { return "socket"; } }
		public override object Create(Rt rt, Rec r) { r.Set("available", r.Str("transport", "websocket") == "websocket"); r.Set("inbox", new List<object>()); r.Set("sent", 0.0); return new SockObj(); }
		public override void Change(Rt rt, Rec r, Inst i) { }
		public override void Destroy(Rt rt, Inst i) { var o = i.Obj as SockObj; if (o != null && o.Ws != null) { try { o.Ws.Abort(); } catch (Exception) { } } }
		public override void Update(Rt rt, Rec r, Inst i)
		{
			var o = (SockObj)i.Obj;
			if (!r.Bool("enabled", true) || !r.Has("url")) return;
			double rev = r.Num("revision", 0);
			if (!o.Started || rev != o.Rev)
			{
				o.Started = true; o.Rev = rev;
				if (o.Ws != null) { try { o.Ws.Abort(); } catch (Exception) { } }
				r.State.Remove("error");
				if (r.Str("transport", "websocket") != "websocket") { r.Set("status", "failed"); r.Set("error", "unavailable"); return; }
				r.Set("status", "connecting"); r.Set("revision", rev);
				var ws = new ClientWebSocket(); o.Ws = ws;
				string key = r.Key;
				Task.Run(async () =>
				{
					try { await ws.ConnectAsync(new Uri(r.Str("url", "")), CancellationToken.None); lock (rt) { rt.Late.Enqueue(() => Set(rt, key, "open", null)); } }
					catch (Exception e) { lock (rt) { rt.Late.Enqueue(() => Set(rt, key, "failed", e.InnerException != null ? "network" : "network")); } }
				});
			}
		}
		static void Set(Rt rt, string key, string status, string error)
		{
			Rec r;
			if (!rt.RecByKey.TryGetValue(key, out r)) return;
			r.Set("status", status);
			if (error != null) r.Set("error", error);
		}
	}
}
