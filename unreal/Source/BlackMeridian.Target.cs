// Copyright BLACK MERIDIAN. All rights reserved.

using UnrealBuildTool;
using System.Collections.Generic;

public class BlackMeridianTarget : TargetRules
{
	public BlackMeridianTarget(TargetInfo Target) : base(Target)
	{
		Type = TargetType.Game;
		DefaultBuildSettings = BuildSettingsVersion.V5;
		IncludeOrderVersion = EngineIncludeOrderVersion.Unreal5_4;
		ExtraModuleNames.Add("BlackMeridian");
	}
}
