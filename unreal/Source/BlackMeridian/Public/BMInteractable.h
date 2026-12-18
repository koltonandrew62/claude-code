// Copyright BLACK MERIDIAN. All rights reserved.

#pragma once

#include "CoreMinimal.h"
#include "GameFramework/Actor.h"
#include "BMTypes.h"
#include "BMInteractable.generated.h"

class USphereComponent;
class ABMInteractable;

DECLARE_DYNAMIC_MULTICAST_DELEGATE_TwoParams(FBMOnInteractEvent, ABMInteractable*, Interactable, AActor*, Interactor);
DECLARE_DYNAMIC_MULTICAST_DELEGATE_TwoParams(FBMOnInteractProgress, ABMInteractable*, Interactable, float, Progress);
DECLARE_DYNAMIC_MULTICAST_DELEGATE_TwoParams(FBMOnInteractEnabledChanged, ABMInteractable*, Interactable, bool, bEnabled);

/**
 * Hold-to-interact objective (web: state.interactables / interact:start|cancel|complete).
 * The player BP calls BeginInteract on IA_Interact Started and EndInteract on Completed/Canceled;
 * progress advances while held and the interactor stays within Radius. Releasing resets progress
 * (web behaviour). On completion the mission director is notified (`interact` condition).
 */
UCLASS(Blueprintable, ClassGroup = (BlackMeridian), meta = (DisplayName = "BM Interactable"))
class BLACKMERIDIAN_API ABMInteractable : public AActor
{
	GENERATED_BODY()

public:
	ABMInteractable();

	/** Contract id, e.g. intel_laptop, crane_charge, hostage. */
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Interact")
	FName InteractId;

	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "Interact")
	EBMInteractKind Kind = EBMInteractKind::Use;

	/** Hold time in seconds. */
	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "Interact", meta = (ClampMin = "0.05"))
	float Duration = 2.f;

	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "Interact")
	FText Prompt;

	/** Use radius in cm (web default 2.2 m). */
	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "Interact", meta = (ClampMin = "10"))
	float Radius = 220.f;

	/** Pull Kind/Duration/Prompt/Radius from DT_Interactables (matching InteractId) at BeginPlay. */
	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "Interact")
	bool bApplyDataTableRow = true;

	/** Releasing the key resets progress to 0 (web behaviour). False = progress is kept. */
	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "Interact")
	bool bResetProgressOnRelease = true;

	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "Interact")
	bool bInteractEnabled = true;

	// ---- Runtime state -------------------------------------------------------------------

	UPROPERTY(BlueprintReadOnly, Category = "Interact")
	float Progress = 0.f;

	UPROPERTY(BlueprintReadOnly, Category = "Interact")
	bool bDone = false;

	UPROPERTY(BlueprintReadOnly, Category = "Interact")
	TObjectPtr<AActor> CurrentInteractor;

	// ---- API -----------------------------------------------------------------------------

	UFUNCTION(BlueprintPure, Category = "BlackMeridian|Interact")
	bool CanInteract(const AActor* Interactor) const;

	/** Starts holding. Returns false if not usable (disabled, done, out of range, someone else holding). */
	UFUNCTION(BlueprintCallable, Category = "BlackMeridian|Interact")
	bool BeginInteract(AActor* Interactor);

	/** Stops holding (key released). Cancels if not complete. */
	UFUNCTION(BlueprintCallable, Category = "BlackMeridian|Interact")
	void EndInteract(AActor* Interactor);

	UFUNCTION(BlueprintCallable, Category = "BlackMeridian|Interact")
	void SetInteractEnabled(bool bEnabled);

	/** Clears done/progress (checkpoint restore). */
	UFUNCTION(BlueprintCallable, Category = "BlackMeridian|Interact")
	void ResetInteractable();

	/** Completes immediately (debug / scripted). */
	UFUNCTION(BlueprintCallable, Category = "BlackMeridian|Interact")
	void ForceComplete(AActor* Interactor);

	UFUNCTION(BlueprintPure, Category = "BlackMeridian|Interact")
	FName GetKindName() const { return BMTypes::InteractKindToName(Kind); }

	UFUNCTION(BlueprintCallable, Category = "BlackMeridian|Interact", meta = (WorldContext = "WorldContextObject"))
	static ABMInteractable* FindInteractable(const UObject* WorldContextObject, FName Id);

	/** Nearest usable interactable within its own radius of Interactor (for HUD prompt + input). */
	UFUNCTION(BlueprintCallable, Category = "BlackMeridian|Interact")
	static ABMInteractable* FindBestInteractable(AActor* Interactor);

	// ---- Events --------------------------------------------------------------------------

	UPROPERTY(BlueprintAssignable, Category = "BlackMeridian|Interact")
	FBMOnInteractEvent OnInteractStarted;

	UPROPERTY(BlueprintAssignable, Category = "BlackMeridian|Interact")
	FBMOnInteractEvent OnInteractCanceled;

	UPROPERTY(BlueprintAssignable, Category = "BlackMeridian|Interact")
	FBMOnInteractEvent OnCompleted;

	UPROPERTY(BlueprintAssignable, Category = "BlackMeridian|Interact")
	FBMOnInteractProgress OnProgress;

	UPROPERTY(BlueprintAssignable, Category = "BlackMeridian|Interact")
	FBMOnInteractEnabledChanged OnEnabledChanged;

	virtual void Tick(float DeltaSeconds) override;

#if WITH_EDITOR
	virtual void PostEditChangeProperty(FPropertyChangedEvent& PropertyChangedEvent) override;
#endif

protected:
	virtual void BeginPlay() override;

	void ApplyDataTableRow();
	void Cancel();
	void Complete(AActor* Interactor);

	UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "Interact")
	TObjectPtr<USceneComponent> SceneRoot;

	/** Visualises Radius; overlaps are not required (distance is checked directly). */
	UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "Interact")
	TObjectPtr<USphereComponent> UseSphere;
};
