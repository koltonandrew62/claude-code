// Copyright BLACK MERIDIAN. All rights reserved.

#include "BMWeaponStatsLibrary.h"
#include "BMSettings.h"
#include "Engine/DataTable.h"

bool UBMWeaponStatsLibrary::GetWeaponRow(FName WeaponId, FBMWeaponRow& OutRow)
{
	if (const UDataTable* Table = UBMSettings::LoadTable(UBMSettings::Get()->WeaponsTable))
	{
		if (const FBMWeaponRow* Row = Table->FindRow<FBMWeaponRow>(WeaponId, TEXT("BMWeapons"), false))
		{
			OutRow = *Row;
			return true;
		}
	}
	return false;
}

bool UBMWeaponStatsLibrary::GetEnemyTypeRow(FName EnemyType, FBMEnemyTypeRow& OutRow)
{
	if (const UDataTable* Table = UBMSettings::LoadTable(UBMSettings::Get()->EnemyTypesTable))
	{
		if (const FBMEnemyTypeRow* Row = Table->FindRow<FBMEnemyTypeRow>(EnemyType, TEXT("BMEnemyTypes"), false))
		{
			OutRow = *Row;
			return true;
		}
	}
	return false;
}

TArray<FName> UBMWeaponStatsLibrary::GetAllWeaponIds()
{
	if (const UDataTable* Table = UBMSettings::LoadTable(UBMSettings::Get()->WeaponsTable))
	{
		return Table->GetRowNames();
	}
	return TArray<FName>();
}

float UBMWeaponStatsLibrary::FalloffDamage(float BaseDamage, float MinDamage, float FalloffStart, float FalloffEnd, float Distance)
{
	if (Distance <= FalloffStart)
	{
		return BaseDamage;
	}
	const float Span = FalloffEnd - FalloffStart;
	const float Alpha = Span > KINDA_SMALL_NUMBER ? FMath::Min(1.f, (Distance - FalloffStart) / Span) : 1.f;
	// Same as web: max(min, base - (base - min) * t).
	return FMath::Max(MinDamage, BaseDamage - (BaseDamage - MinDamage) * Alpha);
}

float UBMWeaponStatsLibrary::DamageAtDistance(const FBMWeaponRow& Weapon, float DistanceCm, bool bHeadshot)
{
	const float Damage = FalloffDamage(Weapon.DamageBase, Weapon.DamageMin, Weapon.DamageFalloffStart, Weapon.DamageFalloffEnd, DistanceCm);
	return bHeadshot ? Damage * Weapon.DamageHeadMult : Damage;
}

float UBMWeaponStatsLibrary::DamageAtDistanceById(FName WeaponId, float DistanceCm, bool bHeadshot)
{
	FBMWeaponRow Row;
	return GetWeaponRow(WeaponId, Row) ? DamageAtDistance(Row, DistanceCm, bHeadshot) : 0.f;
}

float UBMWeaponStatsLibrary::ApplyArmor(float Damage, float Armor)
{
	return Damage * (1.f - FMath::Clamp(Armor, 0.f, 1.f));
}

float UBMWeaponStatsLibrary::SecondsBetweenShots(const FBMWeaponRow& Weapon)
{
	return Weapon.Rpm > 0.f ? 60.f / Weapon.Rpm : 0.1f;
}

bool UBMWeaponStatsLibrary::IsSingleShot(const FBMWeaponRow& Weapon)
{
	return Weapon.FireMode == TEXT("semi") || Weapon.FireMode == TEXT("bolt") || Weapon.FireMode == TEXT("pump");
}

float UBMWeaponStatsLibrary::SpreadForAds(const FBMWeaponRow& Weapon, float AdsAlpha)
{
	return FMath::Lerp(Weapon.HipSpread, Weapon.AdsSpread, FMath::Clamp(AdsAlpha, 0.f, 1.f));
}

FVector UBMWeaponStatsLibrary::GameToUnrealLocation(FVector GameMetres)
{
	const float U = UBMSettings::Get()->UnitsPerMeter;
	return FVector(-GameMetres.Z * U, GameMetres.X * U, GameMetres.Y * U);
}

float UBMWeaponStatsLibrary::GameToUnrealYaw(float GameYawRadians)
{
	return -FMath::RadiansToDegrees(GameYawRadians);
}

float UBMWeaponStatsLibrary::MetersToUnreal(float Meters)
{
	return Meters * UBMSettings::Get()->UnitsPerMeter;
}

FLinearColor UBMWeaponStatsLibrary::HexToLinearColor(const FString& Hex)
{
	return Hex.IsEmpty() ? FLinearColor::White : FLinearColor(FColor::FromHex(Hex));
}
