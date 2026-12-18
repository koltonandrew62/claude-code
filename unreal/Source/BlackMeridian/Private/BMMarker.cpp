// Copyright BLACK MERIDIAN. All rights reserved.

#include "BMMarker.h"
#include "Components/SceneComponent.h"
#include "Components/BillboardComponent.h"
#include "Components/ArrowComponent.h"
#include "Components/TextRenderComponent.h"
#include "Engine/Texture2D.h"
#include "Engine/World.h"
#include "EngineUtils.h"
#include "UObject/ConstructorHelpers.h"

ABMMarker::ABMMarker()
{
	PrimaryActorTick.bCanEverTick = false;
	SetHidden(true);
	SetCanBeDamaged(false);

	SceneRoot = CreateDefaultSubobject<USceneComponent>(TEXT("SceneRoot"));
	SceneRoot->SetMobility(EComponentMobility::Static);
	RootComponent = SceneRoot;

#if WITH_EDITORONLY_DATA
	Billboard = CreateEditorOnlyDefaultSubobject<UBillboardComponent>(TEXT("Billboard"));
	if (Billboard)
	{
		// Same editor sprite ATargetPoint uses.
		static ConstructorHelpers::FObjectFinderOptional<UTexture2D> SpriteFinder(TEXT("/Engine/EditorMaterials/TargetIcon"));
		if (SpriteFinder.Succeeded())
		{
			Billboard->SetSprite(SpriteFinder.Get());
		}
		Billboard->SetupAttachment(SceneRoot);
		Billboard->SetRelativeScale3D(FVector(0.5f));
		Billboard->bIsScreenSizeScaled = true;
	}

	Arrow = CreateEditorOnlyDefaultSubobject<UArrowComponent>(TEXT("Arrow"));
	if (Arrow)
	{
		Arrow->SetupAttachment(SceneRoot);
		Arrow->ArrowColor = FColor(255, 170, 40);
		Arrow->ArrowSize = 1.f;
		Arrow->bIsScreenSizeScaled = true;
	}

	Label = CreateEditorOnlyDefaultSubobject<UTextRenderComponent>(TEXT("Label"));
	if (Label)
	{
		Label->SetupAttachment(SceneRoot);
		Label->SetRelativeLocation(FVector(0.f, 0.f, 60.f));
		Label->SetHorizontalAlignment(EHTA_Center);
		Label->SetWorldSize(24.f);
		Label->SetTextRenderColor(FColor(255, 200, 90));
		Label->SetHiddenInGame(true);
	}
#endif
}

ABMMarker* ABMMarker::FindMarker(const UObject* WorldContextObject, FName Name)
{
	UWorld* World = WorldContextObject ? WorldContextObject->GetWorld() : nullptr;
	if (!World || Name.IsNone())
	{
		return nullptr;
	}
	for (TActorIterator<ABMMarker> It(World); It; ++It)
	{
		if (It->MarkerName == Name)
		{
			return *It;
		}
	}
	return nullptr;
}

TArray<ABMMarker*> ABMMarker::FindMarkersWithPrefix(const UObject* WorldContextObject, const FString& Prefix)
{
	TArray<ABMMarker*> Result;
	UWorld* World = WorldContextObject ? WorldContextObject->GetWorld() : nullptr;
	if (!World)
	{
		return Result;
	}
	for (TActorIterator<ABMMarker> It(World); It; ++It)
	{
		if (It->MarkerName.ToString().StartsWith(Prefix))
		{
			Result.Add(*It);
		}
	}

	// Natural sort: sp_gate_2 before sp_gate_10.
	auto TrailingNumber = [](const FString& S) -> int32
	{
		int32 Idx = S.Len();
		while (Idx > 0 && FChar::IsDigit(S[Idx - 1]))
		{
			--Idx;
		}
		return Idx < S.Len() ? FCString::Atoi(*S.Mid(Idx)) : -1;
	};
	Result.Sort([&TrailingNumber](const ABMMarker& A, const ABMMarker& B)
	{
		const FString SA = A.MarkerName.ToString();
		const FString SB = B.MarkerName.ToString();
		const int32 NA = TrailingNumber(SA);
		const int32 NB = TrailingNumber(SB);
		return NA != NB ? NA < NB : SA < SB;
	});
	return Result;
}

TArray<ABMMarker*> ABMMarker::FindSpawnMarkers(const UObject* WorldContextObject, FName Group)
{
	return FindMarkersWithPrefix(WorldContextObject, FString::Printf(TEXT("sp_%s_"), *Group.ToString()));
}

void ABMMarker::RefreshEditorVisuals()
{
#if WITH_EDITORONLY_DATA
	if (Label)
	{
		Label->SetText(FText::FromName(MarkerName));
	}
	if (Arrow)
	{
		// Spawn markers red, zone/route markers amber.
		const bool bSpawn = MarkerName.ToString().StartsWith(TEXT("sp_"));
		Arrow->SetArrowColor(bSpawn ? FLinearColor(1.f, 0.25f, 0.2f) : FLinearColor(1.f, 0.67f, 0.16f));
	}
#endif
}

#if WITH_EDITOR
void ABMMarker::OnConstruction(const FTransform& Transform)
{
	Super::OnConstruction(Transform);
	RefreshEditorVisuals();
}

void ABMMarker::PostEditChangeProperty(FPropertyChangedEvent& PropertyChangedEvent)
{
	Super::PostEditChangeProperty(PropertyChangedEvent);
	RefreshEditorVisuals();
	if (PropertyChangedEvent.GetPropertyName() == GET_MEMBER_NAME_CHECKED(ABMMarker, MarkerName) && !MarkerName.IsNone())
	{
		SetActorLabel(FString::Printf(TEXT("Marker_%s"), *MarkerName.ToString()));
	}
}
#endif
