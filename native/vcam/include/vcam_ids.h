#pragma once
// The avtryon camera media source CLSID: the DLL registers it and vcamctl creates the camera with it. Defined only here.
#include <guiddef.h>

namespace avtryon {

// 714a3e46-2d83-4312-bdd7-d4c23456bd84; not the PR0-A VCamSample prototype's CLSID.
inline constexpr GUID kCameraClsid = {0x714a3e46, 0x2d83, 0x4312, {0xbd, 0xd7, 0xd4, 0xc2, 0x34, 0x56, 0xbd, 0x84}};

}  // namespace avtryon
