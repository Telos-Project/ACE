// An animation instance that plays one clip and blends from the one before it (the document's `blend`, in seconds), which the single-node instance cannot.
#pragma once
#include "CoreMinimal.h"
#include "Animation/AnimInstance.h"
#include "Animation/AnimInstanceProxy.h"
#include "Animation/AnimSequence.h"
#include "AceAnim.generated.h"

struct FAceAnimProxy : public FAnimInstanceProxy
{
	FAceAnimProxy() {}
	FAceAnimProxy(UAnimInstance* I) : FAnimInstanceProxy(I) {}
	TWeakObjectPtr<UAnimSequence> Now, Before;
	float TimeNow = 0, TimeBefore = 0, Rate = 1, Fade = 0, FadeLeft = 0;
	bool Loop = true, Running = false;
	double RootScale = 1.0;             // and their scale (a rig under a node that is a hundredth: the root bone's own offset is in that frame too)
	FQuat RootTurn = FQuat::Identity;   // the turn of the nodes above the root bone, which the reference pose has and the clip's own root track has not
	virtual void Update(float Dt) override;
	virtual bool Evaluate(FPoseContext& Output) override;
};

UCLASS()
class UAceAnimInstance : public UAnimInstance
{
	GENERATED_BODY()
public:
	virtual FAnimInstanceProxy* CreateAnimInstanceProxy() override { return new FAceAnimProxy(this); }
	virtual void DestroyAnimInstanceProxy(FAnimInstanceProxy* P) override { delete P; }
	FAceAnimProxy& P() { return GetProxyOnGameThread<FAceAnimProxy>(); }
	void Play(UAnimSequence* S, bool Loop, double Rate, double Blend);
	void Halt() { P().Running = false; }
	void SetRootTurn(const FQuat& Q, double Scale = 1.0) { P().RootTurn = Q; P().RootScale = Scale; }
	void Seek(double T) { P().TimeNow = (float)T; }
	void Configure(bool Loop, double Rate) { P().Loop = Loop; P().Rate = (float)Rate; }
	double Time() { return P().TimeNow; }
	bool Playing() { return P().Running; }
	UAnimSequence* Current() { return P().Now.Get(); }
};
