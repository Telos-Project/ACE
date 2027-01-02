// ACE Liberty on Unreal: models read from glTF files (mesh `source`) and their animation (2.3.4, 2.3.21).
// Reading glTF at run time is done by the glTFRuntime plugin (MIT) when it is beside this one; without it a model is reported as not loaded.
#include "AceCore.h"
#include "ProceduralMeshComponent.h"
#include "Components/StaticMeshComponent.h"
#include "Components/SkeletalMeshComponent.h"
#include "Engine/StaticMesh.h"
#include "Engine/SkeletalMesh.h"
#include "Animation/AnimSequence.h"
#include "Animation/AnimSingleNodeInstance.h"
#include "AceAnim.h"

#if ACE_GLTF
#include "glTFRuntimeAsset.h"
#include "glTFRuntimeFunctionLibrary.h"
#include "glTFRuntimeParser.h"
#endif

static FBox AceStdBox(const FBox& U)
{
	FVector A = AceCv::PInv(U.Min), B = AceCv::PInv(U.Max);
	return FBox(A.ComponentMin(B), A.ComponentMax(B));
}

bool AceLoadModel(UAceSubsystem& Rt, FAceRec& R, FAceInst& I, USceneComponent* Host, const FString& Source)
{
	if (UObject* Old = I.B.Get()) { Cast<UActorComponent>(Old)->DestroyComponent(); I.B = nullptr; }
#if ACE_GLTF
	FglTFRuntimeConfig Cfg;
	// the plugin's own basis (UE x = -glTF z, y = x, z = y) is this adapter's mapping of the standard axes
	Cfg.TransformBaseType = EglTFRuntimeTransformBaseType::Default;
	Cfg.SceneScale = 100.0f;
	UglTFRuntimeAsset* Asset = UglTFRuntimeFunctionLibrary::glTFLoadAssetFromFilename(Rt.Resolve(Source), false, Cfg);
	if (!Asset) { R.Set(TEXT("loaded"), AceJ::B(false)); R.Set(TEXT("error"), AceJ::S(TEXT("could not read ") + Source)); return false; }
	Rt.Keep.Add(Asset);
	TArray<FString> Clips = Asset->GetAnimationsNames(true);
	// a model that is animated is taken to be skinned (a file with a skin and no animation is shown as it stands)
	bool Skinned = Clips.Num() > 0;
	FBox Box(ForceInit);
	TArray<FString> Mats;
	UMeshComponent* Comp = nullptr;
	if (Skinned)
	{
		FglTFRuntimeSkeletalMeshConfig Sk;
		USkeletalMesh* Mesh = Asset->LoadSkeletalMeshRecursive(TEXT(""), {}, Sk);
		if (!Mesh) { R.Set(TEXT("loaded"), AceJ::B(false)); R.Set(TEXT("error"), AceJ::S(TEXT("no skinned mesh in ") + Source)); return false; }
		USkeletalMeshComponent* S = NewObject<USkeletalMeshComponent>(Rt.Holder);
		S->SetupAttachment(Host);
		S->SetSkeletalMesh(Mesh);
		S->SetAnimationMode(EAnimationMode::AnimationBlueprint);
		S->SetAnimInstanceClass(UAceAnimInstance::StaticClass());
		S->RegisterComponent();
		Box = Mesh->GetBounds().GetBox();
		// A rig made Z-up and stood up by a node above its root (Rocketbox's Bip01) comes in lying down, the node's turn being dropped: the long axis of
		// a person is taken for the way up, and the model is turned to stand on it
		{
			FVector Ex = Box.GetExtent();
			int32 Ax = Ex.X >= Ex.Y && Ex.X >= Ex.Z ? 0 : Ex.Y >= Ex.Z ? 1 : 2;
			if (Ax != 2)
			{
				FVector Up = FVector::ZeroVector;
				Up[Ax] = FMath::Abs(Box.Max[Ax]) >= FMath::Abs(Box.Min[Ax]) ? 1.0 : -1.0;
				FQuat Fix = FQuat::FindBetweenNormals(Up, FVector::UpVector);
				S->SetRelativeRotation(Fix);
				FBox Turned(ForceInit);
				for (int32 K = 0; K < 8; K++) Turned += Fix.RotateVector(FVector(K & 1 ? Box.Max.X : Box.Min.X, K & 2 ? Box.Max.Y : Box.Min.Y, K & 4 ? Box.Max.Z : Box.Min.Z));
				Box = Turned;
			}
		}
		Comp = S;
	}
	else
	{
		FglTFRuntimeStaticMeshConfig Sm;
		UStaticMesh* Mesh = Asset->LoadStaticMeshRecursive(TEXT(""), {}, Sm);
		if (!Mesh) { R.Set(TEXT("loaded"), AceJ::B(false)); R.Set(TEXT("error"), AceJ::S(TEXT("no mesh in ") + Source)); return false; }
		UStaticMeshComponent* S = NewObject<UStaticMeshComponent>(Rt.Holder);
		S->SetupAttachment(Host);
		S->SetStaticMesh(Mesh);
		S->RegisterComponent();
		Box = Mesh->GetBoundingBox();
		Comp = S;
	}
	Comp->SetCollisionEnabled(ECollisionEnabled::NoCollision);
	Comp->SetCastShadow(true);
	for (int32 K = 0; K < Comp->GetNumMaterials(); K++)
	{
		FName N = Comp->GetMaterialSlotNames().IsValidIndex(K) ? Comp->GetMaterialSlotNames()[K] : NAME_None;
		Mats.Add(N.ToString());
	}
	I.B = Comp; I.C = Asset;
	TArray<FVal> Cl; for (const FString& C : Clips) Cl.Add(AceJ::S(C));
	TArray<FVal> Ml; for (const FString& M : Mats) Ml.Add(AceJ::S(M));
	R.Set(TEXT("loaded"), AceJ::B(true)); R.State->RemoveField(TEXT("error"));
	R.State->SetArrayField(TEXT("clips"), Cl);
	R.State->SetArrayField(TEXT("materials"), Ml);
	R.Set(TEXT("source"), AceJ::S(Source));
	if (Box.IsValid)
	{
		FBox B = AceStdBox(Box);
		FObj Bo = MakeShared<FJsonObject>();
		Bo->SetField(TEXT("min"), AceJ::Arr3(B.Min)); Bo->SetField(TEXT("max"), AceJ::Arr3(B.Max));
		R.State->SetObjectField(TEXT("bounds"), Bo);
	}
	return true;
#else
	R.Set(TEXT("loaded"), AceJ::B(false));
	R.Set(TEXT("error"), AceJ::S(TEXT("models need the glTFRuntime plugin beside AceLiberty (the exporter fetches it)")));
	return false;
#endif
}

// ---------------------------------------------------------------- animation

class FAnimationOp : public FAceOp
{
public:
	virtual FString Type() const override { return TEXT("animation"); }
	virtual int Order() const override { return 10; }
	virtual void Create(UAceSubsystem& Rt, FAceRec& R, FAceInst& I) override
	{
		R.Set(TEXT("playing"), AceJ::B(false)); R.Set(TEXT("time"), AceJ::N(0)); R.Set(TEXT("duration"), AceJ::N(0)); R.Set(TEXT("finished"), AceJ::B(false));
	}
	// (a patch of the speed, as a walking document sends every frame, is not a new clip: Update sees a different clip for itself)
	virtual void Update(UAceSubsystem& Rt, FAceRec& R, FAceInst& I) override
	{
#if ACE_GLTF
		FAceRec* M = R.Ent->Comp(TEXT("mesh"));
		FAceInst* Mi = M ? Rt.InstOf(M) : nullptr;
		USkeletalMeshComponent* S = Mi ? Cast<USkeletalMeshComponent>(Mi->B.Get()) : nullptr;
		if (!S || !S->GetSkeletalMeshAsset()) return;
		FString Want = R.Str(TEXT("clip"), TEXT(""));
		bool Loop = R.Bool(TEXT("loop"), true);
		double Speed = R.Num(TEXT("speed"), 1);
		bool Changed = Want != I.S || I.A.Get() != S;
		// D[0]: wanted to play, D[1]: is playing, D[2]: the clip has been loaded
		if (Changed)
		{
			I.S = Want; I.A = S;
			I.D[0] = R.Bool(TEXT("autoplay"), false) ? 1 : 0; I.D[2] = 0;
		}
		if (R.Data->HasField(TEXT("play"))) { R.Data->RemoveField(TEXT("play")); I.D[0] = 1; I.D[2] = 0; }
		if (R.Data->HasField(TEXT("stop"))) { R.Data->RemoveField(TEXT("stop")); if (UAceAnimInstance* Ai = Cast<UAceAnimInstance>(S->GetAnimInstance())) Ai->Halt(); I.D[0] = 0; I.D[1] = 0; }
		UAceAnimInstance* In = Cast<UAceAnimInstance>(S->GetAnimInstance());
		if (!In || Want.IsEmpty()) { R.Set(TEXT("playing"), AceJ::B(false)); return; }
		if (!I.D[2])
		{
			UglTFRuntimeAsset* Asset = Cast<UglTFRuntimeAsset>(Mi->C.Get());
			UAnimSequence* Seq = nullptr;
			if (Asset) { FglTFRuntimeSkeletalAnimationConfig Ac; Ac.bRootMotion = true; /* keeps the rig's root turn (a Z-up biped under a Y-up root), as the other engines do */ Seq = Asset->LoadSkeletalAnimationByName(S->GetSkeletalMeshAsset(), Want, Ac); if (Seq) Rt.Keep.Add(Seq); }
			if (!Seq) { R.Set(TEXT("playing"), AceJ::B(false)); return; }
			I.D[2] = 1;
			{
				// the nodes above the skeleton's root bone: their turn is in the reference pose and not in the clip's track for the root
				FQuat Turn = FQuat::Identity;
				double TurnScale = 1.0;
				FString Root = S->GetSkeletalMeshAsset()->GetRefSkeleton().GetBoneName(0).ToString();
				FglTFRuntimeNode Nd;
				if (Asset && (Asset->GetNodeByName(Root, Nd) || Asset->GetNodeByName(Root.Replace(TEXT("_"), TEXT(":")), Nd)) && Nd.ParentIndex != INDEX_NONE)
				{
					FTransform Up;
					if (Asset->BuildTransformFromNodeBackward(Nd.ParentIndex, Up)) { Turn = Up.GetRotation(); TurnScale = Up.GetScale3D().X; if (TurnScale < 1e-6) TurnScale = 1.0; }
				}
				In->SetRootTurn(Turn, TurnScale);
				// the clips now carry that turn, so the turn made when the model was loaded (a guess from its extent) is let go of: both would lay it down
				if (!Turn.IsIdentity(1e-3)) S->SetRelativeRotation(FQuat::Identity);
			}
			if (I.D[0]) { In->Play(Seq, Loop, Speed, R.Num(TEXT("blend"), 0)); I.D[1] = 1; }
			else { In->Play(Seq, Loop, Speed, 0); In->Halt(); }
		}
		if (R.Data->HasField(TEXT("seek"))) { In->Seek(R.Num(TEXT("seek"), 0)); R.Data->RemoveField(TEXT("seek")); }
		In->Configure(Loop, Speed);
		if (I.D[0] && !I.D[1] && In->Current()) { In->Play(In->Current(), Loop, Speed, 0); I.D[1] = 1; }
		UAnimSequence* Cur = In->Current();
		double Len = Cur ? Cur->GetPlayLength() : 0;
		bool Playing = I.D[1] && In->Playing();
		bool Finished = I.D[1] && !Playing && !Loop;
		if (!Playing) I.D[1] = 0;
		R.Set(TEXT("playing"), AceJ::B(Playing)); R.Set(TEXT("time"), AceJ::N(In->Time())); R.Set(TEXT("duration"), AceJ::N(Len)); R.Set(TEXT("finished"), AceJ::B(Finished));
#endif
	}
};

TSharedPtr<FAceOp> AceMakeAnimationOp() { return MakeShared<FAnimationOp>(); }

// ---------------------------------------------------------------- scatter (2.3.19)
// The table is cut into chunks; a chunk is drawn as one instanced mesh for the nearest level of detail that reaches it. Not done yet: collide, align, sway, skin, lit.

#include "Components/InstancedStaticMeshComponent.h"
#include "Engine/World.h"
#include "Misc/FileHelper.h"

namespace
{
	uint32 Next(uint32& Seed)
	{
		Seed += 0x6D2B79F5u;
		uint32 T = Seed;
		T = (T ^ (T >> 15)) * (T | 1u);
		T ^= T + (T ^ (T >> 7)) * (T | 61u);
		return T ^ (T >> 14);
	}
	double Unit(uint32& Seed) { return Next(Seed) / 4294967296.0; }

	// the rule every adapter reads alike, so that the same island has the same trees
	void Sampled(const FObj& S, TArray<float>& Out)
	{
		double Spacing = AceJ::Num(S, TEXT("spacing"), 3), Radius = AceJ::Num(S, TEXT("radius"), 0), Reach = Radius - AceJ::Num(S, TEXT("inset"), 0), Hole = AceJ::Num(S, TEXT("clear"), 0);
		double Or[3] = { 0, 0, 0 }; AceJ::Vec(AceJ::Get(S, TEXT("origin")), 3, Or);
		double Sz[2] = { 0.85, 0.5 }; AceJ::Vec(AceJ::Get(S, TEXT("scale")), 2, Sz);
		uint32 Seed = (uint32)(int64)AceJ::Num(S, TEXT("seed"), 0) + 1u;
		if (Spacing <= 0) Spacing = 3;
		for (double Gz = -Radius; Gz < Radius; Gz += Spacing)
			for (double Gx = -Radius; Gx < Radius; Gx += Spacing)
			{
				double R1 = Unit(Seed), R2 = Unit(Seed);
				double X = Gx + R1 * Spacing, Z = Gz + R2 * Spacing;
				if (FMath::Sqrt(X * X + Z * Z) >= Reach || (Hole > 0 && FMath::Abs(X) < Hole && FMath::Abs(Z) < Hole)) continue;
				double Turn = Unit(Seed), Grow = Unit(Seed);
				Out.Add((float)(Or[0] + X)); Out.Add((float)Or[1]); Out.Add((float)(Or[2] + Z)); Out.Add((float)(Turn * PI * 2)); Out.Add((float)(Sz[0] + Grow * Sz[1]));
			}
	}

	struct FChunk
	{
		int32 Cx = 0, Cz = 0;
		FVector2D Centre;
		TArray<int32> Items;
		TArray<TWeakObjectPtr<UInstancedStaticMeshComponent>> Drawn;
		int32 Level = -1;
	};

	struct FLod
	{
		UStaticMesh* Mesh = nullptr;
		double Range = 100;
	};

	struct FScatter
	{
		TArray<float> Table;
		TArray<FChunk> Chunks;
		TArray<FLod> Lods;
		double Size = 256;
		bool Grounded = false;
		int32 Live = 0;
	};
}

class FScatterOp : public FAceOp
{
public:
	virtual FString Type() const override { return TEXT("scatter"); }
	virtual int Order() const override { return 6; }
	virtual void Create(UAceSubsystem& Rt, FAceRec& R, FAceInst& I) override
	{
		R.Set(TEXT("loaded"), AceJ::B(false)); R.Set(TEXT("instances"), AceJ::N(0)); R.Set(TEXT("chunks"), AceJ::N(0)); R.Set(TEXT("live"), AceJ::N(0)); R.Set(TEXT("queued"), AceJ::N(0));
#if ACE_GLTF
		TSharedPtr<FScatter> S = MakeShared<FScatter>();
		I.Task = S;
		S->Size = FMath::Max(1.0, R.Num(TEXT("chunk"), 256));
		FObj Sample = AceJ::Obj(R.Data, TEXT("sample"));
		if (Sample.IsValid()) Sampled(Sample, S->Table);
		else
		{
			FVal T = AceJ::Get(R.Data, TEXT("table"));
			TArray<FString> Files = T.IsValid() && T->Type == EJson::String ? TArray<FString>{ T->AsString() } : AceJ::StrList(T);
			for (const FString& F : Files)
			{
				TArray<uint8> B;
				if (FFileHelper::LoadFileToArray(B, *Rt.Resolve(F))) for (int32 K = 0; K + 4 <= B.Num(); K += 4) S->Table.Add(*(const float*)(B.GetData() + K));
			}
		}
		S->Table.SetNum(S->Table.Num() / 5 * 5);
		if (S->Table.Num() < 5) { R.Set(TEXT("error"), AceJ::S(TEXT("no table could be read"))); return; }
		TMap<int64, int32> Cells;
		for (int32 K = 0; K < S->Table.Num() / 5; K++)
		{
			int32 Cx = FMath::FloorToInt(S->Table[K * 5] / S->Size), Cz = FMath::FloorToInt(S->Table[K * 5 + 2] / S->Size);
			int64 Key = ((int64)Cx << 32) ^ (uint32)Cz;
			int32* At = Cells.Find(Key);
			if (!At) { FChunk C; C.Cx = Cx; C.Cz = Cz; C.Centre = FVector2D((Cx + 0.5) * S->Size, (Cz + 0.5) * S->Size); At = &Cells.Add(Key, S->Chunks.Add(C)); }
			S->Chunks[*At].Items.Add(K);
		}
		FVal Lods = AceJ::Get(R.Data, TEXT("lods"));
		if (Lods.IsValid() && Lods->Type == EJson::Array)
			for (const FVal& L : Lods->AsArray())
			{
				FObj Lo = L->AsObject(); if (!Lo.IsValid()) continue;
				FLod Ld; Ld.Range = AceJ::Num(Lo, TEXT("range"), 100);
				TArray<FString> Src = AceJ::StrList(AceJ::Get(Lo, TEXT("source")));
				if (Src.Num() > 0) Ld.Mesh = LoadMesh(Rt, Src[0]);
				S->Lods.Add(Ld);
			}
		R.Set(TEXT("instances"), AceJ::N(S->Table.Num() / 5)); R.Set(TEXT("chunks"), AceJ::N(S->Chunks.Num()));
		R.Set(TEXT("loaded"), AceJ::B(true));
#else
		R.Set(TEXT("error"), AceJ::S(TEXT("scatter needs the glTFRuntime plugin beside AceLiberty")));
#endif
	}
	virtual void Change(UAceSubsystem& Rt, FAceRec& R, FAceInst& I) override { Destroy(Rt, I); Create(Rt, R, I); }
	virtual void Destroy(UAceSubsystem& Rt, FAceInst& I) override
	{
		if (TSharedPtr<FScatter> S = StaticCastSharedPtr<FScatter>(I.Task))
			for (FChunk& C : S->Chunks) for (auto& D : C.Drawn) if (D.IsValid()) D->DestroyComponent();
		I.Task.Reset();
	}
#if ACE_GLTF
	static UStaticMesh* LoadMesh(UAceSubsystem& Rt, const FString& Src)
	{
		FglTFRuntimeConfig Cfg;
		Cfg.TransformBaseType = EglTFRuntimeTransformBaseType::Default;
		Cfg.SceneScale = 100.0f;
		UglTFRuntimeAsset* A = UglTFRuntimeFunctionLibrary::glTFLoadAssetFromFilename(Rt.Resolve(Src), false, Cfg);
		if (!A) return nullptr;
		Rt.Keep.Add(A);
		FglTFRuntimeStaticMeshConfig Sm;
		UStaticMesh* M = A->LoadStaticMeshRecursive(TEXT(""), {}, Sm);
		if (M) Rt.Keep.Add(M);
		return M;
	}
	virtual void Update(UAceSubsystem& Rt, FAceRec& R, FAceInst& I) override
	{
		TSharedPtr<FScatter> S = StaticCastSharedPtr<FScatter>(I.Task);
		USceneComponent* Node = Rt.NodeOf(R.Ent);
		UWorld* W = Node ? Node->GetWorld() : nullptr;
		if (!S.IsValid() || !W || !Rt.View || S->Lods.Num() == 0) return;
		if (!S->Grounded)
		{
			// the instances stand on what is under them (a terrain or ground that solid things can be told apart from by its collision)
			S->Grounded = true;
			FCollisionObjectQueryParams Obj(ECC_WorldStatic);
			FCollisionQueryParams Qp(SCENE_QUERY_STAT(AceScatter), false);
			for (int32 K = 0; K < S->Table.Num() / 5; K++)
			{
				FVector Top = Node->GetComponentTransform().TransformPosition(AceCv::P(FVector(S->Table[K * 5], 500, S->Table[K * 5 + 2])));
				FVector Bot = Node->GetComponentTransform().TransformPosition(AceCv::P(FVector(S->Table[K * 5], -500, S->Table[K * 5 + 2])));
				FHitResult H;
				if (W->LineTraceSingleByObjectType(H, Top, Bot, Obj, Qp)) S->Table[K * 5 + 1] = AceCv::PInv(Node->GetComponentTransform().InverseTransformPosition(H.ImpactPoint)).Y;
			}
		}
		FVector Cam = AceCv::PInv(Node->GetComponentTransform().InverseTransformPosition(Rt.View->GetActorLocation()));
		bool On = Rt.EntOn(R.Ent);
		int32 Built = 0, Live = 0, Queued = 0;
		for (FChunk& C : S->Chunks)
		{
			double Half = S->Size / 2;
			double Dx = FMath::Max(0.0, FMath::Abs(Cam.X - C.Centre.X) - Half), Dz = FMath::Max(0.0, FMath::Abs(Cam.Z - C.Centre.Y) - Half);
			double D = FMath::Sqrt(Dx * Dx + Dz * Dz);
			int32 Level = -1;
			if (On) for (int32 K = 0; K < S->Lods.Num(); K++) if (D <= S->Lods[K].Range && S->Lods[K].Mesh) { Level = K; break; }
			if (C.Drawn.Num() == 0) C.Drawn.SetNum(S->Lods.Num());
			if (Level >= 0 && !C.Drawn[Level].IsValid())
			{
				if (Built >= 2) { Queued++; Level = C.Level; }
				else
				{
					UInstancedStaticMeshComponent* Ism = NewObject<UInstancedStaticMeshComponent>(Rt.Holder);
					Ism->SetupAttachment(Node);
					Ism->SetStaticMesh(S->Lods[Level].Mesh);
					Ism->SetCollisionEnabled(ECollisionEnabled::NoCollision);
					Ism->SetCastShadow(false);
					Ism->RegisterComponent();
					for (int32 K : C.Items)
					{
						const float* T = &S->Table[K * 5];
						Ism->AddInstance(FTransform(FRotator(0, -FMath::RadiansToDegrees(T[3]), 0), AceCv::P(FVector(T[0], T[1], T[2])), FVector(T[4])));
					}
					C.Drawn[Level] = Ism; Built++;
				}
			}
			if (Level != C.Level)
			{
				if (C.Level >= 0 && C.Drawn.IsValidIndex(C.Level) && C.Drawn[C.Level].IsValid()) C.Drawn[C.Level]->SetVisibility(false);
				if (Level >= 0 && C.Drawn[Level].IsValid()) C.Drawn[Level]->SetVisibility(true);
				C.Level = Level;
			}
			if (C.Level >= 0) Live += C.Items.Num();
		}
		if (Live != S->Live || Queued > 0) { S->Live = Live; R.Set(TEXT("live"), AceJ::N(Live)); R.Set(TEXT("queued"), AceJ::N(Queued)); }
	}
#endif
};

TSharedPtr<FAceOp> AceMakeScatterOp() { return MakeShared<FScatterOp>(); }
