# Stage 1: build whisper.cpp's whisper-server, and parakeet-server on top of
# its Parakeet runtime, from pinned source
FROM debian:bookworm-slim AS whisper-build

RUN apt-get update && \
    apt-get install -y --no-install-recommends git build-essential cmake ca-certificates && \
    rm -rf /var/lib/apt/lists/*

ARG WHISPER_CPP_TAG=v1.9.6
RUN git clone --depth 1 --branch ${WHISPER_CPP_TAG} https://github.com/ggml-org/whisper.cpp /src

# whisper.cpp ships Parakeet as a one-shot CLI only. parakeet-server keeps the
# model loaded behind the same /inference protocol as whisper-server; it builds
# as one more example so it links the tree's own `parakeet` and `common` targets.
COPY parakeet-server/ /src/examples/parakeet-server/
RUN echo 'add_subdirectory(parakeet-server)' >> /src/examples/CMakeLists.txt

# Two small changes to the pinned source (server/patches/, each explained in
# server/README.md):
#   0001  an abandoned request stops computing at once instead of at the end
#         of the encoder, so the final text no longer waits for a live-text
#         request nobody will read;
#   0002  Whisper's language detection and the transcription share one encoder
#         pass instead of running it twice.
# `git apply` fails the build if a new whisper.cpp tag moves the code under
# them, which is the moment to check whether upstream has fixed it.
COPY patches/ /tmp/patches/
RUN for patch in /tmp/patches/*.patch; do git -C /src apply --verbose "$patch" || exit 1; done

# GGML_NATIVE=OFF builds a portable CPU baseline instead of detecting the build
# host's features. Two reasons this is required, not just nice-to-have:
#   1. aarch64: ggml's native detection emits a self-contradictory -march
#      (…+dotprod…+nodotprod…) that the assembler rejects under emulated builds.
#   2. x86_64: a -march=native binary built on a modern CI runner can use AVX-512
#      and SIGILL on the user's older StartOS CPU (e.g. low-power N100/Celeron).
# The baseline still uses AVX2 and FMA on x86_64 and NEON on aarch64.
#
# CPPHTTPLIB_THREAD_POOL_COUNT: the engines' HTTP library defaults to at least
# eight connection threads, and each one that ever runs a transcription keeps
# its own set of compute threads and its own memory arena for the life of the
# process. The shim sends one request at a time, so two are enough (the second
# takes a new request while an abandoned one is still stopping).
RUN cmake -S /src -B /src/build \
      -DCMAKE_BUILD_TYPE=Release \
      -DBUILD_SHARED_LIBS=OFF \
      -DWHISPER_BUILD_TESTS=OFF \
      -DCMAKE_CXX_FLAGS=-DCPPHTTPLIB_THREAD_POOL_COUNT=2 \
      -DGGML_NATIVE=OFF && \
    cmake --build /src/build --target whisper-server parakeet-server -j"$(nproc)"

# Stage 2: runtime
FROM node:22-slim

# ca-certificates is needed for the HTTPS model download on first start.
# libgomp1 is required by the engine binaries produced by the CMake Release
# build. Without it, they exit at runtime with:
#   error while loading shared libraries: libgomp.so.1
RUN apt-get update && \
    apt-get install -y --no-install-recommends ca-certificates libgomp1 && \
    rm -rf /var/lib/apt/lists/*

# Static ffmpeg (audio → 16 kHz mono WAV) instead of Debian's `ffmpeg` package,
# which pulls in the full libav* / codec-library dependency tree. The static
# build is one self-contained binary, shrinking the image (and the .s9pk). The
# image is multi-arch, so buildx copies the arch-matching binary automatically.
COPY --from=mwader/static-ffmpeg:7.1.1 /ffmpeg /usr/local/bin/ffmpeg

COPY --from=whisper-build /src/build/bin/whisper-server /usr/local/bin/whisper-server
COPY --from=whisper-build /src/build/bin/parakeet-server /usr/local/bin/parakeet-server
COPY shim/server.js shim/editor.js /app/
COPY web/ /app/web/

ENV PORT=8081 \
    OW_MODEL=small \
    MODELS_DIR=/data/models

EXPOSE 8081

CMD ["node", "/app/server.js"]
