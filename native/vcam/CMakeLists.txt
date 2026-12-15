cmake_minimum_required(VERSION 3.28)
project(avtryon_vcam LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
enable_testing()

# Media Foundation virtual camera media source (filled in by PR2).
add_library(avtryon_vcam SHARED src/dllmain.cpp)
target_include_directories(avtryon_vcam PRIVATE include)
target_compile_definitions(avtryon_vcam PRIVATE WIN32_LEAN_AND_MEAN NOMINMAX UNICODE _UNICODE)

# Frame ring unit tests: ctest --test-dir out/vcam -C Release
add_executable(frame_ring_test tests/frame_ring_test.cpp)
target_include_directories(frame_ring_test PRIVATE include)
add_test(NAME frame_ring COMMAND frame_ring_test)

# Read-only probe of the real ring file (verify step): out/vcam/Release/ring_probe.exe --seconds 5
add_executable(ring_probe tools/ring_probe.cpp)
target_include_directories(ring_probe PRIVATE include)
target_compile_definitions(ring_probe PRIVATE WIN32_LEAN_AND_MEAN NOMINMAX UNICODE _UNICODE)
target_link_libraries(ring_probe PRIVATE winmm)

if(MSVC)
  target_compile_options(avtryon_vcam PRIVATE /W4 /permissive- /utf-8)
  target_compile_options(frame_ring_test PRIVATE /W4 /permissive- /utf-8)
  target_compile_options(ring_probe PRIVATE /W4 /permissive- /utf-8)
endif()
