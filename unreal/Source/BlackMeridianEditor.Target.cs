// Copyright BLACK MERIDIAN. All rights reserved.

using UnrealBuildTool;
using System.Collections.Generic;

public class BlackMeridianEditorTarget : TargetRules
{
	public BlackMeridianEditorTarget(TargetInfo Target) : base(Target)
	{
		Type = TargetType.Editor;
		DefaultBuildSettings = BuildSettingsVersion.V5;
		IncludeOrderVersion = EngineIncludeOrderVersion.Unreal5_4;
		ExtraModuleNames.Add("BlackMeridian");
	}
}
