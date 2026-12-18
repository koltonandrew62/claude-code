// Copyright BLACK MERIDIAN. All rights reserved.

#include "BMDialogueSubsystem.h"
#include "BlackMeridian.h"
#include "BMSettings.h"
#include "Components/AudioComponent.h"
#include "Engine/DataTable.h"
#include "Engine/GameInstance.h"
#include "Engine/World.h"
#include "Kismet/GameplayStatics.h"
#include "Sound/SoundBase.h"

void UBMDialogueSubsystem::Initialize(FSubsystemCollectionBase& Collection)
{
	Super::Initialize(Collection);
	const UBMSettings* Settings = UBMSettings::Get();
	DialogueTable = UBMSettings::LoadTable(Settings->DialogueTable);
	DialogueAudioTable = UBMSettings::LoadTable(Settings->DialogueAudioTable);
	CharactersTable = UBMSettings::LoadTable(Settings->CharactersTable);
	BarksTable = UBMSettings::LoadTable(Settings->BarksTable);
}

void UBMDialogueSubsystem::Deinitialize()
{
	StopAll();
	LinesByAction.Reset();
	bIndexBuilt = false;
	Super::Deinitialize();
}

// ---- FTickableGameObject --------------------------------------------------------------

TStatId UBMDialogueSubsystem::GetStatId() const
{
	RETURN_QUICK_DECLARE_CYCLE_STAT(UBMDialogueSubsystem, STATGROUP_Tickables);
}

ETickableTickType UBMDialogueSubsystem::GetTickableTickType() const
{
	return HasAnyFlags(RF_ClassDefaultObject) ? ETickableTickType::Never : ETickableTickType::Conditional;
}

bool UBMDialogueSubsystem::IsTickable() const
{
	return bHasCurrent || Queue.Num() > 0;
}

UWorld* UBMDialogueSubsystem::GetTickableGameObjectWorld() const
{
	// Tick with the game world so pausing the game pauses dialogue.
	const UGameInstance* GI = GetGameInstance();
	return GI ? GI->GetWorld() : nullptr;
}

void UBMDialogueSubsystem::Tick(float DeltaTime)
{
	if (bHasCurrent)
	{
		CurrentRemaining -= DeltaTime;
		if (CurrentRemaining > 0.f)
		{
			return;
		}
		FinishCurrent(/*bBroadcastIdle*/ true);
		GapRemaining = Queue.Num() > 0 ? UBMSettings::Get()->DialogueLineGap : 0.f;
		return;
	}

	if (GapRemaining > 0.f)
	{
		GapRemaining -= DeltaTime;
		if (GapRemaining > 0.f)
		{
			return;
		}
	}
	TryStartNext();
}

// ---- Playback ---------------------------------------------------------------------------

int32 UBMDialogueSubsystem::PlayLines(const TArray<FBMDialogueLine>& Lines, bool bInterrupt)
{
	if (bInterrupt)
	{
		StopAll();
	}
	if (Lines.Num() == 0)
	{
		return INDEX_NONE;
	}
	const int32 Sequence = NextSequence++;
	for (const FBMDialogueLine& Line : Lines)
	{
		FQueuedLine& Entry = Queue.AddDefaulted_GetRef();
		Entry.Line = Line;
		Entry.Sequence = Sequence;
	}
	if (!bHasCurrent && GapRemaining <= 0.f)
	{
		TryStartNext(); // start in the same frame so listeners (and dialogueDone) see it immediately
	}
	return Sequence;
}

int32 UBMDialogueSubsystem::PlayLine(const FBMDialogueLine& Line, bool bInterrupt)
{
	return PlayLines(TArray<FBMDialogueLine>{ Line }, bInterrupt);
}

int32 UBMDialogueSubsystem::PlayActionDialogue(FName ActionRow, bool bInterrupt)
{
	return PlayLines(GetLinesForAction(ActionRow), bInterrupt);
}

int32 UBMDialogueSubsystem::PlayMissionPhase(FName Mission, FName Phase, bool bInterrupt)
{
	return PlayLines(GetMissionPhaseLines(Mission, Phase), bInterrupt);
}

bool UBMDialogueSubsystem::IsSequenceFinished(int32 Handle) const
{
	if (Handle == INDEX_NONE)
	{
		return true;
	}
	if (bHasCurrent && Current.Sequence == Handle)
	{
		return false;
	}
	for (const FQueuedLine& Entry : Queue)
	{
		if (Entry.Sequence == Handle)
		{
			return false;
		}
	}
	return true;
}

bool UBMDialogueSubsystem::IsIdle() const
{
	return !bHasCurrent && Queue.Num() == 0;
}

void UBMDialogueSubsystem::StopAll()
{
	Queue.Reset();
	GapRemaining = 0.f;
	if (bHasCurrent)
	{
		FinishCurrent(/*bBroadcastIdle*/ true);
	}
}

void UBMDialogueSubsystem::SkipCurrentLine()
{
	if (bHasCurrent)
	{
		CurrentRemaining = 0.f;
	}
}

void UBMDialogueSubsystem::TryStartNext()
{
	if (bHasCurrent || Queue.Num() == 0)
	{
		return;
	}
	Current = Queue[0];
	Queue.RemoveAt(0);
	bHasCurrent = true;

	FBMDialogueLine& Line = Current.Line;
	float Duration = Line.Duration > 0.f ? Line.Duration : ComputeDefaultDuration(Line.Text);

	// Voice-over: explicit Sound on the line, else DT_DialogueAudio[SourceRow].
	TSoftObjectPtr<USoundBase> SoundRef = Line.Sound;
	float Volume = DialogueVolume;
	bool bDurationFromSound = true;
	if (SoundRef.IsNull() && DialogueAudioTable && !Line.SourceRow.IsNone())
	{
		if (const FBMDialogueAudioRow* AudioRow = DialogueAudioTable->FindRow<FBMDialogueAudioRow>(Line.SourceRow, TEXT("Dialogue"), /*bWarnIfRowMissing*/ false))
		{
			SoundRef = AudioRow->Sound;
			Volume *= AudioRow->VolumeMultiplier;
			bDurationFromSound = AudioRow->bDurationFromSound;
		}
	}
	if (bPlayVoiceOver && !SoundRef.IsNull())
	{
		// NOTE: synchronous load keeps this simple; switch to FStreamableManager if hitches show up.
		if (USoundBase* Sound = SoundRef.LoadSynchronous())
		{
			CurrentAudio = UGameplayStatics::SpawnSound2D(GetTickableGameObjectWorld(), Sound, Volume, 1.f, 0.f, nullptr, false, true);
			const float SoundDuration = Sound->GetDuration();
			if (bDurationFromSound && !Sound->IsLooping() && SoundDuration > 0.f && SoundDuration < 600.f)
			{
				Duration = FMath::Max(Duration, SoundDuration);
			}
		}
	}

	Line.Duration = Duration;
	CurrentRemaining = Duration;
	OnLineStarted.Broadcast(Line.Speaker, Line.Text, Duration, Line.Channel);
}

void UBMDialogueSubsystem::FinishCurrent(bool bBroadcastIdle)
{
	if (!bHasCurrent)
	{
		return;
	}
	if (CurrentAudio)
	{
		CurrentAudio->Stop();
		CurrentAudio = nullptr;
	}
	const FName Speaker = Current.Line.Speaker;
	bHasCurrent = false;
	Current = FQueuedLine();
	OnLineEnded.Broadcast(Speaker);
	if (bBroadcastIdle && Queue.Num() == 0)
	{
		OnDialogueIdle.Broadcast();
	}
}

// ---- Data -------------------------------------------------------------------------------

FBMDialogueLine UBMDialogueSubsystem::LineFromRow(FName RowName, const FBMDialogueRow& Row)
{
	FBMDialogueLine Line;
	Line.Speaker = Row.Speaker;
	Line.Text = Row.Text;
	Line.Duration = Row.Duration;
	Line.Channel = Row.Channel.IsNone() ? FName(TEXT("radio")) : Row.Channel;
	Line.SourceRow = RowName;
	return Line;
}

void UBMDialogueSubsystem::EnsureDialogueIndex()
{
	if (bIndexBuilt || !DialogueTable)
	{
		return;
	}
	bIndexBuilt = true;
	TMap<FName, TArray<TPair<int32, FName>>> Temp;
	DialogueTable->ForeachRow<FBMDialogueRow>(TEXT("BMDialogueIndex"), [&Temp](const FName& Key, const FBMDialogueRow& Row)
	{
		if (!Row.ActionRow.IsNone())
		{
			Temp.FindOrAdd(Row.ActionRow).Emplace(Row.LineIndex, Key);
		}
	});
	for (TPair<FName, TArray<TPair<int32, FName>>>& Pair : Temp)
	{
		Pair.Value.Sort([](const TPair<int32, FName>& A, const TPair<int32, FName>& B) { return A.Key < B.Key; });
		TArray<FName>& Names = LinesByAction.Add(Pair.Key);
		for (const TPair<int32, FName>& Entry : Pair.Value)
		{
			Names.Add(Entry.Value);
		}
	}
}

TArray<FBMDialogueLine> UBMDialogueSubsystem::GetLinesForAction(FName ActionRow)
{
	TArray<FBMDialogueLine> Lines;
	EnsureDialogueIndex();
	if (const TArray<FName>* Names = LinesByAction.Find(ActionRow))
	{
		for (const FName& RowName : *Names)
		{
			if (const FBMDialogueRow* Row = DialogueTable->FindRow<FBMDialogueRow>(RowName, TEXT("Dialogue")))
			{
				Lines.Add(LineFromRow(RowName, *Row));
			}
		}
	}
	return Lines;
}

TArray<FBMDialogueLine> UBMDialogueSubsystem::GetMissionPhaseLines(FName Mission, FName Phase)
{
	TArray<TPair<int32, FBMDialogueLine>> Found;
	if (DialogueTable)
	{
		DialogueTable->ForeachRow<FBMDialogueRow>(TEXT("BMDialoguePhase"), [&](const FName& Key, const FBMDialogueRow& Row)
		{
			if (Row.Mission == Mission && Row.Phase == Phase && Row.ActionRow.IsNone())
			{
				Found.Emplace(Row.Order, LineFromRow(Key, Row));
			}
		});
	}
	Found.Sort([](const TPair<int32, FBMDialogueLine>& A, const TPair<int32, FBMDialogueLine>& B) { return A.Key < B.Key; });
	TArray<FBMDialogueLine> Lines;
	for (const TPair<int32, FBMDialogueLine>& Entry : Found)
	{
		Lines.Add(Entry.Value);
	}
	return Lines;
}

bool UBMDialogueSubsystem::GetCharacter(FName CharacterId, FBMCharacterRow& OutRow)
{
	if (CharactersTable)
	{
		if (const FBMCharacterRow* Row = CharactersTable->FindRow<FBMCharacterRow>(CharacterId, TEXT("Character"), false))
		{
			OutRow = *Row;
			return true;
		}
	}
	return false;
}

FText UBMDialogueSubsystem::GetSpeakerDisplayName(FName Speaker, bool bPreferCallsign)
{
	FBMCharacterRow Row;
	if (GetCharacter(Speaker, Row))
	{
		if (bPreferCallsign && !Row.Callsign.IsEmpty())
		{
			return Row.Callsign;
		}
		if (!Row.DisplayName.IsEmpty())
		{
			return Row.DisplayName;
		}
	}
	return FText::FromName(Speaker);
}

FLinearColor UBMDialogueSubsystem::GetSpeakerColor(FName Speaker)
{
	FBMCharacterRow Row;
	if (GetCharacter(Speaker, Row) && !Row.ColorHex.IsEmpty())
	{
		// FColor::FromHex accepts "#rrggbb"; FLinearColor(FColor) converts sRGB -> linear for Slate.
		return FLinearColor(FColor::FromHex(Row.ColorHex));
	}
	return FLinearColor::White;
}

FText UBMDialogueSubsystem::GetRandomBark(FName Category, FName Subcategory, FName& OutSpeaker)
{
	OutSpeaker = NAME_None;
	if (!BarksTable)
	{
		return FText::GetEmpty();
	}
	TArray<const FBMBarkRow*> Matches;
	BarksTable->ForeachRow<FBMBarkRow>(TEXT("BMBarks"), [&](const FName&, const FBMBarkRow& Row)
	{
		if (Row.Category == Category && Row.Subcategory == Subcategory)
		{
			Matches.Add(&Row);
		}
	});
	if (Matches.Num() == 0)
	{
		return FText::GetEmpty();
	}
	// Presentation-only randomness (barks are not part of deterministic sim).
	const FBMBarkRow* Pick = Matches[FMath::RandRange(0, Matches.Num() - 1)];
	OutSpeaker = Pick->Speaker;
	return Pick->Line;
}

float UBMDialogueSubsystem::ComputeDefaultDuration(const FText& Text)
{
	const UBMSettings* S = UBMSettings::Get();
	const float Chars = static_cast<float>(Text.ToString().Len());
	return FMath::Clamp(S->DialogueDurationBase + S->DialogueDurationPerChar * Chars, S->DialogueDurationMin, S->DialogueDurationMax);
}
