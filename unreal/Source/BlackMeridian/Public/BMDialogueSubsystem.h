// Copyright BLACK MERIDIAN. All rights reserved.

#pragma once

#include "CoreMinimal.h"
#include "Subsystems/GameInstanceSubsystem.h"
#include "Tickable.h"
#include "BMTypes.h"
#include "BMDialogueSubsystem.generated.h"

class UAudioComponent;
class UDataTable;

DECLARE_DYNAMIC_MULTICAST_DELEGATE_FourParams(FBMOnDialogueLineStarted, FName, Speaker, const FText&, Text, float, Duration, FName, Channel);
DECLARE_DYNAMIC_MULTICAST_DELEGATE_OneParam(FBMOnDialogueLineEnded, FName, Speaker);
DECLARE_DYNAMIC_MULTICAST_DELEGATE(FBMOnDialogueIdle);

/**
 * Plays dialogue lines one at a time (FIFO), like the web build's `dialogue` event stream.
 * Each PlayLines() call is a "sequence" with an integer handle; the mission director blocks an
 * action list until IsSequenceFinished(handle). Subtitles widgets bind OnLineStarted/OnLineEnded.
 * Voice-over is optional: DT_DialogueAudio rows keyed like DT_Dialogue rows.
 * Ticks with the game world, so it pauses with the game.
 */
UCLASS()
class BLACKMERIDIAN_API UBMDialogueSubsystem : public UGameInstanceSubsystem, public FTickableGameObject
{
	GENERATED_BODY()

public:
	// USubsystem
	virtual void Initialize(FSubsystemCollectionBase& Collection) override;
	virtual void Deinitialize() override;

	// FTickableGameObject
	virtual void Tick(float DeltaTime) override;
	virtual TStatId GetStatId() const override;
	virtual ETickableTickType GetTickableTickType() const override;
	virtual bool IsTickable() const override;
	virtual bool IsTickableWhenPaused() const override { return false; }
	virtual UWorld* GetTickableGameObjectWorld() const override;

	// ---- Playback ------------------------------------------------------------------------

	/** Queues lines as one sequence. bInterrupt stops everything currently playing/queued first. Returns the sequence handle. */
	UFUNCTION(BlueprintCallable, Category = "BlackMeridian|Dialogue")
	int32 PlayLines(const TArray<FBMDialogueLine>& Lines, bool bInterrupt = false);

	UFUNCTION(BlueprintCallable, Category = "BlackMeridian|Dialogue")
	int32 PlayLine(const FBMDialogueLine& Line, bool bInterrupt = false);

	/** Plays the DT_Dialogue lines owned by a DT_MissionActions row. Returns INDEX_NONE if it has no lines. */
	UFUNCTION(BlueprintCallable, Category = "BlackMeridian|Dialogue")
	int32 PlayActionDialogue(FName ActionRow, bool bInterrupt = false);

	/** Plays non-action lines of a mission phase (briefing / outro / prologue / epilogue). */
	UFUNCTION(BlueprintCallable, Category = "BlackMeridian|Dialogue")
	int32 PlayMissionPhase(FName Mission, FName Phase, bool bInterrupt = true);

	UFUNCTION(BlueprintPure, Category = "BlackMeridian|Dialogue")
	bool IsSequenceFinished(int32 Handle) const;

	/** Nothing playing, nothing queued. */
	UFUNCTION(BlueprintPure, Category = "BlackMeridian|Dialogue")
	bool IsIdle() const;

	UFUNCTION(BlueprintCallable, Category = "BlackMeridian|Dialogue")
	void StopAll();

	/** Ends the current line now (e.g. "skip" key in cinematics). */
	UFUNCTION(BlueprintCallable, Category = "BlackMeridian|Dialogue")
	void SkipCurrentLine();

	// ---- Data lookups --------------------------------------------------------------------

	UFUNCTION(BlueprintCallable, Category = "BlackMeridian|Dialogue")
	TArray<FBMDialogueLine> GetLinesForAction(FName ActionRow);

	/** Lines with this Mission + Phase that are not owned by an action (briefing/outro screens), in Order. */
	UFUNCTION(BlueprintCallable, Category = "BlackMeridian|Dialogue")
	TArray<FBMDialogueLine> GetMissionPhaseLines(FName Mission, FName Phase);

	UFUNCTION(BlueprintCallable, Category = "BlackMeridian|Dialogue")
	bool GetCharacter(FName CharacterId, FBMCharacterRow& OutRow);

	/** "Capt. Ada Okoro" (or "WARDEN-1" when bPreferCallsign and a callsign exists). Unknown ids return the id. */
	UFUNCTION(BlueprintCallable, Category = "BlackMeridian|Dialogue")
	FText GetSpeakerDisplayName(FName Speaker, bool bPreferCallsign = false);

	/** Subtitle colour from DT_Characters ColorHex (white if unknown). */
	UFUNCTION(BlueprintCallable, Category = "BlackMeridian|Dialogue")
	FLinearColor GetSpeakerColor(FName Speaker);

	/** Random bark line from DT_Barks (e.g. "enemy","spotted"). Empty text if none. */
	UFUNCTION(BlueprintCallable, Category = "BlackMeridian|Dialogue")
	FText GetRandomBark(FName Category, FName Subcategory, FName& OutSpeaker);

	/** clamp(1.4 + 0.055 * chars, 2, 9) — the contract default. */
	UFUNCTION(BlueprintPure, Category = "BlackMeridian|Dialogue")
	static float ComputeDefaultDuration(const FText& Text);

	// ---- Events / settings ---------------------------------------------------------------

	UPROPERTY(BlueprintAssignable, Category = "BlackMeridian|Dialogue")
	FBMOnDialogueLineStarted OnLineStarted;

	UPROPERTY(BlueprintAssignable, Category = "BlackMeridian|Dialogue")
	FBMOnDialogueLineEnded OnLineEnded;

	/** Fired when the last queued line finishes. */
	UPROPERTY(BlueprintAssignable, Category = "BlackMeridian|Dialogue")
	FBMOnDialogueIdle OnDialogueIdle;

	/** Maps the web settings key audio.dialogueVolume. */
	UPROPERTY(BlueprintReadWrite, Category = "BlackMeridian|Dialogue")
	float DialogueVolume = 1.f;

	/** False = subtitles only (settings audio.voiceOver). */
	UPROPERTY(BlueprintReadWrite, Category = "BlackMeridian|Dialogue")
	bool bPlayVoiceOver = true;

private:
	struct FQueuedLine
	{
		FBMDialogueLine Line;
		int32 Sequence = INDEX_NONE;
	};

	void TryStartNext();
	void FinishCurrent(bool bBroadcastIdle);
	void EnsureDialogueIndex();
	static FBMDialogueLine LineFromRow(FName RowName, const FBMDialogueRow& Row);

	TArray<FQueuedLine> Queue;
	FQueuedLine Current;
	bool bHasCurrent = false;
	float CurrentRemaining = 0.f;
	float GapRemaining = 0.f;
	int32 NextSequence = 1;

	UPROPERTY(Transient)
	TObjectPtr<UAudioComponent> CurrentAudio;

	UPROPERTY(Transient)
	TObjectPtr<UDataTable> DialogueTable;

	UPROPERTY(Transient)
	TObjectPtr<UDataTable> DialogueAudioTable;

	UPROPERTY(Transient)
	TObjectPtr<UDataTable> CharactersTable;

	UPROPERTY(Transient)
	TObjectPtr<UDataTable> BarksTable;

	/** ActionRow -> DT_Dialogue row names sorted by LineIndex. */
	TMap<FName, TArray<FName>> LinesByAction;
	bool bIndexBuilt = false;
};
