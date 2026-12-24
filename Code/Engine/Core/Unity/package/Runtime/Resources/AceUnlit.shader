// An unlit surface that honours the tiling and offset of the material (Sprites/Default does not), with the blend the document names.
Shader "Ace/Unlit"
{
	Properties
	{
		_MainTex ("Texture", 2D) = "white" {}
		_Color ("Color", Color) = (1,1,1,1)
		_Cutoff ("Cutoff", Float) = 0.5
		[HideInInspector] _Src ("Src", Float) = 1
		[HideInInspector] _Dst ("Dst", Float) = 0
		[HideInInspector] _ZW ("ZWrite", Float) = 1
	}
	SubShader
	{
		Tags { "RenderType"="Opaque" "IgnoreProjector"="True" }
		Blend [_Src] [_Dst]
		ZWrite [_ZW]
		Cull Off
		Pass
		{
			CGPROGRAM
			#pragma vertex vert
			#pragma fragment frag
			#pragma multi_compile __ ACE_CUTOUT
			#include "UnityCG.cginc"
			sampler2D _MainTex;
			float4 _MainTex_ST;
			fixed4 _Color;
			float _Cutoff;
			struct appdata { float4 vertex : POSITION; float2 uv : TEXCOORD0; };
			struct v2f { float4 pos : SV_POSITION; float2 uv : TEXCOORD0; };
			v2f vert (appdata v) { v2f o; o.pos = UnityObjectToClipPos(v.vertex); o.uv = TRANSFORM_TEX(v.uv, _MainTex); return o; }
			fixed4 frag (v2f i) : SV_Target
			{
				fixed4 c = tex2D(_MainTex, i.uv) * _Color;
			#ifdef ACE_CUTOUT
				clip(c.a - _Cutoff);
			#endif
				return c;
			}
			ENDCG
		}
	}
}
