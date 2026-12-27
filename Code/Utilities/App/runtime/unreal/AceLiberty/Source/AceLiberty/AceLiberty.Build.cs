using System.IO;
using UnrealBuildTool;

public class AceLiberty : ModuleRules
{
	public AceLiberty(ReadOnlyTargetRules Target) : base(Target)
	{
		PCHUsage = PCHUsageMode.UseExplicitOrSharedPCHs;
		PublicDependencyModuleNames.AddRange(new string[] { "Core", "CoreUObject", "Engine", "InputCore", "Json", "HTTP", "ProceduralMeshComponent", "PhysicsCore", "ImageWrapper", "RenderCore", "Slate", "SlateCore", "Media", "MediaAssets" });
		// models are read by glTFRuntime when it is a plugin beside this one
		bool gltf = Directory.Exists(Path.GetFullPath(Path.Combine(PluginDirectory, "..", "glTFRuntime")));
		if (gltf) PrivateDependencyModuleNames.Add("glTFRuntime");
		PublicDefinitions.Add("ACE_GLTF=" + (gltf ? "1" : "0"));
		string tp = Path.GetFullPath(Path.Combine(ModuleDirectory, "..", "ThirdParty", "quickjs"));
		PrivateIncludePaths.Add(Path.Combine(tp, "include"));
		PublicAdditionalLibraries.Add(Path.Combine(tp, "lib", "Win64", "qjs.lib"));
	}
}
