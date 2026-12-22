// ACE Liberty on Unity: the parametric shapes of 2.3.4, made in the standard's own space (right-handed, plane facing +Z) and turned into a Unity mesh at the end.
using System;
using System.Collections.Generic;
using UnityEngine;

namespace Ace
{
	public class Geom
	{
		public List<Vector3> V = new List<Vector3>();
		public List<Vector3> N = new List<Vector3>();
		public List<Vector2> U = new List<Vector2>();
		public List<int> T = new List<int>();

		public int Add(Vector3 p, Vector3 n, Vector2 uv) { V.Add(p); N.Add(n); U.Add(uv); return V.Count - 1; }
		public void Tri(int a, int b, int c) { T.Add(a); T.Add(b); T.Add(c); }
		public void Quad(int a, int b, int c, int d) { Tri(a, b, c); Tri(a, c, d); }

		/// <summary>To Unity: z negated, winding turned round.</summary>
		public Mesh ToMesh(string name)
		{
			var m = new Mesh { name = name };
			if (V.Count > 65000) m.indexFormat = UnityEngine.Rendering.IndexFormat.UInt32;
			var v = new Vector3[V.Count]; var n = new Vector3[V.Count];
			for (int i = 0; i < v.Length; i++) { v[i] = new Vector3(V[i].x, V[i].y, -V[i].z); n[i] = new Vector3(N[i].x, N[i].y, -N[i].z); }
			var t = new int[T.Count];
			for (int i = 0; i + 2 < t.Length; i += 3) { t[i] = T[i]; t[i + 1] = T[i + 2]; t[i + 2] = T[i + 1]; }
			m.vertices = v; m.normals = n; m.uv = U.ToArray(); m.triangles = t;
			m.RecalculateBounds();
			return m;
		}

		public static Geom Box(double w, double h, double d)
		{
			var g = new Geom();
			float x = (float)w / 2, y = (float)h / 2, z = (float)d / 2;
			Face(g, new Vector3(0, 0, 1), new Vector3(-x, -y, z), new Vector3(x, -y, z), new Vector3(x, y, z), new Vector3(-x, y, z));
			Face(g, new Vector3(0, 0, -1), new Vector3(x, -y, -z), new Vector3(-x, -y, -z), new Vector3(-x, y, -z), new Vector3(x, y, -z));
			Face(g, new Vector3(1, 0, 0), new Vector3(x, -y, z), new Vector3(x, -y, -z), new Vector3(x, y, -z), new Vector3(x, y, z));
			Face(g, new Vector3(-1, 0, 0), new Vector3(-x, -y, -z), new Vector3(-x, -y, z), new Vector3(-x, y, z), new Vector3(-x, y, -z));
			Face(g, new Vector3(0, 1, 0), new Vector3(-x, y, z), new Vector3(x, y, z), new Vector3(x, y, -z), new Vector3(-x, y, -z));
			Face(g, new Vector3(0, -1, 0), new Vector3(-x, -y, -z), new Vector3(x, -y, -z), new Vector3(x, -y, z), new Vector3(-x, -y, z));
			return g;
		}

		static void Face(Geom g, Vector3 n, Vector3 a, Vector3 b, Vector3 c, Vector3 d)
		{
			int i = g.Add(a, n, new Vector2(0, 0));
			g.Add(b, n, new Vector2(1, 0)); g.Add(c, n, new Vector2(1, 1)); g.Add(d, n, new Vector2(0, 1));
			g.Quad(i, i + 1, i + 2, i + 3);
		}

		public static Geom Plane(double w, double h)
		{
			var g = new Geom();
			float x = (float)w / 2, y = (float)h / 2;
			Face(g, new Vector3(0, 0, 1), new Vector3(-x, -y, 0), new Vector3(x, -y, 0), new Vector3(x, y, 0), new Vector3(-x, y, 0));
			return g;
		}

		public static Geom Ground(double w, double d, int seg)
		{
			var g = new Geom();
			seg = Math.Max(1, seg);
			for (int j = 0; j <= seg; j++)
				for (int i = 0; i <= seg; i++)
					g.Add(new Vector3((float)(w * (i / (double)seg - 0.5)), 0, (float)(d * (j / (double)seg - 0.5))), Vector3.up, new Vector2(i / (float)seg, 1 - j / (float)seg));
			for (int j = 0; j < seg; j++)
				for (int i = 0; i < seg; i++)
				{
					int a = j * (seg + 1) + i, b = a + 1, c = a + seg + 1, e = c + 1;
					g.Tri(a, c, b); g.Tri(b, c, e);
				}
			return g;
		}

		public static Geom Sphere(double dx, double dy, double dz, int seg)
		{
			var g = new Geom();
			seg = Math.Max(4, seg);
			int rings = seg, around = seg * 2;
			for (int r = 0; r <= rings; r++)
			{
				double a = Math.PI * r / rings;
				for (int s = 0; s <= around; s++)
				{
					double b = 2 * Math.PI * s / around;
					var n = new Vector3((float)(Math.Sin(a) * Math.Cos(b)), (float)Math.Cos(a), (float)(Math.Sin(a) * Math.Sin(b)));
					g.Add(new Vector3(n.x * (float)dx / 2, n.y * (float)dy / 2, n.z * (float)dz / 2), n, new Vector2(s / (float)around, 1 - r / (float)rings));
				}
			}
			for (int r = 0; r < rings; r++)
				for (int s = 0; s < around; s++)
				{
					int a = r * (around + 1) + s, b = a + around + 1;
					g.Tri(a, b, a + 1); g.Tri(a + 1, b, b + 1);
				}
			return g;
		}

		public static Geom Cylinder(double diameter, double height, int seg)
		{
			var g = new Geom();
			seg = Math.Max(3, seg);
			float r = (float)diameter / 2, h = (float)height / 2;
			for (int s = 0; s <= seg; s++)
			{
				double a = 2 * Math.PI * s / seg;
				var n = new Vector3((float)Math.Cos(a), 0, (float)Math.Sin(a));
				g.Add(new Vector3(n.x * r, -h, n.z * r), n, new Vector2(s / (float)seg, 0));
				g.Add(new Vector3(n.x * r, h, n.z * r), n, new Vector2(s / (float)seg, 1));
			}
			for (int s = 0; s < seg; s++) { int a = s * 2; g.Tri(a, a + 1, a + 2); g.Tri(a + 2, a + 1, a + 3); }
			for (int cap = 0; cap < 2; cap++)
			{
				float y = cap == 0 ? h : -h; var n = cap == 0 ? Vector3.up : Vector3.down;
				int c = g.Add(new Vector3(0, y, 0), n, new Vector2(0.5f, 0.5f));
				int first = g.V.Count;
				for (int s = 0; s <= seg; s++)
				{
					double a = 2 * Math.PI * s / seg;
					g.Add(new Vector3((float)Math.Cos(a) * r, y, (float)Math.Sin(a) * r), n, new Vector2((float)Math.Cos(a) * 0.5f + 0.5f, (float)Math.Sin(a) * 0.5f + 0.5f));
				}
				for (int s = 0; s < seg; s++) { if (cap == 0) g.Tri(c, first + s + 1, first + s); else g.Tri(c, first + s, first + s + 1); }
			}
			return g;
		}

		public static Geom Capsule(double diameter, double height, int seg)
		{
			double r = diameter / 2, straight = Math.Max(0, height - diameter);
			var profile = new List<double[]>();
			int arc = Math.Max(4, seg / 2);
			for (int i = 0; i <= arc; i++) { double a = Math.PI / 2 * i / arc; profile.Add(new[] { Math.Sin(a) * r * 0 + Math.Sin(a) * r, straight / 2 + Math.Cos(a) * r }); }
			for (int i = 0; i <= arc; i++) { double a = Math.PI / 2 + Math.PI / 2 * i / arc; profile.Add(new[] { Math.Sin(a) * r, -straight / 2 + Math.Cos(a) * r }); }
			var pts = new List<double[]>();
			pts.Add(new[] { 0.0, height / 2 });
			foreach (var p in profile) pts.Add(p);
			pts.Add(new[] { 0.0, -height / 2 });
			return Revolve(pts, Math.Max(8, seg), null, 0, 0);
		}

		public static Geom Torus(double diameter, double thickness, int seg)
		{
			var g = new Geom();
			seg = Math.Max(6, seg);
			double R = (diameter - thickness) / 2, r = thickness / 2;
			int around = seg * 2, tube = Math.Max(6, seg / 2);
			for (int i = 0; i <= around; i++)
			{
				double a = 2 * Math.PI * i / around;
				for (int j = 0; j <= tube; j++)
				{
					double b = 2 * Math.PI * j / tube;
					var n = new Vector3((float)(Math.Cos(a) * Math.Cos(b)), (float)Math.Sin(b), (float)(Math.Sin(a) * Math.Cos(b)));
					var c = new Vector3((float)(Math.Cos(a) * R), 0, (float)(Math.Sin(a) * R));
					g.Add(c + n * (float)r, n, new Vector2(i / (float)around, j / (float)tube));
				}
			}
			for (int i = 0; i < around; i++)
				for (int j = 0; j < tube; j++)
				{
					int a = i * (tube + 1) + j, b = a + tube + 1;
					g.Tri(a, a + 1, b); g.Tri(a + 1, b + 1, b);
				}
			return g;
		}

		/// <summary>A profile of [radius, height] points turned round the vertical axis.</summary>
		public static Geom Revolve(List<double[]> pts, int seg, double[] rim, double rimSeed, double rimAmount)
		{
			var g = new Geom();
			int around = Math.Max(3, seg);
			double len = 0; var acc = new List<double> { 0 };
			for (int i = 1; i < pts.Count; i++) { len += Math.Sqrt(Math.Pow(pts[i][0] - pts[i - 1][0], 2) + Math.Pow(pts[i][1] - pts[i - 1][1], 2)); acc.Add(len); }
			for (int i = 0; i < pts.Count; i++)
			{
				var a = pts[Math.Max(0, i - 1)]; var b = pts[Math.Min(pts.Count - 1, i + 1)];
				double tx = b[0] - a[0], ty = b[1] - a[1], l = Math.Sqrt(tx * tx + ty * ty); if (l < 1e-9) l = 1;
				double nr = ty / l, ny = -tx / l;
				for (int s = 0; s <= around; s++)
				{
					double ang = 2 * Math.PI * s / around;
					double wob = rimAmount != 0 ? 1 + rimAmount * (Math.Sin(ang * 2 + rimSeed) * 0.6 + Math.Sin(ang * 3 + rimSeed * 1.7) * 0.4) : 1;
					double rr = pts[i][0] * wob;
					g.Add(new Vector3((float)(Math.Cos(ang) * rr), (float)pts[i][1], (float)(Math.Sin(ang) * rr)), new Vector3((float)(Math.Cos(ang) * nr), (float)ny, (float)(Math.Sin(ang) * nr)).normalized, new Vector2(s / (float)around, (float)(len > 0 ? acc[i] / len : 0)));
				}
			}
			for (int i = 0; i + 1 < pts.Count; i++)
				for (int s = 0; s < around; s++)
				{
					int a = i * (around + 1) + s, b = a + around + 1;
					g.Tri(a, a + 1, b); g.Tri(a + 1, b + 1, b);
				}
			return g;
		}

		public static Geom Heightmap(double sx, double sz, double lo, double hi, int seg, double[] heights, int cols, int rows)
		{
			var g = new Geom();
			int nx = cols > 1 ? cols : seg + 1, nz = rows > 1 ? rows : seg + 1;
			for (int j = 0; j < nz; j++)
				for (int i = 0; i < nx; i++)
				{
					double h = heights != null ? heights[j * nx + i] : 0;
					// columns run along +X and rows along -Z (2.3.4)
					g.Add(new Vector3((float)(sx * (i / (double)(nx - 1) - 0.5)), (float)(lo + (hi - lo) * h), (float)(-sz * (j / (double)(nz - 1) - 0.5))), Vector3.up, new Vector2(i / (float)(nx - 1), 1 - j / (float)(nz - 1)));
				}
			for (int j = 0; j < nz - 1; j++)
				for (int i = 0; i < nx - 1; i++)
				{
					int a = j * nx + i, b = a + 1, c = a + nx, e = c + 1;
					g.Tri(a, b, c); g.Tri(b, e, c);
				}
			g.Smooth();
			return g;
		}

		/// <summary>Normals from the triangles (for a surface given as heights).</summary>
		public void Smooth()
		{
			var n = new Vector3[V.Count];
			for (int i = 0; i + 2 < T.Count; i += 3)
			{
				var a = V[T[i]]; var b = V[T[i + 1]]; var c = V[T[i + 2]];
				var f = Vector3.Cross(b - a, c - a);
				n[T[i]] += f; n[T[i + 1]] += f; n[T[i + 2]] += f;
			}
			for (int i = 0; i < n.Length; i++) N[i] = n[i].sqrMagnitude > 0 ? n[i].normalized : Vector3.up;
		}

		/// <summary>{ positions, normals, uvs, indices }: geometry given by the document itself.</summary>
		public static Geom Manual(Dictionary<string, object> c)
		{
			var g = new Geom();
			var p = J.L(J.Get(c, "positions")); var nn = J.L(J.Get(c, "normals")); var uu = J.L(J.Get(c, "uvs")); var ii = J.L(J.Get(c, "indices"));
			if (p == null) return g;
			for (int i = 0; i + 2 < p.Count; i += 3)
			{
				int k = i / 3;
				var n = nn != null && nn.Count > i + 2 ? new Vector3((float)(double)nn[i], (float)(double)nn[i + 1], (float)(double)nn[i + 2]) : Vector3.up;
				var uv = uu != null && uu.Count > k * 2 + 1 ? new Vector2((float)(double)uu[k * 2], (float)(double)uu[k * 2 + 1]) : Vector2.zero;
				g.Add(new Vector3((float)(double)p[i], (float)(double)p[i + 1], (float)(double)p[i + 2]), n, uv);
			}
			if (ii != null) foreach (var x in ii) g.T.Add((int)(double)x);
			else for (int i = 0; i < g.V.Count; i++) g.T.Add(i);
			if (nn == null) g.Smooth();
			return g;
		}
	}
}
