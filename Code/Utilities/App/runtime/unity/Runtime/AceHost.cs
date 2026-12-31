// ACE Liberty on Unity: the host. It makes the runtime when a player starts, from a game file named on the command line
// (-ace-game <path>) or kept with the player (StreamingAssets/ace/game.json), and, if asked (-ace-drive <path>), runs a script of steps against it.
using System;
using System.Collections.Generic;
using System.IO;
using UnityEngine;

namespace Ace
{
	public static class Host
	{
		[RuntimeInitializeOnLoadMethod(RuntimeInitializeLoadType.AfterSceneLoad)]
		static void Start()
		{
			string game = Arg("-ace-game");
			if (game == null) { string k = Path.Combine(Application.streamingAssetsPath, "ace", "game.json"); if (File.Exists(k)) game = k; }
			if (game == null) return;
			var go = new GameObject("ace");
			UnityEngine.Object.DontDestroyOnLoad(go);
			var rt = go.AddComponent<Rt>();
			string store = Arg("-ace-storage"); if (store != null) rt.StorageDir = Path.GetFullPath(store);
			rt.Load(Path.GetFullPath(game));
			string drive = Arg("-ace-drive");
			if (drive != null) { var d = go.AddComponent<Drive>(); d.Rt = rt; d.Begin(Path.GetFullPath(drive)); }
			Application.targetFrameRate = 60;
		}

		public static string Arg(string name)
		{
			var a = Environment.GetCommandLineArgs();
			for (int i = 0; i < a.Length - 1; i++) if (a[i] == name) return a[i + 1];
			return null;
		}
	}

	/// <summary>
	/// A script of steps for a test: [{ "wait": seconds }, { "set": entity, "data": {...} }, { "key": code, "for": seconds },
	/// { "dump": [entity ...], "label": name }, { "quit": true }]. Each dump is added to the output file as the run goes on.
	/// </summary>
	public class Drive : MonoBehaviour
	{
		public Rt Rt;
		List<object> steps;
		int at = -1;
		double until;
		string outPath;
		readonly List<object> dumps = new List<object>();
		readonly List<object> keysDown = new List<object>();
		double started;

		public void Begin(string path)
		{
			var spec = (Dictionary<string, object>)Json.Parse(File.ReadAllText(path));
			steps = J.L(J.Get(spec, "steps"));
			outPath = Path.GetFullPath(J.Str(spec, "out", "ace-drive-out.json"));
			started = Time.realtimeSinceStartupAsDouble;
			Debug.Log("[ace] drive: " + steps.Count + " steps");
		}

		void LateUpdate()
		{
			if (steps == null || Rt.Frame < 3) return;
			while (true)
			{
				if (at >= 0 && Rt.Elapsed < until) return;
				at++;
				if (at >= steps.Count) { Finish(); return; }
				var s = (Dictionary<string, object>)steps[at];
				if (J.Has(s, "wait")) { until = Rt.Elapsed + J.Num(s, "wait", 0); continue; }
				if (J.Has(s, "set"))
				{
					var e = Rt.EntByKey.ContainsKey(J.Str(s, "set", "")) ? Rt.EntByKey[J.Str(s, "set", "")] : null;
					if (e == null) Debug.LogWarning("[ace] drive: no entity " + J.Str(s, "set", ""));
					else { J.MergeStructural = false; J.Merge(e.Data, (Dictionary<string, object>)J.Clone(J.Get(s, "data"))); if (J.MergeStructural) Rt.NeedCollect = true; }
					continue;
				}
				if (J.Has(s, "key"))
				{
					string code = J.Str(s, "key", "");
					Rt.Virtual.Add(code);
					double len = J.Num(s, "for", 0.1);
					StartCoroutine(Release(code, len));
					continue;
				}
				if (J.Has(s, "dump"))
				{
					var one = new Dictionary<string, object> { { "label", J.Str(s, "label", "") }, { "frame", (double)Rt.Frame }, { "elapsed", Rt.Elapsed } };
					var es = new Dictionary<string, object>();
					foreach (var k in J.StrList(J.Get(s, "dump")))
						if (Rt.EntByKey.ContainsKey(k)) es[k] = J.Clone(Rt.EntByKey[k].Pkg);
						else if (k == "engine") es[k] = J.Clone(J.Obj(J.Obj(Rt.Root, "packages"), "engine"));       // (the reserved entity is not one of the document's own)
					one["entities"] = es;
					one["errors"] = J.Strs(Rt.Errors);
					dumps.Add(one);
					continue;
				}
				if (J.Has(s, "shot")) { ScreenCapture.CaptureScreenshot(J.Str(s, "shot", "shot.png")); continue; }
				if (J.Has(s, "quit")) { Finish(); return; }
			}
		}

		System.Collections.IEnumerator Release(string code, double len)
		{
			double end = Rt.Elapsed + len;
			while (Rt.Elapsed < end) yield return null;
			yield return null;
			Rt.Virtual.Remove(code);
		}

		void Finish()
		{
			steps = null;
			var o = new Dictionary<string, object> { { "dumps", dumps }, { "frames", (double)Rt.Frame }, { "seconds", Time.realtimeSinceStartupAsDouble - started } };
			var prof = new Dictionary<string, object>(); foreach (var kv in Rt.Prof) prof[kv.Key] = kv.Value; o["profileMs"] = prof;
			if (Rt.FrameMs.Count > 0)
			{
				var sorted = new List<float>(Rt.FrameMs); sorted.Sort();
				int over = 0; foreach (var m in sorted) if (m > 25f) over++;
				o["frameMs"] = new Dictionary<string, object> { { "frames", (double)sorted.Count }, { "median", (double)sorted[sorted.Count / 2] }, { "p99", (double)sorted[(int)(sorted.Count * 0.99)] }, { "max", (double)sorted[sorted.Count - 1] }, { "over25ms", (double)over } };
			}
			File.WriteAllText(outPath, Json.Write(o));
			Debug.Log("[ace] drive done: " + outPath);
			Application.Quit(0);
		}
	}
}
