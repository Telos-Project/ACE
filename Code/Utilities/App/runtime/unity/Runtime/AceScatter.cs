// ACE Liberty on Unity: scatter (2.3.19), many copies of a few models read from a table or made by a rule.
// The table is cut into chunks of `chunk` metres. A chunk is drawn, as one mesh for each part of the model, while the viewer is within the range of one of `lods`, the nearest
// level that reaches being the one drawn; a chunk beyond the last range is not drawn. Not done yet: align, sway, skin, lit.
using System;
using System.Collections.Generic;
using System.IO;
using UnityEngine;

namespace Ace
{
	public class ScatterPart
	{
		public Mesh Mesh;
		public Material[] Materials;
		public Matrix4x4 Local;
	}

	class ScatterLod
	{
		public string Source;
		public double Range;
		public List<ScatterPart> Parts;
		public bool Failed;
	}

	class ScatterChunk
	{
		public int Cx, Cz;
		public Vector3 Centre;
		public double Half;
		public List<int> Items = new List<int>();
		public GameObject[] Drawn;       // one per level, made when first wanted
		public GameObject Solid;
		public int Level = -1;
	}

	public class ScatterObj
	{
		public float[] Table;
		internal List<ScatterLod> Lods = new List<ScatterLod>();
		internal List<ScatterChunk> Chunks = new List<ScatterChunk>();
		public GameObject Go;
		public double Chunk = 256;
		public bool Ready;
		public int Live;
		public bool Collide;
		public Dictionary<string, object> CollideSpec;
		public bool Ground;
	}

	public class ScatterOp : Op
	{
		public override string Type { get { return "scatter"; } }
		public override int Order { get { return 6; } }

		public override object Create(Rt rt, Rec r)
		{
			var o = new ScatterObj { Go = new GameObject("scatter") };
			o.Go.transform.SetParent(rt.GoOf(r.Ent).transform, false);
			o.Chunk = Math.Max(1, r.Num("chunk", 256));
			r.Set("loaded", false); r.Set("instances", 0.0); r.Set("chunks", 0.0); r.Set("live", 0.0); r.Set("queued", 0.0);
			o.Table = Table(rt, r);
			if (o.Table == null) { r.Set("error", "no table could be read"); return o; }
			o.CollideSpec = J.Get(r.Data, "collide") as Dictionary<string, object>;
			o.Collide = o.CollideSpec != null;
			Place(rt, r, o);
			var lods = J.Get(r.Data, "lods") as List<object>;
			if (lods != null)
				foreach (var l in lods)
				{
					var d = l as Dictionary<string, object>;
					if (d == null) continue;
					var src = new List<string>();
					var s = J.Get(d, "source");
					if (s is string ss) src.Add(ss); else if (s is List<object> sl) foreach (var x in sl) if (x is string xs) src.Add(xs);
					o.Lods.Add(new ScatterLod { Source = src.Count > 0 ? src[0] : null, Range = J.Num(d, "range", 100) });
				}
			r.Set("instances", (double)(o.Table.Length / 5)); r.Set("chunks", (double)o.Chunks.Count);
			rt.StartCoroutine(LoadModels(rt, r, o));
			return o;
		}

		public override void Change(Rt rt, Rec r, Inst i) { Destroy(rt, i); i.Obj = Create(rt, r); }

		public override void Destroy(Rt rt, Inst i)
		{
			var o = i.Obj as ScatterObj;
			if (o != null && o.Go != null) UnityEngine.Object.Destroy(o.Go);
		}

		// ------------------------------------------------------------ the table

		static float[] Table(Rt rt, Rec r)
		{
			var sample = J.Get(r.Data, "sample") as Dictionary<string, object>;
			if (sample != null) return Sampled(sample);
			var list = new List<string>();
			var t = J.Get(r.Data, "table");
			if (t is string ts) list.Add(ts); else if (t is List<object> tl) foreach (var x in tl) if (x is string xs) list.Add(xs);
			var all = new List<float>();
			foreach (var s in list)
			{
				try
				{
					var b = File.ReadAllBytes(rt.Resolve(s));
					for (int i = 0; i + 4 <= b.Length; i += 4) all.Add(BitConverter.ToSingle(b, i));
				}
				catch (Exception) { }
			}
			if (all.Count < 5) return null;
			return all.GetRange(0, all.Count / 5 * 5).ToArray();
		}

		static uint Next(ref uint seed)
		{
			unchecked
			{
				seed += 0x6D2B79F5u;
				uint t = seed;
				t = (t ^ (t >> 15)) * (t | 1u);
				t ^= t + (t ^ (t >> 7)) * (t | 61u);
				return t ^ (t >> 14);
			}
		}

		static double Unit(ref uint seed) { return Next(ref seed) / 4294967296.0; }

		/// <summary>The rule every adapter reads alike, so that the same island has the same trees.</summary>
		static float[] Sampled(Dictionary<string, object> s)
		{
			double spacing = J.Num(s, "spacing", 3), radius = J.Num(s, "radius", 0), reach = radius - J.Num(s, "inset", 0), hole = J.Num(s, "clear", 0);
			var origin = J.Vec(J.Get(s, "origin"), 3) ?? new double[] { 0, 0, 0 };
			var size = J.Vec(J.Get(s, "scale"), 2) ?? new double[] { 0.85, 0.5 };
			uint seed = unchecked((uint)(long)J.Num(s, "seed", 0)) + 1u;
			if (spacing <= 0) spacing = 3;
			var o = new List<float>();
			for (double gz = -radius; gz < radius; gz += spacing)
				for (double gx = -radius; gx < radius; gx += spacing)
				{
					double r1 = Unit(ref seed), r2 = Unit(ref seed);
					double x = gx + r1 * spacing, z = gz + r2 * spacing;
					if (Math.Sqrt(x * x + z * z) >= reach || (hole > 0 && Math.Abs(x) < hole && Math.Abs(z) < hole)) continue;
					double turn = Unit(ref seed), grow = Unit(ref seed);
					o.Add((float)(origin[0] + x)); o.Add((float)origin[1]); o.Add((float)(origin[2] + z)); o.Add((float)(turn * Math.PI * 2)); o.Add((float)(size[0] + grow * size[1]));
				}
			return o.ToArray();
		}

		/// <summary>The instances stand on the terrain where there is one; the table is in the entity's space, in the standard's axes.</summary>
		void Place(Rt rt, Rec r, ScatterObj o)
		{
			var t = o.Go.transform.parent;
			var cells = new Dictionary<long, ScatterChunk>();
			int n = o.Table.Length / 5;
			for (int i = 0; i < n; i++)
			{
				float x = o.Table[i * 5], z = o.Table[i * 5 + 2];
				var world = t.TransformPoint(new Vector3(x, 0, -z));
				float ground;
				if (Ground(world, out ground)) { o.Table[i * 5 + 1] = t.InverseTransformPoint(new Vector3(world.x, ground, world.z)).y; o.Ground = true; }
				int cx = (int)Math.Floor(x / o.Chunk), cz = (int)Math.Floor(z / o.Chunk);
				long key = ((long)cx << 32) ^ (uint)cz;
				ScatterChunk c;
				if (!cells.TryGetValue(key, out c))
				{
					c = new ScatterChunk { Cx = cx, Cz = cz, Half = o.Chunk / 2 };
					c.Centre = new Vector3((float)((cx + 0.5) * o.Chunk), 0, -(float)((cz + 0.5) * o.Chunk));
					cells[key] = c; o.Chunks.Add(c);
				}
				c.Items.Add(i);
			}
		}

		static bool Ground(Vector3 world, out float y)
		{
			foreach (var t in Terrain.activeTerrains)
			{
				var p = t.transform.position; var s = t.terrainData.size;
				if (world.x < p.x || world.z < p.z || world.x > p.x + s.x || world.z > p.z + s.z) continue;
				y = t.SampleHeight(world) + p.y;
				return true;
			}
			y = 0;
			return false;
		}

		// ------------------------------------------------------------ the models

		System.Collections.IEnumerator LoadModels(Rt rt, Rec r, ScatterObj o)
		{
			int waiting = 0;
			foreach (var l in o.Lods)
			{
				if (l.Source == null) { l.Failed = true; continue; }
				waiting++;
				var level = l;
				Models.LoadParts(rt, level.Source, parts => { level.Parts = parts; if (parts == null) level.Failed = true; waiting--; });
			}
			while (waiting > 0) yield return null;
			o.Ready = true;
			r.Set("loaded", true);
		}

		// ------------------------------------------------------------ the frame

		public override void Update(Rt rt, Rec r, Inst i)
		{
			var o = (ScatterObj)i.Obj;
			if (!o.Ready || o.Table == null || rt.MainCamera == null) return;
			var cam = o.Go.transform.parent.InverseTransformPoint(rt.MainCamera.transform.position);
			int built = 0, live = 0, queued = 0;
			bool on = true;
			for (var a = r.Ent; a != null; a = a.Parent) if (!J.Bool(a.Data, "enabled", true)) { on = false; break; }
			foreach (var c in o.Chunks)
			{
				double dx = Math.Max(0, Math.Abs(cam.x - c.Centre.x) - c.Half), dz = Math.Max(0, Math.Abs(cam.z - c.Centre.z) - c.Half);
				double d = Math.Sqrt(dx * dx + dz * dz);
				int level = -1;
				if (on) for (int k = 0; k < o.Lods.Count; k++) if (d <= o.Lods[k].Range) { level = k; break; }
				if (level >= 0 && level < o.Lods.Count && (o.Lods[level].Parts == null || o.Lods[level].Parts.Count == 0)) level = -1;
				if (c.Drawn == null) c.Drawn = new GameObject[o.Lods.Count];
				if (level >= 0 && c.Drawn[level] == null)
				{
					if (built >= 2) { queued++; level = c.Level; }
					else { c.Drawn[level] = Make(o, c, o.Lods[level], r); built++; }
				}
				if (level != c.Level)
				{
					if (c.Level >= 0 && c.Drawn[c.Level] != null) c.Drawn[c.Level].SetActive(false);
					if (level >= 0 && c.Drawn[level] != null) c.Drawn[level].SetActive(true);
					if (o.Collide)
					{
						if (level >= 0 && c.Solid == null) c.Solid = Solids(rt, o, c, r);
						if (c.Solid != null) c.Solid.SetActive(level >= 0);
					}
					c.Level = level;
				}
				if (c.Level >= 0) live += c.Items.Count;
			}
			if (live != o.Live || queued > 0) { o.Live = live; r.Set("live", (double)live); r.Set("queued", (double)queued); }
		}

		GameObject Make(ScatterObj o, ScatterChunk c, ScatterLod l, Rec r)
		{
			var go = new GameObject("chunk " + c.Cx + "," + c.Cz);
			go.transform.SetParent(o.Go.transform, false);
			foreach (var part in l.Parts)
			{
				var combine = new CombineInstance[c.Items.Count];
				for (int k = 0; k < c.Items.Count; k++)
				{
					int i = c.Items[k] * 5;
					var m = Matrix4x4.TRS(new Vector3(o.Table[i], o.Table[i + 1], -o.Table[i + 2]), Quaternion.Euler(0, -o.Table[i + 3] * Mathf.Rad2Deg, 0), Vector3.one * o.Table[i + 4]);
					combine[k] = new CombineInstance { mesh = part.Mesh, transform = m * part.Local };
				}
				var mesh = new Mesh { indexFormat = UnityEngine.Rendering.IndexFormat.UInt32 };
				mesh.CombineMeshes(combine, false, true);
				var pg = new GameObject("part");
				pg.transform.SetParent(go.transform, false);
				pg.AddComponent<MeshFilter>().sharedMesh = mesh;
				var mr = pg.AddComponent<MeshRenderer>();
				var mats = new Material[mesh.subMeshCount];
				for (int s = 0; s < mats.Length; s++) mats[s] = part.Materials[Math.Min(s, part.Materials.Length - 1)];
				mr.sharedMaterials = mats;
				mr.shadowCastingMode = UnityEngine.Rendering.ShadowCastingMode.Off;
			}
			return go;
		}

		/// <summary>`collide`: a trunk and a crown of each instance, as capsules, solid to what is told to collide with the ground.</summary>
		GameObject Solids(Rt rt, ScatterObj o, ScatterChunk c, Rec r)
		{
			var go = new GameObject("solids " + c.Cx + "," + c.Cz);
			go.transform.SetParent(o.Go.transform, false);
			var spec = o.CollideSpec;
			double rad = J.Num(spec, "radius", 0.3), h = J.Num(spec, "height", 2), b = J.Num(spec, "base", 0);
			var crown = J.Get(spec, "crown") as Dictionary<string, object>;
			foreach (var k in c.Items)
			{
				int i = k * 5;
				float s = o.Table[i + 4];
				var at = new Vector3(o.Table[i], o.Table[i + 1], -o.Table[i + 2]);
				Cap(go, at + Vector3.up * (float)((b + h / 2) * s), (float)(rad * s), (float)(h * s));
				if (crown != null)
				{
					double cr = J.Num(crown, "radius", 1), cb = J.Num(crown, "base", 2), ch = J.Num(crown, "height", 2);
					Cap(go, at + Vector3.up * (float)((cb + ch / 2) * s), (float)(cr * s), (float)(ch * s));
				}
			}
			return go;
		}

		static void Cap(GameObject go, Vector3 at, float radius, float height)
		{
			var cc = go.AddComponent<CapsuleCollider>();
			cc.center = at; cc.radius = radius; cc.height = Mathf.Max(height, radius * 2);
		}
	}
}
