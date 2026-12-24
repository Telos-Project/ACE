#include "AceAnim.h"
#include "Animation/AnimNodeBase.h"
#include "AnimationRuntime.h"

void FAceAnimProxy::Update(float Dt)
{
	if (!Running) return;
	UAnimSequence* A = Now.Get();
	if (A)
	{
		float Len = A->GetPlayLength();
		TimeNow += Dt * Rate;
		if (Loop && Len > 0) TimeNow = FMath::Fmod(TimeNow, Len);
		else if (TimeNow >= Len) { TimeNow = Len; Running = false; }
	}
	if (UAnimSequence* B = Before.Get())
	{
		float Len = B->GetPlayLength();
		TimeBefore += Dt * Rate;
		if (Len > 0) TimeBefore = FMath::Fmod(TimeBefore, Len);
		FadeLeft -= Dt;
		if (FadeLeft <= 0) Before.Reset();
	}
}

bool FAceAnimProxy::Evaluate(FPoseContext& Output)
{
	UAnimSequence* A = Now.Get();
	Output.ResetToRefPose();
	if (!A) return true;
	FAnimExtractContext Ca(static_cast<double>(TimeNow), true, FDeltaTimeRecord(), Loop);
	UAnimSequence* B = Before.Get();
	if (!(B && Fade > 0))
	{
		FAnimationPoseData D(Output);
		A->GetAnimationPose(D, Ca);
		return true;
	}
	FPoseContext Fresh(Output), Old(Output);
	Fresh.ResetToRefPose(); Old.ResetToRefPose();
	FAnimationPoseData Da(Fresh), Db(Old), Out(Output);
	A->GetAnimationPose(Da, Ca);
	FAnimExtractContext Cb(static_cast<double>(TimeBefore), true, FDeltaTimeRecord(), true);
	B->GetAnimationPose(Db, Cb);
	float W = FMath::Clamp(1.f - FadeLeft / Fade, 0.f, 1.f);   // how far into the new clip
	W = W * W * (3.f - 2.f * W);
	FAnimationRuntime::BlendTwoPosesTogether(Db, Da, 1.f - W, Out);
	return true;
}

void UAceAnimInstance::Play(UAnimSequence* S, bool Loop, double Rate, double Blend)
{
	FAceAnimProxy& X = P();
	if (X.Now.IsValid() && Blend > 0 && X.Running) { X.Before = X.Now; X.TimeBefore = X.TimeNow; X.Fade = (float)Blend; X.FadeLeft = (float)Blend; }
	else X.Before.Reset();
	X.Now = S; X.TimeNow = 0; X.Loop = Loop; X.Rate = (float)Rate; X.Running = true;
}
