# Mesh tools

A C++ library for cleaning triangle meshes.

## Build and test

```sh
mkdir build && cd build
cmake ..
cmake --build . -j4
ctest --output-on-failure
```

Run `ctest` again after any change under `src/`.

## Code style

- Four-space indent, braces on their own line.
- Keep headers free of `using namespace`.
