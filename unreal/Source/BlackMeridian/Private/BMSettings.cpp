// Copyright BLACK MERIDIAN. All rights reserved.

#include "BMSettings.h"
#include "BlackMeridian.h"

UBMSettings::UBMSettings()
{
	CategoryName = TEXT("Game");
	SectionName = TEXT("Black Meridian");
}

UDataTable* UBMSettings::LoadTable(const TSoftObjectPtr<UDataTable>& Table)
{
	if (Table.IsNull())
	{
		return nullptr;
	}
	UDataTable* Loaded = Table.LoadSynchronous();
	if (!Loaded)
	{
		UE_LOG(LogBlackMeridian, Warning, TEXT("BMSettings: DataTable '%s' could not be loaded."), *Table.ToString());
	}
	return Loaded;
}
