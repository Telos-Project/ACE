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

// A clip made for a rig whose root is also its hips: with root motion on, the engine puts the root back to its reference pose, and with it goes the
// root's own turn (the hips here lean a few degrees, which the spine undoes), so the body leans the other way. The turn is the clip's own, in the
// same frame as the reference pose, and is put back; the root's travel is still left out. The root's own offset (a biped's hips, raised by the nodes above
// it) is in that frame too, so it is turned with it: left as it is, the body hangs to one side of the entity, and turns about a point that is not its own.
static void KeepRootTurn(UAnimSequence* Seq, const FAnimExtractContext& Ctx, FPoseContext& Posed, const FQuat& Turn, double Scale)
{
	if (!Seq || !Seq->bEnableRootMotion || Posed.Pose.GetNumBones() < 1) return;
	FPoseContext Raw(Posed);
	Raw.ResetToRefPose();
	Seq->bEnableRootMotion = false;
	{ FAnimationPoseData D(Raw); Seq->GetAnimationPose(D, Ctx); }
	Seq->bEnableRootMotion = true;
	Posed.Pose[FCompactPoseBoneIndex(0)].SetRotation(Turn * Raw.Pose[FCompactPoseBoneIndex(0)].GetRotation());
	Posed.Pose[FCompactPoseBoneIndex(0)].SetTranslation(Turn.RotateVector(Raw.Pose[FCompactPoseBoneIndex(0)].GetTranslation()) * Scale);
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
		KeepRootTurn(A, Ca, Output, RootTurn, RootScale);
		return true;
	}
	FPoseContext Fresh(Output), Old(Output);
	Fresh.ResetToRefPose(); Old.ResetToRefPose();
	FAnimationPoseData Da(Fresh), Db(Old), Out(Output);
	A->GetAnimationPose(Da, Ca);
	KeepRootTurn(A, Ca, Fresh, RootTurn, RootScale);
	FAnimExtractContext Cb(static_cast<double>(TimeBefore), true, FDeltaTimeRecord(), true);
	B->GetAnimationPose(Db, Cb);
	KeepRootTurn(B, Cb, Old, RootTurn, RootScale);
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
