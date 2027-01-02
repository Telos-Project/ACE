// ACE Liberty on Unreal: the shared declarations.
//
// Coordinates: the standard is right-handed, Y up, -Z forward, in metres; Unreal is left-handed, Z up, X forward, in centimetres.
// A point (x, y, z) of the standard is (-z, x, y) * 100 here; a rotation (x, y, z, w) is (z, -x, -y, w); a scale (x, y, z) is (z, x, y); a triangle's winding is turned round.
#pragma once
#include "CoreMinimal.h"
#include "Dom/JsonObject.h"
#include "Dom/JsonValue.h"
#include "Subsystems/WorldSubsystem.h"
#include "AceCore.generated.h"

class USceneComponent;
class UProceduralMeshComponent;
class UMaterialInstanceDynamic;
class UCameraComponent;
class ACameraActor;
class AActor;

typedef TSharedPtr<FJsonObject> FObj;
typedef TSharedPtr<FJsonValue> FVal;

// ---------------------------------------------------------------- JSON

namespace AceJ
{
	FObj Parse(const FString& Text);
	FVal ParseValue(const FString& Text);
	FString Write(const FObj& O);
	/** The same, straight to UTF-8 and much faster: for what is handed to the script engine. */
	void WriteUtf8(const FObj& O, TArray<ANSICHAR>& Out);
	/** Set by Merge when it added or removed a key, or changed what the entity tree is read from; clear it before a merge to test. */
	extern bool MergeStructural;
	FString Write(const FVal& V);
	FVal Get(const FObj& O, const FString& K);
	FObj Obj(const FObj& O, const FString& K);
	FObj Ensure(const FObj& O, const FString& K);
	bool Has(const FObj& O, const FString& K);
	double Num(const FObj& O, const FString& K, double D);
	FString Str(const FObj& O, const FString& K, const FString& D);
	bool Bool(const FObj& O, const FString& K, bool D);
	bool Vec(const FVal& V, int N, double* Out);
	FVector Vec3(const FObj& O, const FString& K, const FVector& D);
	bool HasVec(const FObj& O, const FString& K);
	TArray<FString> StrList(const FVal& V);
	FVal N(double X);
	FVal S(const FString& X);
	FVal B(bool X);
	FVal Arr(std::initializer_list<double> L);
	FVal Arr3(const FVector& V);
	FVal StrArr(const TArray<FString>& L);
	FVal Clone(const FVal& V);
	TArray<FString> Keys(const FObj& O);
	void Merge(const FObj& Target, const FObj& Patch);
	void Set(const FObj& O, const FString& K, const FVal& V);
}

// ---------------------------------------------------------------- coordinates

namespace AceCv
{
	inline FVector P(const FVector& S) { return FVector(-S.Z * 100.0, S.X * 100.0, S.Y * 100.0); }
	inline FVector PInv(const FVector& U) { return FVector(U.Y / 100.0, U.Z / 100.0, -U.X / 100.0); }
	inline FVector D(const FVector& S) { return FVector(-S.Z, S.X, S.Y); }
	inline FVector DInv(const FVector& U) { return FVector(U.Y, U.Z, -U.X); }
	inline FVector Sc(const FVector& S) { return FVector(S.Z, S.X, S.Y); }
	inline FQuat QFromStd(double X, double Y, double Z, double W) { return FQuat(Z, -X, -Y, W); }
	inline FQuat Q(double X, double Y, double Z, double W) { return QFromStd(X, Y, Z, W); }
	FQuat Rot(const FVal& V);
	inline void QOut(const FQuat& U, double* O) { O[0] = -U.Y; O[1] = -U.Z; O[2] = U.X; O[3] = U.W; }
	FLinearColor Color(const FVal& V, const FLinearColor& D);
}

// ---------------------------------------------------------------- the document

struct FAceEnt;

struct FAceRec
{
	FString Key, Type, Name;
	FAceEnt* Ent = nullptr;
	FObj Node, Props, Data, State;
	FVal Source, Content;
	FString ContentText() const;
	TArray<FString> Sources() const;
	void Set(const FString& K, const FVal& V) const { State->SetField(K, V); }
	bool Has(const FString& K) const { return Data->HasField(K); }
	double Num(const FString& K, double D) const { return AceJ::Num(Data, K, D); }
	FString Str(const FString& K, const FString& D) const { return AceJ::Str(Data, K, D); }
	bool Bool(const FString& K, bool D) const { return AceJ::Bool(Data, K, D); }
};

struct FAceEnt
{
	FString Key;
	TArray<FString> Path;
	FObj Pkg, Data, State;
	FAceEnt* Parent = nullptr;
	TSet<FString> Tags;
	TArray<FAceRec*> Comps;
	FAceRec* Comp(const FString& Type) const { for (FAceRec* C : Comps) if (C->Type == Type) return C; return nullptr; }
};

class UAceSubsystem;

struct FAceInst
{
	FAceRec* Rec = nullptr;
	class FAceOp* Op = nullptr;
	FString Sig, SourceSig;
	FVal ContentRef;
	bool Seen = false, Seen2 = false;
	TWeakObjectPtr<UObject> A, B, C;
	double D[8] = { 0, 0, 0, 0, 0, 0, 0, 0 };
	FString S;
	TSharedPtr<void> Task;
};

class FAceOp
{
public:
	virtual ~FAceOp() {}
	virtual FString Type() const = 0;
	virtual int Order() const { return 0; }
	virtual void Create(UAceSubsystem& Rt, FAceRec& R, FAceInst& I) = 0;
	virtual void Change(UAceSubsystem& Rt, FAceRec& R, FAceInst& I);
	virtual void Update(UAceSubsystem& Rt, FAceRec& R, FAceInst& I) {}
	virtual void Destroy(UAceSubsystem& Rt, FAceInst& I) {}
};

bool AceLoadModel(UAceSubsystem& Rt, FAceRec& R, FAceInst& I, class USceneComponent* Host, const FString& Source);
TSharedPtr<FAceOp> AceMakeAnimationOp();
TSharedPtr<FAceOp> AceMakeScatterOp();

// ---------------------------------------------------------------- shapes

struct FAceGeom
{
	TArray<FVector> V, N;
	TArray<FVector2D> U;
	TArray<int32> T;
	int32 Add(const FVector& P, const FVector& Nn, const FVector2D& Uv) { V.Add(P); N.Add(Nn); U.Add(Uv); return V.Num() - 1; }
	void Tri(int32 A, int32 B, int32 C) { T.Add(A); T.Add(B); T.Add(C); }
	void Quad(int32 A, int32 B, int32 C, int32 D) { Tri(A, B, C); Tri(A, C, D); }
	void Smooth();
	void Doubled();
	void Instanced(const TArray<TSharedPtr<FJsonValue>>& Inst);
	/** Into section arrays of Unreal: points mapped, winding turned round. */
	void Out(TArray<FVector>& Vs, TArray<int32>& Ts, TArray<FVector>& Ns, TArray<FVector2D>& Us) const;
	FBox Bounds() const;

	static FAceGeom Box(double W, double H, double D);
	static FAceGeom Plane(double W, double H);
	static FAceGeom Ground(double W, double D, int Seg);
	static FAceGeom Sphere(double Dx, double Dy, double Dz, int Seg);
	static FAceGeom Cylinder(double Diameter, double Height, int Seg);
	static FAceGeom Capsule(double Diameter, double Height, int Seg);
	static FAceGeom Torus(double Diameter, double Thickness, int Seg);
	static FAceGeom Revolve(const TArray<FVector2D>& Pts, int Seg, double RimSeed, double RimAmount);
	static FAceGeom Heightmap(double Sx, double Sz, double Lo, double Hi, int Seg, const TArray<double>& Heights, int Cols, int Rows);
	static FAceGeom Manual(const FObj& C);
};

// ---------------------------------------------------------------- scripts

class FAceScripts
{
public:
	FAceScripts(UAceSubsystem& Rt);
	~FAceScripts();
	void Run(const FString& Phase, bool Again = false);
private:
	struct FImpl;
	TUniquePtr<FImpl> Impl;
};

struct FAcePix { int W = 0, H = 0; TArray<FColor> P; FLinearColor Average() const; };

// ---------------------------------------------------------------- the runtime

UCLASS()
class UAceSubsystem : public UTickableWorldSubsystem
{
	GENERATED_BODY()
public:
	virtual bool ShouldCreateSubsystem(UObject* Outer) const override;
	virtual bool DoesSupportWorldType(const EWorldType::Type WorldType) const override;
	virtual void OnWorldBeginPlay(UWorld& InWorld) override;
	virtual void Deinitialize() override;
	virtual void Tick(float DeltaTime) override;
	virtual TStatId GetStatId() const override { RETURN_QUICK_DECLARE_CYCLE_STAT(UAceSubsystem, STATGROUP_Tickables); }
	virtual bool IsTickable() const override { return bLoaded; }

	// the document
	FObj Root;
	FString Base;
	TArray<TUniquePtr<FAceEnt>> EntStore;
	TArray<TUniquePtr<FAceRec>> RecStore;
	TArray<TUniquePtr<FAceEnt>> OldEnts;   // what the last Collect replaced, kept until the frame ends: a script that patches the document is still holding it
	TArray<TUniquePtr<FAceRec>> OldRecs;
	TArray<FAceEnt*> Ents;
	TArray<FAceRec*> Recs;
	TMap<FString, FAceEnt*> EntByKey;
	TMap<FString, FAceRec*> RecByKey;
	TMap<FString, FAceInst> Insts;
	TArray<TSharedPtr<FAceOp>> Ops;
	TMap<FString, FString> Refs;
	TUniquePtr<FAceScripts> Js;

	// time
	int32 Frame = 0;
	double Elapsed = 0, Delta = 0, Step = 1.0 / 60.0, Spent = 0;
	TArray<FString> Errors;
	TSet<FString> KeysDown, KeysPressed, KeysReleased, Virtual;
	TMap<FString, double> Prof;

	// the scene
	UPROPERTY() TMap<FString, TObjectPtr<USceneComponent>> Nodes;
	UPROPERTY() TObjectPtr<AActor> Holder;
	UPROPERTY() TObjectPtr<ACameraActor> View;
	UPROPERTY() TArray<TObjectPtr<UObject>> Keep;
	UPROPERTY() TMap<FString, TObjectPtr<UObject>> Assets;
	TWeakObjectPtr<UCameraComponent> MainCamera;
	FString MainCameraKey;
	TMap<FString, TWeakObjectPtr<UPrimitiveComponent>> Dynamic;   // entities whose body is simulated apart from their parents
	TMap<FString, FString> LastTf;
	TMap<FString, TWeakObjectPtr<UPrimitiveComponent>> Prims;   // the shape that stands for an entity in the physics world
	TMap<FString, FVector> PrimOffset;
	/** How many times a body has been switched off and on again: a joint is made again after one. */
	TMap<FString, int32> Toggles;
	/** The collision responses of a body that is switched off (it ignores everything, and is put back as it was). */
	TMap<FString, FCollisionResponseContainer> SavedResponses;
	TMap<FString, TArray<FVal>> Contacts;
	TSet<FString> Grounded;
	TMap<FString, TSharedPtr<FAcePix>> PixCache;
	FString StorageDir;
	TQueue<TFunction<void()>, EQueueMode::Mpsc> Late;
	bool bLoaded = false;

	// drive
	TSharedPtr<void> Drv;

	bool Load(const FString& GamePath);
	FString Resolve(const FString& Location) const;
	void Fail(FAceRec* R, const FString& Hook, const FString& Msg);

	USceneComponent* NodeOf(const FAceEnt* E) const;
	FAceEnt* EntityByPath(const FVal& Path) const;
	FAceEnt* EntityOfComponent(const UPrimitiveComponent* C) const;
	FAceInst* InstOf(const FAceRec* R);
	FAcePix* LoadPixels(const FString& Location);
	class UTexture2D* PictureOf(const FString& Location, bool Repeat, bool Nearest);
	TMap<FString, UTexture2D*> Pictures;
	bool EntOn(const FAceEnt* E) const;
	void PlaceInView(FAceEnt* E, USceneComponent* N, const FString& Space);
	UFUNCTION() void OnHit(UPrimitiveComponent* HitComp, AActor* Other, UPrimitiveComponent* OtherComp, FVector NormalImpulse, const FHitResult& Hit);

	/** The entity tree is gathered again at the start of a frame when this is set: by a new external package, or a document change that added or removed something. */
	double SmoothFps = 0;
	bool HasWorldText = false, TextLightDone = false;
	TMap<FString, FString> Remote;   // a place on the web -> the file saved for it
	float PrevMx = 0, PrevMy = 0; bool PointerSeen = false, CursorLocked = false;
	bool bCollect = true;
	void Collect();

	/** What kind of host this is (spec 2.1.7), and whether what the host adds may be trusted (2.1.7.2). A game in Unreal has everything in it to itself. */
	bool bDependent = false, bTrustExternal = false, bTrustRead = false;
	/** What `launch` says, as text: fixed for the run, and put back after each script (2.1.3). */
	FString LaunchText;
	void KeepLaunch();
	bool Foreign(const TArray<FString>& Tags) const;
	bool Trusts();
	TSet<FString> KnownTypes;

private:
	void ReadKeys();
	void WriteReserved(double Dt);
	bool Walk(const FObj& ParentPkgs, const FString& Key, TArray<FString> BasePath, FAceEnt* Parent, bool bHidden = false, bool bExternal = false);
	void Locate(const FString& Location, const FString& Key, const FObj& Into);
	void Reconcile();
	void Entity(FAceEnt* E);
	void WriteEntityState(FAceEnt* E);
	void Simulate(double Dt);
	void UpdateView();
	void Mark(const FString& K);
	double MarkT = 0;
};

// Operators (AceOps.cpp)
void AceMakeOps(TArray<TSharedPtr<FAceOp>>& Out);
// The mesh's appearance is the material's, so the two meet here
void AceApplyLook(UAceSubsystem& Rt, FAceEnt* E);
class UMaterialInterface* AceTexturedBase(bool Unlit, int Mode);
class UTexture* AceVideoTexture(const FString& Path);
class UTexture2D* AceMakeTexture(const FAcePix& P, bool Repeat, bool Nearest);

// The drive (AceDrive.cpp)
void AceDriveBegin(UAceSubsystem& Rt, const FString& Path);
void AceDriveTick(UAceSubsystem& Rt);
