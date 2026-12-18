// Copyright BLACK MERIDIAN. All rights reserved.

#pragma once

#include "CoreMinimal.h"
#include "Subsystems/WorldSubsystem.h"
#include "BMTypes.h"
#include "BMMissionDirectorSubsystem.generated.h"

class APawn;
class FJsonObject;
class UBMDialogueSubsystem;
class UBMMissionDirectorSubsystem;

DECLARE_DYNAMIC_MULTICAST_DELEGATE_OneParam(FBMOnMissionEvent, FName, MissionId);
DECLARE_DYNAMIC_MULTICAST_DELEGATE_TwoParams(FBMOnMissionFailed, FName, MissionId, const FText&, Reason);
DECLARE_DYNAMIC_MULTICAST_DELEGATE_OneParam(FBMOnObjectiveEvent, const FBMObjective&, Objective);
DECLARE_DYNAMIC_MULTICAST_DELEGATE_TwoParams(FBMOnStepStarted, FName, StepId, int32, StepIndex);
DECLARE_DYNAMIC_MULTICAST_DELEGATE_TwoParams(FBMOnCheckpointEvent, FName, CheckpointId, int32, StepIndex);
DECLARE_DYNAMIC_MULTICAST_DELEGATE_OneParam(FBMOnMissionCaption, const FText&, Text);
DECLARE_DYNAMIC_MULTICAST_DELEGATE_OneParam(FBMOnMissionMusic, FName, Mood);
DECLARE_DYNAMIC_MULTICAST_DELEGATE_TwoParams(FBMOnMissionFlagChanged, FName, Flag, const FString&, Value);
DECLARE_DYNAMIC_MULTICAST_DELEGATE_ThreeParams(FBMOnMissionActionExecuted, EBMActionType, Type, FName, ActionRow, const FString&, ParamsJson);

// =====================================================================================
// Designer hooks
// =====================================================================================

/**
 * Everything the director cannot do generically: spawning AI, FX, music, loadout, player placement.
 * Subclass in Blueprint (e.g. BP_MissionHooks), override the events you need, and set the class in
 * Project Settings > Game > Black Meridian > Mission Hooks Class (or call Director->SetHooks).
 * Native defaults are usable placeholders (SpawnGroup spawns UBMSettings::EnemyPawnClasses at sp_<group>_N).
 */
UCLASS(Blueprintable, BlueprintType)
class BLACKMERIDIAN_API UBMMissionHooks : public UObject
{
	GENERATED_BODY()

public:
	/** Lets Blueprint subclasses use world-context nodes (SpawnActor, GetPlayerPawn...). */
	virtual UWorld* GetWorld() const override;

	UFUNCTION(BlueprintPure, Category = "BlackMeridian|Mission")
	UBMMissionDirectorSubsystem* GetDirector() const;

	/** `spawn` / each `wave` tick. Count <= 0 = one per spawn marker. Spawned pawns MUST be passed to Director->RegisterEnemy. */
	UFUNCTION(BlueprintNativeEvent, BlueprintCallable, Category = "BlackMeridian|Mission")
	void SpawnGroup(FName Group, int32 Count, FName EnemyType, bool bAlert);

	/** Called by the native SpawnGroup for each pawn (apply DT_EnemyTypes stats, set alert state...). */
	UFUNCTION(BlueprintNativeEvent, BlueprintCallable, Category = "BlackMeridian|Mission")
	void OnEnemySpawned(APawn* Enemy, FName Group, FName EnemyType, bool bAlert);

	/** `alert` — Group None = everyone. */
	UFUNCTION(BlueprintNativeEvent, BlueprintCallable, Category = "BlackMeridian|Mission")
	void AlertGroup(FName Group);

	/** `music` — stealth tension combat action somber victory none. */
	UFUNCTION(BlueprintNativeEvent, BlueprintCallable, Category = "BlackMeridian|Mission")
	void PlayMusic(FName Mood);

	/** `cinematic` — shot flyIn / orbit / pan around Marker. Non-blocking (contract). */
	UFUNCTION(BlueprintNativeEvent, BlueprintCallable, Category = "BlackMeridian|Mission")
	void PlayCinematic(FName Shot, FName Marker, const FTransform& MarkerTransform, float Duration);

	/** `explosion` at a marker. RadiusCm already converted from metres. */
	UFUNCTION(BlueprintNativeEvent, BlueprintCallable, Category = "BlackMeridian|Mission")
	void SpawnExplosion(const FVector& Location, float RadiusCm);

	/** `shake` — Amount 0..1 (web addTrauma). */
	UFUNCTION(BlueprintNativeEvent, BlueprintCallable, Category = "BlackMeridian|Mission")
	void CameraShake(float Amount);

	UFUNCTION(BlueprintNativeEvent, BlueprintCallable, Category = "BlackMeridian|Mission")
	void GiveAmmo();

	UFUNCTION(BlueprintNativeEvent, BlueprintCallable, Category = "BlackMeridian|Mission")
	void GiveWeapon(FName WeaponId);

	/** `enableInteract` — default finds the ABMInteractable with this id. */
	UFUNCTION(BlueprintNativeEvent, BlueprintCallable, Category = "BlackMeridian|Mission")
	void SetInteractEnabled(FName InteractId, bool bEnabled);

	/** Called by StartMission with the DT_Missions loadout. */
	UFUNCTION(BlueprintNativeEvent, BlueprintCallable, Category = "BlackMeridian|Mission")
	void ApplyLoadout(FName Primary, FName Secondary, int32 Frags, int32 Flashes);

	/** StartMission (PlayerStart marker) and checkpoint restore. Default teleports / restarts the first player. */
	UFUNCTION(BlueprintNativeEvent, BlueprintCallable, Category = "BlackMeridian|Mission")
	void PlacePlayer(const FTransform& Transform, bool bIsCheckpointRestore);

	/** Before a checkpoint restore: default destroys tracked enemies and resets unfinished interactables. */
	UFUNCTION(BlueprintNativeEvent, BlueprintCallable, Category = "BlackMeridian|Mission")
	void ResetForCheckpoint();

	/** Any action type the director does not know (content keeps growing). */
	UFUNCTION(BlueprintNativeEvent, BlueprintCallable, Category = "BlackMeridian|Mission")
	void HandleCustomAction(FName ActionType, const FString& ParamsJson);
};

// =====================================================================================
// Director
// =====================================================================================

/**
 * Unreal port of the web mission system (game/src/mission, CONTRACTS.md §MissionDef).
 * LoadMission(id) reads DT_Missions / DT_MissionSteps / DT_MissionActions; StartMission() runs the
 * intro list and step 0. Semantics:
 *  - Actions in one list run sequentially; `dialogue` (unless wait:false) and `wait` block that list;
 *    lists from different steps (intro, onStart, onComplete) run concurrently.
 *  - A step adds an objective, runs onStart, and completes when its condition holds (then onComplete
 *    runs and the next step starts). failIf / timeLimit fail the mission (failReason).
 *  - Optional steps run alongside the next main step; they are Skipped when that main step completes.
 *  - The mission completes after the last step (once its onComplete list finishes) or on `complete`.
 *  - Checkpoints snapshot flags/objectives/interactions and restart the step (gameplay actions before
 *    the checkpoint in the same list are replayed, presentation ones are not).
 */
UCLASS()
class BLACKMERIDIAN_API UBMMissionDirectorSubsystem : public UTickableWorldSubsystem
{
	GENERATED_BODY()

public:
	// USubsystem / FTickableGameObject
	virtual void Initialize(FSubsystemCollectionBase& Collection) override;
	virtual void Deinitialize() override;
	virtual void Tick(float DeltaTime) override;
	virtual TStatId GetStatId() const override;

	// ---- Lifecycle -----------------------------------------------------------------------

	/** Reads tables for MissionId (DT_Missions row name). Call after the mission's map is loaded. */
	UFUNCTION(BlueprintCallable, Category = "BlackMeridian|Mission")
	bool LoadMission(FName MissionId);

	/** Places the player, applies loadout, runs intro + step 0. */
	UFUNCTION(BlueprintCallable, Category = "BlackMeridian|Mission")
	void StartMission();

	/** Stops everything without completing/failing (back to menu). */
	UFUNCTION(BlueprintCallable, Category = "BlackMeridian|Mission")
	void StopMission();

	UFUNCTION(BlueprintCallable, Category = "BlackMeridian|Mission")
	void CompleteMission();

	UFUNCTION(BlueprintCallable, Category = "BlackMeridian|Mission")
	void FailMission(const FText& Reason);

	/** Player death -> FailMission("KIA"). */
	UFUNCTION(BlueprintCallable, Category = "BlackMeridian|Mission")
	void NotifyPlayerDied();

	UFUNCTION(BlueprintCallable, Category = "BlackMeridian|Mission")
	void SaveCheckpoint(FName CheckpointId);

	UFUNCTION(BlueprintCallable, Category = "BlackMeridian|Mission")
	bool RestartFromCheckpoint();

	UFUNCTION(BlueprintCallable, Category = "BlackMeridian|Mission")
	void SetDirectorPaused(bool bPaused) { bDirectorPaused = bPaused; }

	/** Debug: completes the current main step (web services.mission.skipStep). */
	UFUNCTION(BlueprintCallable, Category = "BlackMeridian|Mission|Debug")
	void SkipStep();

	/** Runs an ad-hoc action list given as web-format JSON: [{"type":"spawn","group":"yard"}, ...]. */
	UFUNCTION(BlueprintCallable, Category = "BlackMeridian|Mission")
	bool RunActionsJson(const FString& ActionsJsonArray);

	/** Runs ad-hoc DT_MissionActions-shaped rows (web services.mission.runActions). */
	UFUNCTION(BlueprintCallable, Category = "BlackMeridian|Mission")
	void RunActionRows(const TArray<FBMMissionActionRow>& Rows);

	UFUNCTION(BlueprintCallable, Category = "BlackMeridian|Mission")
	void SetHooks(UBMMissionHooks* InHooks);

	UFUNCTION(BlueprintPure, Category = "BlackMeridian|Mission")
	UBMMissionHooks* GetHooks() const { return Hooks; }

	// ---- Gameplay notifications ----------------------------------------------------------

	/** Track an enemy for killAll/killCount. Destroying the actor also counts as a kill. */
	UFUNCTION(BlueprintCallable, Category = "BlackMeridian|Mission")
	void RegisterEnemy(AActor* Enemy, FName Group);

	UFUNCTION(BlueprintCallable, Category = "BlackMeridian|Mission")
	void NotifyEnemyKilled(AActor* Enemy);

	/** Kill of an untracked enemy (level-placed) that still belongs to a group. */
	UFUNCTION(BlueprintCallable, Category = "BlackMeridian|Mission")
	void NotifyGroupKill(FName Group);

	/** ABMInteractable calls this; Blueprint interactions may too. */
	UFUNCTION(BlueprintCallable, Category = "BlackMeridian|Mission")
	void NotifyInteractCompleted(FName InteractId);

	// ---- Flags ---------------------------------------------------------------------------

	/** Values are canonical strings: "true"/"false", numbers as FString::SanitizeFloat, else text. */
	UFUNCTION(BlueprintCallable, Category = "BlackMeridian|Mission")
	void SetFlag(FName Flag, const FString& Value);

	UFUNCTION(BlueprintCallable, Category = "BlackMeridian|Mission")
	void SetFlagBool(FName Flag, bool bValue) { SetFlag(Flag, bValue ? TEXT("true") : TEXT("false")); }

	UFUNCTION(BlueprintPure, Category = "BlackMeridian|Mission")
	FString GetFlag(FName Flag) const;

	// ---- Queries -------------------------------------------------------------------------

	UFUNCTION(BlueprintPure, Category = "BlackMeridian|Mission")
	FName GetCurrentMissionId() const { return MissionId; }

	UFUNCTION(BlueprintPure, Category = "BlackMeridian|Mission")
	FName GetCurrentLevelId() const { return MissionRow.LevelId; }

	UFUNCTION(BlueprintPure, Category = "BlackMeridian|Mission")
	FBMMissionRow GetMissionRow() const { return MissionRow; }

	UFUNCTION(BlueprintPure, Category = "BlackMeridian|Mission")
	int32 GetCurrentStepIndex() const { return MainStepIndex; }

	UFUNCTION(BlueprintPure, Category = "BlackMeridian|Mission")
	FName GetCurrentStepId() const;

	UFUNCTION(BlueprintPure, Category = "BlackMeridian|Mission")
	int32 GetStepCount() const { return Steps.Num(); }

	UFUNCTION(BlueprintPure, Category = "BlackMeridian|Mission")
	TArray<FBMObjective> GetObjectives() const { return Objectives; }

	UFUNCTION(BlueprintPure, Category = "BlackMeridian|Mission")
	bool IsMissionRunning() const { return bRunning; }

	UFUNCTION(BlueprintPure, Category = "BlackMeridian|Mission")
	bool IsMissionComplete() const { return bComplete; }

	UFUNCTION(BlueprintPure, Category = "BlackMeridian|Mission")
	bool IsMissionFailed() const { return bFailed; }

	UFUNCTION(BlueprintPure, Category = "BlackMeridian|Mission")
	float GetMissionTime() const { return MissionTime; }

	/** Alive tracked enemies; Group None = all. */
	UFUNCTION(BlueprintPure, Category = "BlackMeridian|Mission")
	int32 GetAliveCount(FName Group) const;

	/** Kills this mission; Group None = all. */
	UFUNCTION(BlueprintPure, Category = "BlackMeridian|Mission")
	int32 GetKillCount(FName Group) const;

	/** ABMMarker in the world, else DT_LevelMarkers row for the mission's level. */
	UFUNCTION(BlueprintCallable, Category = "BlackMeridian|Mission")
	bool GetMarkerTransform(FName Marker, FTransform& OutTransform);

	/** sp_<Group>_1..N transforms, in index order. */
	UFUNCTION(BlueprintCallable, Category = "BlackMeridian|Mission")
	TArray<FTransform> GetSpawnTransforms(FName Group);

	// ---- Events --------------------------------------------------------------------------

	UPROPERTY(BlueprintAssignable, Category = "BlackMeridian|Mission") FBMOnMissionEvent OnMissionLoaded;
	UPROPERTY(BlueprintAssignable, Category = "BlackMeridian|Mission") FBMOnMissionEvent OnMissionStarted;
	UPROPERTY(BlueprintAssignable, Category = "BlackMeridian|Mission") FBMOnMissionEvent OnMissionCompleted;
	UPROPERTY(BlueprintAssignable, Category = "BlackMeridian|Mission") FBMOnMissionFailed OnMissionFailed;
	UPROPERTY(BlueprintAssignable, Category = "BlackMeridian|Mission") FBMOnStepStarted OnStepStarted;
	UPROPERTY(BlueprintAssignable, Category = "BlackMeridian|Mission") FBMOnObjectiveEvent OnObjectiveAdded;
	UPROPERTY(BlueprintAssignable, Category = "BlackMeridian|Mission") FBMOnObjectiveEvent OnObjectiveUpdated;
	UPROPERTY(BlueprintAssignable, Category = "BlackMeridian|Mission") FBMOnObjectiveEvent OnObjectiveCompleted;
	UPROPERTY(BlueprintAssignable, Category = "BlackMeridian|Mission") FBMOnObjectiveEvent OnObjectiveFailed;
	UPROPERTY(BlueprintAssignable, Category = "BlackMeridian|Mission") FBMOnCheckpointEvent OnCheckpointSaved;
	UPROPERTY(BlueprintAssignable, Category = "BlackMeridian|Mission") FBMOnCheckpointEvent OnCheckpointRestored;
	UPROPERTY(BlueprintAssignable, Category = "BlackMeridian|Mission") FBMOnMissionCaption OnCaption;
	UPROPERTY(BlueprintAssignable, Category = "BlackMeridian|Mission") FBMOnMissionMusic OnMusic;
	UPROPERTY(BlueprintAssignable, Category = "BlackMeridian|Mission") FBMOnMissionFlagChanged OnFlagChanged;
	/** Every executed action (telemetry, debug overlay, custom reactions). */
	UPROPERTY(BlueprintAssignable, Category = "BlackMeridian|Mission") FBMOnMissionActionExecuted OnActionExecuted;

protected:
	virtual bool DoesSupportWorldType(const EWorldType::Type WorldType) const override;

private:
	// ---- Runtime data (plain C++; rebuilt by LoadMission) --------------------------------

	struct FCondNode
	{
		EBMConditionType Type = EBMConditionType::Unknown;
		FName Marker;
		float RadiusCm = 400.f;
		FName Group;
		int32 Count = 0;
		FName Id;
		FName Flag;
		FString Value = TEXT("true");
		float Seconds = 0.f;
		TArray<int32> Children; // indices into FCondition::Nodes (all / any)
	};

	/** Flattened condition tree; Nodes[0] is the root. Empty = not set. */
	struct FCondition
	{
		TArray<FCondNode> Nodes;
		bool IsSet() const { return Nodes.Num() > 0; }
	};

	struct FRuntimeAction
	{
		EBMActionType Type = EBMActionType::Unknown;
		FName TypeName;
		FName RowName; // DT_MissionActions row (dialogue lookup); None for ad-hoc JSON actions
		FString ParamsJson;
		TSharedPtr<FJsonObject> Params;
	};

	struct FStepDef
	{
		FBMMissionStepRow Row;
		FCondition Complete;
		FCondition FailIf;
		TArray<FRuntimeAction> OnStart;
		TArray<FRuntimeAction> OnComplete;
	};

	struct FActionRunner
	{
		int32 Id = 0;
		TArray<FRuntimeAction> Actions;
		int32 Cursor = 0;
		float WaitRemaining = 0.f;
		int32 DialogueHandle = INDEX_NONE;
		int32 OwnerStep = INDEX_NONE; // -1 mission-level (intro / ad-hoc)
		FName Phase;
		bool bCancelled = false;
		bool IsFinished() const { return bCancelled || (Cursor >= Actions.Num() && WaitRemaining <= 0.f && DialogueHandle == INDEX_NONE); }
	};

	struct FActiveStep
	{
		int32 Index = INDEX_NONE;
		float Time = 0.f;
		TMap<FName, int32> KillBaseline;
		int32 KillBaselineTotal = 0;
		int32 ParentMain = INDEX_NONE; // optional steps: the main step that skips them
		int32 LastBroadcastSecond = -1;
	};

	struct FActiveWave
	{
		FName Group;
		FName EnemyType;
		int32 Remaining = 0;
		int32 PerSpawn = 1;
		float Interval = 4.f;
		float Timer = 0.f;
		bool bAlert = true;
		int32 OwnerStep = INDEX_NONE;
	};

	struct FTrackedEnemy
	{
		TWeakObjectPtr<AActor> Actor;
		FName Group;
		bool bAlive = true;
	};

	struct FCheckpoint
	{
		bool bValid = false;
		FName Id;
		int32 ResumeStep = 0;
		TArray<int32> ActiveOptional;
		TArray<FRuntimeAction> ResumeActions;
		int32 ResumeCursor = 0;
		int32 ResumeOwner = INDEX_NONE;
		FName ResumePhase;
		TMap<FName, FString> Flags;
		TSet<FName> Interacted;
		TArray<FBMObjective> Objectives;
		TMap<FName, int32> KillsByGroup;
		int32 TotalKills = 0;
		FTransform PlayerTransform;
		bool bHasPlayerTransform = false;
	};

	// ---- Internals -----------------------------------------------------------------------

	void ResetRuntime();
	void EnsureHooks();
	UBMDialogueSubsystem* GetDialogue() const;
	void RebuildMarkerCache();

	bool ParseCondition(const FString& Json, FCondition& Out, const FString& Context) const;
	int32 ParseConditionNode(const TSharedPtr<FJsonObject>& Obj, FCondition& Out) const;
	bool BuildRuntimeAction(FName RowName, FName TypeName, const FString& ParamsJson, FRuntimeAction& Out) const;

	void StartStep(int32 Index, bool bChainOptional, int32 OnStartReplayPrefix = 0);
	void CompleteStep(int32 Index);
	void EndActiveStep(int32 Index, EBMObjectiveStatus Status);
	void AdvanceMainStep(int32 CompletedIndex, int32 OnCompleteRunnerId);
	FActiveStep* FindActiveStep(int32 Index);
	void TickSteps(float DeltaTime);

	int32 StartRunner(const TArray<FRuntimeAction>& Actions, int32 OwnerStep, FName Phase, int32 ReplayPrefix = 0);
	void TickRunner(const TSharedPtr<FActionRunner>& Runner, float DeltaTime);
	/** Returns true if the action blocks its list. */
	bool ExecuteAction(const FRuntimeAction& Action, FActionRunner* Runner, bool bReplay);
	static bool IsPresentationalAction(EBMActionType Type);
	void PlayInlineDialogue(const FRuntimeAction& Action, FActionRunner* Runner);

	void StartWave(const FRuntimeAction& Action, int32 OwnerStep);
	void TickWaves(float DeltaTime);
	void RequestSpawn(FName Group, int32 Count, FName EnemyType, bool bAlert);

	bool EvalCondition(const FCondition& Cond, int32 NodeIndex, const FActiveStep& Step) const;
	bool IsSpawnSettling() const;
	float FindSurviveSeconds(const FCondition& Cond) const;

	FBMObjective* FindObjective(FName Id);
	void AddOrReplaceObjective(const FBMObjective& Objective);
	void SaveCheckpointInternal(FName CheckpointId, const FActionRunner* Runner);
	void SetFlagInternal(FName Flag, const FString& Value);

	UFUNCTION()
	void HandleTrackedActorDestroyed(AActor* DestroyedActor);

	// ---- State ---------------------------------------------------------------------------

	UPROPERTY(Transient)
	TObjectPtr<UBMMissionHooks> Hooks;

	FName MissionId;
	FBMMissionRow MissionRow;
	TArray<FStepDef> Steps;
	TMap<FName, int32> StepIndexById;
	TArray<FRuntimeAction> IntroActions;

	bool bLoaded = false;
	bool bRunning = false;
	bool bComplete = false;
	bool bFailed = false;
	bool bDirectorPaused = false;
	float MissionTime = 0.f;
	float LastSpawnRequestTime = -1000.f;

	int32 MainStepIndex = INDEX_NONE;
	TArray<FActiveStep> ActiveSteps;
	TArray<TSharedPtr<FActionRunner>> Runners;
	int32 NextRunnerId = 1;
	int32 PendingCompleteRunnerId = INDEX_NONE;
	TArray<FActiveWave> Waves;

	TArray<FBMObjective> Objectives;
	TMap<FName, FString> Flags;
	TSet<FName> Interacted;
	TArray<FTrackedEnemy> TrackedEnemies;
	TMap<FName, int32> KillsByGroup;
	int32 TotalKills = 0;
	TMap<FName, FTransform> MarkerCache;
	FCheckpoint Checkpoint;
};
