// Copyright BLACK MERIDIAN. All rights reserved.

#include "BMTypes.h"

namespace BMTypes
{
	EBMActionType ParseActionType(FName Type)
	{
		// FName equality is case-insensitive, so "setFlag" == "setflag".
		static const TMap<FName, EBMActionType> Map = {
			{ FName(TEXT("dialogue")), EBMActionType::Dialogue },
			{ FName(TEXT("wait")), EBMActionType::Wait },
			{ FName(TEXT("spawn")), EBMActionType::Spawn },
			{ FName(TEXT("wave")), EBMActionType::Wave },
			{ FName(TEXT("objective")), EBMActionType::Objective },
			{ FName(TEXT("setFlag")), EBMActionType::SetFlag },
			{ FName(TEXT("checkpoint")), EBMActionType::Checkpoint },
			{ FName(TEXT("music")), EBMActionType::Music },
			{ FName(TEXT("cinematic")), EBMActionType::Cinematic },
			{ FName(TEXT("explosion")), EBMActionType::Explosion },
			{ FName(TEXT("alert")), EBMActionType::Alert },
			{ FName(TEXT("enableInteract")), EBMActionType::EnableInteract },
			{ FName(TEXT("giveAmmo")), EBMActionType::GiveAmmo },
			{ FName(TEXT("giveWeapon")), EBMActionType::GiveWeapon },
			{ FName(TEXT("caption")), EBMActionType::Caption },
			{ FName(TEXT("shake")), EBMActionType::Shake },
			{ FName(TEXT("complete")), EBMActionType::Complete },
			{ FName(TEXT("fail")), EBMActionType::Fail },
		};
		const EBMActionType* Found = Map.Find(Type);
		return Found ? *Found : EBMActionType::Unknown;
	}

	EBMConditionType ParseConditionType(FName Type)
	{
		static const TMap<FName, EBMConditionType> Map = {
			{ FName(TEXT("reachMarker")), EBMConditionType::ReachMarker },
			{ FName(TEXT("killAll")), EBMConditionType::KillAll },
			{ FName(TEXT("killCount")), EBMConditionType::KillCount },
			{ FName(TEXT("interact")), EBMConditionType::Interact },
			{ FName(TEXT("flag")), EBMConditionType::Flag },
			{ FName(TEXT("timer")), EBMConditionType::Timer },
			{ FName(TEXT("survive")), EBMConditionType::Survive },
			{ FName(TEXT("dialogueDone")), EBMConditionType::DialogueDone },
			{ FName(TEXT("all")), EBMConditionType::All },
			{ FName(TEXT("any")), EBMConditionType::Any },
		};
		const EBMConditionType* Found = Map.Find(Type);
		return Found ? *Found : EBMConditionType::Unknown;
	}

	EBMInteractKind ParseInteractKind(FName Kind)
	{
		if (Kind == TEXT("hack")) return EBMInteractKind::Hack;
		if (Kind == TEXT("plant")) return EBMInteractKind::Plant;
		if (Kind == TEXT("rescue")) return EBMInteractKind::Rescue;
		return EBMInteractKind::Use;
	}

	FName InteractKindToName(EBMInteractKind Kind)
	{
		switch (Kind)
		{
		case EBMInteractKind::Hack: return FName(TEXT("hack"));
		case EBMInteractKind::Plant: return FName(TEXT("plant"));
		case EBMInteractKind::Rescue: return FName(TEXT("rescue"));
		default: return FName(TEXT("use"));
		}
	}
}
