// Scripts (2.4), run by QuickJS (MIT). A script is the body of a function of (state, path); with `input: "object"` the state is the document as an object,
// and what comes back is a patch (RFC 7386).
#include "AceCore.h"
#include "HAL/PlatformTime.h"
#include "Algo/Sort.h"

THIRD_PARTY_INCLUDES_START
#include "quickjs.h"
THIRD_PARTY_INCLUDES_END

// console.log / info / debug (0), warn (1), error (2): the values of one call, written as one line to the engine's log.
static JSValue AceSay(JSContext* Ctx, JSValueConst, int Argc, JSValueConst* Argv, int Magic)
{
	FString Line;
	for (int i = 0; i < Argc; i++)
	{
		JSValue Text = JS_UNDEFINED;
		if (!JS_IsString(Argv[i])) Text = JS_JSONStringify(Ctx, Argv[i], JS_UNDEFINED, JS_UNDEFINED);
		JSValueConst Use = JS_IsUndefined(Text) ? Argv[i] : Text;
		size_t Len = 0;
		const char* C = JS_ToCStringLen(Ctx, &Len, Use);
		if (i > 0) Line += TEXT(" ");
		if (C) { FUTF8ToTCHAR Conv(C, (int32)Len); Line += FString(Conv.Length(), Conv.Get()); JS_FreeCString(Ctx, C); }
		JS_FreeValue(Ctx, Text);
	}
	if (Magic == 2) { UE_LOG(LogTemp, Error, TEXT("[script] %s"), *Line); }
	else if (Magic == 1) { UE_LOG(LogTemp, Warning, TEXT("[script] %s"), *Line); }
	else { UE_LOG(LogTemp, Display, TEXT("[script] %s"), *Line); }
	return JS_UNDEFINED;
}

struct FAceScripts::FImpl
{
	UAceSubsystem& Rt;
	JSRuntime* Run = nullptr;
	JSContext* Ctx = nullptr;
	JSValue FnParse = JS_UNDEFINED, FnStr = JS_UNDEFINED, FnMerge = JS_UNDEFINED, FnLaunch = JS_UNDEFINED;
	JSValue Kept = JS_UNDEFINED;
	TMap<FString, TPair<FString, JSValue>> Compiled;

	FImpl(UAceSubsystem& R) : Rt(R) {}

	FString ToStr(JSValue V)
	{
		size_t Len = 0;
		const char* C = JS_ToCStringLen(Ctx, &Len, V);
		FString S;
		if (C) { FUTF8ToTCHAR Conv(C, (int32)Len); S = FString(Conv.Length(), Conv.Get()); }
		if (C) JS_FreeCString(Ctx, C);
		return S;
	}

	JSValue Str(const FString& S)
	{
		FTCHARToUTF8 U(*S);
		return JS_NewStringLen(Ctx, U.Get(), U.Length());
	}

	FString Exception()
	{
		JSValue E = JS_GetException(Ctx);
		FString M = ToStr(E);
		JSValue St = JS_GetPropertyStr(Ctx, E, "stack");
		if (!JS_IsUndefined(St)) M += TEXT("\n") + ToStr(St);
		JS_FreeValue(Ctx, St);
		JS_FreeValue(Ctx, E);
		return M;
	}

	JSValue Compile(const FString& Key, const FString& Code)
	{
		TPair<FString, JSValue>* C = Compiled.Find(Key);
		if (C && C->Key == Code) return C->Value;
		FString Src = TEXT("(function(state, path) {\n") + Code + TEXT("\n})");
		FTCHARToUTF8 U(*Src);
		JSValue F = JS_Eval(Ctx, U.Get(), U.Length(), "<script>", JS_EVAL_TYPE_GLOBAL);
		if (C) JS_FreeValue(Ctx, C->Value);
		Compiled.Add(Key, TPair<FString, JSValue>(Code, F));
		return F;
	}
};

FAceScripts::FAceScripts(UAceSubsystem& Rt) : Impl(MakeUnique<FImpl>(Rt))
{
	Impl->Run = JS_NewRuntime();
	JS_SetMemoryLimit(Impl->Run, 1024ull * 1024 * 1024);
	JS_SetMaxStackSize(Impl->Run, 8 * 1024 * 1024);
	Impl->Ctx = JS_NewContext(Impl->Run);
	{
		JSValue G0 = JS_GetGlobalObject(Impl->Ctx);
		JS_SetPropertyStr(Impl->Ctx, G0, "__say_log", JS_NewCFunctionMagic(Impl->Ctx, AceSay, "log", 0, JS_CFUNC_generic_magic, 0));
		JS_SetPropertyStr(Impl->Ctx, G0, "__say_warn", JS_NewCFunctionMagic(Impl->Ctx, AceSay, "warn", 0, JS_CFUNC_generic_magic, 1));
		JS_SetPropertyStr(Impl->Ctx, G0, "__say_error", JS_NewCFunctionMagic(Impl->Ctx, AceSay, "error", 0, JS_CFUNC_generic_magic, 2));
		JS_FreeValue(Impl->Ctx, G0);
	}
	const char* Boot =
		"globalThis.__parse = function(s) { return JSON.parse(s); };"
		"globalThis.__str = function(v) { return JSON.stringify(v); };"
		"globalThis.__merge = function merge(t, p) {"
		"  for (var k in p) { var v = p[k]; if (v === null) { delete t[k]; continue; }"
		"    if (typeof v === 'object' && !Array.isArray(v)) { if (typeof t[k] !== 'object' || t[k] === null || Array.isArray(t[k])) t[k] = {}; merge(t[k], v); } else t[k] = v; }"
		"  return t; };"
		"globalThis.__launch = function(s, l) { var p = s.packages = s.packages || {}; var e = p.engine = p.engine || {}; var o = e.properties = e.properties || {}; var m = o.meta = o.meta || {}; var t = m.state = m.state || {}; t.launch = l; };"
		"globalThis.console = { log: __say_log, info: __say_log, debug: __say_log, warn: __say_warn, error: __say_error };";
	JSValue R = JS_Eval(Impl->Ctx, Boot, strlen(Boot), "<boot>", JS_EVAL_TYPE_GLOBAL);
	JS_FreeValue(Impl->Ctx, R);
	JSValue G = JS_GetGlobalObject(Impl->Ctx);
	Impl->FnParse = JS_GetPropertyStr(Impl->Ctx, G, "__parse");
	Impl->FnStr = JS_GetPropertyStr(Impl->Ctx, G, "__str");
	Impl->FnMerge = JS_GetPropertyStr(Impl->Ctx, G, "__merge");
	Impl->FnLaunch = JS_GetPropertyStr(Impl->Ctx, G, "__launch");
	JS_FreeValue(Impl->Ctx, G);
}

FAceScripts::~FAceScripts()
{
	if (!Impl->Ctx) return;
	for (auto& KV : Impl->Compiled) JS_FreeValue(Impl->Ctx, KV.Value.Value);
	JS_FreeValue(Impl->Ctx, Impl->Kept);
	JS_FreeValue(Impl->Ctx, Impl->FnParse); JS_FreeValue(Impl->Ctx, Impl->FnStr); JS_FreeValue(Impl->Ctx, Impl->FnMerge); JS_FreeValue(Impl->Ctx, Impl->FnLaunch);
	JS_FreeContext(Impl->Ctx);
	JS_FreeRuntime(Impl->Run);
}

void FAceScripts::Run(const FString& Phase, bool Again)
{
	UAceSubsystem& Rt = Impl->Rt;
	JSContext* Ctx = Impl->Ctx;
	TArray<FAceRec*> Scripts, Helpers;
	for (FAceRec* R : Rt.Recs)
	{
		if (R->Type != TEXT("script") || !R->Bool(TEXT("enabled"), true) || R->Str(TEXT("language"), TEXT("js")).ToLower() != TEXT("js")) continue;
		if (R->Bool(TEXT("helper"), false)) { Helpers.Add(R); continue; }
		if (R->Str(TEXT("phase"), TEXT("update")) == Phase) Scripts.Add(R);
	}
	if (Scripts.Num() == 0) return;
	auto ByOrder = [](const FAceRec* A, const FAceRec* B) { double Oa = A->Num(TEXT("order"), 0), Ob = B->Num(TEXT("order"), 0); return Oa != Ob ? Oa < Ob : A->Key < B->Key; };
	Algo::Sort(Scripts, ByOrder); Algo::Sort(Helpers, ByOrder);
	FString HelperText;
	for (FAceRec* H : Helpers) if (!H->ContentText().IsEmpty()) HelperText += H->ContentText() + TEXT("\n");

	double Lap0 = FPlatformTime::Seconds();
	auto Lap = [&](const TCHAR* K) { double T = FPlatformTime::Seconds(); Rt.Prof.FindOrAdd(K) += (T - Lap0) * 1000.0; Lap0 = T; };
	TArray<ANSICHAR> Text; bool Dirty = true, HaveText = false;
	JSValue State = JS_UNDEFINED; bool HaveState = false;
	// what `launch` says is fixed for the run (2.1.3): put back as it was in the document, and in the mirror a script was given, after each script
	auto Keep = [&]()
	{
		Rt.KeepLaunch();
		if (HaveState && !Rt.LaunchText.IsEmpty())
		{
			JSValue S = Impl->Str(Rt.LaunchText);
			JSValue Lv = JS_Call(Ctx, Impl->FnParse, JS_UNDEFINED, 1, &S);
			JS_FreeValue(Ctx, S);
			JSValue Largs[2] = { State, Lv };
			JSValue M = JS_Call(Ctx, Impl->FnLaunch, JS_UNDEFINED, 2, Largs);
			JS_FreeValue(Ctx, M); JS_FreeValue(Ctx, Lv);
		}
	};
	if (Again && !JS_IsUndefined(Impl->Kept)) { State = JS_DupValue(Ctx, Impl->Kept); HaveState = true; }

	for (FAceRec* Sp : Scripts)
	{
		FAceRec* R = Sp;
		double T0 = FPlatformTime::Seconds();
		FString Err; bool HasErr = false;
		FString Key = R->Key, Name = R->Name; TArray<FString> EntPath = R->Ent->Path;
		do
		{
			if (R->ContentText().IsEmpty()) { HasErr = true; Err = TEXT("no code"); break; }
			FString Input = R->Str(TEXT("input"), TEXT("string")).ToLower();
			JSValue Arg;
			if (Input == TEXT("object"))
			{
				if (!HaveState) { AceJ::WriteUtf8(Rt.Root, Text); Lap(TEXT("js.write")); JSValue S = JS_NewStringLen(Ctx, Text.GetData(), Text.Num()); State = JS_Call(Ctx, Impl->FnParse, JS_UNDEFINED, 1, &S); JS_FreeValue(Ctx, S); HaveState = true; Lap(TEXT("js.parse")); }
				Arg = JS_DupValue(Ctx, State);
			}
			else
			{
				if (!HaveText || Dirty) { AceJ::WriteUtf8(Rt.Root, Text); Dirty = false; HaveText = true; Lap(TEXT("js.write")); }
				Arg = JS_NewStringLen(Ctx, Text.GetData(), Text.Num());
			}
			JSValue Fn = Impl->Compile(Key, HelperText + R->ContentText());
			if (JS_IsException(Fn)) { HasErr = true; Err = Impl->Exception(); JS_FreeValue(Ctx, Arg); break; }
			TArray<FString> P = EntPath; P.Add(Name);
			JSValue PathJs = Impl->Str(AceJ::Write(AceJ::StrArr(P)));
			JSValue PathObj = JS_Call(Ctx, Impl->FnParse, JS_UNDEFINED, 1, &PathJs);
			JS_FreeValue(Ctx, PathJs);
			JSValue Args[2] = { Arg, PathObj };
			Lap(TEXT("js.prep"));
			JSValue Ret = JS_Call(Ctx, Fn, JS_UNDEFINED, 2, Args);
			Lap(TEXT("js.call"));
			JS_FreeValue(Ctx, Arg); JS_FreeValue(Ctx, PathObj);
			if (JS_IsException(Ret)) { HasErr = true; Err = Impl->Exception(); break; }
			FString PatchText;
			if (JS_IsString(Ret)) PatchText = Impl->ToStr(Ret);
			else if (!JS_IsUndefined(Ret) && !JS_IsNull(Ret)) { JSValue S = JS_Call(Ctx, Impl->FnStr, JS_UNDEFINED, 1, &Ret); PatchText = Impl->ToStr(S); JS_FreeValue(Ctx, S); }
			JS_FreeValue(Ctx, Ret);
			Keep();
			Lap(TEXT("js.ret"));
			bool Structural = true;
			if (!PatchText.IsEmpty())
			{
				FObj Patch = AceJ::Parse(PatchText);
				if (Patch.IsValid())
				{
					if (R->Str(TEXT("output"), TEXT("patch")) == TEXT("override"))
					{
						Rt.Root->Values.Empty();
						for (const auto& KV : Patch->Values) Rt.Root->SetField(KV.Key, KV.Value);
						if (HaveState) { JS_FreeValue(Ctx, State); State = JS_UNDEFINED; HaveState = false; }
					}
					else
					{
						AceJ::MergeStructural = false;
						AceJ::Merge(Rt.Root, Patch);
						Structural = AceJ::MergeStructural;
						if (HaveState)
						{
							JSValue S = Impl->Str(PatchText);
							JSValue Pv = JS_Call(Ctx, Impl->FnParse, JS_UNDEFINED, 1, &S);
							JS_FreeValue(Ctx, S);
							JSValue Margs[2] = { State, Pv };
							JSValue M = JS_Call(Ctx, Impl->FnMerge, JS_UNDEFINED, 2, Margs);
							JS_FreeValue(Ctx, M); JS_FreeValue(Ctx, Pv);
						}
					}
					Keep();
					Dirty = true;
					Lap(TEXT("js.patch"));
					if (Structural) Rt.Collect();
					Lap(TEXT("js.collect"));
				}
			}
		} while (false);

		FAceRec** Now = Rt.RecByKey.Find(Key);
		FAceRec* Target = Now ? *Now : R;
		Target->Set(TEXT("error"), HasErr ? AceJ::S(Err) : MakeShared<FJsonValueNull>());
		Target->Set(TEXT("runs"), AceJ::N(AceJ::Num(Target->State, TEXT("runs"), 0) + 1));
		Target->Set(TEXT("duration"), AceJ::N(FPlatformTime::Seconds() - T0));
		if (HasErr && Rt.Frame < 4) UE_LOG(LogTemp, Warning, TEXT("[ace] script %s: %s"), *Key, *Err);
	}
	JS_FreeValue(Ctx, Impl->Kept);
	Impl->Kept = HaveState ? JS_DupValue(Ctx, State) : JS_UNDEFINED;
	if (HaveState) JS_FreeValue(Ctx, State);
}
