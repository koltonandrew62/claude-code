// Copyright BLACK MERIDIAN. All rights reserved.

#pragma once

#include "CoreMinimal.h"
#include "GameFramework/Actor.h"
#include "BMMarker.generated.h"

class UBillboardComponent;
class UArrowComponent;
class UTextRenderComponent;

/**
 * Named point in a level: the Unreal equivalent of LevelDef.markers in the web build
 * (player_start, extract, zone names, spawn markers sp_<group>_<n>, interactable anchors).
 * The actor's forward (X) axis is the marker yaw. Invisible in game.
 */
UCLASS(Blueprintable, ClassGroup = (BlackMeridian), meta = (DisplayName = "BM Marker"))
class BLACKMERIDIAN_API ABMMarker : public AActor
{
	GENERATED_BODY()

public:
	ABMMarker();

	/** Contract marker name, e.g. "dock_gate", "extract", "sp_yard_3". */
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Marker")
	FName MarkerName;

	/** Finds the first marker with this exact name in the world (linear scan; the director caches). */
	UFUNCTION(BlueprintCallable, Category = "BlackMeridian|Markers", meta = (WorldContext = "WorldContextObject"))
	static ABMMarker* FindMarker(const UObject* WorldContextObject, FName Name);

	/** All markers whose name starts with Prefix, sorted by trailing number then name (sp_gate_1, sp_gate_2, ... sp_gate_10). */
	UFUNCTION(BlueprintCallable, Category = "BlackMeridian|Markers", meta = (WorldContext = "WorldContextObject"))
	static TArray<ABMMarker*> FindMarkersWithPrefix(const UObject* WorldContextObject, const FString& Prefix);

	/** Spawn markers for a group: prefix "sp_<Group>_". */
	UFUNCTION(BlueprintCallable, Category = "BlackMeridian|Markers", meta = (WorldContext = "WorldContextObject"))
	static TArray<ABMMarker*> FindSpawnMarkers(const UObject* WorldContextObject, FName Group);

	UFUNCTION(BlueprintPure, Category = "BlackMeridian|Markers")
	FTransform GetMarkerTransform() const { return GetActorTransform(); }

#if WITH_EDITOR
	virtual void OnConstruction(const FTransform& Transform) override;
	virtual void PostEditChangeProperty(FPropertyChangedEvent& PropertyChangedEvent) override;
#endif

protected:
	UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "Marker")
	TObjectPtr<USceneComponent> SceneRoot;

#if WITH_EDITORONLY_DATA
	UPROPERTY()
	TObjectPtr<UBillboardComponent> Billboard;

	UPROPERTY()
	TObjectPtr<UArrowComponent> Arrow;

	UPROPERTY()
	TObjectPtr<UTextRenderComponent> Label;
#endif

private:
	void RefreshEditorVisuals();
};
