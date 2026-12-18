// Copyright BLACK MERIDIAN. All rights reserved.

using UnrealBuildTool;

public class BlackMeridian : ModuleRules
{
	public BlackMeridian(ReadOnlyTargetRules Target) : base(Target)
	{
		PCHUsage = PCHUsageMode.UseExplicitOrSharedPCHs;

		PublicDependencyModuleNames.AddRange(new string[]
		{
			"Core",
			"CoreUObject",
			"Engine",
			"InputCore",
			"EnhancedInput",
			"UMG",
			"AIModule",
			"GameplayTags",
			"DeveloperSettings"
		});

		// ParamsJson / CompleteJson / FailIfJson columns are parsed at mission load.
		PrivateDependencyModuleNames.Add("Json");

		// FSlateColor / text widgets used by UBMSubtitleWidget.
		PrivateDependencyModuleNames.AddRange(new string[]
		{
			"Slate",
			"SlateCore"
		});
	}
}
