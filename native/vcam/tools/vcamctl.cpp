// avtryon virtual camera control.
//   vcamctl install   create "avtryon Camera" with System lifetime (stays after this tool and the host exit)
//   vcamctl remove    remove it
//   vcamctl status    list video capture devices
//   vcamctl grab [--seconds N] [--dump file.nv12]   read the camera like an app does and print timing as JSON
// The media source DLL must be registered first (scripts/verify/vcam-install.ps1, admin once).
#include <windows.h>
#include <mfapi.h>
#include <mfidl.h>
#include <mfreadwrite.h>
#include <mfvirtualcamera.h>

#include <algorithm>
#include <cstdio>
#include <string>
#include <vector>

#include "frame_ring.h"
#include "vcam_ids.h"

namespace {

constexpr DWORD kVideo = static_cast<DWORD>(MF_SOURCE_READER_FIRST_VIDEO_STREAM);
constexpr wchar_t kName[] = L"avtryon Camera";

template <typename T>
struct Com {
  T* p = nullptr;
  ~Com() { if (p) p->Release(); }
  T** put() { return &p; }
  T* operator->() const { return p; }
  T* get() const { return p; }
};

int Fail(const char* what, HRESULT hr) {
  std::printf("{\"error\":\"%s\",\"hr\":\"0x%08lX\"}\n", what, static_cast<unsigned long>(hr));
  return 2;
}

std::wstring ClsidText() {
  wchar_t text[40] = {};
  StringFromGUID2(avtryon::kCameraClsid, text, 40);
  return text;
}

HRESULT Create(IMFVirtualCamera** camera) {
  return MFCreateVirtualCamera(MFVirtualCameraType_SoftwareCameraSource, MFVirtualCameraLifetime_System,
                               MFVirtualCameraAccess_CurrentUser, kName, ClsidText().c_str(), nullptr, 0, camera);
}

std::wstring Attr(IMFActivate* device, const GUID& key) {
  wchar_t* value = nullptr;
  UINT32 length = 0;
  std::wstring text;
  if (SUCCEEDED(device->GetAllocatedString(key, &value, &length))) text = value;
  CoTaskMemFree(value);
  return text;
}

std::string Utf8(const std::wstring& text) {
  std::string out(WideCharToMultiByte(CP_UTF8, 0, text.c_str(), -1, nullptr, 0, nullptr, nullptr), '\0');
  WideCharToMultiByte(CP_UTF8, 0, text.c_str(), -1, out.data(), static_cast<int>(out.size()), nullptr, nullptr);
  out.resize(strlen(out.c_str()));
  for (char& c : out) if (c == '"' || c == '\\') c = '_';
  return out;
}

struct Devices {
  IMFActivate** list = nullptr;
  UINT32 count = 0;
  ~Devices() {
    for (UINT32 i = 0; i < count; ++i) list[i]->Release();
    CoTaskMemFree(list);
  }
};

HRESULT Enumerate(Devices* devices) {
  Com<IMFAttributes> attributes;
  HRESULT hr = MFCreateAttributes(attributes.put(), 1);
  if (SUCCEEDED(hr)) hr = attributes->SetGUID(MF_DEVSOURCE_ATTRIBUTE_SOURCE_TYPE, MF_DEVSOURCE_ATTRIBUTE_SOURCE_TYPE_VIDCAP_GUID);
  if (SUCCEEDED(hr)) hr = MFEnumDeviceSources(attributes.get(), &devices->list, &devices->count);
  return hr;
}

int Status() {
  Devices devices;
  if (HRESULT hr = Enumerate(&devices); FAILED(hr)) return Fail("enumerate", hr);
  bool found = false;
  std::printf("{\"devices\":[");
  for (UINT32 i = 0; i < devices.count; ++i) {
    const std::wstring name = Attr(devices.list[i], MF_DEVSOURCE_ATTRIBUTE_FRIENDLY_NAME);
    found = found || name.find(L"avtryon") != std::wstring::npos;
    std::printf("%s\"%s\"", i ? "," : "", Utf8(name).c_str());
  }
  std::printf("],\"avtryon\":%s,\"clsid\":\"%s\"}\n", found ? "true" : "false", Utf8(ClsidText()).c_str());
  return found ? 0 : 1;
}

uint64_t NowUs() {
  LARGE_INTEGER t, f;
  QueryPerformanceCounter(&t);
  QueryPerformanceFrequency(&f);
  return static_cast<uint64_t>(t.QuadPart / f.QuadPart * 1000000 + t.QuadPart % f.QuadPart * 1000000 / f.QuadPart);
}

double Percentile(std::vector<double> values, double p) {
  if (values.empty()) return 0;
  std::sort(values.begin(), values.end());
  return values[std::min(values.size() - 1, static_cast<size_t>(values.size() * p))];
}

int Grab(double seconds, const std::wstring& dump) {
  Devices devices;
  if (HRESULT hr = Enumerate(&devices); FAILED(hr)) return Fail("enumerate", hr);
  IMFActivate* camera = nullptr;
  for (UINT32 i = 0; i < devices.count && !camera; ++i)
    if (Attr(devices.list[i], MF_DEVSOURCE_ATTRIBUTE_FRIENDLY_NAME).find(L"avtryon") != std::wstring::npos) camera = devices.list[i];
  if (!camera) return Fail("avtryon camera not found", E_FAIL);

  Com<IMFMediaSource> source;
  if (HRESULT hr = camera->ActivateObject(IID_PPV_ARGS(source.put())); FAILED(hr)) return Fail("activate", hr);
  Com<IMFSourceReader> reader;
  if (HRESULT hr = MFCreateSourceReaderFromMediaSource(source.get(), nullptr, reader.put()); FAILED(hr)) return Fail("reader", hr);
  Com<IMFMediaType> type;
  UINT32 width = 0, height = 0;
  GUID subtype{};
  if (SUCCEEDED(reader->GetCurrentMediaType(kVideo, type.put()))) {
    MFGetAttributeSize(type.get(), MF_MT_FRAME_SIZE, &width, &height);
    type->GetGUID(MF_MT_SUBTYPE, &subtype);
  }

  std::vector<double> intervalsMs;
  int frames = 0, backwards = 0, changes = 0, errors = 0;
  LONGLONG lastTime = -1;
  uint64_t lastArrival = 0, lastPrint = 0;
  const uint64_t start = NowUs(), end = start + static_cast<uint64_t>(seconds * 1e6);
  bool dumped = dump.empty();
  while (NowUs() < end) {
    DWORD stream = 0, flags = 0;
    LONGLONG time = 0;
    Com<IMFSample> sample;
    if (FAILED(reader->ReadSample(kVideo, 0, &stream, &flags, &time, sample.put())) ||
        (flags & MF_SOURCE_READERF_ERROR)) {
      if (++errors > 5) break;
      continue;
    }
    if (!sample.get()) continue;
    const uint64_t arrival = NowUs();
    if (frames > 0) intervalsMs.push_back((arrival - lastArrival) / 1000.0);
    if (lastTime >= 0 && time <= lastTime) ++backwards;
    lastTime = time;
    lastArrival = arrival;
    ++frames;
    Com<IMFMediaBuffer> buffer;
    if (SUCCEEDED(sample->ConvertToContiguousBuffer(buffer.put()))) {
      BYTE* data = nullptr;
      DWORD length = 0;
      if (SUCCEEDED(buffer->Lock(&data, nullptr, &length))) {
        uint64_t print = 1469598103934665603ull;
        for (DWORD i = 0; i < length; i += 997) print = (print ^ data[i]) * 1099511628211ull;
        if (print != lastPrint) ++changes;
        lastPrint = print;
        if (!dumped && frames == 30) {
          FILE* out = nullptr;
          if (_wfopen_s(&out, dump.c_str(), L"wb") == 0 && out) {
            fwrite(data, 1, length, out);
            fclose(out);
          }
          dumped = true;
        }
        buffer->Unlock();
      }
    }
  }
  const double elapsed = (NowUs() - start) / 1e6;
  std::printf("{\"width\":%u,\"height\":%u,\"nv12\":%s,\"seconds\":%.2f,\"frames\":%d,\"fps\":%.2f,"
              "\"intervalMsP50\":%.2f,\"intervalMsP95\":%.2f,\"intervalMsMax\":%.2f,\"timestampBackwards\":%d,"
              "\"contentChanges\":%d,\"readErrors\":%d}\n",
              width, height, subtype == MFVideoFormat_NV12 ? "true" : "false", elapsed, frames, frames / elapsed,
              Percentile(intervalsMs, 0.5), Percentile(intervalsMs, 0.95), Percentile(intervalsMs, 1.0), backwards, changes,
              errors);
  return frames > 0 ? 0 : 3;
}

}  // namespace

int wmain(int argc, wchar_t** argv) {
  const std::wstring command = argc > 1 ? argv[1] : L"status";
  double seconds = 10;
  std::wstring dump;
  for (int i = 2; i + 1 < argc; ++i) {
    if (std::wstring(argv[i]) == L"--seconds") seconds = _wtof(argv[++i]);
    else if (std::wstring(argv[i]) == L"--dump") dump = argv[++i];
  }
  if (FAILED(CoInitializeEx(nullptr, COINIT_MULTITHREADED)) || FAILED(MFStartup(MF_VERSION))) return Fail("startup", E_FAIL);
  int code = 0;
  if (command == L"install" || command == L"remove") {
    Com<IMFVirtualCamera> camera;
    HRESULT hr = Create(camera.put());
    if (SUCCEEDED(hr)) hr = command == L"install" ? camera->Start(nullptr) : camera->Remove();
    code = FAILED(hr) ? Fail(command == L"install" ? "install" : "remove", hr) : (std::printf("{\"ok\":true}\n"), 0);
  } else if (command == L"grab") {
    code = Grab(seconds, dump);
  } else {
    code = Status();
  }
  MFShutdown();
  CoUninitialize();
  return code;
}
