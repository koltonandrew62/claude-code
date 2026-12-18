// Copyright BLACK MERIDIAN. All rights reserved.

#pragma once

#include "CoreMinimal.h"
#include "Engine/DeveloperSettings.h"
#include "Engine/DataTable.h"
#include "BMSettings.generated.h"

class APawn;
class UBMMissionHooks;
class UWorld;

/**
 * Project Settings > Game > Black Meridian.
 * Soft references to every DataTable imported from the web build (unreal/Content/Data),
 * plus the few tunables the mission director needs. Stored in Config/DefaultGame.ini under
 * [/Script/BlackMeridian.BMSettings].
 */
UCLASS(Config = Game, DefaultConfig, meta = (DisplayName = "Black Meridian"))
class BLACKMERIDIAN_API UBMSettings : public UDeveloperSettings
{
	GENERATED_BODY()

public:
	UBMSettings();

	/** Read-only access from C++. */
	static const UBMSettings* Get() { return GetDefault<UBMSettings>(); }

	/** Synchronously loads a table reference (logs a warning once if it is unset or missing). */
	static UDataTable* LoadTable(const TSoftObjectPtr<UDataTable>& Table);

	// ---- Campaign data -------------------------------------------------------------------

	UPROPERTY(Config, EditAnywhere, BlueprintReadOnly, Category = "Data|Campaign")
	TSoftObjectPtr<UDataTable> MissionsTable;

	UPROPERTY(Config, EditAnywhere, BlueprintReadOnly, Category = "Data|Campaign")
	TSoftObjectPtr<UDataTable> MissionStepsTable;

	UPROPERTY(Config, EditAnywhere, BlueprintReadOnly, Category = "Data|Campaign")
	TSoftObjectPtr<UDataTable> MissionActionsTable;

	UPROPERTY(Config, EditAnywhere, BlueprintReadOnly, Category = "Data|Campaign")
	TSoftObjectPtr<UDataTable> DialogueTable;

	UPROPERTY(Config, EditAnywhere, BlueprintReadOnly, Category = "Data|Campaign")
	TSoftObjectPtr<UDataTable> CharactersTable;

	/** Optional voice-over: FBMDialogueAudioRow keyed by the same row names as DT_Dialogue. */
	UPROPERTY(Config, EditAnywhere, BlueprintReadOnly, Category = "Data|Campaign")
	TSoftObjectPtr<UDataTable> DialogueAudioTable;

	UPROPERTY(Config, EditAnywhere, BlueprintReadOnly, Category = "Data|Campaign")
	TSoftObjectPtr<UDataTable> BarksTable;

	UPROPERTY(Config, EditAnywhere, BlueprintReadOnly, Category = "Data|Campaign")
	TSoftObjectPtr<UDataTable> CodexTable;

	// ---- Gameplay data -------------------------------------------------------------------

	UPROPERTY(Config, EditAnywhere, BlueprintReadOnly, Category = "Data|Gameplay")
	TSoftObjectPtr<UDataTable> WeaponsTable;

	UPROPERTY(Config, EditAnywhere, BlueprintReadOnly, Category = "Data|Gameplay")
	TSoftObjectPtr<UDataTable> EnemyTypesTable;

	// ---- Level data ----------------------------------------------------------------------

	UPROPERTY(Config, EditAnywhere, BlueprintReadOnly, Category = "Data|Levels")
	TSoftObjectPtr<UDataTable> LevelsTable;

	UPROPERTY(Config, EditAnywhere, BlueprintReadOnly, Category = "Data|Levels")
	TSoftObjectPtr<UDataTable> LevelMarkersTable;

	UPROPERTY(Config, EditAnywhere, BlueprintReadOnly, Category = "Data|Levels")
	TSoftObjectPtr<UDataTable> LevelBlocksTable;

	UPROPERTY(Config, EditAnywhere, BlueprintReadOnly, Category = "Data|Levels")
	TSoftObjectPtr<UDataTable> LevelPropsTable;

	UPROPERTY(Config, EditAnywhere, BlueprintReadOnly, Category = "Data|Levels")
	TSoftObjectPtr<UDataTable> InteractablesTable;

	UPROPERTY(Config, EditAnywhere, BlueprintReadOnly, Category = "Data|Levels")
	TSoftObjectPtr<UDataTable> PickupsTable;

	UPROPERTY(Config, EditAnywhere, BlueprintReadOnly, Category = "Data|Levels")
	TSoftObjectPtr<UDataTable> LevelLightsTable;

	/** Web level id (harbor, town, refinery, mountain, city, facility) -> map asset. */
	UPROPERTY(Config, EditAnywhere, BlueprintReadOnly, Category = "Data|Levels")
	TMap<FName, TSoftObjectPtr<UWorld>> LevelMaps;

	// ---- Units ---------------------------------------------------------------------------

	/** The web build uses metres; Unreal uses centimetres. Applied to *Json payloads (game units); typed columns are already cm. */
	UPROPERTY(Config, EditAnywhere, BlueprintReadOnly, Category = "Units", meta = (ClampMin = "1"))
	float UnitsPerMeter = 100.f;

	// ---- Mission director ----------------------------------------------------------------

	/** Blueprint subclass of UBMMissionHooks that implements spawning, FX, music, loadout... */
	UPROPERTY(Config, EditAnywhere, BlueprintReadOnly, Category = "Mission")
	TSoftClassPtr<UBMMissionHooks> MissionHooksClass;

	/** Used by the default (native) SpawnGroup when no hooks Blueprint overrides it. Key = enemy type id. */
	UPROPERTY(Config, EditAnywhere, BlueprintReadOnly, Category = "Mission")
	TMap<FName, TSoftClassPtr<APawn>> EnemyPawnClasses;

	/** Fallback pawn class for the default SpawnGroup when the enemy type has no entry. */
	UPROPERTY(Config, EditAnywhere, BlueprintReadOnly, Category = "Mission")
	TSoftClassPtr<APawn> DefaultEnemyPawnClass;

	/** reachMarker default radius in metres (contract: radius=4). */
	UPROPERTY(Config, EditAnywhere, BlueprintReadOnly, Category = "Mission", meta = (ClampMin = "0.1"))
	float DefaultReachRadiusMeters = 4.f;

	/** killAll / killCount are not evaluated for this long after a spawn request (lets async spawners register). */
	UPROPERTY(Config, EditAnywhere, BlueprintReadOnly, Category = "Mission", meta = (ClampMin = "0"))
	float SpawnSettleSeconds = 0.25f;

	/** Interval between `wave` spawns when the action leaves it at 0. */
	UPROPERTY(Config, EditAnywhere, BlueprintReadOnly, Category = "Mission", meta = (ClampMin = "0.1"))
	float DefaultWaveInterval = 4.f;

	// ---- Dialogue ------------------------------------------------------------------------

	/** Default line duration = clamp(Base + PerChar * chars, Min, Max) (contract values). DT_Dialogue already
	 *  bakes Duration; these are used for lines built at runtime (e.g. barks). */
	UPROPERTY(Config, EditAnywhere, BlueprintReadOnly, Category = "Dialogue")
	float DialogueDurationBase = 1.4f;

	UPROPERTY(Config, EditAnywhere, BlueprintReadOnly, Category = "Dialogue")
	float DialogueDurationPerChar = 0.055f;

	UPROPERTY(Config, EditAnywhere, BlueprintReadOnly, Category = "Dialogue")
	float DialogueDurationMin = 2.f;

	UPROPERTY(Config, EditAnywhere, BlueprintReadOnly, Category = "Dialogue")
	float DialogueDurationMax = 9.f;

	/** Silence between consecutive lines. */
	UPROPERTY(Config, EditAnywhere, BlueprintReadOnly, Category = "Dialogue", meta = (ClampMin = "0"))
	float DialogueLineGap = 0.15f;
};
