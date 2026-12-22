// ACE Liberty on Unity: models read from glTF files (2.3.1, `source`), and animation (2.3.12).
// The glTF is read by glTFast (Apache-2.0), a package the exporter adds to the project. The standard's space is right-handed with -Z forward; glTFast turns a model's
// X, and the runtime turns every position's Z, so a loaded model is turned half a circle about Y to agree with them.
using System;
using System.Collections.Generic;
using UnityEngine;

namespace Ace
{
	public static class Models
	{
#if ACE_GLTFAST
		public static void Load(Rt rt, Rec r, MeshObj o)
		{
			o.Token++;
			LoadAsync(rt, r, o, o.Token);
		}

		static async void LoadAsync(Rt rt, Rec r, MeshObj o, int token)
		{
			r.Set("loaded", false);
			string last = "all sources failed";
			foreach (var src in r.Sources())
			{
				try
				{
					string path = rt.Resolve(src);
					var gltf = new GLTFast.GltfImport();
					bool ok = path.StartsWith("http") ? await gltf.Load(path) : await gltf.Load(new Uri(System.IO.Path.GetFullPath(path)).AbsoluteUri);
					if (o.Go == null || token != o.Token) return;
					if (!ok) { last = "could not read " + src; continue; }
					var holder = new GameObject("model");
					holder.transform.SetParent(o.Go.transform, false);
					holder.transform.localRotation = Quaternion.Euler(0, 180, 0);
					ok = await gltf.InstantiateMainSceneAsync(holder.transform);
					// a file that names no default scene has none to instantiate as the main one: its first is taken
					if (ok && holder.transform.childCount == 0 && gltf.SceneCount > 0) ok = await gltf.InstantiateSceneAsync(holder.transform, 0);
					if (o.Go == null || token != o.Token) { if (holder != null) UnityEngine.Object.Destroy(holder); return; }
					if (!ok) { UnityEngine.Object.Destroy(holder); last = "could not make " + src; continue; }
					if (o.Model != null) UnityEngine.Object.Destroy(o.Model);
					o.Model = holder;
					if (o.R != null) o.R.enabled = false;
					Describe(rt, r, o, src);
					return;
				}
				catch (Exception ex) { last = ex.Message; }
			}
			r.Set("error", last);
		}

		static void Describe(Rt rt, Rec r, MeshObj o, string src)
		{
			var clips = new List<object>();
			var anim = o.Model.GetComponentInChildren<Animation>();
			if (anim != null)
			{
				anim.playAutomatically = false;
				anim.Stop();
				foreach (AnimationState s in anim) clips.Add(s.name);
			}
			var mats = new List<object>();
			bool any = false;
			Bounds box = new Bounds();
			var parent = o.Go.transform.parent;
			foreach (var rd in o.Model.GetComponentsInChildren<Renderer>())
			{
				foreach (var m in rd.sharedMaterials) if (m != null && !mats.Contains(m.name)) mats.Add(m.name.Replace(" (Instance)", ""));
				var b = rd.bounds;
				if (!any) { box = b; any = true; } else box.Encapsulate(b);
			}
			r.Set("loaded", true); r.Set("clips", clips); r.Set("materials", mats); r.Set("source", src);
			r.State.Remove("error");
			if (any)
			{
				Vector3 lo = parent.InverseTransformPoint(box.min), hi = parent.InverseTransformPoint(box.max);
				r.Set("bounds", new Dictionary<string, object> {
					{ "min", new List<object> { (double)Math.Min(lo.x, hi.x), (double)Math.Min(lo.y, hi.y), (double)-Math.Max(lo.z, hi.z) } },
					{ "max", new List<object> { (double)Math.Max(lo.x, hi.x), (double)Math.Max(lo.y, hi.y), (double)-Math.Min(lo.z, hi.z) } } });
			}
		}

		/// <summary>The meshes of a model and where each stands in it, for what is drawn many times (scatter). Answers null if it could not be read.</summary>
		public static async void LoadParts(Rt rt, string src, Action<List<ScatterPart>> done)
		{
			List<ScatterPart> result = null;
			try
			{
				string path = rt.Resolve(src);
				var gltf = new GLTFast.GltfImport();
				bool ok = path.StartsWith("http") ? await gltf.Load(path) : await gltf.Load(new Uri(System.IO.Path.GetFullPath(path)).AbsoluteUri);
				if (ok)
				{
					var holder = new GameObject("model " + src);
					holder.SetActive(false);
					ok = await gltf.InstantiateMainSceneAsync(holder.transform);
					if (ok && holder.transform.childCount == 0 && gltf.SceneCount > 0) ok = await gltf.InstantiateSceneAsync(holder.transform, 0);
					if (ok)
					{
						result = new List<ScatterPart>();
						var turn = Matrix4x4.Rotate(Quaternion.Euler(0, 180, 0));
						foreach (var mf in holder.GetComponentsInChildren<MeshFilter>(true))
						{
							var mr = mf.GetComponent<MeshRenderer>();
							if (mr == null || mf.sharedMesh == null) continue;
							result.Add(new ScatterPart { Mesh = mf.sharedMesh, Materials = mr.sharedMaterials, Local = turn * holder.transform.worldToLocalMatrix * mf.transform.localToWorldMatrix });
						}
					}
				}
			}
			catch (Exception ex) { UnityEngine.Debug.LogWarning("[ace] model " + src + ": " + ex.Message); }
			done(result);
		}
#else
		public static void LoadParts(Rt rt, string src, Action<List<ScatterPart>> done) { done(null); }

		public static void Load(Rt rt, Rec r, MeshObj o)
		{
			r.Set("loaded", false); r.Set("error", "models from a file need the glTFast package (com.unity.cloud.gltfast)");
		}
#endif
	}

	public class AnimObj
	{
		public string Clip;
		public bool Wanted;
		public bool Playing;
		public double Left;
		public bool Finished;
	}

	/// <summary>Plays the clips of the entity's own model with Unity's legacy Animation component, which is what glTFast makes.</summary>
	public class AnimationOp : Op
	{
		public override string Type { get { return "animation"; } }
		public override int Order { get { return 10; } }

		public override object Create(Rt rt, Rec r)
		{
			r.Set("playing", false); r.Set("time", 0.0); r.Set("duration", 0.0); r.Set("finished", false);
			return new AnimObj();
		}

		public override void Change(Rt rt, Rec r, Inst i) { ((AnimObj)i.Obj).Clip = null; }

		static Animation Find(Rt rt, Rec r)
		{
			var m = r.Ent.Comp("mesh");
			Inst mi;
			if (m == null || !rt.Insts.TryGetValue(m.Key, out mi)) return null;
			var mo = mi.Obj as MeshObj;
			if (mo == null || mo.Model == null) return null;
			return mo.Model.GetComponentInChildren<Animation>();
		}

		public override void Update(Rt rt, Rec r, Inst i)
		{
			var o = (AnimObj)i.Obj;
			var anim = Find(rt, r);
			if (anim == null) return;
			string want = r.Str("clip", "");
			bool loop = r.Bool("loop", true);
			float speed = (float)r.Num("speed", 1);
			float blend = (float)r.Num("blend", 0);
			bool changed = want != o.Clip;
			if (changed) { o.Clip = want; o.Wanted = r.Bool("autoplay", false); }
			if (r.Data.ContainsKey("play")) { r.Data.Remove("play"); o.Wanted = true; changed = true; }
			if (r.Data.ContainsKey("stop")) { r.Data.Remove("stop"); anim.Stop(); o.Wanted = false; o.Playing = false; }
			AnimationState st = string.IsNullOrEmpty(o.Clip) ? null : anim[o.Clip];
			if (r.Data.ContainsKey("seek") && st != null) { st.enabled = true; st.time = (float)r.Num("seek", 0); st.weight = 1; anim.Sample(); st.enabled = o.Playing; r.Data.Remove("seek"); }
			if (st == null) { r.Set("playing", false); return; }
			st.wrapMode = loop ? WrapMode.Loop : WrapMode.Once;
			st.speed = speed;
			if (o.Wanted && changed)
			{
				if (blend > 0) anim.CrossFade(o.Clip, blend); else { anim.Stop(); anim.Play(o.Clip); }
				o.Playing = true;
				o.Finished = false;
			}
			bool playing = o.Playing && anim.IsPlaying(o.Clip);
			bool finished = o.Playing && !playing && !loop;
			if (!playing && o.Playing) o.Playing = false;
			r.Set("playing", playing); r.Set("time", (double)st.time); r.Set("duration", (double)st.length); r.Set("finished", finished);
		}
	}
}
