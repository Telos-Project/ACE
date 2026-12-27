// ACE Liberty on Unity: collider, body, joint (2.3.8 to 2.3.10), query (2.3.14), character and obstacle (2.3.26, 2.3.30). Physics is Unity's (PhysX), stepped by the runtime in the standard's fixed steps.
using System;
using System.Collections.Generic;
using UnityEngine;

namespace Ace
{
	/// <summary>What touched an entity's colliders in the last step.</summary>
	public class AceContacts : MonoBehaviour
	{
		public List<object> Now = new List<object>();
		readonly Dictionary<Collider, string> seen = new Dictionary<Collider, string>();
		public bool Grounded;
		readonly List<object> frame = new List<object>();
		readonly HashSet<Collider> touching = new HashSet<Collider>();
		readonly HashSet<Collider> was = new HashSet<Collider>();

		void OnCollisionEnter(Collision c) { Note(c, "begin"); }
		void OnCollisionStay(Collision c) { Note(c, "stay"); }
		void OnCollisionExit(Collision c) { var e = Rt.I.EntityOf(c.gameObject); if (e != null) frame.Add(Make(e, "end", transform.position, Vector3.up, 0)); }

		void Note(Collision c, string phase)
		{
			var e = Rt.I.EntityOf(c.gameObject);
			if (e == null || c.contactCount == 0) return;
			var p = c.GetContact(0);
			if (p.normal.y > 0.7f) Grounded = true;
			frame.Add(Make(e, phase, p.point, p.normal, c.impulse.magnitude));
		}

		static object Make(Ent e, string phase, Vector3 point, Vector3 normal, float impulse)
		{
			return new Dictionary<string, object> { { "target", J.Strs(e.Path) }, { "phase", phase }, { "point", J.Arr(Cv.P(point)) }, { "normal", J.Arr(Cv.P(normal)) }, { "impulse", (double)impulse } };
		}

		/// <summary>The contacts of the last step, once for the frame.</summary>
		public List<object> Take() { var r = new List<object>(frame); frame.Clear(); return r; }
		public void StepBegins() { Grounded = false; }
	}

	public class ColliderOp : Op
	{
		public override string Type { get { return "collider"; } }
		public override int Order { get { return 30; } }

		public override object Create(Rt rt, Rec r)
		{
			var go = rt.GoOf(r.Ent);
			var proxy = go.GetComponent<AceProxy>();
			if (proxy != null) { var pc = go.GetComponent<Collider>(); UnityEngine.Object.DestroyImmediate(proxy); if (pc != null) UnityEngine.Object.DestroyImmediate(pc); }
			var mi = rt.InstOf(r.Ent.Comp("mesh"));
			var mo = mi != null ? mi.Obj as MeshObj : null;
			string shape = r.Str("shape", "auto");
			if (shape == "auto") shape = mo != null ? mo.Shape : "box";
			Bounds b = mo != null && mo.M != null ? mo.M.bounds : new Bounds(Vector3.zero, Vector3.one);
			var size = r.Has("size") ? J.Vec(J.Get(r.Data, "size"), 3) : null;
			var off = J.Vec3(r.Data, "offset", new double[] { 0, 0, 0 });
			Vector3 center = b.center + Cv.P(off);
			bool dynamic = r.Ent.Comp("body") != null && r.Ent.Comp("body").Str("mode", "dynamic") == "dynamic";
			Collider c;
			switch (shape)
			{
				case "sphere":
					{
						var s = go.AddComponent<SphereCollider>();
						s.radius = size != null ? (float)size[0] : Mathf.Max(b.extents.x, b.extents.y, b.extents.z);
						s.center = center; c = s; break;
					}
				case "capsule":
				case "cylinder":
					{
						var s = go.AddComponent<CapsuleCollider>();
						s.radius = size != null ? (float)size[0] : Mathf.Max(b.extents.x, b.extents.z);
						s.height = size != null && size.Length > 1 && size[1] > 0 ? (float)size[1] : b.size.y;
						s.center = center; c = s; break;
					}
				case "mesh":
				case "convex":
				case "heightmap":
					{
						var s = go.AddComponent<MeshCollider>();
						s.sharedMesh = mo != null ? mo.M : null;
						s.convex = dynamic || shape == "convex";
						c = s; break;
					}
				case "plane":
				case "ground":
					{
						var s = go.AddComponent<BoxCollider>();
						s.size = new Vector3(b.size.x, Mathf.Max(b.size.y, 0.02f), Mathf.Max(b.size.z, 0.02f)); s.center = center; c = s; break;
					}
				default:
					{
						var s = go.AddComponent<BoxCollider>();
						var sz = size != null ? new Vector3((float)size[0], (float)size[1], (float)size[2]) : b.size;
						if (size != null && J.Get(r.Data, "size") is double d) sz = new Vector3((float)d, (float)d, (float)d);
						s.size = sz; s.center = center; c = s; break;
					}
			}
			c.isTrigger = r.Bool("trigger", false);
			var pm = new PhysicsMaterial { dynamicFriction = (float)r.Num("friction", 0.5), staticFriction = (float)r.Num("friction", 0.5), bounciness = (float)r.Num("restitution", 0), frictionCombine = PhysicsMaterialCombine.Minimum };
			c.sharedMaterial = pm;
			if (go.GetComponent<AceContacts>() == null) go.AddComponent<AceContacts>();
			rt.GoOf(r.Ent);
			r.Set("contacts", new List<object>());
			return c;
		}

		public override void Destroy(Rt rt, Inst i) { var c = i.Obj as Collider; if (c != null) UnityEngine.Object.Destroy(c); }
		public override void Update(Rt rt, Rec r, Inst i)
		{
			var ac = r.Ent.Go.GetComponent<AceContacts>();
			if (ac != null) r.Set("contacts", ac.Take());
		}
	}

	public class BodyOp : Op
	{
		public override string Type { get { return "body"; } }
		public override int Order { get { return 31; } }

		public override object Create(Rt rt, Rec r)
		{
			var go = rt.GoOf(r.Ent);
			string mode = r.Str("mode", "dynamic");
			if (mode == "static") { go.isStatic = false; return null; }
			var rb = go.GetComponent<Rigidbody>() ?? go.AddComponent<Rigidbody>();
			Apply(r, rb, mode);
			if (mode == "dynamic")
			{
				// simulated in world space, apart from its parent's transform for as long as the body exists (2.2.2)
				go.transform.SetParent(null, true);
				rt.Dynamic[r.Ent.Key] = rb;
			}
			return rb;
		}

		static void Apply(Rec r, Rigidbody rb, string mode)
		{
			rb.mass = (float)Math.Max(0.0001, r.Num("mass", 1));
			rb.linearDamping = (float)r.Num("damping", 0);
			rb.angularDamping = (float)r.Num("angularDamping", 0.05);
			rb.useGravity = r.Num("gravity", 1) != 0;
			rb.isKinematic = mode == "kinematic";
			rb.collisionDetectionMode = mode == "dynamic" ? CollisionDetectionMode.ContinuousDynamic : CollisionDetectionMode.Discrete;
			rb.sleepThreshold = r.Bool("sleep", true) ? 0.005f : 0f;
			var fr = J.Obj(r.Data, "freeze");
			RigidbodyConstraints k = RigidbodyConstraints.None;
			if (fr != null)
			{
				var p = J.L(J.Get(fr, "position")); var q = J.L(J.Get(fr, "rotation"));
				if (p != null) { if (p[0] is bool a && a) k |= RigidbodyConstraints.FreezePositionX; if (p[1] is bool b && b) k |= RigidbodyConstraints.FreezePositionY; if (p[2] is bool c && c) k |= RigidbodyConstraints.FreezePositionZ; }
				if (q != null) { if (q[0] is bool a && a) k |= RigidbodyConstraints.FreezeRotationX; if (q[1] is bool b && b) k |= RigidbodyConstraints.FreezeRotationY; if (q[2] is bool c && c) k |= RigidbodyConstraints.FreezeRotationZ; }
			}
			rb.constraints = k;
		}

		public override void Change(Rt rt, Rec r, Inst i)
		{
			var rb = i.Obj as Rigidbody;
			if (rb != null && r.Str("mode", "dynamic") != "static") Apply(r, rb, r.Str("mode", "dynamic"));
			else { Destroy(rt, i); i.Obj = Create(rt, r); }
		}

		public override void Destroy(Rt rt, Inst i)
		{
			var rb = i.Obj as Rigidbody;
			rt.Dynamic.Remove(i.Rec.Ent.Key);
			if (rb != null) UnityEngine.Object.Destroy(rb);
		}

		public override void Update(Rt rt, Rec r, Inst i)
		{
			var rb = i.Obj as Rigidbody;
			if (rb == null) return;
			bool consumed = false;
			var imp = J.Vec3(r.Data, "impulse", null);
			if (imp != null) { rb.AddForce(Cv.P(imp), ForceMode.Impulse); r.Data.Remove("impulse"); consumed = true; }
			var tq = J.Vec3(r.Data, "torque", null);
			if (tq != null) { rb.AddTorque(Cv.P(tq) * -1f, ForceMode.Impulse); r.Data.Remove("torque"); consumed = true; }
			var tp = J.Obj(r.Data, "teleport");
			if (tp != null)
			{
				var p = J.Vec3(tp, "position", null);
				if (p != null) { rb.position = Cv.P(p); rb.transform.position = rb.position; }
				if (J.Has(tp, "rotation")) { rb.rotation = Cv.Q(J.Get(tp, "rotation")); rb.transform.rotation = rb.rotation; }
				rb.linearVelocity = Vector3.zero; rb.angularVelocity = Vector3.zero;
				r.Data.Remove("teleport"); consumed = true;
				Physics.SyncTransforms();
			}
			if (consumed) i.Sig = Json.Write(r.Data);
			var v = J.Vec3(r.Data, "velocity", null);
			if (v != null && !rb.isKinematic)
			{
				var cur = rb.linearVelocity; var want = Cv.P(v);
				var l = J.L(J.Get(r.Data, "velocity"));
				rb.linearVelocity = new Vector3(l[0] != null ? want.x : cur.x, l[1] != null ? want.y : cur.y, l[2] != null ? want.z : cur.z);
			}
			r.Set("velocity", J.Arr(Cv.P(rb.linearVelocity)));
			r.Set("angular", J.Arr(Cv.P(rb.angularVelocity) ));
			r.Set("sleeping", rb.IsSleeping());
			var ac = rb.GetComponent<AceContacts>();
			r.Set("grounded", ac != null && ac.Grounded);
		}
	}

	public class JointOp : Op
	{
		public override string Type { get { return "joint"; } }
		public override int Order { get { return 32; } }

		public override object Create(Rt rt, Rec r)
		{
			var go = rt.GoOf(r.Ent);
			var rb = go.GetComponent<Rigidbody>();
			if (rb == null) { r.Set("error", "a joint needs a body"); return null; }
			var target = rt.EntityByPath(J.Get(r.Data, "target"));
			string type = r.Str("type", "fixed");
			var anchor = Cv.P(J.Vec3(r.Data, "anchor", new double[] { 0, 0, 0 }));
			var tanchor = Cv.P(J.Vec3(r.Data, "targetAnchor", new double[] { 0, 0, 0 }));
			Rigidbody other = target != null && target.Go != null ? target.Go.GetComponent<Rigidbody>() : null;
			Vector3 world = target != null && target.Go != null ? target.Go.transform.TransformPoint(tanchor) : tanchor;
			Joint j;
			var lim = J.Vec(J.Get(r.Data, "limits"), 2);
			if (type == "hinge")
			{
				var h = go.AddComponent<HingeJoint>();
				var ax = Cv.P(J.Vec3(r.Data, "axis", new double[] { 0, 1, 0 }));
				h.axis = ax;
				if (lim != null) { h.useLimits = true; h.limits = new JointLimits { min = (float)(lim[0] * 180 / Math.PI), max = (float)(lim[1] * 180 / Math.PI) }; }
				j = h;
			}
			else if (type == "fixed") j = go.AddComponent<FixedJoint>();
			else
			{
				var s = go.AddComponent<SpringJoint>();
				if (type == "distance") { s.spring = 0; s.minDistance = lim != null ? (float)lim[0] : 0; s.maxDistance = lim != null ? (float)lim[1] : (float)r.Num("distance", 1); }
				else { s.spring = (float)r.Num("stiffness", 10); s.damper = (float)r.Num("damping", 0.5); s.minDistance = 0; s.maxDistance = 0; }
				if (type == "distance") { s.spring = 50; s.damper = 5; }
				j = s;
			}
			j.autoConfigureConnectedAnchor = false;
			j.anchor = anchor;
			j.connectedBody = other;
			j.connectedAnchor = other != null ? tanchor : world;
			j.enableCollision = false;
			r.Set("loaded", true);
			return j;
		}
		public override void Destroy(Rt rt, Inst i) { var j = i.Obj as Joint; if (j != null) UnityEngine.Object.Destroy(j); }
	}

	// ============================================================ the character: asked for a velocity, it answers where it got to

	public class CharObj { public CharacterController C; public string DataPos; public Vector3 Moved; public bool Grounded; }

	public class CharacterOp : Op
	{
		public override string Type { get { return "character"; } }
		public override int Order { get { return 40; } }

		public override object Create(Rt rt, Rec r)
		{
			var go = rt.GoOf(r.Ent);
			var c = go.AddComponent<CharacterController>();
			Shape(r, c);
			var o = new CharObj { C = c, DataPos = Json.Write(J.Get(r.Ent.Data, "position")) };
			r.Set("available", true); r.Set("settled", true); r.Set("pending", 0.0); r.Set("support", "unsupported"); r.Set("grounded", false);
			return o;
		}
		static void Shape(Rec r, CharacterController c)
		{
			c.radius = (float)r.Num("radius", 0.55);
			c.height = (float)Math.Max(r.Num("height", 1.8), c.radius * 2 + 0.01);
			c.center = new Vector3(0, c.height / 2, 0);
			c.slopeLimit = (float)(Math.Acos(Math.Min(1, Math.Max(0, r.Num("slope", 0.2)))) * 180 / Math.PI);
			c.stepOffset = 0.35f; c.skinWidth = 0.03f; c.minMoveDistance = 0;
		}
		public override void Change(Rt rt, Rec r, Inst i) { Shape(r, ((CharObj)i.Obj).C); }
		public override void Destroy(Rt rt, Inst i) { var o = i.Obj as CharObj; if (o != null) UnityEngine.Object.Destroy(o.C); }

		public override void Update(Rt rt, Rec r, Inst i)
		{
			var o = (CharObj)i.Obj;
			var c = o.C;
			string dp = Json.Write(J.Get(r.Ent.Data, "position"));
			if (dp != o.DataPos)
			{
				// the entity was put somewhere: that is a teleport (the position was written into the transform with the entity)
				o.DataPos = dp;
				c.enabled = false; c.enabled = true;
			}
			var v = J.Vec3(r.Data, "velocity", new double[] { 0, 0, 0 });
			var want = Cv.P(v);
			Physics.SyncTransforms();
			var before = c.transform.position;
			var flags = c.Move(want * (float)rt.Delta);
			bool grounded = c.isGrounded || (flags & CollisionFlags.Below) != 0;
			var moved = c.transform.position - before;
			r.Set("available", true);
			r.Set("position", J.Arr(Cv.P(c.transform.position)));
			r.Set("velocity", J.Arr(Cv.P(moved / (float)Math.Max(rt.Delta, 1e-4))));
			r.Set("grounded", grounded);
			r.Set("support", grounded ? "supported" : "unsupported");
			r.Set("normal", J.Arr(0, 1, 0));
			r.Set("settled", true);
			r.Set("pending", 0.0);
		}
	}

	/// <summary>Something that moves, which the character cannot pass.</summary>
	public class ObstacleOp : Op
	{
		public override string Type { get { return "obstacle"; } }
		public override int Order { get { return 41; } }
		public override object Create(Rt rt, Rec r)
		{
			var go = rt.GoOf(r.Ent);
			Collider c;
			var off = Cv.P(J.Vec3(r.Data, "offset", new double[] { 0, 0, 0 }));
			if (r.Str("shape", "sphere") == "capsule")
			{
				var k = go.AddComponent<CapsuleCollider>(); k.radius = (float)r.Num("radius", 0.5); k.height = (float)r.Num("height", 1.8); k.center = off + new Vector3(0, k.height / 2, 0); c = k;
			}
			else { var k = go.AddComponent<SphereCollider>(); k.radius = (float)r.Num("radius", 0.5); k.center = off; c = k; }
			return c;
		}
		public override void Destroy(Rt rt, Inst i) { var c = i.Obj as Collider; if (c != null) UnityEngine.Object.Destroy(c); }
	}

	// ============================================================ queries

	public class QueryOp : Op
	{
		public override string Type { get { return "query"; } }
		public override int Order { get { return 50; } }
		public override object Create(Rt rt, Rec r) { r.Set("hits", new List<object>()); return null; }
		public override void Change(Rt rt, Rec r, Inst i) { Run(rt, r, true); }
		public override void Update(Rt rt, Rec r, Inst i)
		{
			if (!i.Seen2) { i.Seen2 = true; Run(rt, r, true); return; }
			if (r.Bool("continuous", false)) Run(rt, r, false);
		}

		void Run(Rt rt, Rec r, bool force)
		{
			bool continuous = r.Bool("continuous", false);
			int every = (int)Math.Max(1, r.Num("every", 1));
			if (!force && continuous && every > 1 && (rt.Frame + Math.Abs(r.Key.GetHashCode())) % every != 0) return;
			Physics.SyncTransforms();
			var hits = new List<object>();
			var go = rt.GoOf(r.Ent);
			string type = r.Str("type", "ray");
			var tags = J.StrList(J.Get(r.Data, "tags"));
			int limit = r.Has("limit") ? (int)r.Num("limit", 1) : 1;
			double dist = r.Num("distance", 1000);
			Vector3 origin = go.transform.position + Cv.P(J.Vec3(r.Data, "offset", new double[] { 0, 0, 0 }));
			if (r.Has("origin")) origin = Cv.P(J.Vec3(r.Data, "origin", new double[] { 0, 0, 0 })) + Cv.P(J.Vec3(r.Data, "offset", new double[] { 0, 0, 0 }));
			Vector3 dir = Cv.P(J.Vec3(r.Data, "direction", new double[] { 0, 0, -1 })).normalized;
			var shape = J.Obj(r.Data, "shape");
			float radius = (float)(shape != null ? (J.Get(shape, "size") is double sd ? sd : (J.Vec(J.Get(shape, "size"), 3) ?? new double[] { 0.5 })[0]) : 0.5);
			var seen = new HashSet<string>();
			Func<Collider, Ent> owner = c => { var e = rt.EntityOf(c.gameObject); if (e == null) return null; if (!r.Bool("self", false) && (e.Key == r.Ent.Key || e.Key.StartsWith(r.Ent.Key + "."))) return null; if (tags.Count > 0 && !tags.Exists(t => e.Tags.Contains(t))) return null; return e; };
			if (type == "overlap")
			{
				foreach (var c in Physics.OverlapSphere(origin, radius, ~0, QueryTriggerInteraction.Collide))
				{
					var e = owner(c);
					if (e == null || seen.Contains(e.Key)) continue;
					if (!r.Bool("self", false) && (e.Key == r.Ent.Key || e.Key.StartsWith(r.Ent.Key + "."))) continue;
					Vector3 p = Closest(c, origin);
					var n = origin - p; float d = n.magnitude; n = d > 1e-5f ? n / d : Vector3.up;
					seen.Add(e.Key);
					hits.Add(Hit(e, p, n, d));
				}
				hits.Sort((a, b) => J.Num(a, "distance", 0).CompareTo(J.Num(b, "distance", 0)));
			}
			else
			{
				RaycastHit[] all;
				if (type == "pick")
				{
					var sc = J.Vec(J.Get(r.Data, "screen"), 2) ?? new double[] { 0.5, 0.5 };
					all = rt.MainCamera != null ? Physics.RaycastAll(rt.MainCamera.ViewportPointToRay(new Vector3((float)sc[0], (float)sc[1], 0)), (float)dist, ~0, QueryTriggerInteraction.Collide) : new RaycastHit[0];
				}
				else if (type == "shape") all = Physics.SphereCastAll(origin, radius, dir, (float)dist, ~0, QueryTriggerInteraction.Collide);
				else all = Physics.RaycastAll(origin, dir, (float)dist, ~0, QueryTriggerInteraction.Collide);
				Array.Sort(all, (a, b) => a.distance.CompareTo(b.distance));
				foreach (var h in all)
				{
					var e = owner(h.collider);
					if (e == null) continue;
					hits.Add(Hit(e, h.point, h.normal, h.distance));
					if (limit > 0 && hits.Count >= limit) break;
				}
			}
			if (limit > 0 && hits.Count > limit) hits.RemoveRange(limit, hits.Count - limit);
			r.Set("hits", hits);
		}

		static Vector3 Closest(Collider c, Vector3 p)
		{
			var mc = c as MeshCollider;
			if (mc != null && !mc.convex) return c.bounds.ClosestPoint(p);
			return c.ClosestPoint(p);
		}

		static object Hit(Ent e, Vector3 point, Vector3 normal, float distance)
		{
			return new Dictionary<string, object> { { "target", J.Strs(e.Path) }, { "point", J.Arr(Cv.P(point)) }, { "normal", J.Arr(Cv.P(normal)) }, { "distance", (double)distance } };
		}
	}
}
