#include "AceCore.h"
#include "Serialization/JsonSerializer.h"
#include "Serialization/JsonWriter.h"
#include "Serialization/JsonReader.h"
#include "Policies/CondensedJsonPrintPolicy.h"
#include <charconv>

namespace AceJ
{
	FObj Parse(const FString& Text)
	{
		FObj O;
		TSharedRef<TJsonReader<>> R = TJsonReaderFactory<>::Create(Text);
		if (!FJsonSerializer::Deserialize(R, O)) return nullptr;
		return O;
	}

	FVal ParseValue(const FString& Text)
	{
		FObj O = Parse(TEXT("{\"v\":") + Text + TEXT("}"));
		return O.IsValid() ? O->TryGetField(TEXT("v")) : FVal();
	}

	bool MergeStructural = false;

	static void PutAscii(TArray<ANSICHAR>& O, const char* S, int N) { O.Append(S, N); }

	static void PutText(TArray<ANSICHAR>& O, const TCHAR* S, int Len)
	{
		O.Add('"');
		static const char* Hex = "0123456789abcdef";
		for (int i = 0; i < Len; i++)
		{
			uint32 C = (uint16)S[i];
			if (C < 0x80)
			{
				if (C == '"') { O.Add('\\'); O.Add('"'); }
				else if (C == '\\') { O.Add('\\'); O.Add('\\'); }
				else if (C < 0x20)
				{
					if (C == '\n') { O.Add('\\'); O.Add('n'); }
					else if (C == '\t') { O.Add('\\'); O.Add('t'); }
					else if (C == '\r') { O.Add('\\'); O.Add('r'); }
					else { PutAscii(O, "\\u00", 4); O.Add(Hex[C >> 4]); O.Add(Hex[C & 15]); }
				}
				else O.Add((ANSICHAR)C);
			}
			else
			{
				if (C >= 0xD800 && C < 0xDC00 && i + 1 < Len && (uint16)S[i + 1] >= 0xDC00 && (uint16)S[i + 1] < 0xE000) { C = 0x10000 + ((C - 0xD800) << 10) + ((uint16)S[i + 1] - 0xDC00); i++; }
				if (C < 0x800) { O.Add((ANSICHAR)(0xC0 | (C >> 6))); O.Add((ANSICHAR)(0x80 | (C & 63))); }
				else if (C < 0x10000) { O.Add((ANSICHAR)(0xE0 | (C >> 12))); O.Add((ANSICHAR)(0x80 | ((C >> 6) & 63))); O.Add((ANSICHAR)(0x80 | (C & 63))); }
				else { O.Add((ANSICHAR)(0xF0 | (C >> 18))); O.Add((ANSICHAR)(0x80 | ((C >> 12) & 63))); O.Add((ANSICHAR)(0x80 | ((C >> 6) & 63))); O.Add((ANSICHAR)(0x80 | (C & 63))); }
			}
		}
		O.Add('"');
	}

	static void PutValue(TArray<ANSICHAR>& O, const FJsonValue* V);

	static void PutObject(TArray<ANSICHAR>& O, const FJsonObject& Obj)
	{
		O.Add('{');
		bool First = true;
		for (const auto& KV : Obj.Values)
		{
			if (!First) O.Add(',');
			First = false;
			const TCHAR* K = *KV.Key;
			PutText(O, K, FCString::Strlen(K));
			O.Add(':');
			PutValue(O, KV.Value.Get());
		}
		O.Add('}');
	}

	static void PutValue(TArray<ANSICHAR>& O, const FJsonValue* V)
	{
		if (!V) { PutAscii(O, "null", 4); return; }
		switch (V->Type)
		{
		case EJson::String: { const FString& S = V->AsString(); PutText(O, *S, S.Len()); break; }
		case EJson::Number:
		{
			double N = V->AsNumber();
			if (!FMath::IsFinite(N)) { PutAscii(O, "null", 4); break; }
			char Buf[40];
			std::to_chars_result R = (N == FMath::FloorToDouble(N) && FMath::Abs(N) < 1e15) ? std::to_chars(Buf, Buf + 40, (int64)N) : std::to_chars(Buf, Buf + 40, N);
			PutAscii(O, Buf, (int)(R.ptr - Buf));
			break;
		}
		case EJson::Boolean: if (V->AsBool()) PutAscii(O, "true", 4); else PutAscii(O, "false", 5); break;
		case EJson::Array:
		{
			O.Add('[');
			bool First = true;
			for (const FVal& X : V->AsArray()) { if (!First) O.Add(','); First = false; PutValue(O, X.Get()); }
			O.Add(']');
			break;
		}
		case EJson::Object: PutObject(O, *V->AsObject()); break;
		default: PutAscii(O, "null", 4); break;
		}
	}

	void WriteUtf8(const FObj& Obj, TArray<ANSICHAR>& Out)
	{
		Out.Reset();
		Out.Reserve(1 << 18);
		if (Obj.IsValid()) PutObject(Out, *Obj); else PutAscii(Out, "null", 4);
	}

	FString Write(const FObj& O)
	{
		TArray<ANSICHAR> B;
		WriteUtf8(O, B);
		FUTF8ToTCHAR C(B.GetData(), B.Num());
		return FString(C.Length(), C.Get());
	}

	FString Write(const FVal& V)
	{
		if (!V.IsValid()) return TEXT("null");
		FObj W = MakeShared<FJsonObject>();
		W->SetField(TEXT("v"), V);
		FString S = Write(W);
		return S.Mid(5, S.Len() - 6);
	}

	FVal Get(const FObj& O, const FString& K) { return O.IsValid() ? O->TryGetField(K) : FVal(); }

	FObj Obj(const FObj& O, const FString& K)
	{
		FVal V = Get(O, K);
		return V.IsValid() && V->Type == EJson::Object ? V->AsObject() : nullptr;
	}

	FObj Ensure(const FObj& O, const FString& K)
	{
		FObj C = Obj(O, K);
		if (!C.IsValid()) { C = MakeShared<FJsonObject>(); O->SetObjectField(K, C); }
		return C;
	}

	bool Has(const FObj& O, const FString& K) { return O.IsValid() && O->HasField(K); }

	double Num(const FObj& O, const FString& K, double D)
	{
		FVal V = Get(O, K);
		if (V.IsValid() && V->Type == EJson::Number) return V->AsNumber();
		if (V.IsValid() && V->Type == EJson::Boolean) return V->AsBool() ? 1 : 0;
		return D;
	}

	FString Str(const FObj& O, const FString& K, const FString& D)
	{
		FVal V = Get(O, K);
		return V.IsValid() && V->Type == EJson::String ? V->AsString() : D;
	}

	bool Bool(const FObj& O, const FString& K, bool D)
	{
		FVal V = Get(O, K);
		if (V.IsValid() && V->Type == EJson::Boolean) return V->AsBool();
		if (V.IsValid() && V->Type == EJson::Number) return V->AsNumber() != 0;
		return D;
	}

	bool Vec(const FVal& V, int N, double* Out)
	{
		if (!V.IsValid() || V->Type != EJson::Array) return false;
		const TArray<FVal>& A = V->AsArray();
		if (A.Num() < N) return false;
		for (int i = 0; i < N; i++) { if (A[i]->Type != EJson::Number) return false; Out[i] = A[i]->AsNumber(); }
		return true;
	}

	bool HasVec(const FObj& O, const FString& K) { double T[3]; return Vec(Get(O, K), 3, T); }

	FVector Vec3(const FObj& O, const FString& K, const FVector& D)
	{
		double T[3];
		if (!Vec(Get(O, K), 3, T)) return D;
		return FVector(T[0], T[1], T[2]);
	}

	TArray<FString> StrList(const FVal& V)
	{
		TArray<FString> R;
		if (!V.IsValid()) return R;
		if (V->Type == EJson::String) { R.Add(V->AsString()); return R; }
		if (V->Type == EJson::Array) for (const FVal& X : V->AsArray()) if (X->Type == EJson::String) R.Add(X->AsString());
		return R;
	}

	FVal N(double X) { return MakeShared<FJsonValueNumber>(X); }
	FVal S(const FString& X) { return MakeShared<FJsonValueString>(X); }
	FVal B(bool X) { return MakeShared<FJsonValueBoolean>(X); }
	FVal Arr(std::initializer_list<double> L) { TArray<FVal> A; for (double X : L) A.Add(N(X)); return MakeShared<FJsonValueArray>(A); }
	FVal Arr3(const FVector& V) { return Arr({ V.X, V.Y, V.Z }); }
	FVal StrArr(const TArray<FString>& L) { TArray<FVal> A; for (const FString& X : L) A.Add(S(X)); return MakeShared<FJsonValueArray>(A); }

	FVal Clone(const FVal& V)
	{
		if (!V.IsValid()) return V;
		switch (V->Type)
		{
		case EJson::Object:
		{
			FObj C = MakeShared<FJsonObject>();
			for (const auto& KV : V->AsObject()->Values) C->SetField(KV.Key, Clone(KV.Value));
			return MakeShared<FJsonValueObject>(C);
		}
		case EJson::Array:
		{
			TArray<FVal> A;
			for (const FVal& X : V->AsArray()) A.Add(Clone(X));
			return MakeShared<FJsonValueArray>(A);
		}
		default: return V;   // numbers, strings, booleans and null are not changed in place
		}
	}

	TArray<FString> Keys(const FObj& O) { TArray<FString> R; if (O.IsValid()) for (const auto& KV : O->Values) R.Add(FString(*KV.Key)); return R; }

	void Set(const FObj& O, const FString& K, const FVal& V) { O->SetField(K, V); }

	/** RFC 7386. */
	void Merge(const FObj& Target, const FObj& Patch)
	{
		for (const auto& KV : Patch->Values)
		{
			const FVal& P = KV.Value;
			const FString K(*KV.Key);
			if (!P.IsValid() || P->Type == EJson::Null) { if (Target->HasField(K)) MergeStructural = true; Target->RemoveField(K); continue; }
			if (P->Type == EJson::Object)
			{
				FObj T = Obj(Target, K);
				if (!T.IsValid()) { T = MakeShared<FJsonObject>(); Target->SetObjectField(K, T); MergeStructural = true; }
				Merge(T, P->AsObject());
			}
			else
			{
				if (!Target->HasField(K) || K == TEXT("tags") || K == TEXT("source") || K == TEXT("content") || Obj(Target, K).IsValid()) MergeStructural = true;
				Target->SetField(K, Clone(P));
			}
		}
	}
}

namespace AceCv
{
	FQuat Rot(const FVal& V)
	{
		if (!V.IsValid() || V->Type != EJson::Array) return FQuat::Identity;
		double A[4];
		if (V->AsArray().Num() == 4 && AceJ::Vec(V, 4, A)) return QFromStd(A[0], A[1], A[2], A[3]);
		if (!AceJ::Vec(V, 3, A)) return FQuat::Identity;
		// yaw about Y, then pitch about the turned X, then roll about the turned Z: q = qy * qx * qz, made in the standard's own space
		auto Axis = [](int Ax, double Ang) { double Q[4] = { 0, 0, 0, FMath::Cos(Ang / 2) }; Q[Ax] = FMath::Sin(Ang / 2); return FVector4(Q[0], Q[1], Q[2], Q[3]); };
		auto Mul = [](const FVector4& a, const FVector4& b)
		{
			return FVector4(
				a.W * b.X + a.X * b.W + a.Y * b.Z - a.Z * b.Y,
				a.W * b.Y - a.X * b.Z + a.Y * b.W + a.Z * b.X,
				a.W * b.Z + a.X * b.Y - a.Y * b.X + a.Z * b.W,
				a.W * b.W - a.X * b.X - a.Y * b.Y - a.Z * b.Z);
		};
		FVector4 Qn = Mul(Mul(Axis(1, A[1]), Axis(0, A[0])), Axis(2, A[2]));
		return QFromStd(Qn.X, Qn.Y, Qn.Z, Qn.W);
	}

	FLinearColor Color(const FVal& V, const FLinearColor& D)
	{
		if (!V.IsValid()) return D;
		if (V->Type == EJson::String)
		{
			FString S = V->AsString();
			if (S.StartsWith(TEXT("#"))) return FLinearColor::FromSRGBColor(FColor::FromHex(S));
			return D;
		}
		double A[4] = { 0, 0, 0, 1 };
		if (!AceJ::Vec(V, 3, A)) return D;
		if (V->AsArray().Num() > 3 && V->AsArray()[3]->Type == EJson::Number) A[3] = V->AsArray()[3]->AsNumber();
		return FLinearColor((float)A[0], (float)A[1], (float)A[2], (float)A[3]);
	}
}

FString FAceRec::ContentText() const { return Content.IsValid() && Content->Type == EJson::String ? Content->AsString() : FString(); }

TArray<FString> FAceRec::Sources() const { return AceJ::StrList(Source); }

void FAceOp::Change(UAceSubsystem& Rt, FAceRec& R, FAceInst& I) { Destroy(Rt, I); Create(Rt, R, I); }
