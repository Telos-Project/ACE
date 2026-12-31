// A script of steps for a test: [{ "wait": seconds }, { "set": entity, "data": {...} }, { "key": code, "for": seconds },
// { "dump": [entity ...], "label": name }, { "shot": png }, { "quit": true }]. Each dump is added to the output file as the run goes on.
#include "AceCore.h"
#include "Misc/FileHelper.h"
#include "Misc/Paths.h"
#include "UnrealClient.h"

struct FAceDriveState
{
	TArray<FVal> Steps;
	int At = -1;
	double Until = 0;
	FString Out;
	TArray<FVal> Dumps;
	TArray<TPair<FString, double>> Releases;
	double Started = 0;
	bool Done = false;
};

void AceDriveBegin(UAceSubsystem& Rt, const FString& Path)
{
	FString Text;
	if (!FFileHelper::LoadFileToString(Text, *Path)) { UE_LOG(LogTemp, Error, TEXT("[ace] no drive file %s"), *Path); return; }
	FObj Spec = AceJ::Parse(Text);
	if (!Spec.IsValid()) return;
	TSharedPtr<FAceDriveState> D = MakeShared<FAceDriveState>();
	FVal S = AceJ::Get(Spec, TEXT("steps"));
	if (S.IsValid() && S->Type == EJson::Array) D->Steps = S->AsArray();
	D->Out = FPaths::ConvertRelativePathToFull(AceJ::Str(Spec, TEXT("out"), TEXT("ace-drive-out.json")));
	D->Started = FPlatformTime::Seconds();
	Rt.Drv = D;
	UE_LOG(LogTemp, Display, TEXT("[ace] drive: %d steps"), D->Steps.Num());
}

static void Finish(UAceSubsystem& Rt, FAceDriveState& D)
{
	D.Done = true;
	FObj O = MakeShared<FJsonObject>();
	O->SetArrayField(TEXT("dumps"), D.Dumps);
	O->SetNumberField(TEXT("frames"), Rt.Frame);
	O->SetNumberField(TEXT("seconds"), FPlatformTime::Seconds() - D.Started);
	FObj Prof = MakeShared<FJsonObject>();
	for (const auto& KV : Rt.Prof) Prof->SetNumberField(KV.Key, KV.Value);
	O->SetObjectField(TEXT("profileMs"), Prof);
	FFileHelper::SaveStringToFile(AceJ::Write(O), *D.Out, FFileHelper::EEncodingOptions::ForceUTF8WithoutBOM);
	UE_LOG(LogTemp, Display, TEXT("[ace] drive done: %s"), *D.Out);
	FPlatformMisc::RequestExit(false);
}

void AceDriveTick(UAceSubsystem& Rt)
{
	if (!Rt.Drv.IsValid()) return;
	FAceDriveState& D = *static_cast<FAceDriveState*>(Rt.Drv.Get());
	if (D.Done || Rt.Frame < 3) return;
	for (int i = D.Releases.Num() - 1; i >= 0; i--) if (Rt.Elapsed >= D.Releases[i].Value) { Rt.Virtual.Remove(D.Releases[i].Key); D.Releases.RemoveAt(i); }
	while (true)
	{
		if (D.At >= 0 && Rt.Elapsed < D.Until) return;
		D.At++;
		if (D.At >= D.Steps.Num()) { Finish(Rt, D); return; }
		FObj S = D.Steps[D.At]->AsObject();
		if (AceJ::Has(S, TEXT("wait"))) { D.Until = Rt.Elapsed + AceJ::Num(S, TEXT("wait"), 0); continue; }
		if (AceJ::Has(S, TEXT("set")))
		{
			FAceEnt** E = Rt.EntByKey.Find(AceJ::Str(S, TEXT("set"), TEXT("")));
			if (!E) { UE_LOG(LogTemp, Warning, TEXT("[ace] drive: no entity %s"), *AceJ::Str(S, TEXT("set"), TEXT(""))); }
			else { FVal Dv = AceJ::Clone(AceJ::Get(S, TEXT("data"))); if (Dv.IsValid() && Dv->Type == EJson::Object) { AceJ::MergeStructural = false; AceJ::Merge((*E)->Data, Dv->AsObject()); if (AceJ::MergeStructural) Rt.bCollect = true; } }
			continue;
		}
		if (AceJ::Has(S, TEXT("key")))
		{
			FString K = AceJ::Str(S, TEXT("key"), TEXT(""));
			Rt.Virtual.Add(K);
			D.Releases.Add(TPair<FString, double>(K, Rt.Elapsed + AceJ::Num(S, TEXT("for"), 0.1) + 0.05));
			continue;
		}
		if (AceJ::Has(S, TEXT("dump")))
		{
			FObj One = MakeShared<FJsonObject>();
			One->SetStringField(TEXT("label"), AceJ::Str(S, TEXT("label"), TEXT("")));
			One->SetNumberField(TEXT("frame"), Rt.Frame); One->SetNumberField(TEXT("elapsed"), Rt.Elapsed);
			FObj Es = MakeShared<FJsonObject>();
			for (const FString& K : AceJ::StrList(AceJ::Get(S, TEXT("dump")))) { FAceEnt** E = Rt.EntByKey.Find(K); if (E) Es->SetField(K, AceJ::Clone(MakeShared<FJsonValueObject>((*E)->Pkg))); else if (K == TEXT("engine")) Es->SetField(K, AceJ::Clone(MakeShared<FJsonValueObject>(AceJ::Obj(AceJ::Obj(Rt.Root, TEXT("packages")), TEXT("engine"))))); }
			One->SetObjectField(TEXT("entities"), Es);
			One->SetField(TEXT("errors"), AceJ::StrArr(Rt.Errors));
			D.Dumps.Add(MakeShared<FJsonValueObject>(One));
			continue;
		}
		if (AceJ::Has(S, TEXT("shot")))
		{
			FString P = AceJ::Str(S, TEXT("shot"), TEXT("shot.png"));
			FScreenshotRequest::RequestScreenshot(P, true, false);
			continue;
		}
		if (AceJ::Has(S, TEXT("quit"))) { Finish(Rt, D); return; }
	}
}
