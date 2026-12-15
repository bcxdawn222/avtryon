cmake_minimum_required(VERSION 3.28)
project(avtryon_vcam LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)

# Media Foundation virtual camera media source (filled in by PR2).
add_library(avtryon_vcam SHARED src/dllmain.cpp)
target_compile_definitions(avtryon_vcam PRIVATE WIN32_LEAN_AND_MEAN NOMINMAX UNICODE _UNICODE)
if(MSVC)
  target_compile_options(avtryon_vcam PRIVATE /W4 /permissive- /utf-8)
endif()
