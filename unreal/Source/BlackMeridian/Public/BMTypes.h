// Copyright BLACK MERIDIAN. All rights reserved.
//
// DataTable row structs + shared enums. Property names are the EXACT column names written by
// unreal/Tools/export.mjs (see unreal/Content/Data/README.md — authoritative). Do not rename
// a property without changing the exporter: DataTable import matches columns by name.
// Typed position/size columns are already Unreal units (cm, Z-up, UE yaw degrees);
// *Json columns hold raw web-game data (metres, radians, Y-up).

#pragma once

#include "CoreMinimal.h"
#include "Engine/DataTable.h"
#include "BMTypes.generated.h"

class USoundBase;

// =====================================================================================
// Enums
// =====================================================================================

/** Mission action types (CONTRACTS.md §MissionDef Actions). Parsed from FBMMissionActionRow::ActionType. */
UENUM(BlueprintType)
enum class EBMActionType : uint8
{
	Unknown,
	Dialogue,
	Wait,
	Spawn,
	Wave,
	Objective,
	SetFlag,
	Checkpoint,
	Music,
	Cinematic,
	Explosion,
	Alert,
	EnableInteract,
	GiveAmmo,
	GiveWeapon,
	Caption,
	Shake,
	Complete,
	Fail
};

/** Mission condition types (CONTRACTS.md §MissionDef Conditions). Parsed from CompleteJson / FailIfJson "type". */
UENUM(BlueprintType)
enum class EBMConditionType : uint8
{
	Unknown,
	ReachMarker,
	KillAll,
	KillCount,
	Interact,
	Flag,
	Timer,
	Survive,
	DialogueDone,
	All,
	Any
};

UENUM(BlueprintType)
enum class EBMObjectiveStatus : uint8
{
	Active,
	Completed,
	Failed,
	/** Optional step the player moved past. */
	Skipped
};

UENUM(BlueprintType)
enum class EBMInteractKind : uint8
{
	Hack,
	Plant,
	Rescue,
	Use
};

namespace BMTypes
{
	/** "spawn" -> EBMActionType::Spawn (FName compare is case-insensitive). Unknown for anything else. */
	BLACKMERIDIAN_API EBMActionType ParseActionType(FName Type);
	BLACKMERIDIAN_API EBMConditionType ParseConditionType(FName Type);
	BLACKMERIDIAN_API EBMInteractKind ParseInteractKind(FName Kind);
	BLACKMERIDIAN_API FName InteractKindToName(EBMInteractKind Kind);
}

// =====================================================================================
// Campaign tables
// =====================================================================================

/** DT_Missions — row = mission id (m01_silent_tide). */
USTRUCT(BlueprintType)
struct BLACKMERIDIAN_API FBMMissionRow : public FTableRowBase
{
	GENERATED_BODY()

	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Mission") int32 Order = 0;
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Mission") int32 Act = 1;
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Mission") FText ActTitle;
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Mission") FText Title;
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Mission") FText Location;
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Mission") FText Dateline;
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Mission") FName LevelId;
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Mission") FName TimeOfDay;
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Mission") FName Weather;
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Mission") FName PlayerStart;
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Loadout") FName Primary;
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Loadout") FName Secondary;
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Loadout") int32 Frags = 0;
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Loadout") int32 Flashes = 0;
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Briefing") TArray<FString> Intel;
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Briefing") TArray<FString> BriefingObjectives;
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Mission") int32 StepCount = 0;
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Mission") FString ExtraJson;
};

/** DT_MissionSteps — row = <mission>__<stepId>. */
USTRUCT(BlueprintType)
struct BLACKMERIDIAN_API FBMMissionStepRow : public FTableRowBase
{
	GENERATED_BODY()

	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Step") FName Mission;
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Step") int32 Order = 0;
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Step") FName StepId;
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Step") FText Objective;
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Step") FName Marker;
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Step") bool bOptional = false;
	/** Seconds; 0 = none. */
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Step") float TimeLimit = 0.f;
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Step") FText FailReason;
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Step") FName CompleteType;
	/** Full Condition JSON in game units, e.g. {"type":"reachMarker","marker":"extract","radius":5}. */
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Step") FString CompleteJson;
	/** Condition JSON or empty. */
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Step") FString FailIfJson;
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Step") FString ExtraJson;
};

/** DT_MissionActions — row = <mission>__<step or _mission>__<phase>__NNN. */
USTRUCT(BlueprintType)
struct BLACKMERIDIAN_API FBMMissionActionRow : public FTableRowBase
{
	GENERATED_BODY()

	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Action") FName Mission;
	/** None for mission-level lists (intro). */
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Action") FName Step;
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Action") int32 StepOrder = -1;
	/** intro / onStart / onComplete. */
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Action") FName Phase;
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Action") int32 Order = 0;
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Action") FName ActionType;
	/** Every action key except "type" (game units). Dialogue: "lines" replaced by "lineCount". */
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Action") FString ParamsJson;
};

/** DT_Dialogue — row = <mission>__D<NNNN>. */
USTRUCT(BlueprintType)
struct BLACKMERIDIAN_API FBMDialogueRow : public FTableRowBase
{
	GENERATED_BODY()

	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Dialogue") FName Mission;
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Dialogue") FName Step;
	/** briefing / intro / onStart / onComplete / outro / prologue / epilogue. */
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Dialogue") FName Phase;
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Dialogue") int32 Order = 0;
	/** Owning DT_MissionActions row (None for briefing/outro/prologue/epilogue). */
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Dialogue") FName ActionRow;
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Dialogue") int32 LineIndex = 0;
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Dialogue") FName Speaker;
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Dialogue") FText Text;
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Dialogue") float Duration = 0.f;
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Dialogue") bool bExplicitDuration = false;
	/** radio / local / cinematic (actions); briefing / debrief / narration (screens). */
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Dialogue") FName Channel;
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Dialogue") bool bWait = true;
};

/** Optional DT_DialogueAudio (not exported; filled by the audio team) — row = same name as the DT_Dialogue row. */
USTRUCT(BlueprintType)
struct BLACKMERIDIAN_API FBMDialogueAudioRow : public FTableRowBase
{
	GENERATED_BODY()

	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Dialogue") TSoftObjectPtr<USoundBase> Sound;
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Dialogue") float VolumeMultiplier = 1.f;
	/** If true the line lasts as long as the sound (never shorter than the row Duration). */
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Dialogue") bool bDurationFromSound = true;
};

/** DT_Characters — row = character id (okoro). */
USTRUCT(BlueprintType)
struct BLACKMERIDIAN_API FBMCharacterRow : public FTableRowBase
{
	GENERATED_BODY()

	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Character") FText DisplayName;
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Character") FText Callsign;
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Character") FText Role;
	/** #rrggbb subtitle colour. */
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Character") FString ColorHex;
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Character") float VoicePitch = 1.f;
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Character") float VoiceRate = 1.f;
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Character") FText Bio;
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Character") FString ExtraJson;
};

/** DT_Barks — row = <category>__<subcategory>__NN. */
USTRUCT(BlueprintType)
struct BLACKMERIDIAN_API FBMBarkRow : public FTableRowBase
{
	GENERATED_BODY()

	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Bark") FName Category;
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Bark") FName Subcategory;
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Bark") int32 Index = 0;
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Bark") FText Line;
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Bark") FName Speaker;
};

/** DT_Codex — row = codex id. */
USTRUCT(BlueprintType)
struct BLACKMERIDIAN_API FBMCodexRow : public FTableRowBase
{
	GENERATED_BODY()

	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Codex") int32 Order = 0;
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Codex") FText Title;
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Codex") FText Text;
	/** Mission id; None = unlocked from start. */
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Codex") FName UnlockAfter;
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Codex") FName Category;
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Codex") FString ExtraJson;
};

// =====================================================================================
// Gameplay tables
// =====================================================================================

/** DT_Weapons — row = rifle smg shotgun sniper lmg pistol. Distances in cm. */
USTRUCT(BlueprintType)
struct BLACKMERIDIAN_API FBMWeaponRow : public FTableRowBase
{
	GENERATED_BODY()

	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Weapon") FText DisplayName;
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Weapon") FName Slot;
	/** auto / semi / burst / bolt / pump. */
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Weapon") FName FireMode;
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Weapon") float Rpm = 600.f;
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Weapon") int32 Pellets = 1;
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Weapon") int32 MagSize = 30;
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Weapon") int32 ReserveMax = 210;
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Weapon") float ReloadTime = 2.f;
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Weapon") float ReloadEmptyTime = 2.5f;
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Weapon") float AdsTime = 0.2f;
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Weapon") float AdsFov = 55.f;
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Weapon") float HipSpread = 3.f;
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Weapon") float AdsSpread = 0.3f;
	/** cm. */
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Weapon") float Range = 30000.f;
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Weapon") float EquipTime = 0.5f;
	/** iron / reddot / holo / scope4x / scope8x. */
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Weapon") FName Scope;
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Weapon") FName Sound;
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Weapon") int32 TracerEvery = 3;
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Damage") float DamageBase = 30.f;
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Damage") float DamageHeadMult = 2.f;
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Damage") float DamageMin = 18.f;
	/** cm. */
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Damage") float DamageFalloffStart = 3000.f;
	/** cm. */
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Damage") float DamageFalloffEnd = 6000.f;
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Recoil") float RecoilVertical = 1.f;
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Recoil") float RecoilHorizontal = 0.4f;
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Recoil") float RecoilRecovery = 8.f;
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Weapon") FString ExtraJson;
};

/** DT_EnemyTypes — row = rifleman smg shotgunner heavy sniper officer. */
USTRUCT(BlueprintType)
struct BLACKMERIDIAN_API FBMEnemyTypeRow : public FTableRowBase
{
	GENERATED_BODY()

	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Enemy") FText DisplayName;
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Enemy") float Hp = 100.f;
	/** 0..1 damage reduction. */
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Enemy") float Armor = 0.f;
	/** cm/s — use for MaxWalkSpeed. */
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Enemy") float Speed = 320.f;
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Enemy") FName WeaponId;
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Enemy") float Accuracy = 0.35f;
	/** Seconds. */
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Enemy") float Reaction = 0.6f;
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Enemy") FString ExtraJson;
};

// =====================================================================================
// Level tables (cm, UE axes)
// =====================================================================================

/** DT_Levels — row = harbor town refinery mountain city facility. */
USTRUCT(BlueprintType)
struct BLACKMERIDIAN_API FBMLevelRow : public FTableRowBase
{
	GENERATED_BODY()

	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Level") FText DisplayName;
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Level") FName TimeOfDay;
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Level") FVector BoundsMin = FVector::ZeroVector;
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Level") FVector BoundsMax = FVector::ZeroVector;
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Level") FName GroundMaterial;
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Level") FString ExtraJson;
};

/** DT_LevelMarkers — row = <level>__<marker>. */
USTRUCT(BlueprintType)
struct BLACKMERIDIAN_API FBMLevelMarkerRow : public FTableRowBase
{
	GENERATED_BODY()

	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Marker") FName Level;
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Marker") FName MarkerName;
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Marker") float X = 0.f;
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Marker") float Y = 0.f;
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Marker") float Z = 0.f;
	/** UE degrees. */
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Marker") float Yaw = 0.f;
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Marker") FName SpawnGroup;
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Marker") int32 SpawnIndex = 0;

	FVector GetLocation() const { return FVector(X, Y, Z); }
	FRotator GetRotation() const { return FRotator(0.f, Yaw, 0.f); }
};

/** DT_LevelBlocks — row = <level>__B<NNNN>. */
USTRUCT(BlueprintType)
struct BLACKMERIDIAN_API FBMLevelBlockRow : public FTableRowBase
{
	GENERATED_BODY()

	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Block") FName Level;
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Block") int32 Index = 0;
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Block") FVector Center = FVector::ZeroVector;
	/** Half-size, cm. */
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Block") FVector Extent = FVector(50.f);
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Block") FName Material;
	/** Texture tile size in cm; 0 = default. */
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Block") float UvScale = 0.f;
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Block") bool bNoCollide = false;
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Block") bool bNoShadow = false;
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Block") bool bCollisionOnly = false;
};

/** DT_LevelProps — row = <level>__P<NNNN>. */
USTRUCT(BlueprintType)
struct BLACKMERIDIAN_API FBMLevelPropRow : public FTableRowBase
{
	GENERATED_BODY()

	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Prop") FName Level;
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Prop") int32 Index = 0;
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Prop") FName Kind;
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Prop") float X = 0.f;
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Prop") float Y = 0.f;
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Prop") float Z = 0.f;
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Prop") float Yaw = 0.f;
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Prop") float Scale = 1.f;
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Prop") bool bDynamic = false;
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Prop") FString ExtraJson;
};

/** DT_Interactables — row = <level>__<id>. */
USTRUCT(BlueprintType)
struct BLACKMERIDIAN_API FBMInteractableRow : public FTableRowBase
{
	GENERATED_BODY()

	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Interactable") FName Level;
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Interactable") FName InteractId;
	/** hack / plant / rescue / use. */
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Interactable") FName Kind;
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Interactable") FName Marker;
	/** Hold time, seconds. */
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Interactable") float Duration = 2.f;
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Interactable") FText Prompt;
	/** cm; 0 = system default. */
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Interactable") float Radius = 0.f;
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Interactable") float X = 0.f;
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Interactable") float Y = 0.f;
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Interactable") float Z = 0.f;
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Interactable") float Yaw = 0.f;
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Interactable") FString ExtraJson;
};

/** DT_Pickups — row = <level>__K<NNN>. */
USTRUCT(BlueprintType)
struct BLACKMERIDIAN_API FBMPickupRow : public FTableRowBase
{
	GENERATED_BODY()

	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Pickup") FName Level;
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Pickup") int32 Index = 0;
	/** ammo / health / armor / grenades / weapon. */
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Pickup") FName Kind;
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Pickup") FName Marker;
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Pickup") FName WeaponId;
	/** 0 = system default. */
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Pickup") float Amount = 0.f;
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Pickup") float X = 0.f;
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Pickup") float Y = 0.f;
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Pickup") float Z = 0.f;
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Pickup") FString ExtraJson;
};

/** DT_LevelLights — row = <level>__L<NN>. */
USTRUCT(BlueprintType)
struct BLACKMERIDIAN_API FBMLevelLightRow : public FTableRowBase
{
	GENERATED_BODY()

	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Light") FName Level;
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Light") int32 Index = 0;
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Light") float X = 0.f;
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Light") float Y = 0.f;
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Light") float Z = 0.f;
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Light") FString ColorHex;
	/** three.js intensity — retune in UE. */
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Light") float Intensity = 1.f;
	/** cm attenuation radius; 0 = infinite. */
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Light") float Distance = 0.f;
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Light") bool bCastShadow = false;
};

// =====================================================================================
// Runtime structs (not table rows)
// =====================================================================================

/** One objective as shown by the HUD (mirrors state.objectives[] in the web build). */
USTRUCT(BlueprintType)
struct BLACKMERIDIAN_API FBMObjective
{
	GENERATED_BODY()

	/** Step id. */
	UPROPERTY(BlueprintReadOnly, Category = "Objective") FName Id;
	UPROPERTY(BlueprintReadOnly, Category = "Objective") FText Text;
	UPROPERTY(BlueprintReadOnly, Category = "Objective") EBMObjectiveStatus Status = EBMObjectiveStatus::Active;
	UPROPERTY(BlueprintReadOnly, Category = "Objective") bool bOptional = false;
	UPROPERTY(BlueprintReadOnly, Category = "Objective") FName MarkerName;
	UPROPERTY(BlueprintReadOnly, Category = "Objective") bool bHasMarker = false;
	/** World location of the marker (feet); the HUD adds its own height offset (web uses +1.5 m). */
	UPROPERTY(BlueprintReadOnly, Category = "Objective") FVector MarkerLocation = FVector::ZeroVector;
	/** Seconds left for timeLimit / survive steps; < 0 = no countdown. */
	UPROPERTY(BlueprintReadOnly, Category = "Objective") float TimeLeft = -1.f;
};

/** One playable subtitle/voice line. */
USTRUCT(BlueprintType)
struct BLACKMERIDIAN_API FBMDialogueLine
{
	GENERATED_BODY()

	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "Dialogue") FName Speaker;
	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "Dialogue") FText Text;
	/** Seconds; <= 0 = default formula. */
	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "Dialogue") float Duration = 0.f;
	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "Dialogue") FName Channel = TEXT("radio");
	/** DT_Dialogue row this came from (used to find voice-over in DT_DialogueAudio). */
	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "Dialogue") FName SourceRow;
	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "Dialogue") TSoftObjectPtr<USoundBase> Sound;
};
