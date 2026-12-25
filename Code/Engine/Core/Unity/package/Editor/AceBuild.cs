// ACE Liberty on Unity: a headless build. Run by the exporter as
//   Unity -batchmode -nographics -quit -projectPath <project> -executeMethod Ace.Editor.AceBuild.Windows -aceOut <exe>
// It makes one empty scene (the runtime makes the world from the document), and builds a Windows player from it.
#if UNITY_EDITOR
using System;
using System.IO;
using UnityEditor;
using UnityEditor.Build.Reporting;
using UnityEditor.SceneManagement;
using UnityEngine;
using UnityEngine.SceneManagement;

namespace Ace.Editor
{
	public static class AceBuild
	{
		static string Arg(string name)
		{
			var a = Environment.GetCommandLineArgs();
			for (int i = 0; i < a.Length - 1; i++) if (a[i] == name) return a[i + 1];
			return null;
		}

		/// <summary>The runtime finds its shaders by name, and a build keeps only those it is told of: these are always kept.</summary>
		static void Shaders()
		{
			var gs = AssetDatabase.LoadAssetAtPath<UnityEngine.Object>("ProjectSettings/GraphicsSettings.asset");
			var so = new SerializedObject(gs);
			var list = so.FindProperty("m_AlwaysIncludedShaders");
			foreach (var n in new[] { "Standard", "Sprites/Default", "Unlit/Texture", "Unlit/Color", "Skybox/Cubemap", "Legacy Shaders/Particles/Additive", "Legacy Shaders/Particles/Alpha Blended", "Legacy Shaders/Diffuse", "Nature/Terrain/Standard", "Shader Graphs/glTF-pbrMetallicRoughness", "Shader Graphs/glTF-unlit", "Shader Graphs/glTF-pbrSpecularGlossiness", "glTF/PbrMetallicRoughness", "glTF/Unlit", "glTF/PbrSpecularGlossiness" })
			{
				var sh = Shader.Find(n);
				if (sh == null) { Debug.LogWarning("[ace] no shader " + n); continue; }
				bool have = false;
				for (int i = 0; i < list.arraySize; i++) if (list.GetArrayElementAtIndex(i).objectReferenceValue == sh) have = true;
				if (have) continue;
				list.arraySize++;
				list.GetArrayElementAtIndex(list.arraySize - 1).objectReferenceValue = sh;
			}
			// fog is turned on by the document at run time, so no kind of fog may be stripped
			foreach (var kv in new[] { ("m_FogStripping", 1), ("m_FogKeepLinear", 1), ("m_FogKeepExp", 1), ("m_FogKeepExp2", 1) })
			{
				var fp = so.FindProperty(kv.Item1);
				if (fp != null) fp.intValue = kv.Item2; else Debug.LogWarning("[ace] no graphics setting " + kv.Item1);
			}
			so.ApplyModifiedProperties();
			// the runtime turns keywords on at run time (a normal map, an emission, a blend): a build keeps only the variants some material in it uses, so one of each is kept
			Directory.CreateDirectory("Assets/Resources/AceVariants");
			var std = Shader.Find("Standard");
			int made = 0;
			foreach (var mode in new[] { "", "_ALPHABLEND_ON", "_ALPHATEST_ON" })
				for (int bits = 0; bits < 4; bits++)
				{
					var m = new Material(std);
					if (mode != "") m.EnableKeyword(mode);
					if ((bits & 1) != 0) m.EnableKeyword("_NORMALMAP");
					if ((bits & 2) != 0) m.EnableKeyword("_EMISSION");
					AssetDatabase.CreateAsset(m, "Assets/Resources/AceVariants/std" + (made++) + ".mat");
				}
			var t = Shader.Find("Nature/Terrain/Standard");
			if (t != null) AssetDatabase.CreateAsset(new Material(t), "Assets/Resources/AceVariants/terrain.mat");
			AssetDatabase.SaveAssets();
		}

		public static void Windows()
		{
			string outPath = Arg("-aceOut") ?? "Build/ace.exe";
			Directory.CreateDirectory("Assets/Scenes");
			var scene = EditorSceneManager.NewScene(NewSceneSetup.EmptyScene, NewSceneMode.Single);
			EditorSceneManager.SaveScene(scene, "Assets/Scenes/Ace.unity");
			Shaders();
			PlayerSettings.defaultScreenWidth = 1280; PlayerSettings.defaultScreenHeight = 720;
			PlayerSettings.fullScreenMode = FullScreenMode.Windowed;
			PlayerSettings.runInBackground = true;
			PlayerSettings.SetScriptingBackend(UnityEditor.Build.NamedBuildTarget.Standalone, ScriptingImplementation.Mono2x);
			var opts = new BuildPlayerOptions { scenes = new[] { "Assets/Scenes/Ace.unity" }, locationPathName = outPath, target = BuildTarget.StandaloneWindows64, options = BuildOptions.None };
			var report = BuildPipeline.BuildPlayer(opts);
			Debug.Log("[ace] build " + report.summary.result + " " + report.summary.totalSize + " bytes, " + report.summary.totalErrors + " errors");
			EditorApplication.Exit(report.summary.result == BuildResult.Succeeded ? 0 : 1);
		}
	}
}
#endif
