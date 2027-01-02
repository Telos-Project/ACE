// The runtime: it owns the document, runs the scripts, and each frame makes the Unreal scene what the document says (ACE Liberty 2.2.6).
#include "AceCore.h"
#include "Components/DirectionalLightComponent.h"
#include "Engine/World.h"
#include "Engine/GameViewportClient.h"
#include "Engine/Engine.h"
#include "GameFramework/PlayerController.h"
#include "GameFramework/PlayerInput.h"
#include "GameFramework/WorldSettings.h"
#include "Camera/CameraActor.h"
#include "Camera/CameraComponent.h"
#include "Components/SceneComponent.h"
#include "Components/PrimitiveComponent.h"
#include "EngineUtils.h"
#include "Kismet/GameplayStatics.h"
#include "Misc/FileHelper.h"
#include "Misc/Paths.h"
#include "Misc/CommandLine.h"
#include "HAL/PlatformFileManager.h"

DEFINE_LOG_CATEGORY_STATIC(LogAce, Log, All);

// The game to play: the one named on the command line (-ace-game=...), or else the game that a telos-ace build leaves beside the project
// (../game/game.json from the project folder), so that Play in the editor works with no arguments.
static bool AceGamePath(FString& Out)
{
	if (FParse::Value(FCommandLine::Get(), TEXT("-ace-game="), Out)) return true;
	FString Beside = FPaths::ConvertRelativePathToFull(FPaths::ProjectDir(), TEXT("../game/game.json"));
	FPaths::NormalizeFilename(Beside);
	if (FPaths::FileExists(Beside)) { Out = Beside; return true; }
	return false;
}

bool UAceSubsystem::DoesSupportWorldType(const EWorldType::Type WorldType) const { return WorldType == EWorldType::Game || WorldType == EWorldType::PIE; }

bool UAceSubsystem::ShouldCreateSubsystem(UObject* Outer) const
{
	FString G;
	return AceGamePath(G) && Super::ShouldCreateSubsystem(Outer);
}

void UAceSubsystem::OnWorldBeginPlay(UWorld& InWorld)
{
	Super::OnWorldBeginPlay(InWorld);
	FString G;
	AceGamePath(G);
	FString Store;
	if (FParse::Value(FCommandLine::Get(), TEXT("-ace-storage="), Store)) StorageDir = Store; else StorageDir = FPaths::ProjectSavedDir();

	// the map that was loaded is not ours: what it lights and draws is let go of
	for (TActorIterator<AActor> It(&InWorld); It; ++It)
	{
		FString C = It->GetClass()->GetName();
		if (C.Contains(TEXT("Light")) || C.Contains(TEXT("Sky")) || C.Contains(TEXT("Fog")) || C.Contains(TEXT("Cloud")) || C.Contains(TEXT("StaticMesh")) || C.Contains(TEXT("PostProcess")) || C.Contains(TEXT("Atmosphere")))
			It->Destroy();
	}

	FActorSpawnParameters P; P.Name = TEXT("AceHolder");
	Holder = InWorld.SpawnActor<AActor>(AActor::StaticClass(), FTransform::Identity, P);
	USceneComponent* HRoot = NewObject<USceneComponent>(Holder, TEXT("Root"));
	Holder->SetRootComponent(HRoot);
	HRoot->RegisterComponent();
	FActorSpawnParameters VP; VP.Name = TEXT("AceView");
	View = InWorld.SpawnActor<ACameraActor>(ACameraActor::StaticClass(), FTransform::Identity, VP);
	if (UCameraComponent* Cc = View->GetCameraComponent()) Cc->bConstrainAspectRatio = false;
	if (APlayerController* Pc = UGameplayStatics::GetPlayerController(&InWorld, 0)) Pc->SetViewTarget(View);

	if (!Load(G)) { UE_LOG(LogAce, Error, TEXT("[ace] cannot load %s"), *G); return; }
	FString D;
	if (FParse::Value(FCommandLine::Get(), TEXT("-ace-drive="), D)) AceDriveBegin(*this, D);
}

void UAceSubsystem::Deinitialize()
{
	Js.Reset();
	Super::Deinitialize();
}

bool UAceSubsystem::Load(const FString& GamePath)
{
	FString Text;
	if (!FFileHelper::LoadFileToString(Text, *GamePath)) return false;
	Base = FPaths::GetPath(GamePath);
	{
		// the places the document names on the web were fetched when the game was built
		FString RemoteText;
		if (FFileHelper::LoadFileToString(RemoteText, *FPaths::Combine(Base, TEXT("assets"), TEXT("remote.json"))))
			if (FObj Rm = AceJ::Parse(RemoteText)) for (const auto& KV : Rm->Values) { FString Got; if (KV.Value.IsValid() && KV.Value->TryGetString(Got)) { FString K = FString(KV.Key); Remote.Add(K, Got); } }
	}
	Root = AceJ::Parse(Text);
	if (!Root.IsValid()) return false;
	FObj Pk = AceJ::Ensure(Root, TEXT("packages"));
	Pk->RemoveField(TEXT("engine"));
	AceMakeOps(Ops);
	Ops.Sort([](const TSharedPtr<FAceOp>& A, const TSharedPtr<FAceOp>& B) { return A->Order() < B->Order(); });
	Js = MakeUnique<FAceScripts>(*this);
	bLoaded = true;
	return true;
}

FString UAceSubsystem::Resolve(const FString& L) const
{
	if (const FString* Got = Remote.Find(L)) return Resolve(*Got);
	if (L.StartsWith(TEXT("http://")) || L.StartsWith(TEXT("https://")) || !FPaths::IsRelative(L)) return L;
	FString Full = FPaths::ConvertRelativePathToFull(Base, L);
	// the exporter writes a WAV beside other audio and an MP4 beside a WebM; those are what the engine reads
	FString Ext = FPaths::GetExtension(Full).ToLower();
	if (Ext == TEXT("mp3") || Ext == TEXT("ogg") || Ext == TEXT("oga") || Ext == TEXT("flac") || Ext == TEXT("aac") || Ext == TEXT("m4a")) { FString W = FPaths::ChangeExtension(Full, TEXT("wav")); if (FPaths::FileExists(W)) return W; }
	if (Ext == TEXT("webm") || Ext == TEXT("ogv")) { FString M = FPaths::ChangeExtension(Full, TEXT("mp4")); if (FPaths::FileExists(M)) return M; }
	return Full;
}

void UAceSubsystem::Fail(FAceRec* R, const FString& Hook, const FString& Msg)
{
	FString M = (R ? R->Type + TEXT(" ") + R->Key : FString(TEXT("runtime"))) + TEXT(" ") + Hook + TEXT(": ") + Msg;
	if (Errors.Num() < 20) Errors.Add(M);
	if (R && R->State.IsValid()) R->State->SetStringField(TEXT("error"), Msg);
	static TSet<FString> Logged;
	bool bNew = false; Logged.Add((R ? R->Key : FString()) + Hook, &bNew);
	if (bNew) UE_LOG(LogAce, Error, TEXT("[ace] %s"), *M);
}

void UAceSubsystem::Mark(const FString& K)
{
	double T = FPlatformTime::Seconds();
	double& V = Prof.FindOrAdd(K);
	V += (T - MarkT) * 1000.0;
	MarkT = T;
}

// ---------------------------------------------------------------- the frame

void UAceSubsystem::Tick(float DeltaTime)
{
	if (!bLoaded || !Holder) return;
	OldEnts.Reset(); OldRecs.Reset();
	Delta = FMath::Clamp((double)DeltaTime, 0.0005, 0.1);
	MarkT = FPlatformTime::Seconds();
	Frame++;
	Elapsed += Delta;
	Errors.Reset();
	{ TFunction<void()> F; while (Late.Dequeue(F)) F(); }
	ReadKeys();
	WriteReserved(Delta); Mark(TEXT("reserved"));
	if (bCollect) { bCollect = false; Collect(); }
	Mark(TEXT("collect"));
	if (Frame == 1) Js->Run(TEXT("start"));
	Js->Run(TEXT("update")); Mark(TEXT("script"));
	Reconcile(); Mark(TEXT("reconcile"));
	if (HasWorldText && !TextLightDone && Frame >= 3)
	{
		// a lettering in a scene with no light of its own would be black on black: it gets a light of its own
		TextLightDone = true;
		bool Lit = false;
		for (TObjectIterator<ULightComponentBase> L; L; ++L) if (L->GetWorld() == GetWorld() && !L->HasAnyFlags(RF_ClassDefaultObject) && L->IsRegistered()) { Lit = true; break; }
		if (!Lit)
		{
			UDirectionalLightComponent* Dl = NewObject<UDirectionalLightComponent>(Holder);
			Dl->SetMobility(EComponentMobility::Movable); Dl->SetupAttachment(Holder->GetRootComponent());
			Dl->SetWorldRotation(FRotator(0, 0, 0)); Dl->SetIntensity(3.f); Dl->SetAtmosphereSunLight(false);
			Dl->RegisterComponent();
			Assets.Add(TEXT("textlight"), Dl);
		}
	}
	for (FAceEnt* E : Ents) WriteEntityState(E);
	for (TSharedPtr<FAceOp>& Op : Ops)
		for (FAceRec* R : Recs)
			if (R->Type == Op->Type())
			{
				FAceInst* I = Insts.Find(R->Key);
				if (I) Op->Update(*this, *R, *I);
			}
	Mark(TEXT("ops"));
	UpdateView();
	for (FAceEnt* E : Ents) WriteEntityState(E);
	Simulate(Delta); Mark(TEXT("simulate"));
	AceDriveTick(*this);
}

void UAceSubsystem::Simulate(double Dt)
{
	Spent = FMath::Min(Spent + Dt, Step * 4);
	bool bAgain = false;
	while (Spent >= Step - 1e-9)
	{
		Spent -= Step;
		Js->Run(TEXT("step"), bAgain); bAgain = true;
	}
}

// ---------------------------------------------------------------- the reserved entity

static FKey KeyOf(const FString& Name)
{
	if (Name.StartsWith(TEXT("Key")) && Name.Len() == 4) return FKey(FName(*Name.Right(1)));
	if (Name.StartsWith(TEXT("Digit")))
	{
		static const TCHAR* W[] = { TEXT("Zero"), TEXT("One"), TEXT("Two"), TEXT("Three"), TEXT("Four"), TEXT("Five"), TEXT("Six"), TEXT("Seven"), TEXT("Eight"), TEXT("Nine") };
		int D = FCString::Atoi(*Name.Right(1));
		return FKey(FName(W[FMath::Clamp(D, 0, 9)]));
	}
	if (Name == TEXT("Space")) return EKeys::SpaceBar;
	if (Name == TEXT("Tab")) return EKeys::Tab;
	if (Name == TEXT("Enter")) return EKeys::Enter;
	if (Name == TEXT("Escape")) return EKeys::Escape;
	if (Name == TEXT("ShiftLeft")) return EKeys::LeftShift;
	if (Name == TEXT("ShiftRight")) return EKeys::RightShift;
	if (Name == TEXT("ControlLeft")) return EKeys::LeftControl;
	if (Name == TEXT("ArrowLeft")) return EKeys::Left;
	if (Name == TEXT("ArrowRight")) return EKeys::Right;
	if (Name == TEXT("ArrowUp")) return EKeys::Up;
	if (Name == TEXT("ArrowDown")) return EKeys::Down;
	return EKeys::Invalid;
}

void UAceSubsystem::ReadKeys()
{
	TSet<FString> Before = KeysDown;
	KeysDown.Reset();
	APlayerController* Pc = UGameplayStatics::GetPlayerController(GetWorld(), 0);
	static TArray<FString> Names;
	if (Names.Num() == 0)
	{
		for (TCHAR C = 'A'; C <= 'Z'; C++) Names.Add(FString::Printf(TEXT("Key%c"), C));
		for (int D = 0; D <= 9; D++) Names.Add(FString::Printf(TEXT("Digit%d"), D));
		Names.Append({ TEXT("Space"), TEXT("Tab"), TEXT("Enter"), TEXT("Escape"), TEXT("ShiftLeft"), TEXT("ShiftRight"), TEXT("ControlLeft"), TEXT("ArrowLeft"), TEXT("ArrowRight"), TEXT("ArrowUp"), TEXT("ArrowDown") });
	}
	if (Pc) for (const FString& N : Names) { FKey K = KeyOf(N); if (K.IsValid() && Pc->IsInputKeyDown(K)) KeysDown.Add(N); }
	for (const FString& V : Virtual) KeysDown.Add(V);
	KeysPressed.Reset(); KeysReleased.Reset();
	for (const FString& K : KeysDown) if (!Before.Contains(K)) KeysPressed.Add(K);
	for (const FString& K : Before) if (!KeysDown.Contains(K)) KeysReleased.Add(K);
}

void UAceSubsystem::WriteReserved(double Dt)
{
	FObj Pk = AceJ::Ensure(Root, TEXT("packages"));
	FObj Eng = AceJ::Ensure(Pk, TEXT("engine"));
	FObj Meta = AceJ::Ensure(AceJ::Ensure(Eng, TEXT("properties")), TEXT("meta"));
	FObj St = AceJ::Ensure(Meta, TEXT("state"));
	FObj RefObj = MakeShared<FJsonObject>();
	for (const auto& KV : Refs) RefObj->SetStringField(KV.Key, KV.Value);
	St->SetObjectField(TEXT("references"), RefObj);
	// what the game runs in and how it was started (spec 2.1.3): the engine, and the command line as process.argv has it (the program, then each argument as given)
	{
		FObj Launch = MakeShared<FJsonObject>();
		Launch->SetStringField(TEXT("engine"), TEXT("unreal"));
		TArray<TSharedPtr<FJsonValue>> Argv;
		Argv.Add(MakeShared<FJsonValueString>(FPlatformProcess::ExecutablePath()));
		const FString Line = FCommandLine::Get();
		FString Word; bool Quoted = false, Any = false;
		for (int32 I = 0; I <= Line.Len(); ++I)
		{
			const TCHAR C = I < Line.Len() ? Line[I] : TEXT(' ');
			if (C == TEXT('"')) { Quoted = !Quoted; Any = true; }
			else if (C == TEXT(' ') && !Quoted) { if (Any || !Word.IsEmpty()) Argv.Add(MakeShared<FJsonValueString>(Word)); Word.Reset(); Any = false; }
			else Word.AppendChar(C);
		}
		Launch->SetArrayField(TEXT("arguments"), Argv);
		Launch->SetBoolField(TEXT("dependent"), bDependent);
		Launch->SetBoolField(TEXT("trustExternal"), bTrustExternal);
		LaunchText = AceJ::Write(Launch);
		St->SetObjectField(TEXT("launch"), Launch);
	}
	FObj Uts = AceJ::Ensure(Eng, TEXT("utilities"));
	FObj TimeData = AceJ::Obj(AceJ::Obj(AceJ::Obj(Uts, TEXT("time")), TEXT("properties")), TEXT("data"));
	double Scale = AceJ::Num(TimeData, TEXT("scale"), 1.0);
	FObj Time = AceJ::Ensure(AceJ::Ensure(AceJ::Ensure(Uts, TEXT("time")), TEXT("properties")), TEXT("state"));
	Time->SetNumberField(TEXT("delta"), Dt * Scale); Time->SetNumberField(TEXT("unscaled"), Dt); Time->SetNumberField(TEXT("elapsed"), Elapsed); Time->SetNumberField(TEXT("frame"), Frame); Time->SetNumberField(TEXT("step"), Step); Time->SetNumberField(TEXT("scale"), Scale);
	FObj Disp = AceJ::Ensure(AceJ::Ensure(AceJ::Ensure(Uts, TEXT("display")), TEXT("properties")), TEXT("state"));
	FVector2D Size(1280, 720);
	if (GEngine && GEngine->GameViewport) GEngine->GameViewport->GetViewportSize(Size);
	if (Size.X < 1 || Size.Y < 1) Size = FVector2D(1280, 720);
	Disp->SetField(TEXT("size"), AceJ::Arr({ Size.X, Size.Y })); Disp->SetNumberField(TEXT("aspect"), Size.X / Size.Y); Disp->SetNumberField(TEXT("pixelRatio"), 1.0);
	Disp->SetBoolField(TEXT("gesture"), true); Disp->SetBoolField(TEXT("fullscreen"), false);
	Disp->SetBoolField(TEXT("locked"), CursorLocked); Disp->SetBoolField(TEXT("focused"), true); Disp->SetNumberField(TEXT("ratio"), 1.0);
	if (Dt > 1e-4) SmoothFps = SmoothFps <= 0 ? 1.0 / Dt : SmoothFps * 0.9 + (1.0 / Dt) * 0.1;
	Disp->SetNumberField(TEXT("fps"), FMath::RoundToDouble(SmoothFps));
	{ FObj Xr = MakeShared<FJsonObject>(); Xr->SetBoolField(TEXT("presenting"), false); Disp->SetObjectField(TEXT("xr"), Xr); }
	FObj Cu = AceJ::Ensure(AceJ::Ensure(Eng, TEXT("packages")), TEXT("controllers"));
	FObj Cut = AceJ::Ensure(Cu, TEXT("utilities"));
	FObj Kb = AceJ::Ensure(AceJ::Ensure(AceJ::Ensure(Cut, TEXT("keyboard-0")), TEXT("properties")), TEXT("state"));
	Kb->SetStringField(TEXT("kind"), TEXT("keyboard"));
	Kb->SetField(TEXT("digital"), AceJ::StrArr(KeysDown.Array())); Kb->SetField(TEXT("pressed"), AceJ::StrArr(KeysPressed.Array())); Kb->SetField(TEXT("released"), AceJ::StrArr(KeysReleased.Array()));
	Kb->SetObjectField(TEXT("analog"), MakeShared<FJsonObject>());
	FObj Pd = AceJ::Ensure(AceJ::Ensure(AceJ::Ensure(Cut, TEXT("pointer-0")), TEXT("properties")), TEXT("state"));
	AceJ::Ensure(AceJ::Obj(Cut, TEXT("pointer-0")), TEXT("properties"));
	Pd->SetStringField(TEXT("kind"), TEXT("pointer"));
	float Mx = 0, My = 0;
	APlayerController* Pc = UGameplayStatics::GetPlayerController(GetWorld(), 0);
	TArray<FString> Digital;
	// the engine's stand-in pawn (a ball that answers the keys) is not part of any document
	if (Pc && Pc->GetPawn()) { APawn* Stand = Pc->GetPawn(); Pc->UnPossess(); Stand->Destroy(); if (View) Pc->SetViewTarget(View); }
	FObj DispData = AceJ::Ensure(AceJ::Ensure(AceJ::Ensure(Uts, TEXT("display")), TEXT("properties")), TEXT("data"));
	bool WantLock = AceJ::Str(DispData, TEXT("cursor"), TEXT("default")) == TEXT("locked");
	bool CursorJustChanged = (WantLock != CursorLocked);
	if (Pc && WantLock != CursorLocked) { CursorLocked = WantLock; if (WantLock) { Pc->bShowMouseCursor = false; Pc->SetInputMode(FInputModeGameOnly()); } else PointerSeen = false; }
	if (Pc && !PointerSeen && !CursorLocked) { Pc->bShowMouseCursor = true; FInputModeGameAndUI Mode; Mode.SetHideCursorDuringCapture(false); Mode.SetLockMouseToViewportBehavior(EMouseLockMode::DoNotLock); Pc->SetInputMode(Mode); }
	if (Pc) { Pc->GetMousePosition(Mx, My); if (Pc->IsInputKeyDown(EKeys::LeftMouseButton)) Digital.Add(TEXT("button0")); if (Pc->IsInputKeyDown(EKeys::RightMouseButton)) Digital.Add(TEXT("button2")); }
	Pd->SetField(TEXT("digital"), AceJ::StrArr(Digital)); Pd->SetField(TEXT("pressed"), AceJ::StrArr({})); Pd->SetField(TEXT("released"), AceJ::StrArr({}));
	FObj An = MakeShared<FJsonObject>();
	An->SetNumberField(TEXT("x"), Mx / Size.X); An->SetNumberField(TEXT("y"), 1.0 - My / Size.Y); // how far it moved this frame, in shares of the screen (up is positive): the controller's own count, which the position does not give while the cursor is captured
	float Ddx = 0, Ddy = 0;
	if (Pc)
	{
		Pc->GetInputMouseDelta(Ddx, Ddy);
		// the controller's count is the mouse's own times the input settings' sensitivity for the axis (0.07 unless the project says otherwise): taken back, so that a turn of the mouse is the same share of the screen as in the other engines
		FInputAxisProperties Px, Py;
		double Sx = 0.07, Sy = 0.07;
		if (Pc->PlayerInput && Pc->PlayerInput->GetAxisProperties(EKeys::MouseX, Px) && Px.Sensitivity > 1e-4f) Sx = Px.Sensitivity;
		if (Pc->PlayerInput && Pc->PlayerInput->GetAxisProperties(EKeys::MouseY, Py) && Py.Sensitivity > 1e-4f) Sy = Py.Sensitivity;
		Ddx = (float)(Ddx / Sx); Ddy = (float)(Ddy / Sy);
	}
	if (Ddx == 0 && Ddy == 0 && PointerSeen && !CursorLocked && !CursorJustChanged) { Ddx = Mx - PrevMx; Ddy = -(My - PrevMy); }
	An->SetNumberField(TEXT("dx"), Ddx / Size.X); An->SetNumberField(TEXT("dy"), Ddy / Size.Y);
	PrevMx = Mx; PrevMy = My; PointerSeen = true;
	Pd->SetObjectField(TEXT("analog"), An);
}

// ---------------------------------------------------------------- the document, as entities and components

bool UAceSubsystem::Foreign(const TArray<FString>& Tags) const
{
	const bool Only = Tags.Contains(TEXT("dependent")), Never = Tags.Contains(TEXT("independent"));
	return (Only && Never) || (Only && !bDependent) || (Never && bDependent);
}

/** What `launch` says is fixed for the run: put back as it was. */
void UAceSubsystem::KeepLaunch()
{
	if (LaunchText.IsEmpty()) return;
	FObj L = AceJ::Parse(LaunchText);
	if (!L.IsValid()) return;
	AceJ::Ensure(AceJ::Ensure(AceJ::Ensure(AceJ::Ensure(AceJ::Ensure(Root, TEXT("packages")), TEXT("engine")), TEXT("properties")), TEXT("meta")), TEXT("state"))->SetObjectField(TEXT("launch"), L);
}

/** Whether what the host adds is trusted is what the document said when it was loaded: the `trustExternal` of its `world` (2.2.22). Read once, not again. */
static FObj AceWorldIn(const FObj& Utilities)
{
	if (!Utilities.IsValid()) return nullptr;
	for (const auto& U : Utilities->Values)
	{
		if (!U.Value.IsValid() || U.Value->Type != EJson::Object) continue;
		FObj Props = AceJ::Obj(U.Value->AsObject(), TEXT("properties"));
		if (!Props.IsValid()) continue;
		TArray<FString> Tags = AceJ::StrList(AceJ::Get(Props, TEXT("tags")));
		if (Tags.Contains(TEXT("telos-ace")) && Tags.Contains(TEXT("world"))) return Props;
	}
	return nullptr;
}

/** The `world` of 2.2.22: in the root entity or in a package directly in the root, the first found. */
bool UAceSubsystem::Trusts()
{
	FObj Found = AceWorldIn(AceJ::Obj(Root, TEXT("utilities")));
	FObj Pks = AceJ::Obj(Root, TEXT("packages"));
	if (!Found.IsValid() && Pks.IsValid())
		for (const auto& KV : Pks->Values)
		{
			if (KV.Key == TEXT("engine") || KV.Key == TEXT("external")) continue;
			if (!KV.Value.IsValid() || KV.Value->Type != EJson::Object) continue;
			FObj Pkg = KV.Value->AsObject();
			if (Foreign(AceJ::StrList(AceJ::Get(AceJ::Obj(AceJ::Obj(Pkg, TEXT("properties")), TEXT("meta")), TEXT("tags"))))) continue;
			Found = AceWorldIn(AceJ::Obj(Pkg, TEXT("utilities")));
			if (Found.IsValid()) break;
		}
	FObj Data = Found.IsValid() ? AceJ::Obj(Found, TEXT("data")) : nullptr;
	bool Yes = false;
	return Data.IsValid() && Data->TryGetBoolField(TEXT("trustExternal"), Yes) && Yes;
}

void UAceSubsystem::Collect()
{
	if (!bTrustRead) { bTrustRead = true; bTrustExternal = Trusts(); }
	for (auto& E : EntStore) OldEnts.Add(MoveTemp(E));
	for (auto& R : RecStore) OldRecs.Add(MoveTemp(R));
	EntStore.Reset(); RecStore.Reset();
	Recs.Reset(); Ents.Reset(); RecByKey.Reset(); EntByKey.Reset();
	FObj Pk = AceJ::Obj(Root, TEXT("packages"));
	// what a host adds is its own: a package of that name in the document is discarded on load (2.1.7.2)
	if (Pk.IsValid() && !bDependent) Pk->RemoveField(TEXT("external"));
	TArray<FString> Top = AceJ::Keys(Pk);
	for (const FString& K : Top) if (K != TEXT("engine")) Walk(Pk, K, TArray<FString>(), nullptr);
}

bool UAceSubsystem::Walk(const FObj& ParentPkgs, const FString& Key, TArray<FString> BasePath, FAceEnt* Parent, bool bHidden, bool bExternal)
{
	FVal V = ParentPkgs->TryGetField(Key);
	if (!V.IsValid()) return false;
	TArray<FString> Path = BasePath; Path.Add(Key);
	if (V->Type == EJson::String) { Locate(V->AsString(), Key, ParentPkgs); return false; }
	if (V->Type != EJson::Object) return false;
	FObj Pkg = V->AsObject();
	EntStore.Add(MakeUnique<FAceEnt>());
	FAceEnt* E = EntStore.Last().Get();
	E->Key = FString::Join(Path, TEXT(".")); E->Path = Path; E->Pkg = Pkg; E->Parent = Parent;
	FObj Meta = AceJ::Ensure(AceJ::Ensure(Pkg, TEXT("properties")), TEXT("meta"));
	E->Data = AceJ::Ensure(Meta, TEXT("data")); E->State = AceJ::Ensure(Meta, TEXT("state"));
	const TArray<FString> MetaTags = AceJ::StrList(AceJ::Get(Meta, TEXT("tags")));
	for (const FString& T : MetaTags) E->Tags.Add(T);
	// a thing tagged for one kind of host is not acknowledged on the other; the tag holds for all beneath it (2.1.7.1)
	bHidden = bHidden || Foreign(MetaTags);
	bExternal = bExternal || MetaTags.Contains(TEXT("external"));
	Ents.Add(E); EntByKey.Add(E->Key, E);
	FObj Uts = AceJ::Obj(Pkg, TEXT("utilities"));
	if (Uts.IsValid())
		for (const auto& KV : Uts->Values)
		{
			const FString KName(*KV.Key);
			if (!KV.Value.IsValid() || KV.Value->Type != EJson::Object) continue;
			FObj Node = KV.Value->AsObject();
			FObj Props = AceJ::Ensure(Node, TEXT("properties"));
			TArray<FString> Tags = AceJ::StrList(AceJ::Get(Props, TEXT("tags")));
			if (!Tags.Contains(TEXT("telos-ace"))) continue;
			FString Type;
			for (const FString& T : Tags) if (T != TEXT("telos-ace")) { Type = T; break; }
			if (Type.IsEmpty()) continue;
			// not acknowledged here: a utility without the tag (2.1.1.1), still in the document
			if (bHidden || Foreign(Tags)) continue;
			static const TSet<FString> Dangerous = { TEXT("script"), TEXT("capture"), TEXT("command"), TEXT("http"), TEXT("listen"), TEXT("serial"), TEXT("socket"), TEXT("speech"), TEXT("storage") };
			if ((bExternal || Tags.Contains(TEXT("external"))) && Dangerous.Contains(Type) && !bTrustExternal) continue;
			RecStore.Add(MakeUnique<FAceRec>());
			FAceRec* R = RecStore.Last().Get();
			R->Key = E->Key + TEXT(".") + KName; R->Type = Type; R->Name = KName; R->Ent = E; R->Node = Node; R->Props = Props;
			R->Data = AceJ::Ensure(Props, TEXT("data")); R->State = AceJ::Ensure(Props, TEXT("state"));
			R->Source = AceJ::Get(Node, TEXT("source")); R->Content = AceJ::Get(Node, TEXT("content"));
			E->Comps.Add(R); Recs.Add(R); RecByKey.Add(R->Key, R);
		}
	FObj Kids = AceJ::Obj(Pkg, TEXT("packages"));
	if (Kids.IsValid())
	{
		TArray<FString> Ks = AceJ::Keys(Kids);
		for (const FString& K : Ks) Walk(Kids, K, Path, E, bHidden, bExternal);
	}
	return true;
}

void UAceSubsystem::Locate(const FString& Location, const FString& Key, const FObj& Into)
{
	FString* S = Refs.Find(Location);
	if (!S)
	{
		Refs.Add(Location, TEXT("loading"));
		FString Text;
		FObj Parsed;
		if (FFileHelper::LoadFileToString(Text, *Resolve(Location))) Parsed = AceJ::Parse(Text);
		if (Parsed.IsValid()) { Into->SetObjectField(Key, Parsed); Refs[Location] = TEXT("loaded"); bCollect = true; }
		else Refs[Location] = TEXT("failed");
		return;
	}
	if (*S == TEXT("loaded")) Refs.Remove(Location);   // named again after it was let go of: it is loaded again
}

// ---------------------------------------------------------------- entities and components that are made, changed and let go of

void UAceSubsystem::Reconcile()
{
	for (auto& KV : Insts) KV.Value.Seen = false;
	TSet<FString> SeenEnt;
	for (FAceEnt* E : Ents) { SeenEnt.Add(E->Key); Entity(E); }
	// a type this host does not know has no effect, and says so (2.1.1.1)
	if (KnownTypes.Num() == 0) { KnownTypes.Add(TEXT("script")); for (TSharedPtr<FAceOp>& Op : Ops) KnownTypes.Add(Op->Type()); }
	for (FAceRec* R : Recs) if (!KnownTypes.Contains(R->Type)) R->Set(TEXT("supported"), AceJ::B(false));
	for (TSharedPtr<FAceOp>& Op : Ops)
		for (FAceRec* R : Recs)
		{
			if (R->Type != Op->Type()) continue;
			FString Sig = AceJ::Write(R->Data);
			FString SrcSig = AceJ::Write(R->Source);
			FAceInst* I = Insts.Find(R->Key);
			if (!I)
			{
				I = &Insts.Add(R->Key);
				I->Rec = R; I->Op = Op.Get(); I->Sig = Sig; I->SourceSig = SrcSig; I->ContentRef = R->Content;
				Op->Create(*this, *R, *I);
			}
			else if (I->Sig != Sig || I->ContentRef != R->Content || I->SourceSig != SrcSig)
			{
				I->Rec = R; I->Sig = Sig; I->SourceSig = SrcSig; I->ContentRef = R->Content;
				Op->Change(*this, *R, *I);
			}
			I->Rec = R;
			I->Seen = true;
		}
	TArray<FString> Gone;
	for (auto& KV : Insts) if (!KV.Value.Seen) Gone.Add(KV.Key);
	for (const FString& K : Gone) { FAceInst& I = Insts[K]; I.Op->Destroy(*this, I); Insts.Remove(K); }
	TArray<FString> GoneNodes;
	for (auto& KV : Nodes) if (!SeenEnt.Contains(KV.Key)) GoneNodes.Add(KV.Key);
	for (const FString& K : GoneNodes)
	{
		if (USceneComponent* N = Nodes[K]) N->DestroyComponent();
		Nodes.Remove(K); LastTf.Remove(K); Dynamic.Remove(K);
	}
}

bool UAceSubsystem::EntOn(const FAceEnt* E) const
{
	for (const FAceEnt* A = E; A; A = A->Parent) if (!AceJ::Bool(A->Data, TEXT("enabled"), true)) return false;
	return true;
}

USceneComponent* UAceSubsystem::NodeOf(const FAceEnt* E) const { const TObjectPtr<USceneComponent>* N = Nodes.Find(E->Key); return N ? N->Get() : nullptr; }

FAceInst* UAceSubsystem::InstOf(const FAceRec* R) { return R ? Insts.Find(R->Key) : nullptr; }

FAceEnt* UAceSubsystem::EntityByPath(const FVal& Path) const
{
	FString K;
	if (Path.IsValid() && Path->Type == EJson::String) K = Path->AsString();
	else if (Path.IsValid() && Path->Type == EJson::Array) K = FString::Join(AceJ::StrList(Path), TEXT("."));
	FAceEnt* const* E = EntByKey.Find(K);
	return E ? *E : nullptr;
}

FAceEnt* UAceSubsystem::EntityOfComponent(const UPrimitiveComponent* C) const
{
	for (const USceneComponent* S = C; S; S = S->GetAttachParent())
		for (const FName& T : S->ComponentTags)
		{
			FString Ts = T.ToString();
			if (Ts.StartsWith(TEXT("ace:"))) { FAceEnt* const* E = EntByKey.Find(Ts.Mid(4)); return E ? *E : nullptr; }
		}
	return nullptr;
}

void UAceSubsystem::Entity(FAceEnt* E)
{
	USceneComponent* N = NodeOf(E);
	bool bMade = false;
	if (!N)
	{
		N = NewObject<USceneComponent>(Holder);
		N->SetMobility(EComponentMobility::Movable);
		N->ComponentTags.Add(*(TEXT("ace:") + E->Key));
		USceneComponent* Par = E->Parent ? NodeOf(E->Parent) : nullptr;
		N->SetupAttachment(Par ? Par : Holder->GetRootComponent());
		N->RegisterComponent();
		Nodes.Add(E->Key, N);
		bMade = true;
	}
	FString Space = AceJ::Str(E->Data, TEXT("space"), TEXT("parent"));
	FString Tf = AceJ::Write(AceJ::Get(E->Data, TEXT("position"))) + AceJ::Write(AceJ::Get(E->Data, TEXT("rotation"))) + AceJ::Write(AceJ::Get(E->Data, TEXT("scale"))) + Space;
	FString* Old = LastTf.Find(E->Key);
	bool bChanged = bMade || !Old || *Old != Tf;
	bool bDynamic = Dynamic.Contains(E->Key) && Dynamic[E->Key].IsValid();
	if (Space == TEXT("camera") || Space == TEXT("screen")) { if (bChanged || true) PlaceInView(E, N, Space); LastTf.Add(E->Key, Tf); return; }
	if (bChanged)
	{
		LastTf.Add(E->Key, Tf);
		FVector Pos = AceCv::P(AceJ::Vec3(E->Data, TEXT("position"), FVector::ZeroVector));
		FQuat Rot = AceCv::Rot(AceJ::Get(E->Data, TEXT("rotation")));
		FVector Sc(1, 1, 1);
		FVal Sv = AceJ::Get(E->Data, TEXT("scale"));
		double A[3];
		if (Sv.IsValid() && Sv->Type == EJson::Number) Sc = FVector(Sv->AsNumber()); else if (AceJ::Vec(Sv, 3, A)) Sc = AceCv::Sc(FVector(A[0], A[1], A[2]));
		if (!bDynamic || bMade)
		{
			if (Space == TEXT("world")) N->SetWorldLocationAndRotation(Pos, Rot); else N->SetRelativeLocationAndRotation(Pos, Rot);
			N->SetRelativeScale3D(Sc);
		}
		else
		{
			// a simulated body: writing the pose is a teleport that keeps the velocity (2.2.2); the value is used and cleared (2.2.4)
			UPrimitiveComponent* Prim = Dynamic[E->Key].Get();
			FTransform Local(Rot, Pos);
			FTransform World = Space == TEXT("world") || !N->GetAttachParent() ? Local : Local * N->GetAttachParent()->GetComponentTransform();
			if (!AceJ::HasVec(E->Data, TEXT("position"))) World.SetLocation(Prim->GetComponentLocation());
			Prim->SetWorldLocationAndRotation(World.GetLocation(), World.GetRotation(), false, nullptr, ETeleportType::TeleportPhysics);
			N->SetWorldLocationAndRotation(World.GetLocation(), World.GetRotation());
		}
	}
	bool bOn = EntOn(E);
	if (!E->Pkg.IsValid()) return;
	N->SetVisibility(bOn, false);
}

void UAceSubsystem::PlaceInView(FAceEnt* E, USceneComponent* N, const FString& Space)
{
	UCameraComponent* Cam = MainCamera.Get();
	if (!Cam || !View) return;
	USceneComponent* VR = View->GetRootComponent();
	if (N->GetAttachParent() != VR) N->AttachToComponent(VR, FAttachmentTransformRules::KeepRelativeTransform);
	FVector P = AceJ::Vec3(E->Data, TEXT("position"), FVector::ZeroVector);
	FVector L;
	if (Space == TEXT("camera")) L = AceCv::P(P);
	else
	{
		double Fov = (MainCamera.IsValid() ? MainCamera->FieldOfView : 60.f) * PI / 180.0;
		double H = 2 * FMath::Tan(Fov / 2), W = H * View->GetCameraComponent()->AspectRatio;
		L = AceCv::P(FVector((P.X - 0.5) * W, (P.Y - 0.5) * H, -1.0));
	}
	N->SetRelativeLocationAndRotation(L, AceCv::Rot(AceJ::Get(E->Data, TEXT("rotation"))));
	FVector Sc(1, 1, 1); FVal Sv = AceJ::Get(E->Data, TEXT("scale")); double A[3];
	if (Sv.IsValid() && Sv->Type == EJson::Number) Sc = FVector(Sv->AsNumber()); else if (AceJ::Vec(Sv, 3, A)) Sc = AceCv::Sc(FVector(A[0], A[1], A[2]));
	N->SetRelativeScale3D(Sc);
	N->SetVisibility(EntOn(E), false);
}

void UAceSubsystem::WriteEntityState(FAceEnt* E)
{
	USceneComponent* N = NodeOf(E);
	if (!N) return;
	FTransform T = N->GetComponentTransform();
	FVector P = AceCv::PInv(T.GetLocation());
	double Q[4]; AceCv::QOut(T.GetRotation(), Q);
	FVector S = T.GetScale3D();
	E->State->SetField(TEXT("position"), AceJ::Arr3(P));
	E->State->SetField(TEXT("rotation"), AceJ::Arr({ Q[0], Q[1], Q[2], Q[3] }));
	E->State->SetField(TEXT("scale"), AceJ::Arr({ S.Y, S.Z, S.X }));
}

void UAceSubsystem::UpdateView()
{
	UCameraComponent* Cam = MainCamera.Get();
	if (!Cam || !View) return;
	UCameraComponent* Vc = View->GetCameraComponent();
	// the view is the first camera, by order, of those that are switched on
	View->SetActorLocationAndRotation(Cam->GetComponentLocation(), Cam->GetComponentRotation(), false, nullptr, ETeleportType::TeleportPhysics);
	// a document's field of view is the vertical one; the engine's is the horizontal
	{ FVector2D Vp(16, 9); if (GEngine && GEngine->GameViewport) GEngine->GameViewport->GetViewportSize(Vp); double Asp = Vp.Y > 1 ? Vp.X / Vp.Y : 16.0 / 9.0; Vc->SetFieldOfView((float)(2.0 * FMath::Atan(FMath::Tan(Cam->FieldOfView * PI / 360.0) * Asp) * 180.0 / PI)); }
	Vc->SetProjectionMode(Cam->ProjectionMode);
	Vc->SetOrthoWidth(Cam->OrthoWidth);
	// a flat picture (an orthographic view: pixel art, a table, a court) is shown in the colours the document gives, not through a film curve
	{
		bool Flat = Cam->ProjectionMode == ECameraProjectionMode::Orthographic;
		FPostProcessSettings& P = Vc->PostProcessSettings;
		Vc->PostProcessBlendWeight = Flat ? 1.f : 0.f;
		if (GEngine && GEngine->GameViewport) { FEngineShowFlags& Sf = GEngine->GameViewport->EngineShowFlags; Sf.SetTonemapper(!Flat); Sf.SetEyeAdaptation(!Flat); Sf.SetBloom(!Flat); Sf.SetVignette(!Flat); Sf.SetGrain(!Flat); }
		P.bOverride_FilmSlope = P.bOverride_FilmToe = P.bOverride_FilmShoulder = P.bOverride_FilmBlackClip = P.bOverride_FilmWhiteClip = true;
		P.bOverride_BloomIntensity = true; P.BloomIntensity = 0.f; P.bOverride_LensFlareIntensity = true; P.LensFlareIntensity = 0.f; P.bOverride_AmbientOcclusionIntensity = true; P.AmbientOcclusionIntensity = 0.f;
		P.FilmSlope = 1.f; P.FilmToe = 0.f; P.FilmShoulder = 0.f; P.FilmBlackClip = 0.f; P.FilmWhiteClip = 0.f;
	}
	// the engine moves the view back to a pawn or the controller when one is made or lost
	if (APlayerController* Pc = UGameplayStatics::GetPlayerController(GetWorld(), 0)) if (Pc->GetViewTarget() != View) Pc->SetViewTarget(View);
}

UTexture2D* UAceSubsystem::PictureOf(const FString& Location, bool Repeat, bool Nearest)
{
	FString Key = Location + (Repeat ? TEXT("|r") : TEXT("|c")) + (Nearest ? TEXT("|n") : TEXT("|l"));
	if (UTexture2D** Found = Pictures.Find(Key)) return *Found;
	FAcePix* P = LoadPixels(Location);
	UTexture2D* T = P ? AceMakeTexture(*P, Repeat, Nearest) : nullptr;
	Pictures.Add(Key, T);
	return T;
}
