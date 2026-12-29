// Operators: collider, body, joint, character, obstacle, query (2.3.8 to 2.3.10, 2.3.14, 2.3.26, 2.3.30). Physics is Chaos's, running in its own steps.
#include "AceCore.h"
#include "ProceduralMeshComponent.h"
#include "Components/BoxComponent.h"
#include "Components/SphereComponent.h"
#include "Components/CapsuleComponent.h"
#include "PhysicsEngine/PhysicsConstraintComponent.h"
#include "PhysicalMaterials/PhysicalMaterial.h"
#include "Engine/World.h"
#include "Camera/CameraComponent.h"
#include "CollisionQueryParams.h"
#include "Engine/OverlapResult.h"
#include "GameFramework/PlayerController.h"
#include "Engine/GameViewportClient.h"
#include "Engine/Engine.h"

// ---------------------------------------------------------------- what touched an entity

void UAceSubsystem::OnHit(UPrimitiveComponent* HitComp, AActor* Other, UPrimitiveComponent* OtherComp, FVector NormalImpulse, const FHitResult& Hit)
{
	FAceEnt* Me = EntityOfComponent(HitComp);
	FAceEnt* It = EntityOfComponent(OtherComp);
	if (!Me) return;
	if (Hit.ImpactNormal.Z > 0.7) Grounded.Add(Me->Key);
	if (!It) return;
	FObj C = MakeShared<FJsonObject>();
	C->SetField(TEXT("target"), AceJ::StrArr(It->Path));
	C->SetStringField(TEXT("phase"), TEXT("stay"));
	C->SetField(TEXT("point"), AceJ::Arr3(AceCv::PInv(Hit.ImpactPoint)));
	C->SetField(TEXT("normal"), AceJ::Arr3(AceCv::DInv(Hit.ImpactNormal)));
	C->SetNumberField(TEXT("impulse"), NormalImpulse.Size() / 100.0);
	TArray<FVal>& L = Contacts.FindOrAdd(Me->Key);
	if (L.Num() < 16) L.Add(MakeShared<FJsonValueObject>(C));
}

static bool IsDynamic(FAceEnt* E)
{
	FAceRec* B = E->Comp(TEXT("body"));
	return B && B->Str(TEXT("mode"), TEXT("dynamic")) == TEXT("dynamic");
}

// ---------------------------------------------------------------- collider

class FColliderOp : public FAceOp
{
public:
	virtual FString Type() const override { return TEXT("collider"); }
	virtual int Order() const override { return 30; }
	virtual void Create(UAceSubsystem& Rt, FAceRec& R, FAceInst& I) override
	{
		FAceEnt* E = R.Ent;
		USceneComponent* Node = Rt.NodeOf(E);
		FAceRec* Mr = E->Comp(TEXT("mesh"));
		FAceInst* Mi = Rt.InstOf(Mr);
		UProceduralMeshComponent* Pm = Mi ? Cast<UProceduralMeshComponent>(Mi->A.Get()) : nullptr;
		FString Shape = R.Str(TEXT("shape"), TEXT("auto"));
		if (Shape == TEXT("auto")) Shape = Mi && !Mi->S.IsEmpty() ? Mi->S : TEXT("box");
		// the extent of the mesh in the standard's own space
		FVector Ext(0.5, 0.5, 0.5), Cen = FVector::ZeroVector;
		if (Mr)
		{
			FObj Bo = AceJ::Obj(Mr->State, TEXT("bounds"));
			FVector Mn = AceJ::Vec3(Bo, TEXT("min"), FVector(-0.5)), Mx = AceJ::Vec3(Bo, TEXT("max"), FVector(0.5));
			Ext = (Mx - Mn) * 0.5; Cen = (Mx + Mn) * 0.5;
		}
		// a terrain made from a picture is its own collision: the mesh carries it
		if (Shape == TEXT("heightmap")) { R.Set(TEXT("contacts"), MakeShared<FJsonValueArray>(TArray<FVal>())); return; }
		FVal Sz = AceJ::Get(R.Data, TEXT("size")); double S3[3];
		bool Has = Sz.IsValid() && (Sz->Type == EJson::Number || AceJ::Vec(Sz, 3, S3));
		FVector Size = Ext * 2;
		if (Sz.IsValid() && Sz->Type == EJson::Number) Size = FVector(Sz->AsNumber());
		else if (Sz.IsValid() && AceJ::Vec(Sz, 3, S3)) Size = FVector(S3[0], S3[1], S3[2]);
		else if (Sz.IsValid() && AceJ::Vec(Sz, 2, S3)) Size = FVector(S3[0], S3[1], S3[0]);
		FVector Off = AceJ::Vec3(R.Data, TEXT("offset"), FVector::ZeroVector);
		bool Dyn = IsDynamic(E);
		UPrimitiveComponent* P;
		FVector UeCenter = AceCv::P(Cen + Off);
		if (Shape == TEXT("sphere"))
		{
			USphereComponent* S = NewObject<USphereComponent>(Rt.Holder);
			double Rad = Has && Sz->Type == EJson::Number ? Sz->AsNumber() : (Has ? S3[0] : FMath::Max3(Ext.X, Ext.Y, Ext.Z));
			S->SetSphereRadius((float)(Rad * 100.0)); P = S;
		}
		else if (Shape == TEXT("capsule") || Shape == TEXT("cylinder"))
		{
			UCapsuleComponent* C = NewObject<UCapsuleComponent>(Rt.Holder);
			double Rad = Has ? S3[0] : FMath::Max(Ext.X, Ext.Z);
			double H = Has && AceJ::Vec(Sz, 2, S3) && S3[1] > 0 ? S3[1] : Ext.Y * 2;
			if (Sz.IsValid() && Sz->Type == EJson::Number) { Rad = Sz->AsNumber(); H = Ext.Y * 2; }
			C->SetCapsuleSize((float)(Rad * 100.0), (float)(FMath::Max(H / 2, Rad) * 100.0)); P = C;
		}
		else
		{
			UBoxComponent* B = NewObject<UBoxComponent>(Rt.Holder);
			if (Shape == TEXT("plane") || Shape == TEXT("ground")) Size.Y = FMath::Max(Size.Y, 0.02);
			B->SetBoxExtent(FVector(Size.Z * 50.0, Size.X * 50.0, Size.Y * 50.0)); P = B;
		}
		P->SetMobility(EComponentMobility::Movable);
		P->ComponentTags.Add(*(TEXT("ace:") + E->Key));
		P->SetHiddenInGame(true);
		P->bUseAttachParentBound = false;
		if (Dyn)
		{
			P->SetupAttachment(Rt.Holder->GetRootComponent());
			P->RegisterComponent();
			// at the pose of the entity, as it is now; from here the body is simulated apart from its parents (2.2.2)
			FTransform T = Node->GetComponentTransform();
			P->SetWorldLocationAndRotation(T.TransformPosition(UeCenter), T.GetRotation());
			I.D[1] = 1;
		}
		else
		{
			P->SetupAttachment(Node);
			P->RegisterComponent();
			P->SetRelativeLocation(UeCenter);
		}
		bool Trigger = R.Bool(TEXT("trigger"), false);
		P->SetCollisionObjectType(Dyn ? ECC_PhysicsBody : ECC_WorldStatic);
		P->SetCollisionEnabled(Trigger ? ECollisionEnabled::QueryOnly : ECollisionEnabled::QueryAndPhysics);
		P->SetCollisionResponseToAllChannels(Trigger ? ECR_Overlap : ECR_Block);
		P->SetCollisionResponseToChannel(ECC_Visibility, ECR_Overlap);
		P->SetGenerateOverlapEvents(Trigger);
		P->SetNotifyRigidBodyCollision(!Trigger);
		P->OnComponentHit.AddDynamic(&Rt, &UAceSubsystem::OnHit);
		UPhysicalMaterial* Pm2 = NewObject<UPhysicalMaterial>(P);
		Pm2->Friction = (float)R.Num(TEXT("friction"), 0.5); Pm2->Restitution = (float)R.Num(TEXT("restitution"), 0);
		Pm2->bOverrideFrictionCombineMode = true; Pm2->FrictionCombineMode = EFrictionCombineMode::Min;
		P->SetPhysMaterialOverride(Pm2);
		I.A = P;
		Rt.Prims.Add(E->Key, P);
		Rt.PrimOffset.Add(E->Key, UeCenter);
		R.Set(TEXT("contacts"), MakeShared<FJsonValueArray>(TArray<FVal>()));
	}
	virtual void Destroy(UAceSubsystem& Rt, FAceInst& I) override
	{
		if (UObject* O = I.A.Get()) Cast<UActorComponent>(O)->DestroyComponent();
		if (I.Rec) Rt.Prims.Remove(I.Rec->Ent->Key);
	}
	virtual void Update(UAceSubsystem& Rt, FAceRec& R, FAceInst& I) override
	{
		UPrimitiveComponent* P = Cast<UPrimitiveComponent>(I.A.Get());
		if (!P) return;
		bool On = Rt.EntOn(R.Ent);
		bool Trigger = R.Bool(TEXT("trigger"), false);
		bool Sim = P->IsSimulatingPhysics();
		// A body that is switched off stays in the scene, with its joints, but touches nothing and has no weight: taking it out of the scene would let go of them.
		FCollisionResponseContainer* Saved = Rt.SavedResponses.Find(R.Ent->Key);
		if (!On && !Saved)
		{
			Rt.SavedResponses.Add(R.Ent->Key, P->GetCollisionResponseToChannels());
			P->SetCollisionResponseToAllChannels(ECR_Ignore);
			P->SetGenerateOverlapEvents(false);
			if (Sim) { P->SetEnableGravity(false); P->SetPhysicsLinearVelocity(FVector::ZeroVector); P->SetPhysicsAngularVelocityInRadians(FVector::ZeroVector); I.D[2] = 1; }
		}
		else if (!On && Saved && I.D[2] == 1) { P->SetPhysicsLinearVelocity(FVector::ZeroVector); P->SetPhysicsAngularVelocityInRadians(FVector::ZeroVector); }
		else if (On && Saved)
		{
			P->SetCollisionResponseToChannels(*Saved);
			P->SetGenerateOverlapEvents(Trigger);
			if (I.D[2] == 1) { P->SetEnableGravity(true); I.D[2] = 0; }
			Rt.SavedResponses.Remove(R.Ent->Key);
		}
		TArray<FVal>* L = Rt.Contacts.Find(R.Ent->Key);
		R.Set(TEXT("contacts"), MakeShared<FJsonValueArray>(L ? *L : TArray<FVal>()));
		if (L) L->Reset();
	}
};

// ---------------------------------------------------------------- body

class FBodyOp : public FAceOp
{
public:
	// freeze: which axes of position and of rotation the solver may not change (the standard's x, y, z are Unreal's Y, Z, X)
	static void Freeze(FAceRec& R, UPrimitiveComponent* P)
	{
		FBodyInstance* Bi = P ? P->GetBodyInstance() : nullptr;
		FObj Fr = AceJ::Obj(R.Data, TEXT("freeze"));
		if (!Bi) return;
		bool Pos[3] = { false, false, false }, Rot[3] = { false, false, false };
		if (Fr.IsValid())
			for (int Which = 0; Which < 2; Which++)
			{
				FVal A = AceJ::Get(Fr, Which == 0 ? TEXT("position") : TEXT("rotation"));
				if (A.IsValid() && A->Type == EJson::Array)
					for (int K = 0; K < 3 && K < A->AsArray().Num(); K++)
					{
						bool On = A->AsArray()[K]->Type == EJson::Boolean && A->AsArray()[K]->AsBool();
						(Which == 0 ? Pos : Rot)[K] = On;
					}
			}
		Bi->bLockXTranslation = Pos[2]; Bi->bLockYTranslation = Pos[0]; Bi->bLockZTranslation = Pos[1];
		Bi->bLockXRotation = Rot[2]; Bi->bLockYRotation = Rot[0]; Bi->bLockZRotation = Rot[1];
		Bi->SetDOFLock(Pos[0] || Pos[1] || Pos[2] || Rot[0] || Rot[1] || Rot[2] ? EDOFMode::SixDOF : EDOFMode::Default);
	}
	virtual FString Type() const override { return TEXT("body"); }
	virtual int Order() const override { return 31; }
	virtual void Create(UAceSubsystem& Rt, FAceRec& R, FAceInst& I) override
	{
		UPrimitiveComponent* P = Rt.Prims.FindRef(R.Ent->Key).Get();
		if (!P) return;
		FString Mode = R.Str(TEXT("mode"), TEXT("dynamic"));
		I.A = P;
		if (Mode == TEXT("dynamic"))
		{
			Rt.Dynamic.Add(R.Ent->Key, P);
			P->SetSimulatePhysics(true);
			P->SetEnableGravity(R.Num(TEXT("gravity"), 1) != 0);
			P->SetMassOverrideInKg(NAME_None, (float)FMath::Max(0.0001, R.Num(TEXT("mass"), 1)), true);
			P->SetLinearDamping((float)R.Num(TEXT("damping"), 0));
			P->SetAngularDamping((float)R.Num(TEXT("angularDamping"), 0.05));
			Freeze(R, P);
			if (!R.Bool(TEXT("sleep"), true) && P->GetBodyInstance()) P->GetBodyInstance()->bGenerateWakeEvents = false, P->GetBodyInstance()->SleepFamily = ESleepFamily::Custom, P->GetBodyInstance()->CustomSleepThresholdMultiplier = 0.f;
		}
	}
	virtual void Change(UAceSubsystem& Rt, FAceRec& R, FAceInst& I) override
	{
		UPrimitiveComponent* P = Cast<UPrimitiveComponent>(I.A.Get());
		if (P && R.Str(TEXT("mode"), TEXT("dynamic")) == TEXT("dynamic") && Rt.Dynamic.Contains(R.Ent->Key))
		{
			P->SetEnableGravity(R.Num(TEXT("gravity"), 1) != 0);
			P->SetMassOverrideInKg(NAME_None, (float)FMath::Max(0.0001, R.Num(TEXT("mass"), 1)), true);
			P->SetLinearDamping((float)R.Num(TEXT("damping"), 0));
			P->SetAngularDamping((float)R.Num(TEXT("angularDamping"), 0.05));
			Freeze(R, P);
		}
	}
	virtual void Destroy(UAceSubsystem& Rt, FAceInst& I) override { if (I.Rec) Rt.Dynamic.Remove(I.Rec->Ent->Key); }
	virtual void Update(UAceSubsystem& Rt, FAceRec& R, FAceInst& I) override
	{
		UPrimitiveComponent* P = Cast<UPrimitiveComponent>(I.A.Get());
		if (!P || !Rt.Dynamic.Contains(R.Ent->Key)) return;
		USceneComponent* Node = Rt.NodeOf(R.Ent);
		bool bConsumed = false;
		FVector Imp = AceJ::Vec3(R.Data, TEXT("impulse"), FVector(FLT_MAX));
		if (Imp.X != FLT_MAX) { P->AddImpulse(AceCv::D(Imp) * 100.0); R.Data->RemoveField(TEXT("impulse")); bConsumed = true; }
		FVector Tq = AceJ::Vec3(R.Data, TEXT("torque"), FVector(FLT_MAX));
		if (Tq.X != FLT_MAX) { P->AddAngularImpulseInRadians(FVector(Tq.Z, -Tq.X, -Tq.Y) * 10000.0); R.Data->RemoveField(TEXT("torque")); bConsumed = true; }
		FObj Tp = AceJ::Obj(R.Data, TEXT("teleport"));
		if (Tp.IsValid())
		{
			FVector Pos = P->GetComponentLocation(); FQuat Rot = P->GetComponentQuat();
			if (AceJ::HasVec(Tp, TEXT("position"))) Pos = AceCv::P(AceJ::Vec3(Tp, TEXT("position"), FVector::ZeroVector));
			if (AceJ::Has(Tp, TEXT("rotation"))) Rot = AceCv::Rot(AceJ::Get(Tp, TEXT("rotation")));
			P->SetWorldLocationAndRotation(Pos, Rot, false, nullptr, ETeleportType::ResetPhysics);
			P->SetPhysicsLinearVelocity(FVector::ZeroVector); P->SetPhysicsAngularVelocityInRadians(FVector::ZeroVector);
			R.Data->RemoveField(TEXT("teleport")); bConsumed = true;
		}
		if (bConsumed) I.Sig = AceJ::Write(R.Data);
		// a component given as null is left to the simulation
		FVal Vv = AceJ::Get(R.Data, TEXT("velocity"));
		if (Vv.IsValid() && Vv->Type == EJson::Array && Vv->AsArray().Num() >= 3)
		{
			FVector Live = AceCv::PInv(P->GetPhysicsLinearVelocity());
			double Want[3] = { Live.X, Live.Y, Live.Z };
			for (int K = 0; K < 3; K++) if (Vv->AsArray()[K]->Type == EJson::Number) Want[K] = Vv->AsArray()[K]->AsNumber();
			P->SetPhysicsLinearVelocity(AceCv::P(FVector(Want[0], Want[1], Want[2])));
		}
		// the entity goes where the body went
		if (Node) Node->SetWorldLocationAndRotation(P->GetComponentLocation() - P->GetComponentQuat().RotateVector(Rt.PrimOffset.FindRef(R.Ent->Key)), P->GetComponentQuat());
		FVector Lv = AceCv::PInv(P->GetPhysicsLinearVelocity() + FVector::ZeroVector);
		FVector Av = P->GetPhysicsAngularVelocityInRadians();
		R.Set(TEXT("velocity"), AceJ::Arr3(Lv));
		R.Set(TEXT("angular"), AceJ::Arr3(FVector(-Av.Y, -Av.Z, Av.X)));
		R.Set(TEXT("sleeping"), AceJ::B(!P->RigidBodyIsAwake()));
		R.Set(TEXT("grounded"), AceJ::B(Rt.Grounded.Contains(R.Ent->Key)));
		Rt.Grounded.Remove(R.Ent->Key);
	}
};

// ---------------------------------------------------------------- joint

class FJointOp : public FAceOp
{
public:
	virtual FString Type() const override { return TEXT("joint"); }
	virtual int Order() const override { return 32; }
	virtual void Create(UAceSubsystem& Rt, FAceRec& R, FAceInst& I) override
	{
		UPrimitiveComponent* A = Rt.Prims.FindRef(R.Ent->Key).Get();
		FAceEnt* T = Rt.EntityByPath(AceJ::Get(R.Data, TEXT("target")));
		UPrimitiveComponent* B = T ? Rt.Prims.FindRef(T->Key).Get() : nullptr;
		if (!A) { R.Set(TEXT("error"), AceJ::S(TEXT("a joint needs a body"))); return; }
		FString Type = R.Str(TEXT("type"), TEXT("fixed"));
		UPhysicsConstraintComponent* C = NewObject<UPhysicsConstraintComponent>(Rt.Holder);
		C->SetupAttachment(Rt.Holder->GetRootComponent());
		C->RegisterComponent();
		FVector Anchor = AceCv::P(AceJ::Vec3(R.Data, TEXT("anchor"), FVector::ZeroVector));
		FVector TAnchor = AceCv::P(AceJ::Vec3(R.Data, TEXT("targetAnchor"), FVector::ZeroVector));
		FVector WorldAnchor = A->GetComponentTransform().TransformPosition(Anchor);
		C->SetDisableCollision(true);
		double Lim[2];
		bool HasLim = AceJ::Vec(AceJ::Get(R.Data, TEXT("limits")), 2, Lim);
		if (Type == TEXT("hinge"))
		{
			C->SetLinearXLimit(LCM_Locked, 0); C->SetLinearYLimit(LCM_Locked, 0); C->SetLinearZLimit(LCM_Locked, 0);
			FVector Ax = AceCv::D(AceJ::Vec3(R.Data, TEXT("axis"), FVector(0, 1, 0))).GetSafeNormal();
			// the constraint's twist axis is its X: turned onto the hinge's axis
			C->SetWorldRotation(FQuat::FindBetweenNormals(FVector::ForwardVector, Ax));
			C->SetAngularSwing1Limit(ACM_Locked, 0); C->SetAngularSwing2Limit(ACM_Locked, 0);
			if (HasLim) C->SetAngularTwistLimit(ACM_Limited, (float)(FMath::Max(FMath::Abs(Lim[0]), FMath::Abs(Lim[1])) * 180.0 / PI));
			else C->SetAngularTwistLimit(ACM_Free, 0);
		}
		else if (Type == TEXT("fixed"))
		{
			C->SetLinearXLimit(LCM_Locked, 0); C->SetLinearYLimit(LCM_Locked, 0); C->SetLinearZLimit(LCM_Locked, 0);
			C->SetAngularSwing1Limit(ACM_Locked, 0); C->SetAngularSwing2Limit(ACM_Locked, 0); C->SetAngularTwistLimit(ACM_Locked, 0);
		}
		else if (Type == TEXT("distance"))
		{
			float Rad = (float)((HasLim ? Lim[1] : R.Num(TEXT("distance"), 1)) * 100.0);
			C->SetLinearXLimit(LCM_Limited, Rad); C->SetLinearYLimit(LCM_Limited, Rad); C->SetLinearZLimit(LCM_Limited, Rad);
			C->SetAngularSwing1Limit(ACM_Free, 0); C->SetAngularSwing2Limit(ACM_Free, 0); C->SetAngularTwistLimit(ACM_Free, 0);
		}
		else
		{
			// a spring: free in position, pulled to the anchor
			C->SetLinearXLimit(LCM_Free, 0); C->SetLinearYLimit(LCM_Free, 0); C->SetLinearZLimit(LCM_Free, 0);
			float K = (float)R.Num(TEXT("stiffness"), 10), Dm = (float)R.Num(TEXT("damping"), 0.5);
			C->SetLinearPositionDrive(true, true, true);
			C->SetLinearDriveParams(K, Dm, 0);
			C->SetAngularSwing1Limit(ACM_Free, 0); C->SetAngularSwing2Limit(ACM_Free, 0); C->SetAngularTwistLimit(ACM_Free, 0);
		}
		C->SetConstrainedComponents(A, NAME_None, B, NAME_None);
		C->SetConstraintReferencePosition(EConstraintFrame::Frame1, Anchor - Rt.PrimOffset.FindRef(R.Ent->Key));
		if (B) C->SetConstraintReferencePosition(EConstraintFrame::Frame2, TAnchor - Rt.PrimOffset.FindRef(T->Key)); else C->SetConstraintReferencePosition(EConstraintFrame::Frame2, WorldAnchor);
		if (Type == TEXT("hinge"))
		{
			FVector Ax = AceCv::D(AceJ::Vec3(R.Data, TEXT("axis"), FVector(0, 1, 0))).GetSafeNormal();
			FVector Sec = FMath::Abs(Ax.Z) < 0.9 ? FVector::UpVector : FVector::ForwardVector; Sec = FVector::VectorPlaneProject(Sec, Ax).GetSafeNormal();
			C->SetConstraintReferenceOrientation(EConstraintFrame::Frame1, Ax, Sec);
			FQuat Rel = B ? B->GetComponentQuat().Inverse() * A->GetComponentQuat() : A->GetComponentQuat();
			C->SetConstraintReferenceOrientation(EConstraintFrame::Frame2, Rel.RotateVector(Ax), Rel.RotateVector(Sec));
		}
		I.A = C; I.B = A; I.C = B;
		I.D[0] = Rt.Toggles.FindRef(R.Ent->Key) + (T ? Rt.Toggles.FindRef(T->Key) : 0);
		I.S = T ? T->Key : FString();
		R.Set(TEXT("loaded"), AceJ::B(true));
	}
	virtual void Update(UAceSubsystem& Rt, FAceRec& R, FAceInst& I) override
	{
		UPhysicsConstraintComponent* C = Cast<UPhysicsConstraintComponent>(I.A.Get());
		if (!C) return;
		double N = Rt.Toggles.FindRef(R.Ent->Key) + (I.S.IsEmpty() ? 0 : Rt.Toggles.FindRef(I.S));
		if (N != I.D[0])
		{
			I.D[0] = N;
			UPrimitiveComponent* A = Cast<UPrimitiveComponent>(I.B.Get()); UPrimitiveComponent* B = Cast<UPrimitiveComponent>(I.C.Get());
			C->SetConstrainedComponents(A, NAME_None, B, NAME_None);
			UE_LOG(LogTemp, Display, TEXT("[ace] joint %s remade: A=%d B=%d valid=%d sim=%d"), *R.Key, A != nullptr, B != nullptr, C->ConstraintInstance.IsValidConstraintInstance(), A ? A->IsSimulatingPhysics() : 0);
		}
	}
	virtual void Destroy(UAceSubsystem& Rt, FAceInst& I) override { if (UObject* O = I.A.Get()) Cast<UActorComponent>(O)->DestroyComponent(); }
};

// ---------------------------------------------------------------- the character: asked for a velocity, it answers where it got to

class FCharacterOp : public FAceOp
{
public:
	virtual FString Type() const override { return TEXT("character"); }
	virtual int Order() const override { return 40; }
	virtual void Create(UAceSubsystem& Rt, FAceRec& R, FAceInst& I) override
	{
		UCapsuleComponent* C = NewObject<UCapsuleComponent>(Rt.Holder);
		C->SetupAttachment(Rt.NodeOf(R.Ent));
		C->RegisterComponent();
		Shape(R, C);
		C->SetHiddenInGame(true);
		C->SetCollisionEnabled(ECollisionEnabled::QueryOnly);
		C->SetCollisionResponseToAllChannels(ECR_Ignore);
		C->SetCollisionResponseToChannel(ECC_Visibility, ECR_Overlap);
		C->SetGenerateOverlapEvents(false);
		C->ComponentTags.Add(*(TEXT("ace:") + R.Ent->Key));
		I.A = C;
		I.S = AceJ::Write(AceJ::Get(R.Ent->Data, TEXT("position")));
		R.Set(TEXT("available"), AceJ::B(true)); R.Set(TEXT("settled"), AceJ::B(true)); R.Set(TEXT("pending"), AceJ::N(0)); R.Set(TEXT("support"), AceJ::S(TEXT("unsupported"))); R.Set(TEXT("grounded"), AceJ::B(false));
	}
	void Shape(FAceRec& R, UCapsuleComponent* C)
	{
		double Rad = R.Num(TEXT("radius"), 0.55), H = FMath::Max(R.Num(TEXT("height"), 1.8), Rad * 2 + 0.01);
		C->SetCapsuleSize((float)(Rad * 100.0), (float)(H * 50.0));
		C->SetRelativeLocation(FVector(0, 0, H * 50.0));
	}
	virtual void Change(UAceSubsystem& Rt, FAceRec& R, FAceInst& I) override { Shape(R, Cast<UCapsuleComponent>(I.A.Get())); }
	virtual void Destroy(UAceSubsystem& Rt, FAceInst& I) override { if (UObject* O = I.A.Get()) Cast<UActorComponent>(O)->DestroyComponent(); }
	virtual void Update(UAceSubsystem& Rt, FAceRec& R, FAceInst& I) override
	{
		UCapsuleComponent* C = Cast<UCapsuleComponent>(I.A.Get());
		USceneComponent* Node = Rt.NodeOf(R.Ent);
		if (!C || !Node) return;
		FVector V = AceCv::P(AceJ::Vec3(R.Data, TEXT("velocity"), FVector::ZeroVector)) * 1.0;
		FVector Delta = V * Rt.Delta;
		FVector Before = Node->GetComponentLocation();
		FCollisionQueryParams Q(SCENE_QUERY_STAT(AceCharacter), false); Q.AddIgnoredComponent(C);
		Q.bTraceComplex = true;
		FCollisionShape Sh = FCollisionShape::MakeCapsule(C->GetScaledCapsuleRadius(), C->GetScaledCapsuleHalfHeight());
		FVector Cap = C->GetComponentLocation();
		// The capsule starts a little above where it stands: one that rests on the ground is touching it, and a sweep that starts touching
		// (or inside) a surface is blocked whichever way it goes, which held the character still for good once it had sunk in by a hair.
		FVector Start = Cap + FVector(0, 0, 1), Rem = Delta;
		bool Grounded = false;
		FVector Normal(0, 0, 1);
		int Pushed = 0;
		for (int It = 0; It < 3 && !Rem.IsNearlyZero(0.01); It++)
		{
			FHitResult Hit;
			bool B = Rt.GetWorld()->SweepSingleByChannel(Hit, Start, Start + Rem, FQuat::Identity, ECC_Pawn, Sh, Q);
			if (!B) { Start += Rem; Rem = FVector::ZeroVector; break; }
			if (Hit.bStartPenetrating && Pushed < 4)
			{
				// already in it: out along the way the engine gives (a triangle mesh gives no depth, so a little), then the move is tried again
				FVector Out = Hit.Normal.IsNearlyZero() ? FVector(0, 0, 1) : Hit.Normal.GetSafeNormal();
				Start += Out * (FMath::Max(Hit.PenetrationDepth, 0.f) + 0.5f);
				if (Out.Z > 0.6) { Grounded = true; Normal = Out; }
				Pushed++; It--;
				continue;
			}
			Start += Rem * FMath::Max(0.f, Hit.Time - 0.001f);
			// a hit that begins inside the surface (resting on it) has its own normal; and one with none at all, met going down, is the ground
			FVector N = Hit.Normal; // the way the capsule is pushed out: right whichever way the surface's triangles are wound
			if (N.IsNearlyZero()) N = FVector(0, 0, 1);
			if (N.Z > 0.6) { Grounded = true; Normal = N; }
			FVector Left = Rem * (1.f - Hit.Time);
			Rem = FVector::VectorPlaneProject(Left, N);
		}
		// a short way down is still the ground, as the character controller of an engine has it
		if (!Grounded && V.Z <= 30)
		{
			FHitResult Hit;
			if (Rt.GetWorld()->SweepSingleByChannel(Hit, Start, Start - FVector(0, 0, 4), FQuat::Identity, ECC_Pawn, Sh, Q) && (Hit.bStartPenetrating || Hit.Normal.Z > 0.6)) { Grounded = true; Normal = FVector(0, 0, 1); if (!Hit.bStartPenetrating) Start -= FVector(0, 0, 4.f * Hit.Time); }
		}
		FVector Moved = Start - Cap;
		Node->AddWorldOffset(Moved, false);
		R.Set(TEXT("available"), AceJ::B(true));
		R.Set(TEXT("position"), AceJ::Arr3(AceCv::PInv(Node->GetComponentLocation())));
		FVector Vel = Rt.Delta > 1e-5 ? Moved / Rt.Delta : FVector::ZeroVector;
		R.Set(TEXT("velocity"), AceJ::Arr3(AceCv::PInv(Vel)));
		R.Set(TEXT("grounded"), AceJ::B(Grounded)); R.Set(TEXT("support"), AceJ::S(Grounded ? TEXT("supported") : TEXT("unsupported")));
		R.Set(TEXT("normal"), AceJ::Arr3(AceCv::DInv(Normal)));
		R.Set(TEXT("settled"), AceJ::B(true)); R.Set(TEXT("pending"), AceJ::N(0));
		(void)Before;
	}
};

class FObstacleOp : public FAceOp
{
public:
	virtual FString Type() const override { return TEXT("obstacle"); }
	virtual int Order() const override { return 41; }
	virtual void Create(UAceSubsystem& Rt, FAceRec& R, FAceInst& I) override
	{
		UCapsuleComponent* C = NewObject<UCapsuleComponent>(Rt.Holder);
		C->SetupAttachment(Rt.NodeOf(R.Ent));
		C->RegisterComponent();
		double Rad = R.Num(TEXT("radius"), 0.5), H = R.Str(TEXT("shape"), TEXT("sphere")) == TEXT("capsule") ? R.Num(TEXT("height"), 1.8) : Rad * 2;
		C->SetCapsuleSize((float)(Rad * 100.0), (float)(FMath::Max(H / 2, Rad) * 100.0));
		C->SetRelativeLocation(AceCv::P(AceJ::Vec3(R.Data, TEXT("offset"), FVector::ZeroVector)) + FVector(0, 0, H * 50.0));
		C->SetHiddenInGame(true);
		C->SetCollisionEnabled(ECollisionEnabled::QueryOnly);
		C->SetCollisionResponseToAllChannels(ECR_Block);
		C->SetCollisionResponseToChannel(ECC_Visibility, ECR_Overlap);
		C->ComponentTags.Add(*(TEXT("ace:") + R.Ent->Key));
		I.A = C;
	}
	virtual void Destroy(UAceSubsystem& Rt, FAceInst& I) override { if (UObject* O = I.A.Get()) Cast<UActorComponent>(O)->DestroyComponent(); }
};

// ---------------------------------------------------------------- queries

class FQueryOp : public FAceOp
{
public:
	virtual FString Type() const override { return TEXT("query"); }
	virtual int Order() const override { return 50; }
	virtual void Create(UAceSubsystem& Rt, FAceRec& R, FAceInst& I) override { R.Set(TEXT("hits"), MakeShared<FJsonValueArray>(TArray<FVal>())); }
	virtual void Change(UAceSubsystem& Rt, FAceRec& R, FAceInst& I) override { Run(Rt, R, true); }
	virtual void Update(UAceSubsystem& Rt, FAceRec& R, FAceInst& I) override
	{
		if (!I.Seen2) { I.Seen2 = true; Run(Rt, R, true); return; }
		if (R.Bool(TEXT("continuous"), false)) Run(Rt, R, false);
	}
	static FVal Hit(FAceEnt* E, const FVector& Point, const FVector& Normal, double Dist)
	{
		FObj H = MakeShared<FJsonObject>();
		H->SetField(TEXT("target"), AceJ::StrArr(E->Path)); H->SetField(TEXT("point"), AceJ::Arr3(AceCv::PInv(Point)));
		H->SetField(TEXT("normal"), AceJ::Arr3(AceCv::DInv(Normal))); H->SetNumberField(TEXT("distance"), Dist / 100.0);
		return MakeShared<FJsonValueObject>(H);
	}
	void Run(UAceSubsystem& Rt, FAceRec& R, bool Force)
	{
		bool Continuous = R.Bool(TEXT("continuous"), false);
		int Every = (int)FMath::Max(1.0, R.Num(TEXT("every"), 1));
		if (!Force && Continuous && Every > 1 && (Rt.Frame + FMath::Abs((int32)GetTypeHash(R.Key))) % Every != 0) return;
		UWorld* W = Rt.GetWorld();
		TArray<FVal> Hits;
		USceneComponent* Node = Rt.NodeOf(R.Ent);
		FString Type = R.Str(TEXT("type"), TEXT("ray"));
		TArray<FString> Tags = AceJ::StrList(AceJ::Get(R.Data, TEXT("tags")));
		int Limit = R.Has(TEXT("limit")) ? (int)R.Num(TEXT("limit"), 1) : 1;
		double Dist = R.Num(TEXT("distance"), 1000) * 100.0;
		FVector Off = AceCv::P(AceJ::Vec3(R.Data, TEXT("offset"), FVector::ZeroVector));
		FVector Origin = (Node ? Node->GetComponentLocation() : FVector::ZeroVector) + Off;
		if (R.Has(TEXT("origin"))) Origin = AceCv::P(AceJ::Vec3(R.Data, TEXT("origin"), FVector::ZeroVector)) + Off;
		FVector Dir = AceCv::D(AceJ::Vec3(R.Data, TEXT("direction"), FVector(0, 0, -1))).GetSafeNormal();
		FObj Shape = AceJ::Obj(R.Data, TEXT("shape"));
		double Rad = 50;
		if (Shape.IsValid()) { FVal Sv = AceJ::Get(Shape, TEXT("size")); double A[3]; if (Sv.IsValid() && Sv->Type == EJson::Number) Rad = Sv->AsNumber() * 100.0; else if (AceJ::Vec(Sv, 3, A)) Rad = A[0] * 100.0; }
		FCollisionQueryParams Q(SCENE_QUERY_STAT(AceQuery), true);
		Q.bTraceComplex = true;
		auto Owner = [&](UPrimitiveComponent* C) -> FAceEnt*
		{
			FAceEnt* E = Rt.EntityOfComponent(C);
			if (!E) return nullptr;
			if (!R.Bool(TEXT("self"), false) && (E->Key == R.Ent->Key || E->Key.StartsWith(R.Ent->Key + TEXT(".")))) return nullptr;
			if (Tags.Num() > 0) { bool Any = false; for (const FString& T : Tags) if (E->Tags.Contains(T)) Any = true; if (!Any) return nullptr; }
			return E;
		};
		TSet<FString> Seen;
		if (Type == TEXT("overlap"))
		{
			// A triangle mesh cannot say where its nearest point is, and answers a sweep rather than an overlap, so a sphere that has
			// not moved is swept the least distance: that gives how far in it is and which way is out. Whatever it does not find is
			// answered by the overlap.
			TArray<FHitResult> Sw;
			W->SweepMultiByChannel(Sw, Origin, Origin + FVector(0, 0, 0.1f), FQuat::Identity, ECC_Visibility, FCollisionShape::MakeSphere((float)Rad), Q);
			for (const FHitResult& H : Sw)
			{
				if (!H.bStartPenetrating) continue;
				FAceEnt* E = Owner(H.GetComponent());
				if (!E || Seen.Contains(E->Key)) continue;
				FVector N = H.Normal.GetSafeNormal(); if (N.IsNearlyZero()) N = FVector(0, 0, 1);
				double D = FMath::Max(0.0, Rad - H.PenetrationDepth);
				Seen.Add(E->Key);
				Hits.Add(Hit(E, Origin - N * D, N, D));
			}
			TArray<FOverlapResult> Out;
			W->OverlapMultiByChannel(Out, Origin, FQuat::Identity, ECC_Visibility, FCollisionShape::MakeSphere((float)Rad), Q);
			for (const FOverlapResult& O : Out)
			{
				FAceEnt* E = Owner(O.GetComponent());
				if (!E || Seen.Contains(E->Key)) continue;
				if (!R.Bool(TEXT("self"), false) && (E->Key == R.Ent->Key || E->Key.StartsWith(R.Ent->Key + TEXT(".")))) continue;
				FVector P; double D = O.GetComponent()->GetClosestPointOnCollision(Origin, P);
				FVector N = (Origin - P).GetSafeNormal();
				Seen.Add(E->Key);
				Hits.Add(Hit(E, P, N.IsNearlyZero() ? FVector(0, 0, 1) : N, D < 0 ? 0 : D));
			}
			Hits.Sort([](const FVal& A, const FVal& B) { return A->AsObject()->GetNumberField(TEXT("distance")) < B->AsObject()->GetNumberField(TEXT("distance")); });
		}
		else
		{
			TArray<FHitResult> Out;
			FVector Start = Origin, End;
			if (Type == TEXT("pick") && Rt.View)
			{
				double Sc[2] = { 0.5, 0.5 }; AceJ::Vec(AceJ::Get(R.Data, TEXT("screen")), 2, Sc);
				APlayerController* Pc = W->GetFirstPlayerController();
				FVector2D Size; if (GEngine && GEngine->GameViewport) GEngine->GameViewport->GetViewportSize(Size);
				FVector Wp, Wd;
				if (Pc && Pc->DeprojectScreenPositionToWorld((float)(Sc[0] * Size.X), (float)((1 - Sc[1]) * Size.Y), Wp, Wd)) { Start = Wp; Dir = Wd; }
			}
			End = Start + Dir * Dist;
			if (Type == TEXT("shape")) W->SweepMultiByChannel(Out, Start, End, FQuat::Identity, ECC_Visibility, FCollisionShape::MakeSphere((float)Rad), Q);
			else W->LineTraceMultiByChannel(Out, Start, End, ECC_Visibility, Q);
			for (const FHitResult& H : Out)
			{
				FAceEnt* E = Owner(H.GetComponent());
				if (!E) continue;
				Hits.Add(Hit(E, H.ImpactPoint, H.ImpactNormal, H.Distance));
				if (Limit > 0 && Hits.Num() >= Limit) break;
			}
		}
		if (Limit > 0 && Hits.Num() > Limit) Hits.SetNum(Limit);
		R.Set(TEXT("hits"), MakeShared<FJsonValueArray>(Hits));
	}
};

void AceMakeOpsPhysics(TArray<TSharedPtr<FAceOp>>& Out)
{
	Out.Add(MakeShared<FColliderOp>()); Out.Add(MakeShared<FBodyOp>()); Out.Add(MakeShared<FJointOp>());
	Out.Add(MakeShared<FCharacterOp>()); Out.Add(MakeShared<FObstacleOp>()); Out.Add(MakeShared<FQueryOp>());
}
