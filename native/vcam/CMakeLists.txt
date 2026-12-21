cmake_minimum_required(VERSION 3.28)
project(avtryon_vcam LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
enable_testing()

# WIL headers (MIT), pinned by hash. build.ps1 downloads the archive with Windows TLS first and passes the local file,
# because CMake's own curl may not trust the system certificate store; the hash is checked either way.
include(FetchContent)
set(WIL_BUILD_TESTS OFF CACHE BOOL "" FORCE)
set(WIL_BUILD_PACKAGING OFF CACHE BOOL "" FORCE)
set(WIL_ARCHIVE "https://github.com/microsoft/wil/archive/refs/tags/v1.0.260126.7.tar.gz" CACHE STRING "wil archive URL or local file")
FetchContent_Declare(wil
  URL "${WIL_ARCHIVE}"
  URL_HASH SHA256=de9e03b38ff0ff8d22048f00b111cb631d21c550328f12530ccba71c05c9e361)
FetchContent_MakeAvailable(wil)

# C++/WinRT base.h ships with the Windows SDK.
get_filename_component(KITS_ROOT "[HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Windows Kits\\Installed Roots;KitsRoot10]" ABSOLUTE)
set(CPPWINRT_INCLUDE "${KITS_ROOT}/Include/${CMAKE_VS_WINDOWS_TARGET_PLATFORM_VERSION}/cppwinrt")
if(NOT EXISTS "${CPPWINRT_INCLUDE}/winrt/base.h")
  message(FATAL_ERROR "C++/WinRT base.h not found in ${CPPWINRT_INCLUDE}; install a Windows 11 SDK (10.0.22000 or later)")
endif()

# Media Foundation virtual camera media source, from VCamSample (src/vcamsample/README.md).
file(GLOB VCAM_SOURCES CONFIGURE_DEPENDS src/vcamsample/*.cpp)
add_library(avtryon_vcam SHARED ${VCAM_SOURCES} src/avtryon_vcam.def)
target_include_directories(avtryon_vcam PRIVATE include src src/vcamsample "${CPPWINRT_INCLUDE}")
target_compile_definitions(avtryon_vcam PRIVATE NOMINMAX UNICODE _UNICODE)
target_link_libraries(avtryon_vcam PRIVATE WIL::WIL mfplat mfuuid mfsensorgroup mf ole32 oleaut32 propsys shell32 advapi32)

# Frame ring unit tests: ctest --test-dir out/vcam -C Release
add_executable(frame_ring_test tests/frame_ring_test.cpp)
target_include_directories(frame_ring_test PRIVATE include)
add_test(NAME frame_ring COMMAND frame_ring_test)

add_executable(capture_format_test tests/capture_format_test.cpp)
target_include_directories(capture_format_test PRIVATE include src)
add_test(NAME capture_format COMMAND capture_format_test)

# Read-only probe of the real ring file (verify step): out/vcam/Release/ring_probe.exe --seconds 5
add_executable(ring_probe tools/ring_probe.cpp)
target_include_directories(ring_probe PRIVATE include)
target_compile_definitions(ring_probe PRIVATE WIN32_LEAN_AND_MEAN NOMINMAX UNICODE _UNICODE)
target_link_libraries(ring_probe PRIVATE winmm)

# Writes the ring at a chosen rate to measure camera pacing (host not running): ring_feeder.exe --fps 17 --seconds 12
add_executable(ring_feeder tools/ring_feeder.cpp)
target_include_directories(ring_feeder PRIVATE include)
target_compile_definitions(ring_feeder PRIVATE WIN32_LEAN_AND_MEAN NOMINMAX UNICODE _UNICODE)
target_link_libraries(ring_feeder PRIVATE winmm)

# Install, remove, list and read the virtual camera: out/vcam/Release/vcamctl.exe status
add_executable(vcamctl tools/vcamctl.cpp)
target_include_directories(vcamctl PRIVATE include)
target_compile_definitions(vcamctl PRIVATE WIN32_LEAN_AND_MEAN NOMINMAX UNICODE _UNICODE)
target_link_libraries(vcamctl PRIVATE mfplat mfuuid mf mfreadwrite mfsensorgroup ole32)

if(MSVC)
  target_compile_options(avtryon_vcam PRIVATE /W3 /permissive- /utf-8 /await:strict)
  target_compile_options(vcamctl PRIVATE /W4 /permissive- /utf-8)
  target_compile_options(ring_feeder PRIVATE /W4 /permissive- /utf-8)
  target_compile_options(frame_ring_test PRIVATE /W4 /permissive- /utf-8)
  target_compile_options(ring_probe PRIVATE /W4 /permissive- /utf-8)
endif()
