// Copyright BLACK MERIDIAN. All rights reserved.

#pragma once

#include "CoreMinimal.h"
#include "Kismet/BlueprintFunctionLibrary.h"
#include "BMTypes.h"
#include "BMWeaponStatsLibrary.generated.h"

/**
 * Pure lookups/maths shared by weapons, AI and UI. Mirrors game/src/weapons/weaponLogic.js
 * (damageAtDistance) and the exporter's axis conventions (unreal/Content/Data/README.md).
 */
UCLASS()
class BLACKMERIDIAN_API UBMWeaponStatsLibrary : public UBlueprintFunctionLibrary
{
	GENERATED_BODY()

public:
	// ---- Table lookups -------------------------------------------------------------------

	/** DT_Weapons row (rifle smg shotgun sniper lmg pistol). */
	UFUNCTION(BlueprintCallable, Category = "BlackMeridian|Weapons", meta = (ExpandBoolAsExecs = "ReturnValue"))
	static bool GetWeaponRow(FName WeaponId, FBMWeaponRow& OutRow);

	/** DT_EnemyTypes row (rifleman smg shotgunner heavy sniper officer). */
	UFUNCTION(BlueprintCallable, Category = "BlackMeridian|Weapons", meta = (ExpandBoolAsExecs = "ReturnValue"))
	static bool GetEnemyTypeRow(FName EnemyType, FBMEnemyTypeRow& OutRow);

	UFUNCTION(BlueprintCallable, Category = "BlackMeridian|Weapons")
	static TArray<FName> GetAllWeaponIds();

	// ---- Damage --------------------------------------------------------------------------

	/**
	 * Linear falloff: full BaseDamage up to FalloffStart, lerps to MinDamage at FalloffEnd, MinDamage beyond.
	 * Distances in any consistent unit (cm for table rows).
	 */
	UFUNCTION(BlueprintPure, Category = "BlackMeridian|Weapons")
	static float FalloffDamage(float BaseDamage, float MinDamage, float FalloffStart, float FalloffEnd, float Distance);

	/** Per-pellet damage for a hit at DistanceCm (web damageAtDistance). */
	UFUNCTION(BlueprintPure, Category = "BlackMeridian|Weapons")
	static float DamageAtDistance(const FBMWeaponRow& Weapon, float DistanceCm, bool bHeadshot);

	/** Convenience: looks the row up first. Returns 0 for an unknown id. */
	UFUNCTION(BlueprintCallable, Category = "BlackMeridian|Weapons")
	static float DamageAtDistanceById(FName WeaponId, float DistanceCm, bool bHeadshot);

	/** Damage after armour (0..1 reduction, DT_EnemyTypes.Armor). */
	UFUNCTION(BlueprintPure, Category = "BlackMeridian|Weapons")
	static float ApplyArmor(float Damage, float Armor);

	/** 60 / Rpm. */
	UFUNCTION(BlueprintPure, Category = "BlackMeridian|Weapons")
	static float SecondsBetweenShots(const FBMWeaponRow& Weapon);

	/** True for semi/bolt/pump (one shot per trigger press). */
	UFUNCTION(BlueprintPure, Category = "BlackMeridian|Weapons")
	static bool IsSingleShot(const FBMWeaponRow& Weapon);

	/** Spread in degrees for an ADS blend (0 = hip, 1 = fully aimed). */
	UFUNCTION(BlueprintPure, Category = "BlackMeridian|Weapons")
	static float SpreadForAds(const FBMWeaponRow& Weapon, float AdsAlpha);

	// ---- Web <-> Unreal space (for *Json payloads, which stay in game units) -------------

	/** Game metres, Y-up, -Z forward -> UE cm: (X=-z, Y=x, Z=y) * 100. */
	UFUNCTION(BlueprintPure, Category = "BlackMeridian|Space")
	static FVector GameToUnrealLocation(FVector GameMetres);

	/** Game yaw radians (CCW, 0 = -Z) -> UE yaw degrees (CW, 0 = +X). */
	UFUNCTION(BlueprintPure, Category = "BlackMeridian|Space")
	static float GameToUnrealYaw(float GameYawRadians);

	/** Game metres -> UE cm (UBMSettings::UnitsPerMeter). */
	UFUNCTION(BlueprintPure, Category = "BlackMeridian|Space")
	static float MetersToUnreal(float Meters);

	/** "#rrggbb" -> linear colour (white on failure). */
	UFUNCTION(BlueprintPure, Category = "BlackMeridian|Space")
	static FLinearColor HexToLinearColor(const FString& Hex);
};
