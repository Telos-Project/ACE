// A material that carries a picture: colour x picture, with the picture's tiling, written at run time (the game is run by the editor's executable, which has the means).
#include "AceCore.h"
#include "Materials/Material.h"
#include "Materials/MaterialInstanceDynamic.h"
#include "Engine/Texture2D.h"
#include "TextureResource.h"
#include "MediaPlayer.h"
#include "MediaTexture.h"
#include "FileMediaSource.h"
#if WITH_EDITOR
#include "Materials/MaterialExpressionVectorParameter.h"
#include "Materials/MaterialExpressionScalarParameter.h"
#include "Materials/MaterialExpressionTextureSampleParameter2D.h"
#include "Materials/MaterialExpressionTextureCoordinate.h"
#include "Materials/MaterialExpressionMultiply.h"
#include "Materials/MaterialExpressionAdd.h"
#include "Materials/MaterialExpressionComponentMask.h"
#include "Materials/MaterialExpressionAppendVector.h"
#endif

#if WITH_EDITOR
template <class T> static T* Ex(UMaterial* M, int32 X, int32 Y)
{
	T* E = NewObject<T>(M);
	E->MaterialExpressionEditorX = X; E->MaterialExpressionEditorY = Y;
	M->GetExpressionCollection().AddExpression(E);
	return E;
}
#endif

// Parameters: Color (rgba), Scale and Offset (rg; the picture's v runs down, so the standard's v-up window is written into them), BaseTex, Roughness, Metallic. Unlit shows colour x picture as light; Translucent uses Color.a x the picture's alpha as opacity.
UMaterialInterface* AceTexturedBase(bool Unlit, int32 Mode)
{
#if WITH_EDITOR
	static TWeakObjectPtr<UMaterial> Cache[6];
	int32 Slot = (Unlit ? 1 : 0) + Mode * 2;
	if (Cache[Slot].IsValid()) return Cache[Slot].Get();
	UMaterial* M = NewObject<UMaterial>(GetTransientPackage(), NAME_None, RF_Transient);
	M->AddToRoot();
	M->bUsedWithInstancedStaticMeshes = true; M->bUsedWithSkeletalMesh = false;
	M->TwoSided = true;
	if (Unlit) M->SetShadingModel(MSM_Unlit);
	if (Mode == 1) M->BlendMode = BLEND_Translucent;
	if (Mode == 2) M->BlendMode = BLEND_Masked;
	UMaterialExpressionVectorParameter* Col = Ex<UMaterialExpressionVectorParameter>(M, -900, 0); Col->ParameterName = TEXT("Color"); Col->DefaultValue = FLinearColor::White;
	UMaterialExpressionVectorParameter* Til = Ex<UMaterialExpressionVectorParameter>(M, -900, 200); Til->ParameterName = TEXT("Scale"); Til->DefaultValue = FLinearColor(1, -1, 0, 0);
	UMaterialExpressionVectorParameter* Off = Ex<UMaterialExpressionVectorParameter>(M, -900, 300); Off->ParameterName = TEXT("Offset"); Off->DefaultValue = FLinearColor(0, 1, 0, 0);
	UMaterialExpressionComponentMask* Om = Ex<UMaterialExpressionComponentMask>(M, -700, 300); Om->R = true; Om->G = true; Om->B = false; Om->A = false; Om->Input.Connect(0, Off);
	UMaterialExpressionTextureCoordinate* Uv = Ex<UMaterialExpressionTextureCoordinate>(M, -900, 400);
	UMaterialExpressionComponentMask* Tm = Ex<UMaterialExpressionComponentMask>(M, -700, 200); Tm->R = true; Tm->G = true; Tm->B = false; Tm->A = false; Tm->Input.Connect(0, Til);
	UMaterialExpressionMultiply* Uvt = Ex<UMaterialExpressionMultiply>(M, -650, 300);
	Uvt->A.Connect(0, Uv); Uvt->B.Connect(0, Tm);
	UMaterialExpressionAdd* Uvo = Ex<UMaterialExpressionAdd>(M, -550, 300);
	Uvo->A.Connect(0, Uvt); Uvo->B.Connect(0, Om);
	UMaterialExpressionTextureSampleParameter2D* Tex = Ex<UMaterialExpressionTextureSampleParameter2D>(M, -450, 200);
	Tex->ParameterName = TEXT("BaseTex");
	Tex->Texture = LoadObject<UTexture2D>(nullptr, TEXT("/Engine/EngineResources/WhiteSquareTexture.WhiteSquareTexture"));
	Tex->Coordinates.Connect(0, Uvo);
	UMaterialExpressionMultiply* Rgb = Ex<UMaterialExpressionMultiply>(M, -200, 0);
	Rgb->A.Connect(0, Col); Rgb->B.Connect(0, Tex);   // output 0 is rgb of each
	if (Unlit) M->GetEditorOnlyData()->EmissiveColor.Connect(0, Rgb); else M->GetEditorOnlyData()->BaseColor.Connect(0, Rgb);
	if (!Unlit)
	{
		UMaterialExpressionScalarParameter* Ro = Ex<UMaterialExpressionScalarParameter>(M, -200, 250); Ro->ParameterName = TEXT("Roughness"); Ro->DefaultValue = 0.8f;
		UMaterialExpressionScalarParameter* Me = Ex<UMaterialExpressionScalarParameter>(M, -200, 350); Me->ParameterName = TEXT("Metallic"); Me->DefaultValue = 0.f;
		M->GetEditorOnlyData()->Roughness.Connect(0, Ro); M->GetEditorOnlyData()->Metallic.Connect(0, Me);
	}
	if (Mode == 1)
	{
		UMaterialExpressionScalarParameter* Op = Ex<UMaterialExpressionScalarParameter>(M, -200, 500); Op->ParameterName = TEXT("Opacity"); Op->DefaultValue = 1.f;
		UMaterialExpressionMultiply* Oa = Ex<UMaterialExpressionMultiply>(M, 0, 500); Oa->A.Connect(0, Op); Oa->B.Connect(4, Tex);   // the picture's alpha is its output 4
		M->GetEditorOnlyData()->Opacity.Connect(0, Oa);
	}
	if (Mode == 2)
	{
		M->OpacityMaskClipValue = 0.5f;
		M->GetEditorOnlyData()->OpacityMask.Connect(4, Tex);
	}
	M->PostEditChange();
	Cache[Slot] = M;
	return M;
#else
	return nullptr;
#endif
}

UTexture2D* AceMakeTexture(const FAcePix& P, bool Repeat, bool Nearest)
{
	if (P.W <= 0 || P.H <= 0 || P.P.Num() < P.W * P.H) return nullptr;
	UTexture2D* T = UTexture2D::CreateTransient(P.W, P.H, PF_B8G8R8A8);
	if (!T) return nullptr;
	T->AddToRoot();
	FTexture2DMipMap& Mip = T->GetPlatformData()->Mips[0];
	void* D = Mip.BulkData.Lock(LOCK_READ_WRITE);
	FMemory::Memcpy(D, P.P.GetData(), (size_t)P.W * P.H * 4);
	Mip.BulkData.Unlock();
	T->AddressX = Repeat ? TA_Wrap : TA_Clamp; T->AddressY = Repeat ? TA_Wrap : TA_Clamp;
	if (Nearest) T->Filter = TF_Nearest;
	T->SRGB = true;
	T->UpdateResource();
	return T;
}

// A video, played to a media texture that a material shows: opened once for each file, looped, without sound.
UTexture* AceVideoTexture(const FString& Path)
{
	static TMap<FString, UMediaTexture*> Made;
	if (UMediaTexture** F = Made.Find(Path)) return *F;
	UMediaPlayer* Pl = NewObject<UMediaPlayer>(GetTransientPackage());
	Pl->AddToRoot();
	Pl->SetLooping(true);
	UFileMediaSource* Src = NewObject<UFileMediaSource>(GetTransientPackage());
	Src->AddToRoot();
	Src->SetFilePath(Path);
	UMediaTexture* Tx = NewObject<UMediaTexture>(GetTransientPackage());
	Tx->AddToRoot();
	Tx->AutoClear = false;
	Tx->SetMediaPlayer(Pl);
	Tx->UpdateResource();
	bool Opened = Pl->OpenSource(Src);
	if (Opened) Pl->Play();
	Made.Add(Path, Opened ? Tx : nullptr);
	return Opened ? Tx : nullptr;
}
