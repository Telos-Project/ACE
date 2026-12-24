// The parametric shapes of 2.3.4, made in the standard's own space (right-handed, a plane facing +Z) and turned into Unreal's at the end.
#include "AceCore.h"

void FAceGeom::Out(TArray<FVector>& Vs, TArray<int32>& Ts, TArray<FVector>& Ns, TArray<FVector2D>& Us) const
{
	Vs.SetNum(V.Num()); Ns.SetNum(V.Num()); Us = U;
	for (int i = 0; i < V.Num(); i++) { Vs[i] = AceCv::P(V[i]); Ns[i] = AceCv::D(N[i]); }
	Ts.SetNum(T.Num());
	for (int i = 0; i + 2 < T.Num(); i += 3) { Ts[i] = T[i]; Ts[i + 1] = T[i + 2]; Ts[i + 2] = T[i + 1]; }
}

FBox FAceGeom::Bounds() const { FBox B(ForceInit); for (const FVector& P : V) B += P; return B; }

static void Face(FAceGeom& G, FVector N, FVector A, FVector B, FVector C, FVector D)
{
	int i = G.Add(A, N, FVector2D(0, 0));
	G.Add(B, N, FVector2D(1, 0)); G.Add(C, N, FVector2D(1, 1)); G.Add(D, N, FVector2D(0, 1));
	G.Quad(i, i + 1, i + 2, i + 3);
}

FAceGeom FAceGeom::Box(double W, double H, double D)
{
	FAceGeom G;
	double x = W / 2, y = H / 2, z = D / 2;
	Face(G, FVector(0, 0, 1), FVector(-x, -y, z), FVector(x, -y, z), FVector(x, y, z), FVector(-x, y, z));
	Face(G, FVector(0, 0, -1), FVector(x, -y, -z), FVector(-x, -y, -z), FVector(-x, y, -z), FVector(x, y, -z));
	Face(G, FVector(1, 0, 0), FVector(x, -y, z), FVector(x, -y, -z), FVector(x, y, -z), FVector(x, y, z));
	Face(G, FVector(-1, 0, 0), FVector(-x, -y, -z), FVector(-x, -y, z), FVector(-x, y, z), FVector(-x, y, -z));
	Face(G, FVector(0, 1, 0), FVector(-x, y, z), FVector(x, y, z), FVector(x, y, -z), FVector(-x, y, -z));
	Face(G, FVector(0, -1, 0), FVector(-x, -y, -z), FVector(x, -y, -z), FVector(x, -y, z), FVector(-x, -y, z));
	return G;
}

FAceGeom FAceGeom::Plane(double W, double H)
{
	FAceGeom G;
	double x = W / 2, y = H / 2;
	Face(G, FVector(0, 0, 1), FVector(-x, -y, 0), FVector(x, -y, 0), FVector(x, y, 0), FVector(-x, y, 0));
	return G;
}

FAceGeom FAceGeom::Ground(double W, double D, int Seg)
{
	FAceGeom G;
	Seg = FMath::Max(1, Seg);
	for (int j = 0; j <= Seg; j++)
		for (int i = 0; i <= Seg; i++)
			G.Add(FVector(W * (i / (double)Seg - 0.5), 0, D * (j / (double)Seg - 0.5)), FVector(0, 1, 0), FVector2D(i / (double)Seg, 1 - j / (double)Seg));
	for (int j = 0; j < Seg; j++)
		for (int i = 0; i < Seg; i++)
		{
			int a = j * (Seg + 1) + i, b = a + 1, c = a + Seg + 1, e = c + 1;
			G.Tri(a, c, b); G.Tri(b, c, e);
		}
	return G;
}

FAceGeom FAceGeom::Sphere(double Dx, double Dy, double Dz, int Seg)
{
	FAceGeom G;
	Seg = FMath::Max(4, Seg);
	int rings = Seg, around = Seg * 2;
	for (int r = 0; r <= rings; r++)
	{
		double a = PI * r / rings;
		for (int s = 0; s <= around; s++)
		{
			double b = 2 * PI * s / around;
			FVector n(FMath::Sin(a) * FMath::Cos(b), FMath::Cos(a), FMath::Sin(a) * FMath::Sin(b));
			G.Add(FVector(n.X * Dx / 2, n.Y * Dy / 2, n.Z * Dz / 2), n, FVector2D(s / (double)around, 1 - r / (double)rings));
		}
	}
	for (int r = 0; r < rings; r++)
		for (int s = 0; s < around; s++)
		{
			int a = r * (around + 1) + s, b = a + around + 1;
			G.Tri(a, b, a + 1); G.Tri(a + 1, b, b + 1);
		}
	return G;
}

FAceGeom FAceGeom::Cylinder(double Diameter, double Height, int Seg)
{
	FAceGeom G;
	Seg = FMath::Max(3, Seg);
	double r = Diameter / 2, h = Height / 2;
	for (int s = 0; s <= Seg; s++)
	{
		double a = 2 * PI * s / Seg;
		FVector n(FMath::Cos(a), 0, FMath::Sin(a));
		G.Add(FVector(n.X * r, -h, n.Z * r), n, FVector2D(s / (double)Seg, 0));
		G.Add(FVector(n.X * r, h, n.Z * r), n, FVector2D(s / (double)Seg, 1));
	}
	for (int s = 0; s < Seg; s++) { int a = s * 2; G.Tri(a, a + 1, a + 2); G.Tri(a + 2, a + 1, a + 3); }
	for (int cap = 0; cap < 2; cap++)
	{
		double y = cap == 0 ? h : -h; FVector n = cap == 0 ? FVector(0, 1, 0) : FVector(0, -1, 0);
		int c = G.Add(FVector(0, y, 0), n, FVector2D(0.5, 0.5));
		int first = G.V.Num();
		for (int s = 0; s <= Seg; s++)
		{
			double a = 2 * PI * s / Seg;
			G.Add(FVector(FMath::Cos(a) * r, y, FMath::Sin(a) * r), n, FVector2D(FMath::Cos(a) * 0.5 + 0.5, FMath::Sin(a) * 0.5 + 0.5));
		}
		for (int s = 0; s < Seg; s++) { if (cap == 0) G.Tri(c, first + s + 1, first + s); else G.Tri(c, first + s, first + s + 1); }
	}
	return G;
}

FAceGeom FAceGeom::Capsule(double Diameter, double Height, int Seg)
{
	double r = Diameter / 2, straight = FMath::Max(0.0, Height - Diameter);
	TArray<FVector2D> pts;
	pts.Add(FVector2D(0, Height / 2));
	int arc = FMath::Max(4, Seg / 2);
	for (int i = 0; i <= arc; i++) { double a = PI / 2 * i / arc; pts.Add(FVector2D(FMath::Sin(a) * r, straight / 2 + FMath::Cos(a) * r)); }
	for (int i = 0; i <= arc; i++) { double a = PI / 2 + PI / 2 * i / arc; pts.Add(FVector2D(FMath::Sin(a) * r, -straight / 2 + FMath::Cos(a) * r)); }
	pts.Add(FVector2D(0, -Height / 2));
	return Revolve(pts, FMath::Max(8, Seg), 0, 0);
}

FAceGeom FAceGeom::Torus(double Diameter, double Thickness, int Seg)
{
	FAceGeom G;
	Seg = FMath::Max(6, Seg);
	double R = (Diameter - Thickness) / 2, r = Thickness / 2;
	int around = Seg * 2, tube = FMath::Max(6, Seg / 2);
	for (int i = 0; i <= around; i++)
	{
		double a = 2 * PI * i / around;
		for (int j = 0; j <= tube; j++)
		{
			double b = 2 * PI * j / tube;
			FVector n(FMath::Cos(a) * FMath::Cos(b), FMath::Sin(b), FMath::Sin(a) * FMath::Cos(b));
			FVector c(FMath::Cos(a) * R, 0, FMath::Sin(a) * R);
			G.Add(c + n * r, n, FVector2D(i / (double)around, j / (double)tube));
		}
	}
	for (int i = 0; i < around; i++)
		for (int j = 0; j < tube; j++)
		{
			int a = i * (tube + 1) + j, b = a + tube + 1;
			G.Tri(a, a + 1, b); G.Tri(a + 1, b + 1, b);
		}
	return G;
}

FAceGeom FAceGeom::Revolve(const TArray<FVector2D>& Pts, int Seg, double RimSeed, double RimAmount)
{
	FAceGeom G;
	int around = FMath::Max(3, Seg);
	double len = 0; TArray<double> acc; acc.Add(0);
	for (int i = 1; i < Pts.Num(); i++) { len += (Pts[i] - Pts[i - 1]).Size(); acc.Add(len); }
	for (int i = 0; i < Pts.Num(); i++)
	{
		const FVector2D& a = Pts[FMath::Max(0, i - 1)]; const FVector2D& b = Pts[FMath::Min(Pts.Num() - 1, i + 1)];
		double tx = b.X - a.X, ty = b.Y - a.Y, l = FMath::Sqrt(tx * tx + ty * ty); if (l < 1e-9) l = 1;
		double nr = ty / l, ny = -tx / l;
		for (int s = 0; s <= around; s++)
		{
			double ang = 2 * PI * s / around;
			double wob = RimAmount != 0 ? 1 + RimAmount * (FMath::Sin(ang * 2 + RimSeed) * 0.6 + FMath::Sin(ang * 3 + RimSeed * 1.7) * 0.4) : 1;
			double rr = Pts[i].X * wob;
			FVector n(FMath::Cos(ang) * nr, ny, FMath::Sin(ang) * nr); n.Normalize();
			G.Add(FVector(FMath::Cos(ang) * rr, Pts[i].Y, FMath::Sin(ang) * rr), n, FVector2D(s / (double)around, len > 0 ? acc[i] / len : 0));
		}
	}
	for (int i = 0; i + 1 < Pts.Num(); i++)
		for (int s = 0; s < around; s++)
		{
			int a = i * (around + 1) + s, b = a + around + 1;
			G.Tri(a, a + 1, b); G.Tri(a + 1, b + 1, b);
		}
	return G;
}

FAceGeom FAceGeom::Heightmap(double Sx, double Sz, double Lo, double Hi, int Seg, const TArray<double>& Heights, int Cols, int Rows)
{
	FAceGeom G;
	int nx = Cols > 1 ? Cols : Seg + 1, nz = Rows > 1 ? Rows : Seg + 1;
	for (int j = 0; j < nz; j++)
		for (int i = 0; i < nx; i++)
		{
			double h = Heights.Num() > j * nx + i ? Heights[j * nx + i] : 0;
			// columns run along +X and rows along -Z (2.3.4)
			G.Add(FVector(Sx * (i / (double)(nx - 1) - 0.5), Lo + (Hi - Lo) * h, -Sz * (j / (double)(nz - 1) - 0.5)), FVector(0, 1, 0), FVector2D(i / (double)(nx - 1), 1 - j / (double)(nz - 1)));
		}
	for (int j = 0; j < nz - 1; j++)
		for (int i = 0; i < nx - 1; i++)
		{
			int a = j * nx + i, b = a + 1, c = a + nx, e = c + 1;
			G.Tri(a, b, c); G.Tri(b, e, c);
		}
	G.Smooth();
	// the triangles above wind the other way from the rest, so the smoothed normals came out pointing down
	for (FVector& Nn : G.N) Nn = -Nn;
	return G;
}

void FAceGeom::Smooth()
{
	TArray<FVector> n; n.Init(FVector::ZeroVector, V.Num());
	for (int i = 0; i + 2 < T.Num(); i += 3)
	{
		FVector f = FVector::CrossProduct(V[T[i + 1]] - V[T[i]], V[T[i + 2]] - V[T[i]]);
		n[T[i]] += f; n[T[i + 1]] += f; n[T[i + 2]] += f;
	}
	for (int i = 0; i < n.Num(); i++) N[i] = n[i].SizeSquared() > 0 ? n[i].GetSafeNormal() : FVector(0, 1, 0);
}

void FAceGeom::Doubled()
{
	int n = V.Num(), t = T.Num();
	for (int i = 0; i < n; i++) { FVector P = V[i], Nn = -N[i]; FVector2D Uv = U[i]; Add(P, Nn, Uv); }
	for (int i = 0; i + 2 < t; i += 3) Tri(T[i] + n, T[i + 2] + n, T[i + 1] + n);
}

void FAceGeom::Instanced(const TArray<TSharedPtr<FJsonValue>>& Inst)
{
	FAceGeom R;
	for (const FVal& X : Inst)
	{
		FObj O = X->Type == EJson::Object ? X->AsObject() : nullptr;
		if (!O.IsValid()) continue;
		FVector P = AceJ::Vec3(O, TEXT("position"), FVector::ZeroVector);
		double A[3] = { 1, 1, 1 };
		FVector S(1, 1, 1);
		FVal Sv = AceJ::Get(O, TEXT("scale"));
		if (Sv.IsValid() && Sv->Type == EJson::Number) S = FVector(Sv->AsNumber());
		else if (AceJ::Vec(Sv, 3, A)) S = FVector(A[0], A[1], A[2]);
		// the rotation as a matrix in the standard's own space
		FVal Rv = AceJ::Get(O, TEXT("rotation"));
		FQuat Qu = AceCv::Rot(Rv);
		FQuat Std(-Qu.Y, -Qu.Z, Qu.X, Qu.W);
		FTransform Tf(Std, P, S);
		int b = R.V.Num();
		for (int i = 0; i < V.Num(); i++) R.Add(Tf.TransformPosition(V[i]), Tf.TransformVectorNoScale(N[i]).GetSafeNormal(), U[i]);
		for (int t : T) R.T.Add(t + b);
	}
	*this = R;
}

FAceGeom FAceGeom::Manual(const FObj& C)
{
	FAceGeom G;
	FVal Pv = AceJ::Get(C, TEXT("positions")), Nv = AceJ::Get(C, TEXT("normals")), Uv = AceJ::Get(C, TEXT("uvs")), Iv = AceJ::Get(C, TEXT("indices"));
	if (!Pv.IsValid() || Pv->Type != EJson::Array) return G;
	const TArray<FVal>& P = Pv->AsArray();
	bool hasN = Nv.IsValid() && Nv->Type == EJson::Array && Nv->AsArray().Num() >= P.Num();
	bool hasU = Uv.IsValid() && Uv->Type == EJson::Array;
	for (int i = 0; i + 2 < P.Num(); i += 3)
	{
		int k = i / 3;
		FVector n = hasN ? FVector(Nv->AsArray()[i]->AsNumber(), Nv->AsArray()[i + 1]->AsNumber(), Nv->AsArray()[i + 2]->AsNumber()) : FVector(0, 1, 0);
		FVector2D uv = hasU && Uv->AsArray().Num() > k * 2 + 1 ? FVector2D(Uv->AsArray()[k * 2]->AsNumber(), Uv->AsArray()[k * 2 + 1]->AsNumber()) : FVector2D::ZeroVector;
		G.Add(FVector(P[i]->AsNumber(), P[i + 1]->AsNumber(), P[i + 2]->AsNumber()), n, uv);
	}
	if (Iv.IsValid() && Iv->Type == EJson::Array) for (const FVal& X : Iv->AsArray()) G.T.Add((int)X->AsNumber());
	else for (int i = 0; i < G.V.Num(); i++) G.T.Add(i);
	if (!hasN) G.Smooth();
	return G;
}
