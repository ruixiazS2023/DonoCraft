#!/usr/bin/env bash
set -euo pipefail
# Run inside MSYS2 MINGW64. All archives are pinned and verified before extraction.
root="$(cd "$(dirname "$0")/.." && pwd)"
cache="$root/build/media-sources"
out="$root/build/media"
mkdir -p "$cache" "$out"
node_bin="$(cygpath -u "${DONOCRAFT_NODE_EXE:?Missing Windows Node executable}")"
"$node_bin" -e 'const fs=require("fs");const path=require("path");const {execFileSync}=require("child_process");const {createHash}=require("crypto");const root=process.argv[1];for(const s of Object.values(require(path.join(root,"packaging/media-sources.json")))){const f=path.join(root,"build/media-sources",s.archive);if(!fs.existsSync(f))execFileSync("curl.exe",["--fail","--location","--retry","2","--max-time","300",s.url,"--output",f],{stdio:"inherit"});if(createHash("sha256").update(fs.readFileSync(f)).digest("hex")!==s.sha256)throw Error("Source checksum mismatch: "+s.archive)}' "$(cygpath -w "$root")"
temp="$(mktemp -d)"
trap 'rm -rf "$temp"' EXIT
prefix="$temp/prefix"
jobs="$("$node_bin" -p 'Math.max(1, Math.min(8, require("node:os").availableParallelism()))')"
echo "媒体工具并行编译进程：$jobs"
for name in ffmpeg x264; do
  archive="$("$node_bin" -e 'console.log(require(process.argv[1])[process.argv[2]].archive)' "$(cygpath -w "$root/packaging/media-sources.json")" "$name")"
  mkdir -p "$temp/$name"
  tar -xf "$cache/$archive" --strip-components=1 -C "$temp/$name"
done
cd "$temp/x264"
./configure --prefix="$prefix" --host=x86_64-w64-mingw32 --enable-static --disable-cli --disable-opencl --extra-ldflags=-static
make -j"$jobs"
make install
cd "$temp/ffmpeg"
PKG_CONFIG_PATH="$prefix/lib/pkgconfig" ./configure \
  --prefix="$prefix" --target-os=mingw32 --arch=x86_64 \
  --extra-cflags="-I$prefix/include" --extra-ldflags="-L$prefix/lib -static" \
  --pkg-config-flags=--static --enable-gpl --enable-libx264 --enable-static --disable-shared \
  --disable-autodetect --enable-zlib --disable-debug --disable-doc --disable-ffplay --disable-network \
  --disable-encoders --enable-encoder=libx264,aac,png,mjpeg --disable-outdevs \
  --disable-indevs --enable-indev=lavfi
make -j"$jobs"
cp ffmpeg.exe ffprobe.exe "$out/"
cp COPYING.GPLv2 "$out/"
cp LICENSE.md "$out/FFmpeg-LICENSE.md"
cp "$temp/x264/COPYING" "$out/x264-COPYING"
