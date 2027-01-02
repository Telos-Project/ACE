// Operators: terrain, star, planet, http, storage, command, socket, and those not yet made (audio, particles, water, clouds, scatter, animation, starfield, speech).
#include "AceCore.h"
#include "ProceduralMeshComponent.h"
#include "Materials/MaterialInstanceDynamic.h"
#include "HttpModule.h"
#include "Interfaces/IHttpRequest.h"
#include "Interfaces/IHttpResponse.h"
#include "Async/Async.h"
#include "HAL/PlatformProcess.h"
#include "HAL/FileManager.h"
#include "Misc/FileHelper.h"
#include "Misc/Base64.h"
#include "Misc/Paths.h"
#include "Camera/CameraComponent.h"
#include "Components/AudioComponent.h"
#include "Sound/SoundWaveProcedural.h"
#include "Components/InstancedStaticMeshComponent.h"
#include "Engine/StaticMesh.h"

class FUnsupportedOp : public FAceOp
{
	FString T;
public:
	FUnsupportedOp(const FString& Type) : T(Type) {}
	virtual FString Type() const override { return T; }
	virtual void Create(UAceSubsystem& Rt, FAceRec& R, FAceInst& I) override { R.Set(TEXT("loaded"), AceJ::B(false)); R.Set(TEXT("error"), AceJ::S(TEXT("unsupported by this adapter"))); }
	virtual void Change(UAceSubsystem& Rt, FAceRec& R, FAceInst& I) override {}
};

// ---------------------------------------------------------------- audio (WAV; the other formats are not read yet)

class FAudioOp : public FAceOp
{
public:
	virtual FString Type() const override { return TEXT("audio"); }
	static bool ReadWav(const TArray<uint8>& B, int& Ch, int& Rate, int& Bits, int& DataAt, int& DataLen)
	{
		if (B.Num() < 44 || FMemory::Memcmp(B.GetData(), "RIFF", 4) != 0 || FMemory::Memcmp(B.GetData() + 8, "WAVE", 4) != 0) return false;
		int P = 12; bool Fmt = false;
		while (P + 8 <= B.Num())
		{
			uint32 Len = *(const uint32*)(B.GetData() + P + 4);
			if (FMemory::Memcmp(B.GetData() + P, "fmt ", 4) == 0 && P + 8 + 16 <= B.Num())
			{
				Ch = *(const uint16*)(B.GetData() + P + 10); Rate = *(const uint32*)(B.GetData() + P + 12); Bits = *(const uint16*)(B.GetData() + P + 22); Fmt = true;
			}
			else if (FMemory::Memcmp(B.GetData() + P, "data", 4) == 0) { DataAt = P + 8; DataLen = FMath::Min((int)Len, B.Num() - DataAt); return Fmt && Bits == 16; }
			P += 8 + Len + (Len & 1);
		}
		return false;
	}
	virtual void Create(UAceSubsystem& Rt, FAceRec& R, FAceInst& I) override
	{
		R.Set(TEXT("loaded"), AceJ::B(false)); R.Set(TEXT("playing"), AceJ::B(false)); R.Set(TEXT("time"), AceJ::N(0)); R.Set(TEXT("duration"), AceJ::N(0)); R.Set(TEXT("blocked"), AceJ::B(false));
		for (const FString& S : R.Sources())
		{
			TArray<uint8> B; int Ch = 0, Rate = 0, Bits = 0, At = 0, Len = 0;
			if (!FFileHelper::LoadFileToArray(B, *Rt.Resolve(S)) || !ReadWav(B, Ch, Rate, Bits, At, Len)) continue;
			USoundWaveProcedural* W = NewObject<USoundWaveProcedural>(Rt.Holder);
			W->SetSampleRate(Rate); W->NumChannels = Ch; W->Duration = (float)Len / (Ch * 2 * Rate); W->SoundGroup = SOUNDGROUP_Default;
			W->bLooping = false;
			// A procedural wave is a queue that playing empties, so the sound is kept and queued again each time it is played (see Update).
			TSharedPtr<TArray<uint8>> Pcm = MakeShared<TArray<uint8>>();
			Pcm->Append(B.GetData() + At, Len);
			I.Task = Pcm;
			I.B = W;
			UAudioComponent* A = NewObject<UAudioComponent>(Rt.Holder);
			A->SetupAttachment(Rt.NodeOf(R.Ent));
			A->bAutoActivate = false;
			A->SetSound(W);
			A->RegisterComponent();
			Rt.Keep.Add(W);
			I.A = A;
			I.D[5] = W->Duration; I.D[6] = Rate; I.D[7] = Ch;
			R.Set(TEXT("loaded"), AceJ::B(true)); R.Set(TEXT("duration"), AceJ::N(W->Duration)); R.Set(TEXT("source"), AceJ::S(S)); R.State->RemoveField(TEXT("error"));
			Apply(R, A);
			if (R.Bool(TEXT("autoplay"), false)) I.D[0] = 1;
			return;
		}
		R.Set(TEXT("error"), AceJ::S(TEXT("no source could be loaded (only WAV is read)")));
	}
	// The sound made ready to be played again: a procedural wave is a queue that playing empties and that does not take a reset and a refill on
	// the same frame, so each play gets a wave of its own, made from the sound that was kept. The one it replaces is let go of.
	static void Requeue(UAceSubsystem& Rt, FAceInst& I, UAudioComponent* A)
	{
		TArray<uint8>* Pcm = static_cast<TArray<uint8>*>(I.Task.Get());
		if (!Pcm) return;
		A->Stop();
		USoundWaveProcedural* W = NewObject<USoundWaveProcedural>(Rt.Holder);
		W->SetSampleRate((int32)I.D[6]); W->NumChannels = (int32)I.D[7]; W->Duration = (float)I.D[5]; W->SoundGroup = SOUNDGROUP_Default; W->bLooping = false;
		W->QueueAudio(Pcm->GetData(), Pcm->Num());
		A->SetSound(W);
		if (UObject* Old = I.B.Get()) Rt.Keep.Remove(Old);
		Rt.Keep.Add(W);
		I.B = W;
	}
	void Apply(FAceRec& R, UAudioComponent* A)
	{
		A->SetVolumeMultiplier((float)R.Num(TEXT("volume"), 1)); A->SetPitchMultiplier((float)R.Num(TEXT("rate"), 1));
		A->bAllowSpatialization = R.Bool(TEXT("spatial"), false);
		A->bOverrideAttenuation = A->bAllowSpatialization;
		double D[2] = { 1, 100 }; AceJ::Vec(AceJ::Get(R.Data, TEXT("distance")), 2, D);
		A->AttenuationOverrides.bAttenuate = A->bAllowSpatialization; A->AttenuationOverrides.bSpatialize = A->bAllowSpatialization;
		A->AttenuationOverrides.AttenuationShapeExtents = FVector(D[0] * 100.0, 0, 0); A->AttenuationOverrides.FalloffDistance = (float)((D[1] - D[0]) * 100.0);
	}
	virtual void Change(UAceSubsystem& Rt, FAceRec& R, FAceInst& I) override { if (UAudioComponent* A = Cast<UAudioComponent>(I.A.Get())) Apply(R, A); }
	virtual void Destroy(UAceSubsystem& Rt, FAceInst& I) override { if (UObject* O = I.A.Get()) Cast<UActorComponent>(O)->DestroyComponent(); }
	virtual void Update(UAceSubsystem& Rt, FAceRec& R, FAceInst& I) override
	{
		UAudioComponent* A = Cast<UAudioComponent>(I.A.Get());
		if (!A) return;
		bool Consumed = false;
		if (R.Data->HasField(TEXT("play"))) { FVal P = R.Data->TryGetField(TEXT("play")); I.D[0] = 1; I.D[1] = P->Type == EJson::Number ? P->AsNumber() : 0; R.Data->RemoveField(TEXT("play")); Consumed = true; }
		if (R.Data->HasField(TEXT("stop"))) { R.Data->RemoveField(TEXT("stop")); Consumed = true; if (I.D[2] != 0) { A->Stop(); I.D[2] = 0; } I.D[0] = 0; }
		if (R.Data->HasField(TEXT("seek"))) { double T = R.Num(TEXT("seek"), 0); R.Data->RemoveField(TEXT("seek")); Consumed = true; I.D[4] = T - (Rt.Elapsed - I.D[3]); }
		if (Consumed) I.Sig = AceJ::Write(R.Data);
		if (I.D[0] != 0)
		{
			I.D[0] = 0; I.D[2] = 1; I.D[3] = Rt.Elapsed; I.D[4] = I.D[1];
			Requeue(Rt, I, A);
			A->Play((float)I.D[1]);
		}
		double Dur = I.D[5], Time = I.D[2] != 0 ? I.D[4] + (Rt.Elapsed - I.D[3]) : 0;
		bool Loop = R.Bool(TEXT("loop"), false);
		if (I.D[2] != 0 && !Loop && Time >= Dur) { I.D[2] = 0; Time = Dur; }
		if (I.D[2] != 0 && Loop && Dur > 0 && Time >= Dur) { Requeue(Rt, I, A); A->Play(0); I.D[3] = Rt.Elapsed; I.D[4] = 0; Time = 0; }
		R.Set(TEXT("playing"), AceJ::B(I.D[2] != 0)); R.Set(TEXT("time"), AceJ::N(Time)); R.Set(TEXT("blocked"), AceJ::B(false));
	}
};

// ---------------------------------------------------------------- particles: a small simulation drawn as instanced spheres (one colour between color and color2 for the whole system)

class FParticlesOp : public FAceOp
{
public:
	struct FSim { struct FP { FVector Pos, Vel; float Age, Life, Size; }; TArray<FP> P; double Carry = 0; FRandomStream Rng{ 7 }; FVector Last = FVector::ZeroVector; bool HaveLast = false; };
	virtual FString Type() const override { return TEXT("particles"); }
	virtual int Order() const override { return 30; }
	virtual void Create(UAceSubsystem& Rt, FAceRec& R, FAceInst& I) override
	{
		UInstancedStaticMeshComponent* M = NewObject<UInstancedStaticMeshComponent>(Rt.Holder);
		M->SetupAttachment(Rt.Holder->GetRootComponent());
		M->SetStaticMesh(LoadObject<UStaticMesh>(nullptr, TEXT("/Engine/BasicShapes/Sphere.Sphere")));
		M->SetCollisionEnabled(ECollisionEnabled::NoCollision);
		M->SetCastShadow(false);
		M->SetAbsolute(true, true, true);
		M->RegisterComponent();
		I.A = M;
		I.Task = MakeShared<FSim>();
		Apply(R, M);
		R.Set(TEXT("loaded"), AceJ::B(true)); R.Set(TEXT("alive"), AceJ::N(0));
	}
	static void Range(const FAceRec& R, const TCHAR* K, double A, double B, double& Lo, double& Hi) { double V[2] = { A, B }; AceJ::Vec(AceJ::Get(R.Data, K), 2, V); Lo = V[0]; Hi = V[1]; }
	void Apply(FAceRec& R, UInstancedStaticMeshComponent* M)
	{
		bool Add = R.Str(TEXT("blend"), TEXT("add")) == TEXT("add");
		FLinearColor A = AceCv::Color(AceJ::Get(R.Data, TEXT("color")), FLinearColor::White), B = AceCv::Color(AceJ::Get(R.Data, TEXT("color2")), A);
		FLinearColor C = FLinearColor::LerpUsingHSV(A, B, 0.5f);
		UMaterialInterface* Bm = LoadObject<UMaterialInterface>(nullptr, TEXT("/Engine/EngineDebugMaterials/VertexColorViewMode_ColorOnly.VertexColorViewMode_ColorOnly"));
		(void)Add; (void)C; (void)Bm;
		UMaterialInterface* Base = LoadObject<UMaterialInterface>(nullptr, TEXT("/Engine/BasicShapes/BasicShapeMaterial.BasicShapeMaterial"));
		if (Base) { UMaterialInstanceDynamic* D = UMaterialInstanceDynamic::Create(Base, M); D->SetVectorParameterValue(TEXT("Color"), C); M->SetMaterial(0, D); }
	}
	virtual void Change(UAceSubsystem& Rt, FAceRec& R, FAceInst& I) override { if (UInstancedStaticMeshComponent* M = Cast<UInstancedStaticMeshComponent>(I.A.Get())) Apply(R, M); }
	virtual void Destroy(UAceSubsystem& Rt, FAceInst& I) override { if (UObject* O = I.A.Get()) Cast<UActorComponent>(O)->DestroyComponent(); }
	virtual void Update(UAceSubsystem& Rt, FAceRec& R, FAceInst& I) override
	{
		UInstancedStaticMeshComponent* M = Cast<UInstancedStaticMeshComponent>(I.A.Get());
		FSim* S = static_cast<FSim*>(I.Task.Get());
		USceneComponent* Node = Rt.NodeOf(R.Ent);
		if (!M || !S || !Node) return;
		double LifeLo, LifeHi, SpLo, SpHi, SzLo, SzHi;
		Range(R, TEXT("life"), 0.5, 1.2, LifeLo, LifeHi); Range(R, TEXT("speed"), 1, 3, SpLo, SpHi); Range(R, TEXT("size"), 0.5, 1.5, SzLo, SzHi);
		FVector G = AceCv::P(AceJ::Vec3(R.Data, TEXT("gravity"), FVector::ZeroVector));
		double Radius = R.Num(TEXT("radius"), 0.2) * 100.0, Rate = R.Bool(TEXT("emitting"), true) ? R.Num(TEXT("rate"), 60) : 0, Spread = R.Num(TEXT("spread"), 1);
		int32 Cap = (int32)R.Num(TEXT("capacity"), 300);
		// `timeScale` is the simulation seconds per frame (0.016 is real time); `local` moves the particles with the entity (2.2.14)
		float Dt = (float)(Rt.Delta * FMath::Max(0.0001, R.Num(TEXT("timeScale"), 0.016) / 0.016));
		const FVector NodeAt = Node->GetComponentLocation();
		if (R.Bool(TEXT("local"), false) && S->HaveLast) { const FVector Moved = NodeAt - S->Last; for (FSim::FP& Q : S->P) Q.Pos += Moved; }
		S->Last = NodeAt; S->HaveLast = true;
		double Dir3[3] = { 0, Spread, 0 }; const bool HasDir = AceJ::Vec(AceJ::Get(R.Data, TEXT("direction")), 3, Dir3);
		const FVector Centre = AceCv::P(FVector(Dir3[0], Dir3[1], Dir3[2])) * 0.01;
		for (int32 K = S->P.Num() - 1; K >= 0; K--)
		{
			FSim::FP& P = S->P[K];
			P.Age += Dt;
			if (P.Age >= P.Life) { S->P.RemoveAtSwap(K); continue; }
			P.Vel += G * Dt; P.Pos += P.Vel * Dt;
		}
		S->Carry += Rate * Dt;
		FVector Origin = Node->GetComponentLocation();
		while (S->Carry >= 1.0 && S->P.Num() < Cap)
		{
			S->Carry -= 1.0;
			// born in a box of half-side `radius`, launched in a direction spread about the given one (up, if none) at a speed in range
			const FVector Box(S->Rng.FRandRange(-1, 1), S->Rng.FRandRange(-1, 1), S->Rng.FRandRange(-1, 1));
			const FVector Aim = Centre + 0.01 * AceCv::P(FVector(S->Rng.FRandRange(-Spread, Spread), S->Rng.FRandRange(-Spread, Spread) * (HasDir ? 1.0 : 0.4), S->Rng.FRandRange(-Spread, Spread)));
			FSim::FP P; P.Pos = Origin + Box * Radius; P.Vel = Aim * (float)(S->Rng.FRandRange(SpLo, SpHi) * 100.0);
			P.Age = 0; P.Life = (float)S->Rng.FRandRange(LifeLo, LifeHi); P.Size = (float)S->Rng.FRandRange(SzLo, SzHi);
			S->P.Add(P);
		}
		if (S->P.Num() >= Cap) S->Carry = 0;
		M->ClearInstances();
		for (const FSim::FP& P : S->P) M->AddInstance(FTransform(FRotator::ZeroRotator, P.Pos, FVector(P.Size * (1.f - 0.5f * P.Age / P.Life))), true);
		R.Set(TEXT("alive"), AceJ::N(S->P.Num())); R.Set(TEXT("emitting"), AceJ::B(Rate > 0));
	}
};

// ---------------------------------------------------------------- speech: no synthesiser is driven here yet, which is what the state says

class FSpeechOp : public FAceOp
{
public:
	virtual FString Type() const override { return TEXT("speech"); }
	virtual void Create(UAceSubsystem& Rt, FAceRec& R, FAceInst& I) override { R.Set(TEXT("supported"), AceJ::B(false)); R.Set(TEXT("speaking"), AceJ::B(false)); R.Set(TEXT("loaded"), AceJ::B(true)); }
};

// ---------------------------------------------------------------- listen, capture and serial (ACE Liberty 2.3.4, 2.3.1, 2.3.5): what this machine does not give a document, said in the state

class FListenOp : public FAceOp
{
public:
	virtual FString Type() const override { return TEXT("listen"); }
	virtual void Create(UAceSubsystem& Rt, FAceRec& R, FAceInst& I) override
	{
		R.Set(TEXT("supported"), AceJ::B(false)); R.Set(TEXT("listening"), AceJ::B(false)); R.Set(TEXT("transcript"), AceJ::S(TEXT(""))); R.Set(TEXT("confidence"), AceJ::N(0));
		R.Set(TEXT("revision"), AceJ::N(0)); R.Set(TEXT("partial"), AceJ::S(TEXT(""))); R.Set(TEXT("error"), AceJ::S(TEXT("unsupported")));
	}
};

class FCaptureOp : public FAceOp
{
public:
	virtual FString Type() const override { return TEXT("capture"); }
	virtual void Create(UAceSubsystem& Rt, FAceRec& R, FAceInst& I) override
	{
		const bool Wanted = R.Bool(TEXT("enabled"), true) && !R.Str(TEXT("source"), TEXT("")).IsEmpty();
		R.Set(TEXT("supported"), AceJ::B(false)); R.Set(TEXT("recording"), AceJ::B(false)); R.Set(TEXT("captured"), AceJ::N(0));
		R.Set(TEXT("status"), AceJ::S(Wanted ? TEXT("failed") : TEXT("idle")));
		if (Wanted) R.Set(TEXT("error"), AceJ::S(TEXT("unsupported")));
	}
};

class FSerialOp : public FAceOp
{
public:
	virtual FString Type() const override { return TEXT("serial"); }
	virtual void Create(UAceSubsystem& Rt, FAceRec& R, FAceInst& I) override
	{
		R.Set(TEXT("available"), AceJ::B(false)); R.Set(TEXT("revision"), AceJ::N(R.Num(TEXT("revision"), 0))); R.Set(TEXT("attempts"), AceJ::N(0)); R.Set(TEXT("sent"), AceJ::N(0));
		R.Set(TEXT("refused"), AceJ::N(0)); R.Set(TEXT("dropped"), AceJ::N(0)); R.Set(TEXT("queued"), AceJ::N(0)); R.Set(TEXT("inbox"), AceJ::Arr({}));
		if (R.Bool(TEXT("enabled"), true)) { R.Set(TEXT("status"), AceJ::S(TEXT("failed"))); R.Set(TEXT("error"), AceJ::S(TEXT("unavailable"))); }
	}
};

// ---------------------------------------------------------------- terrain: a height field from an image

class FTerrainOp : public FAceOp
{
public:
	virtual FString Type() const override { return TEXT("terrain"); }
	virtual void Create(UAceSubsystem& Rt, FAceRec& R, FAceInst& I) override
	{
		FAcePix* Img = nullptr; FString Src;
		for (const FString& S : R.Sources()) { Img = Rt.LoadPixels(S); if (Img) { Src = S; break; } }
		if (!Img) { R.Set(TEXT("loaded"), AceJ::B(false)); R.Set(TEXT("error"), AceJ::S(TEXT("the height image could not be read"))); return; }
		double Size[2] = { 1000, 1000 }, El[2] = { 0, 100 };
		AceJ::Vec(AceJ::Get(R.Data, TEXT("size")), 2, Size); AceJ::Vec(AceJ::Get(R.Data, TEXT("elevation")), 2, El);
		bool Rg = R.Str(TEXT("encoding"), TEXT("rg16")) == TEXT("rg16");
		int N = Img->W;
		int Step = FMath::Max(1, (N - 1) / 256);
		int M = (N - 1) / Step + 1;
		TArray<double> H; H.SetNumUninitialized(M * M);
		for (int j = 0; j < M; j++)
			for (int i = 0; i < M; i++)
			{
				const FColor& C = Img->P[(j * Step) * N + i * Step];
				H[j * M + i] = Rg ? (C.R * 256 + C.G) / 65535.0 : C.R / 255.0;
			}
		// the image's first row is the map's far edge (-Z), as the heightmap shape has it
		FAceGeom G = FAceGeom::Heightmap(Size[0], Size[1], El[0], El[1], M - 1, H, M, M);
		TArray<FVector> Vs, Ns; TArray<int32> Ts; TArray<FVector2D> Us;
		G.Out(Vs, Ts, Ns, Us);
		// colours from the layers: each layer's average, by the image of weights
		FObj Ly = AceJ::Obj(R.Data, TEXT("layers"));
		FLinearColor Cl[5];
		const TCHAR* Names[5] = { TEXT("grass"), TEXT("dirt"), TEXT("rock"), TEXT("sand"), TEXT("snow") };
		FLinearColor Defaults[5] = { FLinearColor(0.2f, 0.4f, 0.15f), FLinearColor(0.3f, 0.2f, 0.1f), FLinearColor(0.35f, 0.35f, 0.35f), FLinearColor(0.7f, 0.6f, 0.4f), FLinearColor::White };
		for (int k = 0; k < 5; k++)
		{
			Cl[k] = Defaults[k];
			FString B = AceJ::Str(AceJ::Obj(Ly, Names[k]), TEXT("base"), TEXT(""));
			if (!B.IsEmpty()) if (FAcePix* P = Rt.LoadPixels(B)) Cl[k] = P->Average();
		}
		FAcePix* Splat = nullptr;
		FString Sp = AceJ::Str(Ly, TEXT("splat"), TEXT(""));
		if (!Sp.IsEmpty()) Splat = Rt.LoadPixels(Sp);
		TArray<FLinearColor> Cols; Cols.SetNum(Vs.Num());
		for (int j = 0; j < M; j++)
			for (int i = 0; i < M; i++)
			{
				float Rk = 0, Sd = 0, Sn = 0, Dt = 0;
				if (Splat)
				{
					int X = i * (Splat->W - 1) / (M - 1), Y = j * (Splat->H - 1) / (M - 1);
					const FColor& C = Splat->P[Y * Splat->W + X];
					Rk = C.R / 255.f; Sd = C.G / 255.f; Sn = C.B / 255.f; Dt = C.A / 255.f;
				}
				float Sum = Rk + Sd + Sn + Dt, Gr = FMath::Max(0.f, 1 - Sum), Tot = FMath::Max(1e-4f, Sum + Gr);
				FLinearColor C = (Cl[0] * Gr + Cl[1] * Dt + Cl[2] * Rk + Cl[3] * Sd + Cl[4] * Sn) / Tot;
				C.A = 1;
				Cols[j * M + i] = C;
			}
		UProceduralMeshComponent* Mc = NewObject<UProceduralMeshComponent>(Rt.Holder);
		Mc->SetupAttachment(Rt.NodeOf(R.Ent));
		Mc->bUseComplexAsSimpleCollision = true;
		Mc->RegisterComponent();
		TArray<FProcMeshTangent> Tan;
		Mc->CreateMeshSection_LinearColor(0, Vs, Ts, Ns, Us, Cols, Tan, true);
		Mc->SetCollisionEnabled(ECollisionEnabled::QueryAndPhysics);
		Mc->SetCollisionObjectType(ECC_WorldStatic);
		Mc->SetCollisionResponseToAllChannels(ECR_Block);
		Mc->SetCollisionResponseToChannel(ECC_Visibility, ECR_Overlap);
		Mc->ComponentTags.Add(*(TEXT("ace:") + R.Ent->Key));
		UMaterialInterface* Mat = LoadObject<UMaterialInterface>(nullptr, TEXT("/Engine/EngineDebugMaterials/VertexColorViewMode_ColorOnly.VertexColorViewMode_ColorOnly"));
		if (Mat) Mc->SetMaterial(0, Mat);
		I.A = Mc;
		R.Set(TEXT("loaded"), AceJ::B(true)); R.Set(TEXT("exact"), AceJ::B(true));
		R.Set(TEXT("chunks"), AceJ::N(1)); R.Set(TEXT("live"), AceJ::N(1)); R.Set(TEXT("queued"), AceJ::N(0));
		R.Set(TEXT("resolution"), AceJ::Arr({ (double)N, (double)N })); R.Set(TEXT("source"), AceJ::S(Src));
	}
	virtual void Destroy(UAceSubsystem& Rt, FAceInst& I) override { if (UObject* O = I.A.Get()) Cast<UActorComponent>(O)->DestroyComponent(); }
};

// ---------------------------------------------------------------- stars and planets: their state (they are not yet drawn)

class FStarOp : public FAceOp
{
public:
	virtual FString Type() const override { return TEXT("star"); }
	virtual void Create(UAceSubsystem& Rt, FAceRec& R, FAceInst& I) override { Apply(R); }
	virtual void Change(UAceSubsystem& Rt, FAceRec& R, FAceInst& I) override { Apply(R); }
	void Apply(FAceRec& R)
	{
		double T = R.Num(TEXT("temperature"), 5778), Rd = R.Num(TEXT("radius"), 6.96e8);
		double t = T / 100, r, g, b;
		r = t <= 66 ? 255 : 329.698727446 * FMath::Pow(t - 60, -0.1332047592);
		g = t <= 66 ? 99.4708025861 * FMath::Loge(t) - 161.1195681661 : 288.1221695283 * FMath::Pow(t - 60, -0.0755148492);
		b = t >= 66 ? 255 : t <= 19 ? 0 : 138.5177312231 * FMath::Loge(t - 10) - 305.0447927307;
		auto C = [](double v) { return FMath::Clamp(v / 255, 0.0, 1.0); };
		R.Set(TEXT("color"), AceJ::Arr({ C(r), C(g), C(b) }));
		R.Set(TEXT("luminosity"), AceJ::N(FMath::Pow(Rd / 6.96e8, 2) * FMath::Pow(T / 5778, 4)));
		R.Set(TEXT("radius"), AceJ::N(Rd));
	}
};

class FPlanetOp : public FAceOp
{
public:
	virtual FString Type() const override { return TEXT("planet"); }
	virtual void Create(UAceSubsystem& Rt, FAceRec& R, FAceInst& I) override { R.Set(TEXT("chunks"), AceJ::N(0)); R.Set(TEXT("queued"), AceJ::N(0)); }
	virtual void Change(UAceSubsystem& Rt, FAceRec& R, FAceInst& I) override {}
	virtual void Update(UAceSubsystem& Rt, FAceRec& R, FAceInst& I) override
	{
		UCameraComponent* C = Rt.MainCamera.Get(); USceneComponent* N = Rt.NodeOf(R.Ent);
		if (!C || !N) return;
		FVector Rel = AceCv::PInv(C->GetComponentLocation()) - AceCv::PInv(N->GetComponentLocation());
		double D = Rel.Size(), Rd = R.Num(TEXT("radius"), 1e6);
		FVector Up = D > 0 ? Rel / D : FVector(0, 1, 0);
		R.Set(TEXT("altitude"), AceJ::N(D - Rd)); R.Set(TEXT("height"), AceJ::N(0)); R.Set(TEXT("surface"), AceJ::N(Rd));
		R.Set(TEXT("up"), AceJ::Arr3(Up));
		R.Set(TEXT("latitude"), AceJ::N(FMath::Asin(FMath::Clamp(Up.Y, -1.0, 1.0)))); R.Set(TEXT("longitude"), AceJ::N(FMath::Atan2(-Up.Z, Up.X)));
	}
};

// ---------------------------------------------------------------- http

class FHttpOp : public FAceOp
{
public:
	virtual FString Type() const override { return TEXT("http"); }
	virtual void Create(UAceSubsystem& Rt, FAceRec& R, FAceInst& I) override { I.D[0] = -1e9; I.D[1] = 0; I.D[2] = 0; }
	virtual void Change(UAceSubsystem& Rt, FAceRec& R, FAceInst& I) override {}
	virtual void Update(UAceSubsystem& Rt, FAceRec& R, FAceInst& I) override
	{
		bool En = R.Bool(TEXT("enabled"), true) && R.Has(TEXT("url"));
		double Rev = R.Num(TEXT("revision"), 0);
		if (!En) { if (I.D[2] != 0) { I.D[1]++; I.D[2] = 0; } return; }
		if (I.D[2] == 0 || Rev != I.D[0])
		{
			I.D[2] = 1; I.D[0] = Rev; I.D[1]++;
			R.State->RemoveField(TEXT("response")); R.State->RemoveField(TEXT("error")); R.State->RemoveField(TEXT("elapsed"));
			R.Set(TEXT("status"), AceJ::S(TEXT("pending"))); R.Set(TEXT("revision"), AceJ::N(Rev));
			FString Url = R.Str(TEXT("url"), TEXT("")), Method = R.Str(TEXT("method"), TEXT("GET")).ToUpper(), Body = R.Str(TEXT("body"), TEXT(""));
			FObj Hd = AceJ::Obj(R.Data, TEXT("headers"));
			double Timeout = R.Num(TEXT("timeout"), 30);
			FString Key = R.Key; int Token = (int)I.D[1]; double T0 = FPlatformTime::Seconds();
			TWeakObjectPtr<UAceSubsystem> Weak(&Rt);
			auto Finish = [Weak, Key, Token, T0](bool Ok, int Code, const FString& Text, const FString& Err, const FString& FinalUrl)
			{
				UAceSubsystem* S = Weak.Get(); if (!S) return;
				S->Late.Enqueue([S, Key, Token, T0, Ok, Code, Text, Err, FinalUrl]()
				{
					FAceInst* In = S->Insts.Find(Key); FAceRec** Rp = S->RecByKey.Find(Key);
					if (!In || !Rp || (int)In->D[1] != Token) return;
					FAceRec* Rec = *Rp;
					Rec->Set(TEXT("status"), AceJ::S(Ok ? TEXT("complete") : TEXT("failed")));
					if (Ok)
					{
						FObj Resp = MakeShared<FJsonObject>();
						Resp->SetStringField(TEXT("url"), FinalUrl); Resp->SetNumberField(TEXT("status"), Code); Resp->SetStringField(TEXT("statusText"), Code == 200 ? TEXT("OK") : TEXT(""));
						Resp->SetObjectField(TEXT("headers"), MakeShared<FJsonObject>()); Resp->SetStringField(TEXT("body"), Text);
						Rec->State->SetObjectField(TEXT("response"), Resp);
					}
					else Rec->Set(TEXT("error"), AceJ::S(Err));
					Rec->Set(TEXT("elapsed"), AceJ::N(FPlatformTime::Seconds() - T0));
				});
			};
			if (Url.StartsWith(TEXT("http://")) || Url.StartsWith(TEXT("https://")))
			{
				TSharedRef<IHttpRequest, ESPMode::ThreadSafe> Rq = FHttpModule::Get().CreateRequest();
				Rq->SetURL(Url); Rq->SetVerb(Method); Rq->SetTimeout((float)Timeout);
				if (Hd.IsValid()) for (const auto& KV : Hd->Values) if (KV.Value->Type == EJson::String) Rq->SetHeader(FString(*KV.Key), KV.Value->AsString());
				if (Method != TEXT("GET") && Method != TEXT("HEAD") && R.Has(TEXT("body")))
				{
					// `bodyEncoding`: text is sent as UTF-8, base64 is decoded and its bytes are sent (2.3.3)
					if (R.Str(TEXT("bodyEncoding"), TEXT("text")) == TEXT("base64")) { TArray<uint8> Bytes; FBase64::Decode(Body, Bytes); Rq->SetContent(Bytes); }
					else Rq->SetContentAsString(Body);
				}
				const bool B64 = R.Str(TEXT("responseEncoding"), TEXT("text")) == TEXT("base64");
				Rq->OnProcessRequestComplete().BindLambda([Finish, Url, B64](FHttpRequestPtr, FHttpResponsePtr Resp, bool Ok)
				{
					if (Ok && Resp.IsValid()) Finish(true, Resp->GetResponseCode(), B64 ? FBase64::Encode(Resp->GetContent()) : Resp->GetContentAsString(), TEXT(""), Resp->GetURL());
					else Finish(false, 0, TEXT(""), TEXT("network"), Url);
				});
				Rq->ProcessRequest();
			}
			else
			{
				// an address relative to the game: its own files
				FString Text; bool Found = FFileHelper::LoadFileToString(Text, *Rt.Resolve(Url));
				if (Found && R.Str(TEXT("responseEncoding"), TEXT("text")) == TEXT("base64")) { TArray<uint8> Bytes; FFileHelper::LoadFileToArray(Bytes, *Rt.Resolve(Url)); Text = FBase64::Encode(Bytes); }
				Rt.Late.Enqueue([Finish, Found, Text, Url]() { Finish(true, Found ? 200 : 404, Found ? Text : FString(), TEXT(""), Url); });
			}
		}
	}
};

// ---------------------------------------------------------------- storage

class FStorageOp : public FAceOp
{
public:
	virtual FString Type() const override { return TEXT("storage"); }
	static FString PathOf(UAceSubsystem& Rt, FAceRec& R)
	{
		FString Safe;
		for (TCHAR C : R.Str(TEXT("key"), TEXT(""))) Safe.AppendChar(FChar::IsAlnum(C) || C == '-' || C == '_' ? C : '_');
		return FPaths::Combine(Rt.StorageDir, TEXT("ace-storage"), Safe + TEXT(".txt"));
	}
	virtual void Create(UAceSubsystem& Rt, FAceRec& R, FAceInst& I) override
	{
		FString P = PathOf(Rt, R), V;
		IFileManager::Get().MakeDirectory(*FPaths::GetPath(P), true);
		if (FPaths::FileExists(P)) FFileHelper::LoadFileToString(V, *P);
		I.D[0] = R.Num(TEXT("revision"), 0);
		R.Set(TEXT("available"), AceJ::B(true)); R.Set(TEXT("value"), AceJ::S(V)); R.Set(TEXT("revision"), AceJ::N(I.D[0]));
	}
	virtual void Change(UAceSubsystem& Rt, FAceRec& R, FAceInst& I) override
	{
		double Rev = R.Num(TEXT("revision"), 0);
		if (Rev == I.D[0]) return;
		I.D[0] = Rev;
		FString V = R.Str(TEXT("value"), TEXT("")), P = PathOf(Rt, R);
		if (V.IsEmpty()) IFileManager::Get().Delete(*P); else FFileHelper::SaveStringToFile(V, *P, FFileHelper::EEncodingOptions::ForceUTF8WithoutBOM);
		R.Set(TEXT("value"), AceJ::S(V)); R.Set(TEXT("revision"), AceJ::N(Rev));
	}
};

// ---------------------------------------------------------------- command

class FCommandOp : public FAceOp
{
public:
	virtual FString Type() const override { return TEXT("command"); }
	virtual void Create(UAceSubsystem& Rt, FAceRec& R, FAceInst& I) override { R.Set(TEXT("available"), AceJ::B(true)); I.D[0] = -1e9; I.D[2] = 0; }
	virtual void Change(UAceSubsystem& Rt, FAceRec& R, FAceInst& I) override {}
	virtual void Update(UAceSubsystem& Rt, FAceRec& R, FAceInst& I) override
	{
		bool En = R.Bool(TEXT("enabled"), true) && R.Has(TEXT("command"));
		double Rev = R.Num(TEXT("revision"), 0);
		if (!En) { I.D[2] = 0; return; }
		if (I.D[2] == 0 || Rev != I.D[0])
		{
			I.D[2] = 1; I.D[0] = Rev; I.D[1]++;
			R.State->RemoveField(TEXT("result")); R.State->RemoveField(TEXT("error")); R.State->RemoveField(TEXT("elapsed"));
			R.Set(TEXT("status"), AceJ::S(TEXT("pending"))); R.Set(TEXT("revision"), AceJ::N(Rev));
			FString Cmd = R.Str(TEXT("command"), TEXT(""));
			TArray<FString> Args = AceJ::StrList(AceJ::Get(R.Data, TEXT("args")));
			bool Direct = R.Has(TEXT("args"));
			FString Key = R.Key; int Token = (int)I.D[1]; double T0 = FPlatformTime::Seconds();
			TWeakObjectPtr<UAceSubsystem> Weak(&Rt);
			Async(EAsyncExecution::ThreadPool, [Weak, Key, Token, T0, Cmd, Args, Direct]()
			{
				FString Url, Params, Out, Err; int32 Code = 0;
				if (Direct) { Url = Cmd; for (const FString& A : Args) Params += (Params.IsEmpty() ? TEXT("") : TEXT(" ")) + (A.Contains(TEXT(" ")) ? TEXT("\"") + A + TEXT("\"") : A); }
				else { Url = TEXT("cmd.exe"); Params = TEXT("/c ") + Cmd; }
				bool Ok = FPlatformProcess::ExecProcess(*Url, *Params, &Code, &Out, &Err);
				UAceSubsystem* S = Weak.Get(); if (!S) return;
				S->Late.Enqueue([S, Key, Token, T0, Ok, Code, Out, Err]()
				{
					FAceInst* In = S->Insts.Find(Key); FAceRec** Rp = S->RecByKey.Find(Key);
					if (!In || !Rp || (int)In->D[1] != Token) return;
					FAceRec* Rec = *Rp;
					if (Ok)
					{
						FObj Res = MakeShared<FJsonObject>();
						Res->SetStringField(TEXT("stdout"), Out); Res->SetStringField(TEXT("stderr"), Err); Res->SetNumberField(TEXT("code"), Code);
						Rec->Set(TEXT("status"), AceJ::S(TEXT("complete"))); Rec->State->SetObjectField(TEXT("result"), Res);
					}
					else { Rec->Set(TEXT("status"), AceJ::S(TEXT("failed"))); Rec->Set(TEXT("error"), AceJ::S(TEXT("not found"))); }
					Rec->Set(TEXT("elapsed"), AceJ::N(FPlatformTime::Seconds() - T0));
				});
			});
		}
	}
};

// ---------------------------------------------------------------- socket

class FSocketOp : public FAceOp
{
public:
	virtual FString Type() const override { return TEXT("socket"); }
	virtual void Create(UAceSubsystem& Rt, FAceRec& R, FAceInst& I) override { R.Set(TEXT("available"), AceJ::B(false)); R.Set(TEXT("inbox"), MakeShared<FJsonValueArray>(TArray<FVal>())); R.Set(TEXT("sent"), AceJ::N(0)); I.D[0] = -1e9; }
	virtual void Change(UAceSubsystem& Rt, FAceRec& R, FAceInst& I) override {}
	virtual void Update(UAceSubsystem& Rt, FAceRec& R, FAceInst& I) override
	{
		if (!R.Bool(TEXT("enabled"), true) || !R.Has(TEXT("url"))) return;
		double Rev = R.Num(TEXT("revision"), 0);
		if (Rev != I.D[0]) { I.D[0] = Rev; R.Set(TEXT("status"), AceJ::S(TEXT("failed"))); R.Set(TEXT("error"), AceJ::S(TEXT("unavailable"))); R.Set(TEXT("revision"), AceJ::N(Rev)); }
	}
};

void AceMakeOpsMisc(TArray<TSharedPtr<FAceOp>>& Out)
{
	Out.Add(MakeShared<FTerrainOp>()); Out.Add(MakeShared<FStarOp>()); Out.Add(MakeShared<FPlanetOp>());
	Out.Add(MakeShared<FHttpOp>()); Out.Add(MakeShared<FStorageOp>()); Out.Add(MakeShared<FCommandOp>()); Out.Add(MakeShared<FSocketOp>());
	Out.Add(MakeShared<FAudioOp>()); Out.Add(AceMakeAnimationOp()); Out.Add(AceMakeScatterOp());
	Out.Add(MakeShared<FParticlesOp>()); Out.Add(MakeShared<FSpeechOp>()); Out.Add(MakeShared<FListenOp>()); Out.Add(MakeShared<FCaptureOp>()); Out.Add(MakeShared<FSerialOp>());
	for (const TCHAR* T : { TEXT("water"), TEXT("clouds"), TEXT("starfield") }) Out.Add(MakeShared<FUnsupportedOp>(T));
}
