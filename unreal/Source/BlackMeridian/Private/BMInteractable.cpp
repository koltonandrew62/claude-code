// Copyright BLACK MERIDIAN. All rights reserved.

#include "BMInteractable.h"
#include "BlackMeridian.h"
#include "BMSettings.h"
#include "BMMissionDirectorSubsystem.h"
#include "Components/SphereComponent.h"
#include "Engine/DataTable.h"
#include "Engine/World.h"
#include "EngineUtils.h"

ABMInteractable::ABMInteractable()
{
	PrimaryActorTick.bCanEverTick = true;
	PrimaryActorTick.bStartWithTickEnabled = false; // only ticks while someone is holding

	SceneRoot = CreateDefaultSubobject<USceneComponent>(TEXT("SceneRoot"));
	RootComponent = SceneRoot;

	UseSphere = CreateDefaultSubobject<USphereComponent>(TEXT("UseSphere"));
	UseSphere->SetupAttachment(SceneRoot);
	UseSphere->SetSphereRadius(Radius);
	UseSphere->SetCollisionEnabled(ECollisionEnabled::NoCollision);
	UseSphere->SetHiddenInGame(true);
	UseSphere->ShapeColor = FColor(80, 200, 255);

	Prompt = NSLOCTEXT("BlackMeridian", "InteractDefault", "Interact");
}

void ABMInteractable::BeginPlay()
{
	if (bApplyDataTableRow)
	{
		ApplyDataTableRow();
	}
	UseSphere->SetSphereRadius(Radius);
	Super::BeginPlay();
}

void ABMInteractable::ApplyDataTableRow()
{
	UDataTable* Table = UBMSettings::LoadTable(UBMSettings::Get()->InteractablesTable);
	if (!Table || InteractId.IsNone())
	{
		return;
	}

	// Prefer the row for the mission's level; rows are keyed <level>__<id>.
	FName LevelId = NAME_None;
	if (const UWorld* World = GetWorld())
	{
		if (const UBMMissionDirectorSubsystem* Director = World->GetSubsystem<UBMMissionDirectorSubsystem>())
		{
			LevelId = Director->GetCurrentLevelId();
		}
	}

	const FBMInteractableRow* Match = nullptr;
	Table->ForeachRow<FBMInteractableRow>(TEXT("BMInteractable"), [&](const FName&, const FBMInteractableRow& Row)
	{
		if (Row.InteractId != InteractId)
		{
			return;
		}
		if (!Match || (!LevelId.IsNone() && Row.Level == LevelId))
		{
			Match = &Row;
		}
	});

	if (Match)
	{
		Kind = BMTypes::ParseInteractKind(Match->Kind);
		Duration = Match->Duration > 0.f ? Match->Duration : Duration;
		if (!Match->Prompt.IsEmpty())
		{
			Prompt = Match->Prompt;
		}
		if (Match->Radius > 0.f)
		{
			Radius = Match->Radius;
		}
	}
}

bool ABMInteractable::CanInteract(const AActor* Interactor) const
{
	if (!Interactor || !bInteractEnabled || bDone)
	{
		return false;
	}
	if (CurrentInteractor && CurrentInteractor != Interactor)
	{
		return false;
	}
	// Web uses horizontal (XZ) distance; keep a generous vertical tolerance for stairs/floors.
	const FVector Delta = Interactor->GetActorLocation() - GetActorLocation();
	return Delta.Size2D() <= Radius && FMath::Abs(Delta.Z) <= FMath::Max(Radius, 200.f);
}

bool ABMInteractable::BeginInteract(AActor* Interactor)
{
	if (!CanInteract(Interactor))
	{
		return false;
	}
	if (CurrentInteractor == Interactor)
	{
		return true;
	}
	CurrentInteractor = Interactor;
	if (bResetProgressOnRelease)
	{
		Progress = 0.f;
	}
	SetActorTickEnabled(true);
	OnInteractStarted.Broadcast(this, Interactor);
	return true;
}

void ABMInteractable::EndInteract(AActor* Interactor)
{
	if (!CurrentInteractor || (Interactor && Interactor != CurrentInteractor))
	{
		return;
	}
	Cancel();
}

void ABMInteractable::Cancel()
{
	AActor* Previous = CurrentInteractor;
	CurrentInteractor = nullptr;
	SetActorTickEnabled(false);
	if (bResetProgressOnRelease)
	{
		Progress = 0.f;
		OnProgress.Broadcast(this, Progress);
	}
	if (Previous && !bDone)
	{
		OnInteractCanceled.Broadcast(this, Previous);
	}
}

void ABMInteractable::Tick(float DeltaSeconds)
{
	Super::Tick(DeltaSeconds);

	if (!CurrentInteractor)
	{
		SetActorTickEnabled(false);
		return;
	}
	if (!IsValid(CurrentInteractor) || !bInteractEnabled || bDone)
	{
		Cancel();
		return;
	}
	// Walked out of range: cancel (web: leaving the radius stops the hold).
	const FVector Delta = CurrentInteractor->GetActorLocation() - GetActorLocation();
	if (Delta.Size2D() > Radius)
	{
		Cancel();
		return;
	}

	Progress = FMath::Min(1.f, Progress + DeltaSeconds / FMath::Max(Duration, 0.05f));
	OnProgress.Broadcast(this, Progress);
	if (Progress >= 1.f)
	{
		Complete(CurrentInteractor);
	}
}

void ABMInteractable::Complete(AActor* Interactor)
{
	if (bDone)
	{
		return;
	}
	bDone = true;
	Progress = 1.f;
	CurrentInteractor = nullptr;
	SetActorTickEnabled(false);

	if (UWorld* World = GetWorld())
	{
		if (UBMMissionDirectorSubsystem* Director = World->GetSubsystem<UBMMissionDirectorSubsystem>())
		{
			Director->NotifyInteractCompleted(InteractId);
		}
	}
	OnCompleted.Broadcast(this, Interactor);
}

void ABMInteractable::ForceComplete(AActor* Interactor)
{
	Complete(Interactor);
}

void ABMInteractable::SetInteractEnabled(bool bEnabled)
{
	if (bInteractEnabled == bEnabled)
	{
		return;
	}
	bInteractEnabled = bEnabled;
	if (!bEnabled && CurrentInteractor)
	{
		Cancel();
	}
	OnEnabledChanged.Broadcast(this, bEnabled);
}

void ABMInteractable::ResetInteractable()
{
	CurrentInteractor = nullptr;
	SetActorTickEnabled(false);
	bDone = false;
	Progress = 0.f;
	OnProgress.Broadcast(this, Progress);
}

ABMInteractable* ABMInteractable::FindInteractable(const UObject* WorldContextObject, FName Id)
{
	UWorld* World = WorldContextObject ? WorldContextObject->GetWorld() : nullptr;
	if (!World || Id.IsNone())
	{
		return nullptr;
	}
	for (TActorIterator<ABMInteractable> It(World); It; ++It)
	{
		if (It->InteractId == Id)
		{
			return *It;
		}
	}
	return nullptr;
}

ABMInteractable* ABMInteractable::FindBestInteractable(AActor* Interactor)
{
	UWorld* World = Interactor ? Interactor->GetWorld() : nullptr;
	if (!World)
	{
		return nullptr;
	}
	ABMInteractable* Best = nullptr;
	float BestDistSq = TNumericLimits<float>::Max();
	for (TActorIterator<ABMInteractable> It(World); It; ++It)
	{
		if (!It->CanInteract(Interactor))
		{
			continue;
		}
		const float DistSq = FVector::DistSquared2D(It->GetActorLocation(), Interactor->GetActorLocation());
		if (DistSq < BestDistSq)
		{
			BestDistSq = DistSq;
			Best = *It;
		}
	}
	return Best;
}

#if WITH_EDITOR
void ABMInteractable::PostEditChangeProperty(FPropertyChangedEvent& PropertyChangedEvent)
{
	Super::PostEditChangeProperty(PropertyChangedEvent);
	if (UseSphere)
	{
		UseSphere->SetSphereRadius(Radius);
	}
}
#endif
