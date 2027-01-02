// Operators: world, texture, material, mesh, text, camera, light (2.3.1 to 2.3.7).
#include "AceCore.h"
#include "ProceduralMeshComponent.h"
#include "Materials/MaterialInstanceDynamic.h"
#include "Components/TextRenderComponent.h"
#include "Components/PointLightComponent.h"
#include "Components/SpotLightComponent.h"
#include "Components/DirectionalLightComponent.h"
#include "Components/SkyLightComponent.h"
#include "Components/SkyAtmosphereComponent.h"
#include "Components/PostProcessComponent.h"
#include "Components/SceneCaptureComponent2D.h"
#include "Engine/TextureRenderTarget2D.h"
#include "Widgets/Images/SImage.h"
#include "Styling/SlateBrush.h"
#include "Engine/TextureCube.h"
#include "Components/ExponentialHeightFogComponent.h"
#include "Camera/CameraComponent.h"
#include "Camera/CameraActor.h"
#include "Components/LightComponent.h"
#include "Engine/World.h"
#include "GameFramework/WorldSettings.h"
#include "Misc/FileHelper.h"
#include "IImageWrapper.h"
#include "IImageWrapperModule.h"
#include "Modules/ModuleManager.h"
#include "Widgets/Text/STextBlock.h"
#include "Widgets/Layout/SConstraintCanvas.h"
#include "Widgets/Layout/SBox.h"
#include "Styling/CoreStyle.h"
#include "Engine/GameViewportClient.h"
#include "Engine/Engine.h"

void AceMakeOpsPhysics(TArray<TSharedPtr<FAceOp>>& Out);
void AceMakeOpsMisc(TArray<TSharedPtr<FAceOp>>& Out);

// ---------------------------------------------------------------- pictures read for their colours

FLinearColor FAcePix::Average() const
{
	if (P.Num() == 0) return FLinearColor::White;
	double R = 0, G = 0, B = 0; int N = 0;
	int Step = FMath::Max(1, P.Num() / 4096);
	for (int i = 0; i < P.Num(); i += Step) { FLinearColor C = FLinearColor::FromSRGBColor(P[i]); R += C.R; G += C.G; B += C.B; N++; }
	return FLinearColor((float)(R / N), (float)(G / N), (float)(B / N), 1.f);
}

FAcePix* UAceSubsystem::LoadPixels(const FString& Location)
{
	if (TSharedPtr<FAcePix>* C = PixCache.Find(Location)) return C->Get();
	TSharedPtr<FAcePix> Out;
	TArray<uint8> Bytes;
	if (FFileHelper::LoadFileToArray(Bytes, *Resolve(Location)))
	{
		IImageWrapperModule& Mod = FModuleManager::LoadModuleChecked<IImageWrapperModule>(TEXT("ImageWrapper"));
		EImageFormat Fmt = Mod.DetectImageFormat(Bytes.GetData(), Bytes.Num());
		TSharedPtr<IImageWrapper> W = Mod.CreateImageWrapper(Fmt);
		if (W.IsValid() && W->SetCompressed(Bytes.GetData(), Bytes.Num()))
		{
			TArray64<uint8> Raw;
			if (W->GetRaw(ERGBFormat::BGRA, 8, Raw))
			{
				Out = MakeShared<FAcePix>();
				Out->W = W->GetWidth(); Out->H = W->GetHeight();
				Out->P.SetNumUninitialized(Out->W * Out->H);
				FMemory::Memcpy(Out->P.GetData(), Raw.GetData(), (int64)Out->W * Out->H * 4);
			}
		}
	}
	PixCache.Add(Location, Out);
	return Out.Get();
}

// ---------------------------------------------------------------- world

// The six pictures of a cube a world's background names, drawn as the inside of a box round the viewer (far off, unlit, and turning with the world and not with the view).
// The faces not named are the common ones: _px _py _pz _nx _ny _nz, in JPEG, or in PNG for an .env or .hdr, which the exporter made into six. A cube is looked for in each of the
// texture's locations, in order. Returns whether there is a sky of it.
static bool AceBindSkyCube(UAceSubsystem& Rt, const FString& TextureKey)
{
	if (!Rt.View) return false;
	if (Rt.Assets.Contains(TEXT("skycube"))) return true;
	FAceRec* const* Found = Rt.RecByKey.Find(TextureKey);
	if (!Found || !*Found || !(*Found)->Bool(TEXT("cube"), false)) return false;
	FAceRec* T = *Found;
	TArray<FString> Named = AceJ::StrList(AceJ::Get(T->Data, TEXT("faces")));
	for (const FString& Loc : T->Sources())
	{
		FString Kind = Loc.Left(Loc.Find(TEXT("?")) == INDEX_NONE ? Loc.Len() : Loc.Find(TEXT("?"))).ToLower().EndsWith(TEXT(".env")) || Loc.Left(Loc.Find(TEXT("?")) == INDEX_NONE ? Loc.Len() : Loc.Find(TEXT("?"))).ToLower().EndsWith(TEXT(".hdr")) ? TEXT("png") : TEXT("jpg");
		TArray<FString> Faces = Named.Num() == 6 ? Named : TArray<FString>({ TEXT("_px.") + Kind, TEXT("_py.") + Kind, TEXT("_pz.") + Kind, TEXT("_nx.") + Kind, TEXT("_ny.") + Kind, TEXT("_nz.") + Kind });
		FString Stem = Rt.Resolve(Loc);
		TArray<UTexture2D*> Pics;
		for (const FString& F : Faces) { UTexture2D* Pic = Rt.PictureOf(Stem + F, false, false); if (!Pic) break; Pics.Add(Pic); }
		if (Pics.Num() != 6) continue;
		UMaterialInterface* Bm = AceTexturedBase(true, 0);
		if (!Bm) return false;
		// (document axes: x right, y up, z toward the viewer) centre, right and up of each face as seen from inside: +x -x +y -y -z(the way a view looks at first) +z
		struct FFace { FVector C, R, U; };
		const FFace Sides[6] = {
			{ FVector(1, 0, 0), FVector(0, 0, 1), FVector(0, 1, 0) }, { FVector(0, 1, 0), FVector(1, 0, 0), FVector(0, 0, 1) }, { FVector(0, 0, -1), FVector(1, 0, 0), FVector(0, 1, 0) },
			{ FVector(-1, 0, 0), FVector(0, 0, -1), FVector(0, 1, 0) }, { FVector(0, -1, 0), FVector(1, 0, 0), FVector(0, 0, -1) }, { FVector(0, 0, 1), FVector(-1, 0, 0), FVector(0, 1, 0) } };
		const double D = 100000.0;
		UProceduralMeshComponent* Box = NewObject<UProceduralMeshComponent>(Rt.View);
		Box->SetupAttachment(Rt.View->GetRootComponent());
		Box->SetUsingAbsoluteRotation(true);
		Box->SetCollisionEnabled(ECollisionEnabled::NoCollision);
		Box->SetCastShadow(false);
		Box->bUseAsyncCooking = false;
		for (int32 K = 0; K < 6; K++)
		{
			auto Ue = [&](const FVector& A) { return FVector(-A.Z, A.X, A.Y) * D * 1.002; };
			TArray<FVector> V = { Ue(Sides[K].C - Sides[K].R + Sides[K].U), Ue(Sides[K].C + Sides[K].R + Sides[K].U), Ue(Sides[K].C + Sides[K].R - Sides[K].U), Ue(Sides[K].C - Sides[K].R - Sides[K].U) };
			TArray<int32> Tr = { 0, 1, 2, 0, 2, 3 };
			TArray<FVector> N = { FVector::UpVector, FVector::UpVector, FVector::UpVector, FVector::UpVector };
			TArray<FVector2D> Uv = { FVector2D(0, 1), FVector2D(1, 1), FVector2D(1, 0), FVector2D(0, 0) };
			Box->CreateMeshSection_LinearColor(K, V, Tr, N, Uv, TArray<FLinearColor>(), TArray<FProcMeshTangent>(), false);
			UMaterialInstanceDynamic* Mid = UMaterialInstanceDynamic::Create(Bm, Box);
			Mid->SetTextureParameterValue(TEXT("BaseTex"), Pics[K]);
			Box->SetMaterial(K, Mid);
		}
		Box->RegisterComponent();
		Rt.Assets.Add(TEXT("skycube"), Box);
		return true;
	}
	return false;
}

class FWorldOp : public FAceOp
{
public:
	virtual FString Type() const override { return TEXT("world"); }
	virtual int Order() const override { return -100; }
	virtual void Create(UAceSubsystem& Rt, FAceRec& R, FAceInst& I) override { Apply(Rt, R); }
	virtual void Change(UAceSubsystem& Rt, FAceRec& R, FAceInst& I) override { Apply(Rt, R); }
	virtual void Update(UAceSubsystem& Rt, FAceRec& R, FAceInst& I) override { if (Rt.Frame >= 3) R.Set(TEXT("ready"), AceJ::B(true)); }
	void Apply(UAceSubsystem& Rt, FAceRec& R)
	{
		UWorld* W = Rt.GetWorld();
		FVector G = AceJ::Vec3(R.Data, TEXT("gravity"), FVector(0, -9.81, 0));
		AWorldSettings* Ws = W->GetWorldSettings();
		Ws->bGlobalGravitySet = true; Ws->GlobalGravityZ = (float)(G.Y * 100.0);
		Rt.Step = R.Num(TEXT("step"), 1.0 / 60);
		R.Set(TEXT("capabilities"), AceJ::StrArr({ TEXT("physics") }));
		R.Set(TEXT("ready"), AceJ::B(Rt.Frame >= 2));
		FObj Fog = AceJ::Obj(R.Data, TEXT("fog"));
		UExponentialHeightFogComponent* F = Cast<UExponentialHeightFogComponent>(Rt.Assets.FindRef(TEXT("fog")));
		if (Fog.IsValid())
		{
			if (!F) { F = NewObject<UExponentialHeightFogComponent>(Rt.Holder); F->SetupAttachment(Rt.Holder->GetRootComponent()); F->RegisterComponent(); Rt.Assets.Add(TEXT("fog"), F); }
			F->SetFogDensity((float)(AceJ::Num(Fog, TEXT("density"), 0.001) * 0.2));
			F->SetFogInscatteringColor(AceCv::Color(AceJ::Get(Fog, TEXT("color")), FLinearColor(0.5f, 0.6f, 0.7f)));
		}
		else if (F) F->SetVisibility(false);
		// the picture's own settings: the vignette
		{
			FObj Post = AceJ::Obj(R.Data, TEXT("post"));
			UPostProcessComponent* Pp = Cast<UPostProcessComponent>(Rt.Assets.FindRef(TEXT("post")));
			if (!Pp) { Pp = NewObject<UPostProcessComponent>(Rt.Holder); Pp->SetupAttachment(Rt.Holder->GetRootComponent()); Pp->bUnbound = true; Pp->RegisterComponent(); Rt.Assets.Add(TEXT("post"), Pp); }
			double Ex = Post.IsValid() ? AceJ::Num(Post, TEXT("exposure"), 1.0) : 1.0;
			FPostProcessSettings& Ps = Pp->Settings;
			FObj Fin = Post.IsValid() ? AceJ::Obj(Post, TEXT("finish")) : FObj();
			FObj Grade = Fin.IsValid() ? AceJ::Obj(Fin, TEXT("grade")) : FObj();
			double Vig = Post.IsValid() ? AceJ::Num(Post, TEXT("vignette"), 0) : 0;
			Ps.bOverride_VignetteIntensity = true; Ps.VignetteIntensity = (float)(Vig * 1.5);
		}
		// a sky to look at: the atmosphere of the planet, lit by the directional light (the document's own cubemap is not read yet)
		// a background that is a colour is a colour behind everything: a sphere round the viewer, unlit
		FVal Bg = R.Data->TryGetField(TEXT("background"));
		bool BgColour = Bg.IsValid() && ((Bg->Type == EJson::String && Bg->AsString().StartsWith(TEXT("#"))) || Bg->Type == EJson::Array);
		bool BgCube = false;
		if (Bg.IsValid() && Bg->Type == EJson::Object) { FObj Bo = Bg->AsObject(); BgCube = AceBindSkyCube(Rt, AceJ::Str(Bo, TEXT("texture"), TEXT(""))); }
		if (BgColour && Rt.View)
		{
			UStaticMeshComponent* Sp = Cast<UStaticMeshComponent>(Rt.Assets.FindRef(TEXT("backdrop")));
			if (!Sp)
			{
				Sp = NewObject<UStaticMeshComponent>(Rt.View);
				Sp->SetStaticMesh(LoadObject<UStaticMesh>(nullptr, TEXT("/Engine/BasicShapes/Sphere.Sphere")));
				Sp->SetupAttachment(Rt.View->GetRootComponent());
				Sp->SetRelativeScale3D(FVector(3000.f));
				Sp->SetCollisionEnabled(ECollisionEnabled::NoCollision);
				Sp->SetCastShadow(false);
				Sp->RegisterComponent();
				if (UMaterialInterface* Bm = AceTexturedBase(true, 0))
				{
					UMaterialInstanceDynamic* Mid = UMaterialInstanceDynamic::Create(Bm, Sp);
					Sp->SetMaterial(0, Mid);
				}
				Rt.Assets.Add(TEXT("backdrop"), Sp);
			}
			if (UMaterialInstanceDynamic* Mid = Cast<UMaterialInstanceDynamic>(Sp->GetMaterial(0))) Mid->SetVectorParameterValue(TEXT("Color"), AceCv::Color(Bg, FLinearColor::Black));
			if (UCameraComponent* Cc = Rt.View->GetCameraComponent()) { Cc->OrthoFarClipPlane = 1.0e6f; Cc->OrthoNearClipPlane = 1.f; }
		}
		else if (R.Has(TEXT("background")) && !BgColour && !BgCube && !Rt.Assets.Contains(TEXT("sky")))
		{
			USkyAtmosphereComponent* A = NewObject<USkyAtmosphereComponent>(Rt.Holder);
			A->SetupAttachment(Rt.Holder->GetRootComponent());
			A->RegisterComponent();
			Rt.Assets.Add(TEXT("sky"), A);
		}
	}
};

// ---------------------------------------------------------------- texture

class FTextureOp : public FAceOp
{
public:
	virtual FString Type() const override { return TEXT("texture"); }
	virtual int Order() const override { return -20; }
	virtual void Create(UAceSubsystem& Rt, FAceRec& R, FAceInst& I) override
	{
		bool Loaded = false; FString Used;
		if (R.Bool(TEXT("cube"), false))
		{
			TArray<FString> Faces = AceJ::StrList(AceJ::Get(R.Data, TEXT("faces")));
			TArray<FString> Src = R.Sources();
			Loaded = Src.Num() > 0 && Faces.Num() == 6 && Rt.LoadPixels(Src[0] + Faces[0]) != nullptr;
		}
		else if (R.Content.IsValid() && R.Content->Type == EJson::Array)
		{
			double S[2]; if (AceJ::Vec(AceJ::Get(R.Data, TEXT("size")), 2, S)) { Loaded = true; R.Set(TEXT("size"), AceJ::Arr({ S[0], S[1] })); }
		}
		else for (const FString& S : R.Sources())
		{
			if (FAcePix* P = Rt.LoadPixels(S)) { Loaded = true; Used = S; R.Set(TEXT("size"), AceJ::Arr({ (double)P->W, (double)P->H })); break; }
		}
		R.Set(TEXT("loaded"), AceJ::B(Loaded));
		if (!Used.IsEmpty()) R.Set(TEXT("source"), AceJ::S(Used));
		if (!Loaded) R.Set(TEXT("error"), AceJ::S(TEXT("no texture")));
	}
};

// ---------------------------------------------------------------- mesh and material

static UMaterialInterface* Base(const TCHAR* Path)
{
	return LoadObject<UMaterialInterface>(nullptr, Path);
}

class FMeshOp : public FAceOp
{
public:
	virtual FString Type() const override { return TEXT("mesh"); }
	virtual void Create(UAceSubsystem& Rt, FAceRec& R, FAceInst& I) override
	{
		UProceduralMeshComponent* M = NewObject<UProceduralMeshComponent>(Rt.Holder);
		M->SetupAttachment(Rt.NodeOf(R.Ent));
		M->bUseComplexAsSimpleCollision = true;
		M->RegisterComponent();
		M->SetCastShadow(true);
		I.A = M;
		Build(Rt, R, I);
		AceApplyLook(Rt, R.Ent);
	}
	virtual void Change(UAceSubsystem& Rt, FAceRec& R, FAceInst& I) override
	{
		Build(Rt, R, I);
		AceApplyLook(Rt, R.Ent);
	}
	virtual void Update(UAceSubsystem& Rt, FAceRec& R, FAceInst& I) override
	{
		UProceduralMeshComponent* M = Cast<UProceduralMeshComponent>(I.A.Get());
		if (!M) return;
		bool On = Rt.EntOn(R.Ent);
		if (M->IsVisible() != On) M->SetVisibility(On, true);
		FString Bb = R.Str(TEXT("billboard"), TEXT("none"));
		if (Bb != TEXT("none") && Rt.View)
		{
			FVector F = M->GetComponentLocation() - Rt.View->GetActorLocation();
			if (Bb == TEXT("y")) F.Z = 0;
			if (!F.IsNearlyZero()) M->SetWorldRotation(F.Rotation());
		}
	}
	virtual void Destroy(UAceSubsystem& Rt, FAceInst& I) override { if (UObject* B = I.B.Get()) Cast<UActorComponent>(B)->DestroyComponent(); if (UObject* O = I.A.Get()) Cast<UActorComponent>(O)->DestroyComponent(); }

	void Build(UAceSubsystem& Rt, FAceRec& R, FAceInst& I)
	{
		UProceduralMeshComponent* M = Cast<UProceduralMeshComponent>(I.A.Get());
		FString Shape = R.Str(TEXT("shape"), TEXT("box"));
		FAceRec* Mat = R.Ent->Comp(TEXT("material"));
		FString Side = Mat ? Mat->Str(TEXT("side"), TEXT("front")) : TEXT("front");
		double S3[3] = { 1, 1, 1 };
		FVal Sz = AceJ::Get(R.Data, TEXT("size"));
		bool Single = Sz.IsValid() && Sz->Type == EJson::Number;
		if (Single) S3[0] = S3[1] = S3[2] = Sz->AsNumber(); else AceJ::Vec(Sz, 3, S3);
		double S2[2]; bool Two = !Single && AceJ::Vec(Sz, 2, S2) && !AceJ::Vec(Sz, 3, S3);
		if (Two) { S3[0] = S2[0]; S3[1] = S2[1]; S3[2] = S2[0]; }
		int Seg = (int)R.Num(TEXT("segments"), 16);
		FAceGeom G;
		bool Ok = true;
		if (R.Source.IsValid() && R.Source->Type != EJson::Null && !R.Content.IsValid() && Shape != TEXT("heightmap"))
		{
			Ok = false;
			for (const FString& Src : R.Sources()) { Ok = AceLoadModel(Rt, R, I, M, Src); if (Ok) break; }
			G = FAceGeom::Box(0.0001, 0.0001, 0.0001);
		}
		else if (R.Content.IsValid() && R.Content->Type == EJson::String && Shape != TEXT("heightmap"))
		{
			G = FAceGeom::Manual(AceJ::Parse(R.Content->AsString()));
		}
		else
		{
			double Sx = S3[0], Sy = S3[1], Sd = S3[2];
			if (Shape == TEXT("sphere")) G = FAceGeom::Sphere(Sx, Sy, Sd, Seg);
			else if (Shape == TEXT("plane")) G = FAceGeom::Plane(Sx, Single ? Sx : Sy);
			else if (Shape == TEXT("ground")) G = FAceGeom::Ground(Sx, Single ? Sx : Sy, Seg);
			else if (Shape == TEXT("cylinder")) G = FAceGeom::Cylinder(Sx, Single ? Sx : Sy, Seg);
			else if (Shape == TEXT("capsule")) G = FAceGeom::Capsule(Sx, Single ? Sx * 2 : Sy, Seg);
			else if (Shape == TEXT("torus")) G = FAceGeom::Torus(Sx, Single ? Sx / 4 : Sy, Seg);
			else if (Shape == TEXT("lathe"))
			{
				TArray<FVector2D> Pts;
				FVal Pf = AceJ::Get(R.Data, TEXT("profile"));
				if (Pf.IsValid() && Pf->Type == EJson::Array) for (const FVal& P : Pf->AsArray()) { double V[2]; if (AceJ::Vec(P, 2, V)) Pts.Add(FVector2D(V[0], V[1])); }
				FObj Rim = AceJ::Obj(R.Data, TEXT("rim"));
				G = FAceGeom::Revolve(Pts, R.Has(TEXT("segments")) ? (int)R.Num(TEXT("segments"), 32) : 32, AceJ::Num(Rim, TEXT("seed"), 0), AceJ::Num(Rim, TEXT("amount"), 0));
			}
			else if (Shape == TEXT("heightmap"))
			{
				double El[2] = { 0, S3[1] }; AceJ::Vec(AceJ::Get(R.Data, TEXT("elevation")), 2, El);
				TArray<double> H; int Cols = 0, Rows = 0;
				if (R.Content.IsValid() && R.Content->Type == EJson::String)
				{
					FObj C = AceJ::Parse(R.Content->AsString());
					FVal Hv = AceJ::Get(C, TEXT("heights")); double Rs[2] = { 0, 0 };
					if (AceJ::Vec(AceJ::Get(C, TEXT("resolution")), 2, Rs) && Hv.IsValid() && Hv->Type == EJson::Array) { Cols = (int)Rs[0]; Rows = (int)Rs[1]; for (const FVal& X : Hv->AsArray()) H.Add(X->AsNumber()); }
				}
				if (H.Num() == 0)
				{
					// heights from a picture: the first row of the picture is the far edge in rows, as the standard has it (columns along +X, rows along -Z)
					for (const FString& Src : R.Sources())
					{
						FAcePix* Img = Rt.LoadPixels(Src);
						if (!Img || Img->W < 2 || Img->H < 2) continue;
						Cols = Rows = FMath::Max(2, Seg) + 1;
						H.SetNumUninitialized(Cols * Rows);
						for (int j = 0; j < Rows; j++)
							for (int i = 0; i < Cols; i++)
								H[j * Cols + i] = Img->P[(j * (Img->H - 1) / (Rows - 1)) * Img->W + i * (Img->W - 1) / (Cols - 1)].R / 255.0;
						break;
					}
				}
				G = FAceGeom::Heightmap(Sx, Two ? S3[1] : Sd, El[0], El[1], Seg, H, Cols, Rows);
			}
			else G = FAceGeom::Box(Sx, Sy, Sd);
		}
		if (Shape == TEXT("plane") || Side == TEXT("double")) G.Doubled();
		FVal Inst = AceJ::Get(R.Data, TEXT("instances"));
		if (Inst.IsValid() && Inst->Type == EJson::Array && Inst->AsArray().Num() > 0) G.Instanced(Inst->AsArray());
		TArray<FVector> Vs, Ns; TArray<int32> Ts; TArray<FVector2D> Us;
		G.Out(Vs, Ts, Ns, Us);
		M->ClearAllMeshSections();
		TArray<FLinearColor> Cols; TArray<FProcMeshTangent> Tan;
		bool Solid = R.Ent->Tags.Contains(TEXT("solid")) || R.Ent->Tags.Contains(TEXT("ground"));
		bool HasCollider = R.Ent->Comp(TEXT("collider")) != nullptr, HasBody = R.Ent->Comp(TEXT("body")) != nullptr;
		bool Collide = Ok && Vs.Num() >= 3 && R.Str(TEXT("billboard"), TEXT("none")) == TEXT("none") && !HasBody && !(HasCollider && !Solid);
		M->bUseComplexAsSimpleCollision = true;
		if (Vs.Num() >= 3) M->CreateMeshSection_LinearColor(0, Vs, Ts, Ns, Us, Cols, Tan, Collide);
		if (Collide)
		{
			// a body is stopped by the entity's collider when it has one; the mesh then only answers queries, or it would be a second, differently shaped, solid in the same place
			bool Stops = Solid && (!HasCollider || Shape == TEXT("heightmap"));   // (a heightmap's collider is the mesh itself)
			M->SetCollisionEnabled(Stops ? ECollisionEnabled::QueryAndPhysics : ECollisionEnabled::QueryOnly);
			M->SetCollisionObjectType(ECC_WorldStatic);
			M->SetCollisionResponseToAllChannels(Stops ? ECR_Block : ECR_Ignore);
			M->SetCollisionResponseToChannel(ECC_Visibility, ECR_Overlap);
		}
		else M->SetCollisionEnabled(ECollisionEnabled::NoCollision);
		M->ComponentTags.AddUnique(*(TEXT("ace:") + R.Ent->Key));
		FBox B = G.Bounds();
		if (Ok)
		{
			R.Set(TEXT("loaded"), AceJ::B(true)); R.State->RemoveField(TEXT("error"));
			FObj Bo = MakeShared<FJsonObject>();
			Bo->SetField(TEXT("min"), AceJ::Arr3(B.Min)); Bo->SetField(TEXT("max"), AceJ::Arr3(B.Max));
			R.State->SetObjectField(TEXT("bounds"), Bo);
		}
		I.D[0] = Solid ? 1 : 0;
		I.S = Shape;
	}
};

// The shaders a game keeps (Liberty 2.1.6): this host draws with none of them (it has no variant in a language it takes), so what a manifest says to do
// without one is done, and said: the fallback material over the material's data, or nothing drawn.
static TMap<FString, FObj> AceShaderManifests;
static bool AceShadersRead = false;

static FObj AceEffectiveMaterial(UAceSubsystem& Rt, FAceRec& R, bool& None)
{
	None = false;
	FString Name = R.Str(TEXT("shader"), TEXT(""));
	if (Name.IsEmpty()) { R.State->RemoveField(TEXT("shader")); return R.Data; }
	if (!AceShadersRead)
	{
		AceShadersRead = true;
		const FString Folder = TEXT("assets/content/resources/shaders/");
		FString Index;
		if (FFileHelper::LoadFileToString(Index, *Rt.Resolve(Folder + TEXT("index.json"))))
			if (FObj Top = AceJ::Parse(Index))
				if (const TArray<FVal>* List; Top->TryGetArrayField(TEXT("shaders"), List))
					for (const FVal& Entry : *List)
					{
						FString Text;
						if (Entry->Type != EJson::String || !FFileHelper::LoadFileToString(Text, *Rt.Resolve(Folder + Entry->AsString()))) continue;
						FObj M = AceJ::Parse(Text);
						if (!M) continue;
						FString N = AceJ::Str(M, TEXT("name"), AceJ::Str(M, TEXT("role"), TEXT("")));
						if (!N.IsEmpty()) AceShaderManifests.Add(N, M);
					}
	}
	FObj Report = MakeShared<FJsonObject>();
	Report->SetStringField(TEXT("name"), Name);
	Report->SetStringField(TEXT("level"), TEXT("builtin"));
	FObj Data = R.Data;
	if (FObj* Found = AceShaderManifests.Find(Name))
	{
		FObj M = *Found;
		Report->SetStringField(TEXT("error"), AceJ::Get(M, TEXT("displacement")).IsValid() ? TEXT("this host does not give the displacement of a shader to its physics") : TEXT("no variant of this shader is for this host's graphics interface"));
		FObj Fb = AceJ::Obj(M, TEXT("fallback"));
		FObj Mat = Fb ? AceJ::Obj(Fb, TEXT("material")) : nullptr;
		if (Mat)
		{
			Data = MakeShared<FJsonObject>();
			for (const auto& KV : R.Data->Values) Data->SetField(KV.Key, KV.Value);
			for (const auto& KV : Mat->Values) Data->SetField(KV.Key, KV.Value);
			Report->SetStringField(TEXT("level"), TEXT("fallback"));
		}
		else if (Fb && AceJ::Bool(Fb, TEXT("none"), false) && !AceJ::Bool(Fb, TEXT("builtin"), false)) { None = true; Report->SetStringField(TEXT("level"), TEXT("fallback")); }
	}
	else Report->SetStringField(TEXT("error"), TEXT("there is no shader of this name in the shaders folder"));
	R.Set(TEXT("shader"), MakeShared<FJsonValueObject>(Report));
	return Data;
}

void AceApplyLook(UAceSubsystem& Rt, FAceEnt* E)
{
	FAceRec* Mr = E->Comp(TEXT("mesh"));
	FAceInst* Mi = Rt.InstOf(Mr);
	UProceduralMeshComponent* M = Mi ? Cast<UProceduralMeshComponent>(Mi->A.Get()) : nullptr;
	if (!M) return;
	FAceRec* Mat = E->Comp(TEXT("material"));
	FObj KeptData = Mat ? Mat->Data : nullptr;
	bool ShaderNone = false;
	if (Mat) Mat->Data = AceEffectiveMaterial(Rt, *Mat, ShaderNone);
	struct FRestore { FAceRec* Rec; FObj Data; ~FRestore() { if (Rec) Rec->Data = Data; } } Restore{ Mat, KeptData };
	static const FName ShaderHidden(TEXT("AceShaderHidden"));
	if (ShaderNone) { M->SetVisibility(false); M->ComponentTags.AddUnique(ShaderHidden); }
	else if (M->ComponentTags.Contains(ShaderHidden)) { M->SetVisibility(true); M->ComponentTags.Remove(ShaderHidden); }
	FLinearColor Col = FLinearColor::White, Emis = FLinearColor::Black;
	bool Unlit = false;
	FString Blend = TEXT("opaque");
	double Rough = 1, Metal = 0;
	bool Loaded = true;
	UTexture* Picture = nullptr; double Tile[2] = { 1, 1 }, Off[2] = { 0, 0 }, Reg[4] = { 0, 0, 1, 1 };
	double Opacity = AceJ::Num(Mr->Data, TEXT("opacity"), 1.0);
	bool Fades = Mr->Data->HasField(TEXT("opacity"));
	if (Mat)
	{
		Col = AceCv::Color(AceJ::Get(Mat->Data, TEXT("color")), FLinearColor::White);
		Emis = AceCv::Color(AceJ::Get(Mat->Data, TEXT("emissive")), FLinearColor::Black);
		Unlit = Mat->Bool(TEXT("unlit"), false);
		Blend = Mat->Str(TEXT("blend"), TEXT("opaque"));
		Rough = Mat->Num(TEXT("roughness"), 1); Metal = Mat->Num(TEXT("metallic"), 0);
		FObj Maps = AceJ::Obj(Mat->Data, TEXT("maps"));
		FVal B = AceJ::Get(Maps, TEXT("base"));
		if (B.IsValid() && B->Type == EJson::String)
		{
			FString Loc = B->AsString();
			FString Lw = Loc.ToLower();
			if (Lw.EndsWith(TEXT(".mp4")) || Lw.EndsWith(TEXT(".webm")) || Lw.EndsWith(TEXT(".ogv")))
			{
				// a picture that moves: the converted file (an MP4 beside the WebM) is played to a media texture
				FString Path = Rt.Resolve(Loc);
				if (FPaths::GetExtension(Path).ToLower() == TEXT("mp4")) Picture = AceVideoTexture(Path);
				Loaded = Picture != nullptr;
				AceJ::Vec(AceJ::Get(Mat->Data, TEXT("tiling")), 2, Tile); AceJ::Vec(AceJ::Get(Mat->Data, TEXT("offset")), 2, Off); AceJ::Vec(AceJ::Get(Mat->Data, TEXT("region")), 4, Reg);
			}
			else if (FAcePix* P = Rt.LoadPixels(Loc))
			{
				FString Wrap = AceJ::Str(Mat->Data, TEXT("filter"), TEXT("linear"));
				Picture = Rt.PictureOf(Loc, Wrap != TEXT("nearest"), Wrap == TEXT("nearest"));
				if (!Picture) { FLinearColor A = P->Average(); Col = FLinearColor(Col.R * A.R, Col.G * A.G, Col.B * A.B, Col.A); }
				AceJ::Vec(AceJ::Get(Mat->Data, TEXT("tiling")), 2, Tile); AceJ::Vec(AceJ::Get(Mat->Data, TEXT("offset")), 2, Off); AceJ::Vec(AceJ::Get(Mat->Data, TEXT("region")), 4, Reg);
			}
			else Loaded = false;
		}
		else if (B.IsValid() && B->Type == EJson::Object) { /* a texture made by the document: its colour is not read */ }
	}
	if (Fades && Blend == TEXT("opaque") && Opacity < 1) Blend = TEXT("blend");
	if (Fades && Blend == TEXT("opaque")) Blend = TEXT("blend");
	const TCHAR* Path = Unlit ? TEXT("/Engine/EngineDebugMaterials/M_SimpleUnlitTranslucent.M_SimpleUnlitTranslucent")
		: Blend == TEXT("blend") ? TEXT("/Engine/EngineDebugMaterials/M_SimpleTranslucent.M_SimpleTranslucent")
		: TEXT("/Engine/BasicShapes/BasicShapeMaterial.BasicShapeMaterial");
	UMaterialInterface* Bm = nullptr;
	if (Picture || Unlit) Bm = AceTexturedBase(Unlit, Blend == TEXT("blend") ? 1 : Blend == TEXT("mask") ? 2 : 0);
	if (!Bm) { Picture = nullptr; Bm = Base(Path); }
	if (!Bm) { if (Mat) Mat->Set(TEXT("loaded"), AceJ::B(false)); return; }
	// the material the mesh has is kept and its parameters set again, when it is made from the same base: a new one on every change (a sprite's
	// region changes each frame) is a new object each time
	UMaterialInstanceDynamic* Mid = Cast<UMaterialInstanceDynamic>(M->GetMaterial(0));
	if (!Picture || !Mid || Mid->Parent != Bm || Mid->GetOuter() != M) Mid = UMaterialInstanceDynamic::Create(Bm, M);   // (only for a picture: every other parameter is set below each time, the picture is what would be left over)
	FLinearColor C = Col;
	C.A = (float)(Col.A * Opacity);
	if (Emis.GetMax() > 0 && !Unlit) { C.R = FMath::Min(1.f, C.R + Emis.R); C.G = FMath::Min(1.f, C.G + Emis.G); C.B = FMath::Min(1.f, C.B + Emis.B); }
	if (Unlit && !Picture && !(Mat && Mat->Data->HasTypedField<EJson::String>(TEXT("color")))) { /* what an unlit colour says is what is shown: it is taken as the display's own value */ C = FLinearColor(FMath::Pow(C.R, 2.2f), FMath::Pow(C.G, 2.2f), FMath::Pow(C.B, 2.2f), C.A); }
	Mid->SetVectorParameterValue(TEXT("Color"), C);
	Mid->SetScalarParameterValue(TEXT("Opacity"), C.A);
	Mid->SetScalarParameterValue(TEXT("Roughness"), (float)Rough);
	Mid->SetScalarParameterValue(TEXT("Metallic"), (float)Metal);
	if (Picture) { Mid->SetTextureParameterValue(TEXT("BaseTex"), Picture); Mid->SetVectorParameterValue(TEXT("Scale"), FLinearColor((float)(Tile[0] * Reg[2]), (float)-(Tile[1] * Reg[3]), 0, 0)); Mid->SetVectorParameterValue(TEXT("Offset"), FLinearColor((float)(Off[0] + Reg[0]), (float)(1.0 - (Off[1] + Reg[1])), 0, 0)); }
	M->SetMaterial(0, Mid);
	if (Mat) Mat->Set(TEXT("loaded"), AceJ::B(Loaded));
}

class FMaterialOp : public FAceOp
{
public:
	virtual FString Type() const override { return TEXT("material"); }
	virtual int Order() const override { return -10; }
	virtual void Create(UAceSubsystem& Rt, FAceRec& R, FAceInst& I) override { R.Set(TEXT("loaded"), AceJ::B(true)); AceApplyLook(Rt, R.Ent); }
	virtual void Change(UAceSubsystem& Rt, FAceRec& R, FAceInst& I) override { AceApplyLook(Rt, R.Ent); }
};

// ---------------------------------------------------------------- text

// Text that is on the screen (the entity's `space` is "screen") is drawn by Slate over the picture, as a share of it: the entity's x and y are where, the text's `size` is a line's height
struct FScreenText
{
	TSharedPtr<SConstraintCanvas> Canvas;
	TSharedPtr<STextBlock> Block;
	TSharedPtr<SBox> Box;
};

// Whether the text is fixed to the picture, by its entity or one above it: "screen" (x and y are shares of it) or "camera" (metres in front of the viewer, which is
// worked out to a place on the picture as it would be seen)
static bool AceHud(const FAceRec& R, FString& Space, FAceEnt*& Holder)
{
	for (FAceEnt* E = R.Ent; E; E = E->Parent)
	{
		FString Sp;
		if (E->Data.IsValid() && E->Data->TryGetStringField(TEXT("space"), Sp) && (Sp == TEXT("screen") || Sp == TEXT("camera"))) { Space = Sp; Holder = E; return true; }
	}
	return false;
}

static double AceUniformScale(const FObj& D)
{
	FVal Sv = AceJ::Get(D, TEXT("scale")); double A[3];
	if (Sv.IsValid() && Sv->Type == EJson::Number) return Sv->AsNumber();
	return AceJ::Vec(Sv, 3, A) ? A[1] : 1.0;
}

class FTextOp : public FAceOp
{
public:
	virtual FString Type() const override { return TEXT("text"); }
	void ApplyScreen(UAceSubsystem& Rt, FAceRec& R, FAceInst& I)
	{
		TSharedPtr<FScreenText> S = StaticCastSharedPtr<FScreenText>(I.Task);
		if (!S.IsValid() || !GEngine || !GEngine->GameViewport) return;
		FVector2D Vp; GEngine->GameViewport->GetViewportSize(Vp);
		if (Vp.X < 1 || Vp.Y < 1) return;
		FString Text = R.ContentText();
		double Size = R.Num(TEXT("size"), 0.05), Wrap = R.Num(TEXT("width"), 0);
		FString Anchor = R.Str(TEXT("anchor"), TEXT("center")), Align = R.Str(TEXT("align"), TEXT("center"));
		FString Space; FAceEnt* Holder = nullptr; AceHud(R, Space, Holder);
		double At[3] = { 0.5, 0.5, 0 }; AceJ::Vec(AceJ::Get(R.Ent->Data, TEXT("position")), 3, At);
		double Share = Size, WrapShare = Wrap;
		if (Space == TEXT("camera") && Rt.View)
		{
			// where a point of the entity's, on the plane of its holder in front of the viewer, comes on the picture
			double HP[3] = { 0, 0, 0 }; AceJ::Vec(AceJ::Get(Holder->Data, TEXT("position")), 3, HP);
			double Sc = AceUniformScale(Holder->Data);
			double Rel[3] = { HP[0], HP[1], HP[2] };
			if (Holder != R.Ent) { Rel[0] += Sc * At[0]; Rel[1] += Sc * At[1]; Rel[2] += Sc * At[2]; } else Sc = 1;
			double D = FMath::Max(0.01, -Rel[2]);
			double Tv = FMath::Tan((Rt.MainCamera.IsValid() ? Rt.MainCamera->FieldOfView : 60.f) * PI / 360.0), Asp = Vp.X / Vp.Y;
			At[0] = 0.5 + Rel[0] / (D * 2 * Tv * Asp); At[1] = 0.5 + Rel[1] / (D * 2 * Tv);
			Share = Size * Sc / (D * 2 * Tv); WrapShare = Wrap * Sc / (D * 2 * Tv * Asp);
		}
		double Ax = Anchor.Contains(TEXT("left")) ? 0 : Anchor.Contains(TEXT("right")) ? 1 : 0.5, Ay = Anchor.Contains(TEXT("top")) ? 0 : Anchor.Contains(TEXT("bottom")) ? 1 : 0.5;
		FLinearColor Col = AceCv::Color(AceJ::Get(R.Data, TEXT("color")), FLinearColor::White);
		S->Block->SetText(FText::FromString(Text));
		S->Block->SetColorAndOpacity(FSlateColor(Col));
		S->Block->SetFont(FCoreStyle::GetDefaultFontStyle("Bold", FMath::Max(6, FMath::RoundToInt(Share * Vp.Y * 0.9))));
		S->Block->SetJustification(Align == TEXT("left") ? ETextJustify::Left : Align == TEXT("right") ? ETextJustify::Right : ETextJustify::Center);
		S->Block->SetWrapTextAt(WrapShare > 0 ? (float)(WrapShare * Vp.X) : 0.f);
		S->Block->SetShadowOffset(FVector2D(1, 1));
		S->Block->SetShadowColorAndOpacity(FLinearColor(0, 0, 0, 0.8f));
		S->Canvas->ClearChildren();
		S->Canvas->AddSlot().Anchors(FAnchors((float)At[0], (float)(1 - At[1]))).Alignment(FVector2D(Ax, Ay)).AutoSize(true).Offset(FMargin(0))[S->Box.ToSharedRef()];
		S->Canvas->SetVisibility(Rt.EntOn(R.Ent) ? EVisibility::HitTestInvisible : EVisibility::Collapsed);
		int Lines = 1; for (TCHAR C : Text) if (C == '\n') Lines++;
		R.Set(TEXT("lines"), AceJ::N(Lines)); R.Set(TEXT("loaded"), AceJ::B(true));
	}
	virtual void Create(UAceSubsystem& Rt, FAceRec& R, FAceInst& I) override
	{
		FString HudSpace; FAceEnt* HudHolder = nullptr;
		if (AceHud(R, HudSpace, HudHolder) && GEngine && GEngine->GameViewport)
		{
			TSharedPtr<FScreenText> S = MakeShared<FScreenText>();
			S->Block = SNew(STextBlock);
			S->Box = SNew(SBox)[S->Block.ToSharedRef()];
			S->Canvas = SNew(SConstraintCanvas);
			GEngine->GameViewport->AddViewportWidgetContent(S->Canvas.ToSharedRef(), 30);
			I.Task = S;
			ApplyScreen(Rt, R, I);
			return;
		}
		UTextRenderComponent* T = NewObject<UTextRenderComponent>(Rt.Holder);
		T->SetupAttachment(Rt.NodeOf(R.Ent));
		T->RegisterComponent();
		T->SetCastShadow(false);
		// the text reads from +X in Unreal; the standard's reads from +Z, which is -X here
		T->SetRelativeRotation(FRotator(0, 180, 0));

		Rt.HasWorldText = true;
		I.A = T;
		Apply(R, T);
	}
	virtual void Change(UAceSubsystem& Rt, FAceRec& R, FAceInst& I) override { if (I.Task.IsValid()) ApplyScreen(Rt, R, I); else Apply(R, Cast<UTextRenderComponent>(I.A.Get())); }
	virtual void Destroy(UAceSubsystem& Rt, FAceInst& I) override
	{
		if (TSharedPtr<FScreenText> S = StaticCastSharedPtr<FScreenText>(I.Task)) { if (GEngine && GEngine->GameViewport && S->Canvas.IsValid()) GEngine->GameViewport->RemoveViewportWidgetContent(S->Canvas.ToSharedRef()); I.Task.Reset(); }
		if (UObject* O = I.A.Get()) Cast<UActorComponent>(O)->DestroyComponent();
	}
	virtual void Update(UAceSubsystem& Rt, FAceRec& R, FAceInst& I) override
	{
		if (I.Task.IsValid()) { ApplyScreen(Rt, R, I); return; }
		UTextRenderComponent* T = Cast<UTextRenderComponent>(I.A.Get());
		if (!T) return;
		bool On = Rt.EntOn(R.Ent);
		if (T->IsVisible() != On) T->SetVisibility(On);
		FString Bb = R.Str(TEXT("billboard"), TEXT("none"));
		if (Bb != TEXT("none") && Rt.View)
		{
			FVector F = T->GetComponentLocation() - Rt.View->GetActorLocation();
			if (Bb == TEXT("y")) F.Z = 0;
			if (!F.IsNearlyZero()) T->SetWorldRotation((-F).Rotation());
		}
	}
	void Apply(FAceRec& R, UTextRenderComponent* T)
	{
		FString Text = R.ContentText();
		double Size = R.Num(TEXT("size"), 0.5), Leading = R.Num(TEXT("leading"), 1.2);
		// a long line is broken to fit `width`; a newline always starts a line (2.2.19)
		if (R.Bool(TEXT("wrap"), false) && R.Num(TEXT("width"), 0) > 0)
		{
			const int32 Fit = FMath::Max(1, (int32)FMath::FloorToDouble(R.Num(TEXT("width"), 0) / (Size * 0.55)));
			TArray<FString> Lines2, Src; Text.ParseIntoArray(Src, TEXT("\n"), false);
			for (const FString& Line : Src)
			{
				TArray<FString> Words; Line.ParseIntoArray(Words, TEXT(" "), false);
				FString Cur;
				for (const FString& Wd : Words)
				{
					if (Cur.IsEmpty()) Cur = Wd;
					else if (Cur.Len() + 1 + Wd.Len() <= Fit) Cur += TEXT(" ") + Wd;
					else { Lines2.Add(Cur); Cur = Wd; }
				}
				Lines2.Add(Cur);
			}
			Text = FString::Join(Lines2, TEXT("\n"));
		}
		T->SetText(FText::FromString(Text));
		T->SetWorldSize((float)(Size * 100.0 * 0.9));
		T->SetVertSpacingAdjust((float)((Leading - 1.2) * Size * 100.0 * 0.9));
		T->SetTextRenderColor(AceCv::Color(AceJ::Get(R.Data, TEXT("color")), FLinearColor::White).ToFColor(true));
		FString Anchor = R.Str(TEXT("anchor"), TEXT("center")), Align = R.Str(TEXT("align"), TEXT("center"));
		T->SetVerticalAlignment(Anchor.Contains(TEXT("top")) ? EVRTA_TextTop : EVRTA_TextCenter);
		T->SetHorizontalAlignment(Anchor.Contains(TEXT("left")) ? EHTA_Left : Anchor.Contains(TEXT("right")) ? EHTA_Right : EHTA_Center);
		int Lines = 1, Longest = 0, Cur = 0;
		for (TCHAR C : Text) { if (C == '\n') { Lines++; Longest = FMath::Max(Longest, Cur); Cur = 0; } else Cur++; }
		Longest = FMath::Max(Longest, Cur);
		double W = Longest * Size * 0.55, H = Lines * Size * Leading;
		R.Set(TEXT("lines"), AceJ::N(Lines)); R.Set(TEXT("loaded"), AceJ::B(true));
		FObj Bo = MakeShared<FJsonObject>();
		Bo->SetField(TEXT("min"), AceJ::Arr({ -W / 2, -H / 2, 0 })); Bo->SetField(TEXT("max"), AceJ::Arr({ W / 2, H / 2, 0 }));
		R.State->SetObjectField(TEXT("bounds"), Bo);
	}
};

// ---------------------------------------------------------------- camera and light

// A camera that draws into part of the display (`viewport`, a map in a corner) is seen by a capture of the scene into a picture, laid over the main one
struct FInset
{
	TSharedPtr<SConstraintCanvas> Canvas;
	TSharedPtr<FSlateBrush> Brush;
	TObjectPtr<UTextureRenderTarget2D> Target;
};

static bool AceInsetRegion(const FAceRec& R, double V[4])
{
	if (!AceJ::Vec(AceJ::Get(R.Data, TEXT("viewport")), 4, V)) return false;
	return !(V[0] <= 0 && V[1] <= 0 && V[2] >= 1 && V[3] >= 1);
}

class FCameraOp : public FAceOp
{
public:
	virtual FString Type() const override { return TEXT("camera"); }
	void MakeInset(UAceSubsystem& Rt, FAceRec& R, FAceInst& I, const double V[4])
	{
		FVector2D Vp(1280, 720);
		if (GEngine && GEngine->GameViewport) GEngine->GameViewport->GetViewportSize(Vp);
		int32 W = FMath::Clamp((int32)(V[2] * Vp.X), 128, 1024), H = FMath::Clamp((int32)(V[3] * Vp.Y), 128, 1024);
		UTextureRenderTarget2D* T = NewObject<UTextureRenderTarget2D>(Rt.Holder);
		T->InitCustomFormat(W, H, PF_B8G8R8A8, false);
		T->UpdateResourceImmediate(true);
		Rt.Keep.Add(T);
		USceneCaptureComponent2D* Cap = NewObject<USceneCaptureComponent2D>(Rt.Holder);
		Cap->SetupAttachment(Rt.NodeOf(R.Ent));
		Cap->TextureTarget = T;
		Cap->bCaptureEveryFrame = true; Cap->bCaptureOnMovement = false;
		Cap->CaptureSource = SCS_FinalColorLDR;
		bool Ortho = R.Str(TEXT("projection"), TEXT("perspective")) == TEXT("orthographic");
		Cap->ProjectionType = Ortho ? ECameraProjectionMode::Orthographic : ECameraProjectionMode::Perspective;
		if (Ortho) Cap->OrthoWidth = (float)(R.Num(TEXT("size"), 10) * 100.0 * ((V[2] * Vp.X) / FMath::Max(1.0, V[3] * Vp.Y)));
		else Cap->FOVAngle = (float)(R.Num(TEXT("fov"), 1.05) * 180.0 / PI);
		Cap->RegisterComponent();
		I.B = Cap;
		TSharedPtr<FInset> In = MakeShared<FInset>();
		In->Target = T;
		In->Brush = MakeShared<FSlateBrush>();
		In->Brush->SetResourceObject(T);
		In->Brush->ImageSize = FVector2D(W, H);
		In->Canvas = SNew(SConstraintCanvas);
		In->Canvas->AddSlot().Anchors(FAnchors((float)V[0], (float)(1 - V[1] - V[3]), (float)(V[0] + V[2]), (float)(1 - V[1]))).Offset(FMargin(0))[SNew(SImage).Image(In->Brush.Get())];
		if (GEngine && GEngine->GameViewport) GEngine->GameViewport->AddViewportWidgetContent(In->Canvas.ToSharedRef(), 10 + (int32)R.Num(TEXT("order"), 0));
		I.Task = In;
	}
	virtual void Create(UAceSubsystem& Rt, FAceRec& R, FAceInst& I) override
	{
		double V[4];
		if (AceInsetRegion(R, V)) MakeInset(Rt, R, I, V);
		UCameraComponent* C = NewObject<UCameraComponent>(Rt.Holder);
		C->SetupAttachment(Rt.NodeOf(R.Ent));
		C->RegisterComponent();
		C->bConstrainAspectRatio = false;
		I.A = C;
		Apply(R, C);
		R.Set(TEXT("supported"), MakeShared<FJsonValueArray>(TArray<FVal>())); R.Set(TEXT("presenting"), AceJ::B(false));
	}
	virtual void Change(UAceSubsystem& Rt, FAceRec& R, FAceInst& I) override { Apply(R, Cast<UCameraComponent>(I.A.Get())); }
	virtual void Destroy(UAceSubsystem& Rt, FAceInst& I) override
	{
		if (TSharedPtr<FInset> In = StaticCastSharedPtr<FInset>(I.Task)) { if (GEngine && GEngine->GameViewport && In->Canvas.IsValid()) GEngine->GameViewport->RemoveViewportWidgetContent(In->Canvas.ToSharedRef()); I.Task.Reset(); }
		if (UObject* B = I.B.Get()) Cast<UActorComponent>(B)->DestroyComponent();
		if (UObject* O = I.A.Get()) Cast<UActorComponent>(O)->DestroyComponent();
	}
	void Apply(FAceRec& R, UCameraComponent* C)
	{
		bool Ortho = R.Str(TEXT("projection"), TEXT("perspective")) == TEXT("orthographic");
		C->SetProjectionMode(Ortho ? ECameraProjectionMode::Orthographic : ECameraProjectionMode::Perspective);
		if (Ortho) C->SetOrthoWidth((float)(R.Num(TEXT("size"), 10) * 100.0));
		else C->SetFieldOfView((float)(R.Num(TEXT("fov"), 1.05) * 180.0 / PI));
	}
	virtual void Update(UAceSubsystem& Rt, FAceRec& R, FAceInst& I) override
	{
		UCameraComponent* C = Cast<UCameraComponent>(I.A.Get());
		if (!C) return;
		if (I.Task.IsValid())
		{
			// an inset is not the view
			if (TSharedPtr<FInset> In = StaticCastSharedPtr<FInset>(I.Task)) In->Canvas->SetVisibility(Rt.EntOn(R.Ent) ? EVisibility::HitTestInvisible : EVisibility::Collapsed);
			return;
		}
		if (!Rt.EntOn(R.Ent)) { if (Rt.MainCameraKey == R.Key) { Rt.MainCamera = nullptr; Rt.MainCameraKey.Empty(); } return; }
		// the first of the cameras that are switched on, by order, is the view
		double Order = R.Num(TEXT("order"), 0);
		FAceRec** Cur = Rt.RecByKey.Find(Rt.MainCameraKey);
		if (!Rt.MainCamera.IsValid() || !Cur || Order < (*Cur)->Num(TEXT("order"), 0)) { Rt.MainCamera = C; Rt.MainCameraKey = R.Key; }
	}
};

class FLightOp : public FAceOp
{
public:
	virtual FString Type() const override { return TEXT("light"); }
	virtual void Create(UAceSubsystem& Rt, FAceRec& R, FAceInst& I) override { Make(Rt, R, I); }
	virtual void Change(UAceSubsystem& Rt, FAceRec& R, FAceInst& I) override
	{
		if (I.S != R.Str(TEXT("type"), TEXT("directional"))) { Destroy(Rt, I); Make(Rt, R, I); return; }
		Apply(Rt, R, Cast<ULightComponentBase>(I.A.Get()));
	}
	virtual void Destroy(UAceSubsystem& Rt, FAceInst& I) override { if (UObject* O = I.A.Get()) Cast<UActorComponent>(O)->DestroyComponent(); }
	virtual void Update(UAceSubsystem& Rt, FAceRec& R, FAceInst& I) override
	{
		ULightComponentBase* L = Cast<ULightComponentBase>(I.A.Get());
		if (L) { bool On = Rt.EntOn(R.Ent) && R.Bool(TEXT("on"), true); if (L->IsVisible() != On) L->SetVisibility(On); }
	}
	void Make(UAceSubsystem& Rt, FAceRec& R, FAceInst& I)
	{
		FString Type = R.Str(TEXT("type"), TEXT("directional"));
		I.S = Type;
		ULightComponentBase* L;
		if (Type == TEXT("ambient")) { USkyLightComponent* S = NewObject<USkyLightComponent>(Rt.Holder); S->SourceType = SLS_SpecifiedCubemap; S->Cubemap = LoadObject<UTextureCube>(nullptr, TEXT("/Engine/MapTemplates/Sky/DaylightAmbientCubemap.DaylightAmbientCubemap")); S->bLowerHemisphereIsBlack = false; S->Mobility = EComponentMobility::Movable; L = S; }
		else if (Type == TEXT("point")) { UPointLightComponent* P = NewObject<UPointLightComponent>(Rt.Holder); P->SetMobility(EComponentMobility::Movable); L = P; }
		else if (Type == TEXT("spot")) { USpotLightComponent* P = NewObject<USpotLightComponent>(Rt.Holder); P->SetMobility(EComponentMobility::Movable); L = P; }
		else { UDirectionalLightComponent* D = NewObject<UDirectionalLightComponent>(Rt.Holder); D->SetMobility(EComponentMobility::Movable); L = D; }
		L->SetupAttachment(Rt.NodeOf(R.Ent));
		L->RegisterComponent();
		I.A = L;
		Apply(Rt, R, L);
	}
	void Apply(UAceSubsystem& Rt, FAceRec& R, ULightComponentBase* L)
	{
		FString Type = R.Str(TEXT("type"), TEXT("directional"));
		FLinearColor Col = AceCv::Color(AceJ::Get(R.Data, TEXT("color")), FLinearColor::White);
		double Inten = R.Num(TEXT("intensity"), 1);
		if (ULightComponent* Lc = Cast<ULightComponent>(L)) Lc->SetLightColor(Col);
		if (USkyLightComponent* S = Cast<USkyLightComponent>(L)) { S->SetIntensity((float)(Inten * 0.8)); S->SetLowerHemisphereColor(Col * 0.5f); S->RecaptureSky(); return; }
		if (UDirectionalLightComponent* D = Cast<UDirectionalLightComponent>(L)) { D->SetAtmosphereSunLight(true); D->SetIntensity((float)(Inten * 0.9)); D->SetCastShadows(R.Has(TEXT("shadow"))); return; }
		if (USpotLightComponent* Sp = Cast<USpotLightComponent>(L)) { Sp->SetOuterConeAngle((float)(R.Num(TEXT("angle"), 0.7) * 180.0 / PI)); Sp->SetInnerConeAngle((float)(R.Num(TEXT("angle"), 0.7) * 180.0 / PI * 0.7)); }
		if (UPointLightComponent* P = Cast<UPointLightComponent>(L))
		{
			P->SetIntensityUnits(ELightUnits::Candelas);
			P->SetIntensity((float)(Inten * 400.0));
			P->SetAttenuationRadius((float)(R.Num(TEXT("range"), 10) * 100.0));
			P->SetCastShadows(R.Has(TEXT("shadow")));
		}
	}
};

void AceMakeOps(TArray<TSharedPtr<FAceOp>>& Out)
{
	Out.Add(MakeShared<FWorldOp>()); Out.Add(MakeShared<FTextureOp>()); Out.Add(MakeShared<FMaterialOp>()); Out.Add(MakeShared<FMeshOp>());
	Out.Add(MakeShared<FTextOp>()); Out.Add(MakeShared<FCameraOp>()); Out.Add(MakeShared<FLightOp>());
	AceMakeOpsPhysics(Out);
	AceMakeOpsMisc(Out);
}
