using System.IO;
using UnrealBuildTool;

public class AceLiberty : ModuleRules
{
	public AceLiberty(ReadOnlyTargetRules Target) : base(Target)
	{
		PCHUsage = PCHUsageMode.UseExplicitOrSharedPCHs;
		PublicDependencyModuleNames.AddRange(new string[] { "Core", "CoreUObject", "Engine", "InputCore", "Json", "HTTP", "ProceduralMeshComponent", "PhysicsCore", "ImageWrapper", "RenderCore", "Slate", "SlateCore" });
		string tp = Path.GetFullPath(Path.Combine(ModuleDirectory, "..", "ThirdParty", "quickjs"));
		PrivateIncludePaths.Add(Path.Combine(tp, "include"));
		PublicAdditionalLibraries.Add(Path.Combine(tp, "lib", "Win64", "qjs.lib"));
	}
}
